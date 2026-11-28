<?php

namespace App\Support\Observability;

use Illuminate\Contracts\Queue\Job;
use Illuminate\Queue\Events\JobAttempted;
use Illuminate\Queue\Events\JobExceptionOccurred;
use Illuminate\Queue\Events\JobFailed;
use Illuminate\Queue\Events\JobProcessed;
use Illuminate\Queue\Events\JobProcessing;
use Illuminate\Queue\Events\JobReleasedAfterException;
use Illuminate\Queue\Queue;
use Illuminate\Support\Facades\Event;

final class QueueObservation
{
    private ?int $started = null;

    public function register(): void
    {
        // The dedicated fields are stable across the database queue, AMQP and retries.
        Queue::createPayloadUsing(static fn (): array => Correlation::fields());

        Event::listen(JobProcessing::class, function (JobProcessing $event): void {
            if (! $this->supported($event->connectionName)) {
                return;
            }
            $payload = $event->job->payload();
            $id = Correlation::valid($payload['correlation_id'] ?? null);
            $order = $payload['order_id'] ?? null;
            Correlation::set($id, is_int($order) && $order > 0 ? $order : null);
            $this->started = hrtime(true);
            EventLog::write('job.received', $this->fields($event->job, $event->connectionName));
        });

        Event::listen(JobProcessed::class, function (JobProcessed $event): void {
            if ($this->supported($event->connectionName) && ! $event->job->isReleased()) {
                EventLog::write('job.completed', $this->fields($event->job, $event->connectionName));
            }
        });
        Event::listen(JobExceptionOccurred::class, function (JobExceptionOccurred $event): void {
            if ($this->supported($event->connectionName) && ! $event->job->hasFailed()) {
                EventLog::write('job.exception', $this->fields($event->job, $event->connectionName)
                    + ['exception_type' => $event->exception::class], 'warning');
            }
        });
        Event::listen(JobReleasedAfterException::class, function (JobReleasedAfterException $event): void {
            if ($this->supported($event->connectionName)) {
                EventLog::write('job.retry_scheduled', $this->fields($event->job, $event->connectionName), 'warning');
            }
        });
        Event::listen(JobFailed::class, function (JobFailed $event): void {
            if ($this->supported($event->connectionName)) {
                EventLog::write('job.failed', $this->fields($event->job, $event->connectionName)
                    + ['exception_type' => $event->exception::class], 'error');
            }
        });

        // Worker::process fires this in finally, after failure/release events.
        Event::listen(JobAttempted::class, function (JobAttempted $event): void {
            if ($this->supported($event->connectionName)) {
                $this->started = null;
                Correlation::set(null);
            }
        });
    }

    private function supported(string $connection): bool
    {
        return in_array($connection, ['database', 'rabbitmq'], true);
    }

    private function fields(Job $job, string $connection): array
    {
        $payload = $job->payload();

        return [
            'connection' => $connection,
            'queue' => $job->getQueue(),
            'job_id' => $payload['uuid'] ?? null,
            'job' => $payload['displayName'] ?? null,
            'attempt' => $job->attempts(),
            'duration_ms' => $this->started === null ? null : round((hrtime(true) - $this->started) / 1_000_000, 3),
        ];
    }
}
