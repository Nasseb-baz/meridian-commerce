<?php

namespace App\Modules\Orders\Services;

use App\Jobs\PublishOrderEvents;
use App\Modules\Orders\Models\Order;
use App\Modules\Orders\Models\OrderItem;
use App\Modules\Products\Models\Product;
use App\Modules\Products\Services\ProductCatalogCache;
use App\Modules\Users\Models\User;
use App\Support\Observability\Correlation;
use App\Support\Observability\EventLog;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;
use Throwable;

class OrderService
{
    public function __construct(
        private readonly InventoryGrpc $inventory,
        private readonly ProductCatalogCache $catalog,
    ) {}

    /** @param array<int, array{product_id: int|string, quantity: int|string}> $items */
    public function place(User $customer, array $items): Order
    {
        EventLog::write('order.creation_started', ['user_id' => $customer->id]);
        $reservations = [];

        try {
            $order = DB::transaction(function () use ($customer, $items, &$reservations) {
                $products = Product::query()
                    ->whereIn('id', array_column($items, 'product_id'))
                    ->orderBy('id')->lockForUpdate()->get()->keyBy('id');

                $lines = [];
                $total = 0;
                foreach ($items as $item) {
                    $productId = (int) $item['product_id'];
                    $quantity = (int) $item['quantity'];
                    $product = $products->get($productId);

                    if (! $product || $product->status !== Product::STATUS_ACTIVE || $quantity <= 0) {
                        throw ValidationException::withMessages([
                            'items' => ["Product {$productId} or the requested quantity is invalid."],
                        ]);
                    }

                    $lines[] = ['product_id' => $productId, 'quantity' => $quantity, 'unit_price' => $product->price];
                    $total += (float) $product->price * $quantity;
                }

                try {
                    foreach ($lines as $line) {
                        $quantity = $this->inventory->reserve($line['product_id'], $line['quantity']);
                        $reservations[] = $line;
                        $products->get($line['product_id'])->forceFill(['stock' => $quantity])->saveQuietly();
                    }

                    $order = Order::create([
                        'user_id' => $customer->id,
                        'status' => Order::STATUS_PENDING,
                        'total' => round($total, 2),
                        'correlation_id' => Correlation::id(),
                    ]);

                    OrderItem::query()->insert(array_map(
                        fn (array $line) => $line + ['order_id' => $order->id],
                        $lines,
                    ));

                    Correlation::order($order->id);
                    PublishOrderEvents::stage($order);

                    return $order->load('items');
                } catch (Throwable $exception) {
                    $this->compensate($reservations, 'release');

                    throw $exception;
                }
            });
        } catch (InventoryException $exception) {
            if (in_array($exception->grpcCode, [
                \Grpc\STATUS_NOT_FOUND, \Grpc\STATUS_FAILED_PRECONDITION,
            ], true)) {
                throw ValidationException::withMessages(['items' => ['Insufficient stock for an order item.']]);
            }

            throw $exception;
        }

        EventLog::write('order.persisted', ['order_id' => $order->id, 'user_id' => $customer->id]);
        $this->catalog->invalidate();

        return $order;
    }

    public function changeStatus(Order $order, string $newStatus): Order
    {
        Correlation::order($order->id);
        $released = [];

        $updated = DB::transaction(function () use ($order, $newStatus, &$released) {
            $order = Order::query()->lockForUpdate()->with('items')->findOrFail($order->id);

            if ($order->status === $newStatus) {
                return $order;
            }

            if ($order->status === Order::STATUS_CANCELLED) {
                throw ValidationException::withMessages(['status' => ['A cancelled order cannot be reopened.']]);
            }

            try {
                if ($newStatus === Order::STATUS_CANCELLED) {
                    $products = Product::query()
                        ->whereIn('id', $order->items->pluck('product_id'))
                        ->orderBy('id')->lockForUpdate()->get()->keyBy('id');

                    foreach ($order->items as $item) {
                        $line = ['product_id' => $item->product_id, 'quantity' => (int) $item->quantity];
                        $quantity = $this->inventory->release($line['product_id'], $line['quantity']);
                        $released[] = $line;
                        $products->get($line['product_id'])->forceFill(['stock' => $quantity])->saveQuietly();
                    }
                }

                $order->update(['status' => $newStatus]);
                PublishOrderEvents::stage($order, $newStatus);

                return $order;
            } catch (Throwable $exception) {
                $this->compensate($released, 'reserve');

                throw $exception;
            }
        });

        if ($released !== []) {
            $this->catalog->invalidate();
        }

        return $updated;
    }

    private function compensate(array $lines, string $operation): void
    {
        foreach (array_reverse($lines) as $line) {
            try {
                $this->inventory->{$operation}($line['product_id'], $line['quantity']);
            } catch (Throwable $exception) {
                report($exception);
            }
        }
    }
}
