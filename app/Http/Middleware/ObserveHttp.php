<?php

namespace App\Http\Middleware;

use App\Support\Observability\Correlation;
use App\Support\Observability\EventLog;
use App\Support\Observability\HttpMetrics;
use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use Symfony\Component\HttpFoundation\Response;
use Throwable;

final class ObserveHttp
{
    public function handle(Request $request, Closure $next): Response
    {
        if ($request->is('up', 'ready', 'metrics')) {
            return $next($request);
        }

        $id = Correlation::valid($request->headers->get('X-Correlation-ID')) ?? (string) Str::uuid();
        $request->attributes->set(Correlation::HEADER_ATTRIBUTE, $id);
        $request->attributes->set('observability.started', hrtime(true));
        Correlation::set($id);

        EventLog::write('http.request_received', ['method' => $this->method($request)]);

        $response = $next($request);
        $response->headers->set('X-Correlation-ID', $id);

        return $response;
    }

    public function terminate(Request $request, Response $response): void
    {
        $started = $request->attributes->get('observability.started');
        if (! is_int($started)) {
            return;
        }

        $duration = (hrtime(true) - $started) / 1_000_000_000;
        $route = $request->route()?->uri() ?? 'unmatched';
        $status = $response->getStatusCode();
        $method = $this->method($request);

        try {
            if (config('observability.metrics_enabled')) {
                app(HttpMetrics::class)->record($method, $route, $status, $duration);
            }
        } catch (Throwable $error) {
            EventLog::write('metrics.record_failed', ['exception_type' => $error::class], 'warning');
        } finally {
            EventLog::write('http.request_completed', [
                'method' => $method, 'route' => $route, 'status' => $status,
                'duration_ms' => round($duration * 1000, 3),
            ], $status >= 500 ? 'error' : 'info');
            Correlation::set(null);
        }
    }

    private function method(Request $request): string
    {
        return in_array($request->getMethod(), ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'], true)
            ? $request->getMethod() : 'OTHER';
    }
}
