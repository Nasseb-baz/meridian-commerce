<?php

namespace App\Modules\Admin;

use App\Support\Observability\Correlation;
use Illuminate\Http\Client\Pool;
use Illuminate\Http\Client\Response;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Throwable;

final class MonitoringController
{
    private const QUERIES = [
        'replicas' => 'up{job="laravel"}',
        'requests' => 'sum by (instance) (increase(commerce_http_responses_total{job="laravel"}[15m]))',
        'throughput' => 'commerce:http_requests:rate1m',
        'p95' => 'histogram_quantile(0.95,sum by (le) (rate(commerce_http_request_duration_seconds_bucket{job="laravel"}[1m])))',
        'replica_p95' => 'histogram_quantile(0.95,sum by (instance,le) (rate(commerce_http_request_duration_seconds_bucket{job="laravel"}[1m])))',
        'errors' => 'sum by (instance) (increase(commerce_http_responses_total{job="laravel",status_class="5xx"}[15m]))',
        'error_ratio' => 'commerce:http_5xx:ratio1m',
        'queue_depth' => 'rabbitmq_detailed_queue_messages{job="rabbitmq-queues"}',
        'queue_ready' => 'rabbitmq_detailed_queue_messages_ready{job="rabbitmq-queues"}',
        'queue_unacked' => 'rabbitmq_detailed_queue_messages_unacked{job="rabbitmq-queues"}',
        'queue_consumers' => 'rabbitmq_detailed_queue_consumers{job="rabbitmq-queues"}',
        'polling' => 'sum by (queue) (rate(rabbitmq_detailed_queue_get_empty_total{job="rabbitmq-queues"}[1m]) + rate(rabbitmq_detailed_queue_get_ack_total{job="rabbitmq-queues"}[1m]))',
        'acknowledgements' => 'sum by (queue) (rate(rabbitmq_detailed_queue_messages_acked_total{job="rabbitmq-queues"}[1m]))',
        'broker' => 'up{job="rabbitmq"}',
    ];

    public function summary(): array
    {
        $now = time();
        $prometheus = config('demo.prometheus');
        try {
            $responses = Http::pool(function (Pool $pool) use ($prometheus, $now) {
                foreach (self::QUERIES as $name => $query) {
                    $pool->as($name)->connectTimeout(1)->timeout(3)->get($prometheus.'/api/v1/query', ['query' => $query]);
                }
                $pool->as('rules')->connectTimeout(1)->timeout(3)->get($prometheus.'/api/v1/rules', ['type' => 'alert']);
                $pool->as('transitions')->connectTimeout(1)->timeout(3)->get($prometheus.'/api/v1/query_range', [
                    'query' => 'ALERTS', 'start' => $now - 900, 'end' => $now, 'step' => '5s',
                ]);
                $pool->as('active')->connectTimeout(1)->timeout(3)->get(config('demo.alertmanager').'/api/v2/alerts');

                return $pool->getRequests();
            });
        } catch (Throwable) {
            $responses = [];
        }

        $data = [];
        foreach (self::QUERIES as $name => $_) {
            $body = $this->json($responses[$name] ?? null);
            $data[$name] = $body === null ? null : $this->series($body['data']['result'] ?? []);
        }
        $rules = $this->rules($this->json($responses['rules'] ?? null));
        $history = $this->json($responses['transitions'] ?? null);
        $alertmanager = $this->json($responses['active'] ?? null);

        return [
            'sampled_at' => gmdate(DATE_ATOM, $now),
            'metrics' => $data,
            'rules' => $rules,
            'recent_transitions' => $history === null ? null : $this->transitions($history['data']['result'] ?? [], $rules),
            'active_alerts' => $alertmanager === null ? null : array_map(fn ($alert) => [
                'name' => $alert['labels']['alertname'] ?? '',
                'instance' => $alert['labels']['instance'] ?? $alert['labels']['queue'] ?? null,
                'state' => $alert['status']['state'] ?? null,
                'since' => $alert['startsAt'] ?? null,
            ], $alertmanager),
        ];
    }

    public function logs(Request $request): array
    {
        $id = $request->query('correlation_id');
        abort_if($id !== null && ! Correlation::valid($id), 422, 'Enter a valid Correlation ID.');
        $query = '{environment="local"} | json';
        if ($id !== null) {
            $query .= ' | correlation_id = "'.$id.'"';
        }

        try {
            $response = Http::connectTimeout(1)->timeout(4)->get(config('demo.loki').'/loki/api/v1/query_range', [
                'query' => $query, 'start' => (time() - ($id === null ? 900 : 172800)).'000000000',
                'direction' => $id === null ? 'backward' : 'forward', 'limit' => $id === null ? 18 : 100,
            ]);
        } catch (Throwable) {
            abort(503, 'Loki is unavailable.');
        }
        abort_unless($response->successful(), 503, 'Loki is unavailable.');

        $allowed = array_flip([
            'timestamp', 'level', 'service', 'instance', 'event', 'correlation_id',
            'order_id', 'product_id', 'rpc', 'grpc_code', 'duration_ms', 'queue', 'status',
        ]);
        $records = [];
        foreach ($response->json('data.result', []) as $stream) {
            foreach ($stream['values'] as [$time, $line]) {
                $record = json_decode($line, true);
                if (is_array($record) && isset($record['event'], $record['timestamp'])) {
                    $records[] = array_intersect_key($record, $allowed);
                }
            }
        }
        usort($records, fn ($a, $b) => $id === null
            ? strcmp($b['timestamp'], $a['timestamp']) : strcmp($a['timestamp'], $b['timestamp']));

        return ['records' => $records];
    }

    private function json(mixed $response): ?array
    {
        return $response instanceof Response && $response->successful() ? $response->json() : null;
    }

    private function series(array $results): array
    {
        $samples = [];
        foreach ($results as $sample) {
            $value = $sample['value'][1] ?? null;
            if (is_numeric($value) && is_finite((float) $value)) {
                $samples[] = [
                    'label' => $sample['metric']['queue'] ?? $sample['metric']['instance'] ?? null,
                    'value' => (float) $value,
                ];
            }
        }

        return $samples;
    }

    private function rules(?array $body): ?array
    {
        if ($body === null) {
            return null;
        }
        $result = [];
        foreach ($body['data']['groups'] ?? [] as $group) {
            foreach ($group['rules'] as $rule) {
                $result[] = [
                    'name' => $rule['name'], 'state' => $rule['state'],
                    'summary' => $rule['annotations']['summary'] ?? '',
                ];
            }
        }

        return $result;
    }

    private function transitions(array $series, ?array $rules): array
    {
        $events = [];
        $states = array_column($rules ?? [], 'state', 'name');
        foreach ($series as $stream) {
            $name = $stream['metric']['alertname'];
            $state = $stream['metric']['alertstate'];
            $label = $stream['metric']['instance'] ?? $stream['metric']['queue'] ?? null;
            $last = null;
            foreach ($stream['values'] as [$at, $value]) {
                if ($last === null || $at - $last > 5) {
                    $events[] = ['name' => $name, 'target' => $label, 'state' => $state, 'at' => gmdate(DATE_ATOM, (int) $at)];
                }
                $last = $at;
            }
            if ($last !== null && $state === 'firing' && ($states[$name] ?? null) === 'inactive') {
                $events[] = ['name' => $name, 'target' => $label, 'state' => 'resolved', 'at' => gmdate(DATE_ATOM, (int) $last + 5)];
            }
        }
        usort($events, fn ($a, $b) => strcmp($b['at'], $a['at']));

        return array_slice($events, 0, 12);
    }
}
