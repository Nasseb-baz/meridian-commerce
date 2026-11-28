<?php

namespace App\Jobs;

use App\Modules\Notifications\Services\NotificationService;
use App\Modules\Orders\Events\OrderCreatedForAdmin;
use App\Modules\Orders\Events\OrderPlaced;
use App\Modules\Orders\Events\OrderStatusUpdated;
use App\Modules\Orders\Models\Order;
use App\Support\Observability\Correlation;
use App\Support\Observability\EventLog;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Support\Str;

class PublishOrderEvents implements ShouldQueue
{
    use Dispatchable, Queueable;

    public array $backoff = [2, 5, 10, 20, 30, 60];

    public function __construct(
        public int $orderId,
        public ?string $status,
        public string $eventKey,
    ) {}

    public static function stage(Order $order, ?string $status = null): void
    {
        $key = (string) Str::uuid();

        if (config('queue.default') === 'sync') {
            self::dispatchSync($order->id, $status, $key);

            return;
        }

        // The database queue uses the same primary connection and transaction as the order write.
        self::dispatch($order->id, $status, $key)
            ->onConnection('database')->onQueue('outbox')->beforeCommit();
        EventLog::write('outbox.event_created', ['order_id' => $order->id, 'queue' => 'outbox']);
    }

    public function handle(NotificationService $notifications): void
    {
        Correlation::order($this->orderId);
        EventLog::write('outbox.event_received', ['order_id' => $this->orderId, 'queue' => 'outbox']);
        $order = Order::query()->findOrFail($this->orderId);

        if ($this->status === null) {
            $order->status = Order::STATUS_PENDING;
            $notifications->send($order->user_id, 'Order placed', "Your order #{$order->id} was placed successfully.", $this->eventKey);
            OrderPlaced::dispatch($order->id);
            OrderCreatedForAdmin::dispatch($order);

            return;
        }

        $order->status = $this->status;
        $notifications->send($order->user_id, 'Order status updated', "Your order #{$order->id} is now {$this->status}.", $this->eventKey);
        OrderStatusUpdated::dispatch($order);
    }
}
