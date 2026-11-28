# Requirement 6 checklist

Evidence is from the localhost stack on 27 November 2026. The numbered rows follow the university requirements in order.

On 28 November 2026, the browser ran the complete eight-step verification and captured the live results. [Browser measurements and evidence](../web-demo/RESULTS_AR.md)

| # | Acceptance criterion | Implementation | Executed verification and evidence | Result |
| ---: | --- | --- | --- | --- |
| 1 | Prometheus collects application and RabbitMQ metrics | ObserveHttp, HttpMetrics, MetricsController, monitoring/prometheus/prometheus.yml | make test-req6 verified all six targets including three direct Laravel targets and two broker jobs. [Targets](evidence/integration.json) · [Laravel sample](evidence/app-metrics.prom) · [RabbitMQ sample](evidence/rabbitmq-metrics.prom) | PASS |
| 2 | One unified Grafana dashboard | commerce-req6.json and both Grafana provisioning directories | make test-req6 queried the API and verified the provisioned UID, two sources and 27 panels. [Provisioning](evidence/integration.json) · [Dashboard](evidence/grafana-dashboard.png) | PASS |
| 3 | HTTP counts by replica | HttpMetrics instance keys, Prometheus target labels, Grafana replica section | make demo-load recorded 166, 167 and 167 deltas in Prometheus. make test-req6 changed only app1 after 15 direct requests, including 12 concurrent requests. [k6 and Prometheus](evidence/k6-normal.json) · [Isolation](evidence/integration.json) | PASS |
| 4 | p95 response latency | Cumulative duration histogram and histogram_quantile panels | make demo-load read fleet p95 of 10.58 ms from Prometheus's buckets. [Measured PromQL](evidence/k6-normal.json) · [Dashboard](evidence/grafana-dashboard.png) | PASS |
| 5 | Server errors | Terminating middleware, status-class counter, Grafana errors and 5xx ratio | make demo-error-alert recorded 74 HTTP 503 responses, a 100% measured 5xx ratio at firing, and recovery. [5xx evidence](evidence/alert-errors.json) | PASS |
| 6 | RabbitMQ queue depth | Dedicated detailed scrape and RabbitMQ panels | make demo-queue-alert saw ready depth 0 → 3 → 0 for emails, with six additional ready jobs in orders. [Alert and polling](evidence/alert-queue.json) · [Broker output](evidence/demo-queue-alert.txt) | PASS |
| 7 | Two real alerts for backlog and failed HTTP percentage | CommerceQueueBacklog and CommerceHighHttp5xxRate in rules.yml, Alertmanager SMTP | Both transitioned inactive → pending → firing → inactive and sent FIRING and RESOLVED mail. [Backlog](evidence/alert-queue.json) · [5xx](evidence/alert-errors.json) | PASS |
| 8 | Justified thresholds | rules.yml thresholds and annotations, ARCHITECTURE.md | Observed idle queue depth 0 and worker poll rate 6/s. Rule tests cover low traffic, high ratio, normal traffic and recovery. [Queue facts](evidence/alert-queue.json) · [Rule tests](evidence/automated-tests.txt) | PASS |
| 9 | Searchable structured JSON logs | SafeJsonFormatter, inventory interceptor, Alloy and Loki | Live Loki query_range validated JSON and returned matches for seven tested searches. [LogQL](evidence/log-query-results.json) | PASS |
| 10 | Consistent fields across services | PHP and Python UTC schema with timestamp, level, service, instance, event, message and correlation_id | make demo-trace checked common fields in Laravel, Python, publisher and queue worker records. [Order trace](evidence/order-trace.json) | PASS |
| 11 | One ID created at the beginning of a request | Correlation, ObserveHttp::handle, exception response hook | PHPUnit covered UUID generation, invalid replacement and valid header propagation. make demo-trace used a generated ID for one order and preserved a supplied ID for another. [Tests](evidence/automated-tests.txt) · [Trace](evidence/order-trace.json) | PASS |
| 12 | The same ID reaches Laravel, gRPC, RabbitMQ and workers | InventoryGrpc::quantity, InventoryObservation, QueueObservation, database outbox, RabbitMQ confirms | With publisher stopped, both actual MySQL payloads retained their IDs. Worker jobs restored both after restart. SMTP retry kept its original ID on attempts 1 and 2. [Order trace](evidence/order-trace.json) · [Retry trace](evidence/retry-trace.json) | PASS |
| 13 | Credentials excluded from logs | Strict formatter, safe failed-job exception, bounded gRPC metadata logging, proxy access format | make demo-security observed real auth and RPC events plus nested synthetic data. Ten tested values produced zero matches in each of Docker and Loki. PHPUnit verifies failed-job storage separately. [Security](evidence/security.json) · [Tests](evidence/automated-tests.txt) | PASS |
| 14 | Live load while the dashboard is open | Grafana with 5s refresh and existing 500-iteration k6 workload | Chrome opened the dashboard before make demo-load. Live throughput, replica counts and p95 were measured and captured. [k6](evidence/k6-normal.json) · [Screenshot](evidence/grafana-dashboard.png) | PASS |
| 15 | Stopping a service triggers a genuine alert | Replica availability, backlog and high-error rules | make demo-replica-failure recorded app2 down and 494/500 successful requests, then restored all replicas and delivered a resolution. The other two alert tests also stopped real dependencies. [Replica failure](evidence/alert-replica.json) | PASS |
| 16 | Trace a real order by one ID across services | Grafana Order logs panel, Loki JSON query and worker event hooks | make demo-trace found 22 matching records for each of two real orders across four services. The Grafana panel displayed the selected trace. [Trace records](evidence/order-trace.json) · [Grafana trace](evidence/grafana-trace.png) | PASS |

## Supporting gates

| Gate | Evidence | Result |
| --- | --- | --- |
| Destructive tests blocked from development MySQL | MySQL configuration rejected before RefreshDatabase. In-memory SQLite suite ran after the guard. [Automated tests](evidence/automated-tests.txt) | PASS |
| Cache separation and internal metric exposure | Catalog invalidation left metrics intact. Both /metrics and its encoded alias were blocked through HAProxy. [Integration](evidence/integration.json) | PASS |
| Requirements 1–5 remain functional | [REST, roles, cache, gRPC and order lifecycle](evidence/regression-functional.txt) · [Private WebSocket and delivery](evidence/regression-realtime.txt) | PASS |
| Local recovery with all services restored | [Recovery output](evidence/recovery-health.txt) · [Endpoint verification](evidence/final-health.json) | PASS |
