# Requirement 6 test results

Local Apple Silicon execution on 27 November 2026. JSON evidence timestamps are UTC and the dashboard screenshots use the workstation timezone. The [acceptance checklist](REQUIREMENTS_CHECKLIST.md) links each required behavior to its implementation and executed evidence.

## Automated and regression checks

| Command | Actual result |
| --- | --- |
| make test-req6 | PASS. An explicit MySQL configuration failed at the isolation guard before RefreshDatabase. The isolated suite ran 52 tests and 173 assertions. |
| promtool check config and promtool test rules | PASS. The configuration and five rules validated. Rule tests verified normal and low traffic, sustained 5xx, queue backlog, replica availability and recovery. |
| amtool check-config | PASS. The single Mailpit receiver and notification route validated. |
| Prometheus and Grafana API verification | PASS. Six healthy targets, two provisioned data sources and 27 dashboard panels. Three sequential plus twelve concurrent direct requests increased app1's counter and histogram by 15 each. App2 and app3 stayed unchanged. Catalog invalidation left metric values intact. HAProxy returned 404 for /metrics and /%6detrics. |
| make verify | PASS. JWT across all replicas, product authorization, real gRPC stock, Redis/ETag, insufficient stock, compensation, concurrent purchase, ownership, order confirmation, notification and cancellation. |
| make realtime | PASS. Five of five WebSocket checks passed, including the JWT-protected subscription and a real notification. |

[Automated test output](evidence/automated-tests.txt) · [Integration measurements](evidence/integration.json) · [REST regressions](evidence/regression-functional.txt) · [WebSocket regressions](evidence/regression-realtime.txt)

## Comparable client load and server histogram

| Run | Successful | Failed | k6 p95 | app1 / app2 / app3 |
| --- | ---: | ---: | ---: | --- |
| Historical Phase 1 normal | 500/500 | 0 | 22.67 ms | 164 / 168 / 168 |
| Fresh Phase 1 baseline at start of this phase | 500/500 | 0 | 25.17 ms | 166 / 166 / 168 |
| Phase 2 with dashboard open | 500/500 | 0 | 29.94 ms | 166 / 167 / 167 |
| Historical Phase 1 app2 outage | 494/500 | 6 | 22.38 ms | 228 / 38 / 228 |
| Phase 2 app2 outage | 494/500 | 6 | 32.39 ms | 228 / 38 / 228 |

The fresh and monitored normal runs both sent the existing 500 catalog requests through HAProxy with 10 virtual users and a 0.5-second pause per iteration. The observed client p95 increased by 4.77 ms, about 19% over the fresh baseline. Two single runs show observed overhead including browser, container and host scheduling variation. They do not isolate the cost of each collector or show that all 4.77 ms came from instrumentation.

During the Phase 2 normal run Prometheus measured an exact 500 response-counter increase across the three replicas, fleet p95 10.58 ms from histogram buckets and 8.74 requests/s over its one-minute rate window. The k6 and histogram values have different measurement boundaries and sampling methods. k6 makes the full HTTP round trip through HAProxy, while Laravel measures request handling. Six client requests during failover did not include a Laravel instance header.

[Fresh baseline](evidence/baseline-current-k6.txt) · [Phase 2 load and PromQL samples](evidence/k6-normal.json) · [Live dashboard](evidence/grafana-dashboard.png)

## Alert lifecycles and delivery

| Demo | Real trigger | Evidence while firing | Recovery |
| --- | --- | --- | --- |
| make demo-queue-alert | Stop three worker services and place three real orders | Emails ready 0 → 3 and six order jobs. The empty-poll rate dropped from 6/s to 0/s. Mailpit received FIRING. | Started workers, three email ACKs observed, ready returned to 0 and polling recovered to 5.73/s. Mailpit received RESOLVED. |
| make demo-error-alert | Stop inventory and attempt authenticated checkout | 74 HTTP 503 responses. The firing sample was 100% app 5xx and 56.73 estimated responses in the previous minute. Mailpit received FIRING. | Inventory returned, order 39 returned HTTP 201, and cancellation returned stock to 10. Failed attempts created no orders. Mailpit received RESOLVED. |
| make demo-replica-failure | Stop app2 during the 500-request run | Prometheus showed app2 at 0 with two healthy replicas. HAProxy served 494 requests. Mailpit received FIRING. | App2 returned to 1, HAProxy served all replicas again, and Mailpit received RESOLVED. |

