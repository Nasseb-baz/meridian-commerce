<?php

namespace App\Modules\Admin;

use Illuminate\Http\Client\Response;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Validation\Rule;
use Throwable;

final class DemoController
{
    public function index(): JsonResponse
    {
        $tests = $this->manifest();
        try {
            $response = $this->runner('GET', '/runs');
        } catch (Throwable) {
            return response()->json(['runner_available' => false, 'tests' => $tests, 'runs' => []]);
        }

        return response()->json([
            'runner_available' => $response->successful(),
            'tests' => $tests,
            'runs' => $response->successful() ? $response->json('runs', []) : [],
        ]);
    }

    public function archive(): array
    {
        $baseline = file(base_path('docs/BASELINE_TEST_RESULTS.md'), FILE_IGNORE_NEW_LINES);
        $checklist = file(base_path('docs/requirement-6/REQUIREMENTS_CHECKLIST.md'), FILE_IGNORE_NEW_LINES);
        $parse = fn (string $line) => array_map('trim', explode('|', trim($line, '|')));
        $rows = array_values(array_map($parse, array_filter($baseline, fn ($line) => preg_match('/^\| make (load|failover) \|/', $line))));
        $criteria = array_values(array_map($parse, array_filter($checklist, fn ($line) => preg_match('/^\| \d+ \|/', $line))));

        return [
            'phase_1_load' => $rows,
            'phase_1_source' => 'docs/BASELINE_TEST_RESULTS.md',
            'phase_2_criteria' => $criteria,
            'phase_2_source' => 'docs/requirement-6/REQUIREMENTS_CHECKLIST.md',
        ];
    }

    public function start(Request $request): JsonResponse
    {
        abort_unless(app()->isLocal(), 404);
        abort_if(array_diff(array_keys($request->all()), ['test', 'confirmed']), 422, 'Only a test ID and confirmation are accepted.');
        $known = array_column($this->manifest(), null, 'id');
        $data = $request->validate([
            'test' => ['required', 'string', Rule::in(array_keys($known))],
            'confirmed' => ['sometimes', 'boolean'],
        ]);
        abort_if($known[$data['test']]['disruptive'] && ($data['confirmed'] ?? false) !== true,
            422, 'Confirm this controlled service interruption.');

        return $this->dispatch('POST', '/runs', ['test' => $data['test'], 'confirmed' => $data['confirmed'] ?? false]);
    }

    public function show(string $run): JsonResponse
    {
        return $this->dispatch('GET', '/runs/'.$run);
    }

    public function cancel(string $run): JsonResponse
    {
        return $this->dispatch('POST', '/runs/'.$run.'/cancel');
    }

    private function dispatch(string $method, string $path, array $body = []): JsonResponse
    {
        abort_unless(app()->isLocal(), 404);
        try {
            $result = $this->runner($method, $path, $body);
        } catch (Throwable) {
            return response()->json(['message' => 'The local runner is unavailable. Run make web-demo-start or use the terminal command.'], 503);
        }

        return response()->json($result->json(), $result->status());
    }

    private function runner(string $method, string $path, array $body = []): Response
    {
        abort_unless(app()->isLocal(), 404);
        $credential = hash_hmac('sha256', 'commerce-web-runner/v1', config('app.key'));

        return Http::withToken($credential)->acceptJson()->connectTimeout(1)->timeout(3)
            ->withoutRedirecting()->send($method, config('demo.runner').$path, $method === 'POST' ? ['json' => $body] : []);
    }

    private function manifest(): array
    {
        return json_decode(file_get_contents(resource_path('demo-tests.json')), true, flags: JSON_THROW_ON_ERROR);
    }
}
