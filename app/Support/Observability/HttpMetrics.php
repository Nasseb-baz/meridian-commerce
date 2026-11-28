<?php

namespace App\Support\Observability;

use Illuminate\Support\Facades\Redis;

final class HttpMetrics
{
    private const BUCKETS = [
        '0.0025', '0.005', '0.010', '0.015', '0.020', '0.025', '0.030',
        '0.040', '0.050', '0.075', '0.100', '0.250', '0.500', '1', '2', '2.5', '5',
    ];

    private const RECORD = <<<'LUA'
redis.call('HINCRBY', KEYS[1], ARGV[1], 1)
redis.call('HINCRBY', KEYS[1], ARGV[2], 1)
redis.call('HINCRBY', KEYS[1], ARGV[3], 1)
redis.call('HINCRBYFLOAT', KEYS[1], 'duration_sum', ARGV[4])
return 1
LUA;

    public function record(string $method, string $route, int $status, float $seconds): void
    {
        $bucket = '+Inf';
        foreach (self::BUCKETS as $bound) {
            if ($seconds <= (float) $bound) {
                $bucket = $bound;
                break;
            }
        }

        Redis::connection('metrics')->eval(
            self::RECORD, 1, $this->key(), "status:".intdiv($status, 100),
            'request:'.json_encode([$method, $route, $status], JSON_THROW_ON_ERROR),
            "bucket:{$bucket}", (string) $seconds,
        );
    }

    public function exposition(): string
    {
        $values = Redis::connection('metrics')->hgetall($this->key());
        $instance = self::escape(config('app.instance'));
        $lines = [
            '# HELP commerce_app_info Application identity.',
            '# TYPE commerce_app_info gauge',
            "commerce_app_info{app_instance=\"{$instance}\"} 1",
            '# HELP commerce_http_responses_total Completed application requests by status class.',
            '# TYPE commerce_http_responses_total counter',
        ];

        $total = 0;
        foreach (range(1, 5) as $class) {
            $count = (int) ($values["status:{$class}"] ?? 0);
            $lines[] = "commerce_http_responses_total{status_class=\"{$class}xx\"} {$count}";
            $total += $count;
        }

        $lines[] = '# HELP commerce_http_requests_total Completed application requests by route, method and status.';
        $lines[] = '# TYPE commerce_http_requests_total counter';
        foreach ($values as $field => $count) {
            if (! str_starts_with($field, 'request:')) {
                continue;
            }
            [$method, $route, $status] = json_decode(substr($field, 8), true, flags: JSON_THROW_ON_ERROR);
            $route = self::escape($route);
            $lines[] = "commerce_http_requests_total{method=\"{$method}\",route=\"{$route}\",status=\"{$status}\"} {$count}";
        }

        $lines[] = '# HELP commerce_http_request_duration_seconds Application request handling duration in seconds.';
        $lines[] = '# TYPE commerce_http_request_duration_seconds histogram';
        $cumulative = 0;
        foreach (self::BUCKETS as $bound) {
            $cumulative += (int) ($values["bucket:{$bound}"] ?? 0);
            $lines[] = "commerce_http_request_duration_seconds_bucket{le=\"{$bound}\"} {$cumulative}";
        }
        $lines[] = "commerce_http_request_duration_seconds_bucket{le=\"+Inf\"} {$total}";
        $lines[] = 'commerce_http_request_duration_seconds_sum '.($values['duration_sum'] ?? '0');
        $lines[] = "commerce_http_request_duration_seconds_count {$total}";

        return implode("\n", $lines)."\n";
    }

    private function key(): string
    {
        return 'observability:http:'.config('app.instance');
    }

    private static function escape(string $value): string
    {
        return strtr($value, ['\\' => '\\\\', '"' => '\\"', "\n" => '\n']);
    }
}