All three rules followed inactive → pending → firing → inactive. The resolved emails are positive delivery evidence. The queue demo initially checked Prometheus sooner than its next scrape after workers drained it. The script now waits for the sampled zero. The first long inventory outage exposed a stale persistent PHP gRPC channel after the inventory readiness check recovered. The client now creates a fresh native channel and local subchannel pool per Laravel request, while reusing the stub within that request. The rerun verified checkout and alert recovery without replaying order POSTs. [gRPC native channel behavior](https://raw.githubusercontent.com/grpc/grpc/v1.76.0/src/php/ext/grpc/channel.c)

[Backlog lifecycle](evidence/alert-queue.json) · [5xx lifecycle](evidence/alert-errors.json) · [Replica lifecycle](evidence/alert-replica.json)

## Correlation, retry and safe logs

The first live trace used order 31 and UUID dda35ff2-f91f-4e95-96b3-e2d1b29b5639. Order 32 used fdd385f8-8c3e-4979-bd3b-74dddb244678. Loki returned 22 structured records for each. Both IDs were observed inside the committed database outbox while the publisher was stopped, then in the publisher, broker confirmation, worker and real mail/notification records after restart. The two IDs remained isolated. An independent SMTP retry test preserved one ID through attempts 1 and 2 for order 40 and captured exactly one email.

The security test generated disposable credentials and a real JWT. It checked that successful login, rejected login, rejected inventory request and nested formatter-test events reached Loki. It searched Docker and Loki for ten exact values, including the real disposable credentials, JWTs and selected local configuration keys. Both match counts were zero. PHPUnit checked that arbitrary messages and nested context are excluded and that terminal failed-job storage keeps retry payloads with safe exception summaries. These tests cover the exercised paths.

All seven LogQL queries returned records during a measured 30-minute window. The returned sample contained 3,000 JSON records and 798,291 uncompressed bytes. This is the query cap and not a total retained log volume. Use the following queries in Explore and set an appropriate time range.

~~~logql
{environment="local"} | json | level = "error"
{environment="local", service="inventory"}
{environment="local", service="laravel", instance="app2"}
{environment="local"} | json | order_id = "31"
{environment="local"} | json | correlation_id = "dda35ff2-f91f-4e95-96b3-e2d1b29b5639"
{environment="local"} | json | event = "inventory.rpc_failed"
{environment="local"} | json | event =~ "job[.](retry_scheduled|failed|exception)"
~~~

[Order traces](evidence/order-trace.json) · [Retry trace](evidence/retry-trace.json) · [Security sample](evidence/security.json) · [Query results](evidence/log-query-results.json) · [Grafana trace](evidence/grafana-trace.png)

## Remaining deployment limits

This is an ARM64 localhost stack. Loki and Prometheus have bounded retention, and Prometheus does not capture HAProxy-generated errors as application responses. Backlog uses actual ready depth and polling activity because the workers use basic.get. Monitoring sink failures may cause telemetry gaps and do not roll back a completed order. The inherited dependency advisory review and cross-database compensation limitations remain in the [Phase 1 security review](../BASELINE_SECURITY_REVIEW.md) and [audit](../BASELINE_AUDIT.md).

## Resources and final recovery

| Docker snapshot | Running services | Memory used | Sum of container CPU samples |
| --- | ---: | ---: | ---: |
| Immediate baseline | 15 | 1,851.53 MiB | 11.26% |
| After Phase 2 recovery | 20 | 2,387.84 MiB | 22.83% |

The observed total memory increased by 536.31 MiB. The five monitoring containers used 636.28 MiB together in the last snapshot. Variation in the existing containers explains why that sum differs from the before/after delta. The VM still had a 7.748 GiB memory budget. CPU percentages are point-in-time Docker samples, not sustained utilization or a load profile.

The monitoring data volumes totalled about 250.7 MB. Grafana accounted for 245.6 MB. Prometheus used 3.787 MB, Loki 1.237 MB, Alloy 82.04 kB and Alertmanager 370 bytes. Image/build-cache totals are recorded separately because they include build and runtime layers beyond monitoring data. The five pinned monitoring images were inspected on Linux ARM64.

make demo-reset restored all 20 runtime services. The final validation checked all six Prometheus targets, three healthy Laravel replicas, empty business queues, no failed jobs and all three rules inactive. An older order trace was still queryable in Loki after recovery.

[Baseline resources](evidence/baseline-resources.txt) · [Final resources](evidence/phase2-resources.txt) · [Monitoring storage](evidence/monitoring-disk.txt) · [Pinned images](evidence/monitoring-images.txt) · [Final endpoint checks](evidence/final-health.json)
