<?php

namespace App\Support\Observability;

use DateTimeZone;
use Monolog\Formatter\FormatterInterface;
use Monolog\LogRecord;

final class SafeJsonFormatter implements FormatterInterface
{
    private const MESSAGES = [
        'http.request_received' => 'HTTP request received.',
        'http.request_completed' => 'HTTP request completed.',
        'auth.registered' => 'Customer account registered.',
        'auth.login_succeeded' => 'Login succeeded.',
        'auth.login_failed' => 'Login rejected.',
        'order.creation_started' => 'Order creation started.',
        'order.persisted' => 'Order committed.',
        'inventory.rpc_requested' => 'Inventory RPC sent.',
        'inventory.rpc_result' => 'Inventory RPC returned.',
        'outbox.event_created' => 'Order event staged in the database outbox.',
        'outbox.event_received' => 'Publisher started processing an outbox event.',
        'rabbitmq.message_published' => 'RabbitMQ confirmed a published message.',
        'job.received' => 'Queue job received.',
        'job.completed' => 'Queue attempt completed successfully.',
        'job.retry_scheduled' => 'Queue job rescheduled after an error.',
        'job.failed' => 'Queue job permanently failed.',
        'job.exception' => 'Queue attempt encountered an exception.',
        'notification.created' => 'Customer notification persisted.',
        'mail.processed' => 'Order email accepted by local SMTP.',
        'database.error' => 'Database operation failed.',
        'metrics.record_failed' => 'HTTP metric write failed.',
        'metrics.scrape_failed' => 'HTTP metrics could not be read.',
    ];

    public function format(LogRecord $record): string
    {
        $context = $record->context + Correlation::fields();
        $event = $context['event'] ?? null;
        if (! is_string($event) || ! isset(self::MESSAGES[$event]) || $record->message !== $event) {
            $event = 'framework.event';
            $context = Correlation::fields();
            $exception = $record->context['exception'] ?? null;
            if ($exception instanceof \Throwable) {
                $context['exception_type'] = $exception::class;
            }
        }

        // Build a new record. Free-form messages, nested context, headers and exception
        // text are never serialized, even when Laravel or a package supplied them.
        $result = [
            'timestamp' => $record->datetime->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d\TH:i:s.u\Z'),
            'level' => strtolower($record->level->getName()),
            'service' => config('observability.service'),
            'instance' => config('app.instance'),
            'event' => $event,
            'message' => self::MESSAGES[$event] ?? 'Framework event.',
            'correlation_id' => Correlation::valid($context['correlation_id'] ?? null),
        ];

        foreach (['order_id', 'user_id', 'product_id', 'attempt', 'status', 'grpc_code'] as $key) {
            if (is_int($context[$key] ?? null) && $context[$key] >= 0) {
                $result[$key] = $context[$key];
            }
        }
        if (is_numeric($context['duration_ms'] ?? null) && is_finite((float) $context['duration_ms'])) {
            $result['duration_ms'] = (float) $context['duration_ms'];
        }
        foreach (['method', 'route', 'rpc', 'queue', 'connection', 'job', 'exception_type', 'sqlstate'] as $key) {
            $value = $context[$key] ?? null;
            if (is_string($value) && strlen($value) <= 160 && preg_match('/\A[\w.\/:{}?\\\\-]+\z/', $value)) {
                $result[$key] = $value;
            }
        }
        $jobId = $context['job_id'] ?? null;
        if (Correlation::valid($jobId) || (is_string($jobId) && ctype_digit($jobId) && strlen($jobId) <= 20)) {
            $result['job_id'] = $jobId;
        }

        return json_encode($result, JSON_THROW_ON_ERROR | JSON_INVALID_UTF8_SUBSTITUTE | JSON_UNESCAPED_SLASHES)."\n";
    }

    public function formatBatch(array $records): string
    {
        return implode('', array_map($this->format(...), $records));
    }
}
