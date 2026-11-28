<?php

namespace Tests\Feature;

use App\Support\Observability\Correlation;
use App\Support\Observability\SafeJsonFormatter;
use DateTimeImmutable;
use Illuminate\Contracts\Queue\Job;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Queue\Events\JobAttempted;
use Illuminate\Queue\Events\JobExceptionOccurred;
use Illuminate\Queue\Events\JobProcessing;
use Illuminate\Support\Str;
use Mockery;
use Monolog\Level;
use Monolog\LogRecord;
use RuntimeException;
use Tests\TestCase;

class ObservabilityTest extends TestCase
{
    use RefreshDatabase;

    public function test_request_gets_an_id_and_replaces_an_invalid_header(): void
    {
        $invalid = str_repeat('x', 200);
        $first = $this->getJson('/missing')->assertNotFound()->headers->get('X-Correlation-ID');
        $second = $this->getJson('/missing', ['X-Correlation-ID' => $invalid])
            ->assertNotFound()->headers->get('X-Correlation-ID');

        $this->assertSame($first, Correlation::valid($first));
        $this->assertSame($second, Correlation::valid($second));
        $this->assertNotSame($first, $second);
        $this->assertNotSame($invalid, $second);
    }

    public function test_valid_id_is_returned_even_on_an_authentication_exception(): void
    {
        $id = (string) Str::uuid();
        $this->getJson('/api/v1/auth/me', ['X-Correlation-ID' => $id])
            ->assertUnauthorized()->assertHeader('X-Correlation-ID', $id);
        $this->assertNull(Correlation::id());
    }

    public function test_formatter_discards_raw_message_and_nested_secrets(): void
    {
        $id = (string) Str::uuid();
        Correlation::set($id, 7);
        $secret = Str::random(48);
        $record = new LogRecord(new DateTimeImmutable('now'), 'test', Level::Error, $secret, [
            'password' => $secret,
            'nested' => ['Authorization' => 'Bearer '.$secret],
            'exception' => new RuntimeException($secret),
        ]);

        $line = (new SafeJsonFormatter())->format($record);
        $json = json_decode($line, true, flags: JSON_THROW_ON_ERROR);

        $this->assertSame(1, substr_count($line, "\n"));
        $this->assertStringNotContainsString($secret, $line);
        $this->assertSame('framework.event', $json['event']);
        $this->assertSame('error', $json['level']);
        $this->assertStringEndsWith('Z', $json['timestamp']);
        $this->assertSame($id, $json['correlation_id']);
        $this->assertSame(7, $json['order_id']);
    }

    public function test_failed_job_history_keeps_retry_payload_and_discards_sensitive_error_text(): void
    {
        $id = (string) Str::uuid();
        $secret = Str::random(48);
        $payload = json_encode(['uuid' => $id, 'correlation_id' => (string) Str::uuid()], JSON_THROW_ON_ERROR);

        $recorded = app('queue.failer')->log('rabbitmq', 'emails', $payload, new RuntimeException($secret));

        $this->assertSame($id, $recorded);
        $this->assertDatabaseHas('failed_jobs', [
            'uuid' => $id,
            'payload' => $payload,
            'exception' => 'Queue failure: RuntimeException',
        ]);
        $this->assertDatabaseMissing('failed_jobs', ['uuid' => $id, 'exception' => $secret]);
    }

    public function test_each_queue_attempt_restores_and_clears_its_own_context(): void
    {
        foreach ([false, true] as $failed) {
            $id = (string) Str::uuid();
            $job = Mockery::mock(Job::class);
            $job->shouldReceive('payload')->andReturn(['correlation_id' => $id, 'order_id' => 5]);
            $job->shouldReceive('getQueue')->andReturn('emails');
            $job->shouldReceive('attempts')->andReturn(1);
            $job->shouldReceive('hasFailed')->andReturn(false);

            event(new JobProcessing('rabbitmq', $job));
            $this->assertSame($id, Correlation::id());
            $this->assertSame(5, Correlation::fields()['order_id']);

            if ($failed) {
                event(new JobExceptionOccurred('rabbitmq', $job, new RuntimeException('Test failure')));
            }
            event(new JobAttempted('rabbitmq', $job, $failed));
            $this->assertSame([], Correlation::fields());
        }
    }
}
