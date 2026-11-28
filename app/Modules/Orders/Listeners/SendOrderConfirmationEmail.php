<?php

namespace App\Modules\Orders\Listeners;

use App\Mail\OrderConfirmationMail;
use App\Modules\Orders\Events\OrderPlaced;
use App\Modules\Orders\Models\Order;
use App\Support\Observability\EventLog;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;

class SendOrderConfirmationEmail implements ShouldQueue
{
    public int $tries = 5;

    public array $backoff = [10, 12, 14, 16];

    public function viaConnection(): string
    {
        return config('queue.default') === 'sync' ? 'sync' : 'rabbitmq';
    }

    public function viaQueue(): string
    {
        return 'emails';
    }

    public function handle(OrderPlaced $event): void
    {
        $sent = DB::transaction(function () use ($event): bool {
            $order = Order::query()->lockForUpdate()->with(['user', 'items.product'])->findOrFail($event->orderId);

            if ($order->confirmation_sent_at !== null) {
                return false;
            }

            Mail::to($order->user->email)->send(new OrderConfirmationMail($order));
            $order->forceFill(['confirmation_sent_at' => now()])->saveQuietly();

            return true;
        });

        if ($sent) {
            EventLog::write('mail.processed', ['order_id' => $event->orderId, 'queue' => 'emails']);
        }
    }
}
