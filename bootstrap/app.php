<?php

use App\Http\Controllers\MetricsController;
use App\Http\Middleware\EnsureRole;
use App\Http\Middleware\ObserveHttp;
use App\Support\Observability\Correlation;
use App\Http\Middleware\IdentifyInstance;
use App\Modules\Orders\Services\InventoryException;
use Illuminate\Database\QueryException;
use App\Http\Middleware\SecurityHeaders;
use Illuminate\Auth\AuthenticationException;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;
use Symfony\Component\HttpFoundation\Response;
use PHPOpenSourceSaver\JWTAuth\Exceptions\JWTException;

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        web: __DIR__.'/../routes/web.php',
        api: __DIR__.'/../routes/api.php',   // all API routes get the /api prefix
        commands: __DIR__.'/../routes/console.php',
        health: '/up',
        then: function (): void {
            Route::get('/metrics', MetricsController::class);
        },
    )
    ->withBroadcasting(
        __DIR__.'/../routes/channels.php',
        ['prefix' => 'api', 'middleware' => ['api', 'auth:api']],
    )
    ->withCommands()
    ->withMiddleware(function (Middleware $middleware): void {
        $middleware->prepend(ObserveHttp::class);
        $middleware->append(IdentifyInstance::class);

        // Security headers on every API response.
        $middleware->api(prepend: [
            SecurityHeaders::class,
        ]);

        $middleware->alias([
            'role' => EnsureRole::class,
        ]);
    })
    ->withExceptions(function (Exceptions $exceptions): void {
        // The API always answers with JSON, never with an HTML page or a redirect.
        $exceptions->shouldRenderJsonWhen(fn (Request $request) => $request->is('api/*'));

        $exceptions->render(function (AuthenticationException $e, Request $request): ?JsonResponse {
            return $request->is('api/*')
                ? response()->json(['message' => 'Unauthenticated.'], 401)
                : null;
        });

        $exceptions->report(function (QueryException $exception): void {
            \App\Support\Observability\EventLog::write('database.error', ['sqlstate' => $exception->errorInfo[0] ?? null], 'error');
        })->stop();

        $exceptions->render(function (InventoryException $e, Request $request): ?JsonResponse {
            return $request->is('api/*')
                ? response()->json(['message' => 'Inventory is temporarily unavailable.'], 503)
                : null;
        });

        $exceptions->respond(function (Response $response): Response {
            $id = request()->attributes->get(Correlation::HEADER_ATTRIBUTE);
            if (Correlation::valid($id)) {
                $response->headers->set('X-Correlation-ID', $id);
            }

            return $response;
        });

        // Bad, expired or missing-signature JWTs become a clean 401.
        $exceptions->render(function (JWTException $e, Request $request): ?JsonResponse {
            return $request->is('api/*')
                ? response()->json(['message' => 'Invalid or expired token.'], 401)
                : null;
        });
    })->create();
