<?php

namespace App\Http\Controllers;

use App\Support\Observability\EventLog;
use App\Support\Observability\HttpMetrics;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;
use Throwable;

final class MetricsController
{
    public function __invoke(Request $request, HttpMetrics $metrics): Response
    {
        abort_if($request->headers->has("X-Commerce-Via-Proxy"), 404);

        try {
            return response($metrics->exposition(), 200, [
                'Content-Type' => 'text/plain; version=0.0.4; charset=utf-8',
                'Cache-Control' => 'no-store',
            ]);
        } catch (Throwable $error) {
            EventLog::write('metrics.scrape_failed', ['exception_type' => $error::class], 'warning');

            return response("Metrics unavailable\n", 503, ['Content-Type' => 'text/plain']);
        }
    }
}
