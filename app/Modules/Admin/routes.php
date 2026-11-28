<?php

use App\Modules\Admin\CommerceOverview;
use App\Modules\Admin\DemoController;
use App\Modules\Admin\MonitoringController;
use Illuminate\Support\Facades\Route;

Route::prefix('admin')->middleware(['auth:api', 'role:admin'])->group(function () {
    Route::get('overview', [CommerceOverview::class, 'overview']);
    Route::get('users', [CommerceOverview::class, 'users']);
    Route::get('monitoring', [MonitoringController::class, 'summary']);
    Route::get('monitoring/logs', [MonitoringController::class, 'logs']);
    Route::get('demo', [DemoController::class, 'index']);
    Route::get('demo/archive', [DemoController::class, 'archive']);
    Route::post('demo/runs', [DemoController::class, 'start']);
    Route::get('demo/runs/{run}', [DemoController::class, 'show'])->whereUuid('run');
    Route::post('demo/runs/{run}/cancel', [DemoController::class, 'cancel'])->whereUuid('run');
});
