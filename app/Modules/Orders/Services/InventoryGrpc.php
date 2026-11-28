<?php

namespace App\Modules\Orders\Services;

use App\Support\Observability\Correlation;
use App\Support\Observability\EventLog;
use Google\Protobuf\Internal\Message;
use Grpc\ChannelCredentials;
use Inventory\ChangeStockRequest;
use Inventory\GetStockRequest;
use Inventory\InventoryServiceClient;
use Inventory\SetStockRequest;

class InventoryGrpc
{
    private ?InventoryServiceClient $client = null;

    public function get(int|string $productId): ?int
    {
        $request = new GetStockRequest(['product_id' => (string) $productId]);

        try {
            return $this->quantity('GetStock', $request);
        } catch (InventoryException $exception) {
            if ($exception->grpcCode === \Grpc\STATUS_NOT_FOUND) {
                return null;
            }

            throw $exception;
        }
    }

    public function set(int|string $productId, int $quantity): int
    {
        return $this->quantity('SetStock', new SetStockRequest([
            'product_id' => (string) $productId,
            'quantity' => $quantity,
        ]));
    }

    public function reserve(int|string $productId, int $quantity): int
    {
        return $this->change('ReserveStock', $productId, $quantity);
    }

    public function release(int|string $productId, int $quantity): int
    {
        return $this->change('ReleaseStock', $productId, $quantity);
    }

    private function change(string $method, int|string $productId, int $quantity): int
    {
        return $this->quantity($method, new ChangeStockRequest([
            'product_id' => (string) $productId,
            'quantity' => $quantity,
        ]));
    }

    private function quantity(string $method, Message $request): int
    {
        $this->client ??= new InventoryServiceClient(config('services.inventory.host'), [
            'credentials' => ChannelCredentials::createInsecure(),
            // Reuse this stub within the request. Avoid retaining failed DNS/channel
            // state in an Apache child across a container stop and restart.
            'force_new' => true,
            'grpc.use_local_subchannel_pool' => 1,
        ]);

        $id = Correlation::id();
        $metadata = $id === null ? [] : ['x-correlation-id' => [$id]];
        $fields = ['rpc' => $method, 'product_id' => (int) $request->getProductId()];
        EventLog::write('inventory.rpc_requested', $fields);
        $started = hrtime(true);
        [$reply, $status] = $this->client->{$method}($request, $metadata, [
            'timeout' => 2_000_000,
        ])->wait();

        EventLog::write('inventory.rpc_result', $fields + [
            'grpc_code' => $status->code,
            'duration_ms' => round((hrtime(true) - $started) / 1_000_000, 3),
        ], $status->code === \Grpc\STATUS_OK ? 'info' : 'warning');

        if ($status->code !== \Grpc\STATUS_OK) {
            throw new InventoryException($status->code);
        }

        return $reply->getQuantity();
    }
}
