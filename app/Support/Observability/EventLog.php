<?php

namespace App\Support\Observability;

use Illuminate\Support\Facades\Log;
use Throwable;

final class EventLog
{
    public static function write(string $event, array $fields = [], string $level = 'info'): void
    {
        try {
            Log::log($level, $event, ['event' => $event] + Correlation::fields() + $fields);
        } catch (Throwable) {
            // A logging sink can fail after the business operation is already committed.
            error_log('Commerce event logging failed.');
        }
    }
}
