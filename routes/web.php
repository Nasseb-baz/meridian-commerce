<?php

use Illuminate\Support\Facades\Route;

Route::view('/', 'dashboard');
Route::view('/dashboard', 'dashboard');

Route::get('/ready', function () {
    try {
        \Illuminate\Support\Facades\DB::selectOne('SELECT 1');
        \Illuminate\Support\Facades\Redis::connection('cache')->ping();
    } catch (\Throwable) {
        return response()->json(['status' => 'unavailable'], 503);
    }

    return response()->json(['status' => 'ready']);
});
