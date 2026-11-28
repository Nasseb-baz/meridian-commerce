<?php

namespace App\Support\Queue;

use Illuminate\Queue\Failed\DatabaseUuidFailedJobProvider;

final class SafeFailedJobs extends DatabaseUuidFailedJobProvider
{
    public function log($connection, $queue, $payload, $exception)
    {
        // Keep retryable job data. Store only the exception class, never exception text/arguments.
        return parent::log($connection, $queue, $payload, 'Queue failure: '.get_debug_type($exception));
    }
}
