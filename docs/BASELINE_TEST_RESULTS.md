# Baseline test results

Measured locally on 27 November 2026 on Apple Silicon. Evidence from the commands is in the ignored .phase1-evidence directory. The results below use real Docker services and REST traffic. The separate PHPUnit suite uses in-memory SQLite with a real gRPC sidecar.

## Functional and integration results

| Command | Outcome and evidence |
| --- | --- |
| docker compose build app inventory | Passed. The application and inventory images and all downloaded runtime images inspected as linux/arm64. |
| docker compose up --no-build -d --wait --wait-timeout 150 | Passed. All 15 runtime services ran. The app, HAProxy, database, Redis, inventory, RabbitMQ, Reverb and Mailpit readiness checks passed. app-migrate and replica-setup exited 0. |
| Fresh Compose bootstrap on a temporary project using tmpfs databases | Passed. Primary migrations completed and the fresh replica contained 10 migration records with super_read_only=1. The temporary test removed its own containers and network. |
| make seed | Passed. A repeat run left two demo accounts, ten demo products and two demo customer orders. Demo orders used the normal order service and created captured mail. |
| make test | Passed. PHPUnit 10.5.45 reported 47 tests and 147 assertions. Includes JWT, roles, cache/ETag, SQL query counts, GTID routing choices and order/notification ownership. |
| make verify | Passed. Customer registration, valid and invalid login, JWT on app1/app2/app3, 401 and 403, product list/details, protected product creation, product update and real gRPC synchronization. It also checked Redis cache hits and 304, ETag invalidation, multi-line reservation compensation, one winner for one remaining unit, an order's persisted items and stock 10 → 8 → 10, and idempotent cancellation. |
| docker compose exec -T app php grpc-smoke-test.php | Passed. Actual SetStock and GetStock returned status 0 and confirmed quantity 37 for the smoke-test ID. |
| docker compose exec -T -e TEST_API_BASE=http://haproxy app php inventory-e2e-test.php | Passed. REST through HAProxy, gRPC reserve/release, HTTP 422 for shortage, no MySQL order items on rejected purchase, and exactly one purchase of the final unit. Test product 35 and cancelled order 16. |
| make realtime | Passed all five checks. A customer could authorize their own channel but got 403 for the admin channel. HAProxy returned WebSocket 101, a real order returned 201 and the worker notification arrived on the socket. |
| make backlog | Passed. Three real orders produced 3 Ready messages in emails and 6 in orders while workers were stopped. Both queues drained after restart. The broker's cumulative email acknowledgement count advanced by 4 across the observation window. Replaying publication for order 24 was acknowledged and left one email and one customer notification. |
| make queue-retry | Passed. With Mailpit stopped, the confirmation for order 27 entered emails.delay.10000. One email arrived after restoring SMTP. |
| python3 scripts/phase1.py retry-exhausted | Passed. A real confirmation for order 29 exhausted its retries and recorded UUID 46d956a1-cdea-4cf8-81a9-13ced5994dc2 in failed_jobs. The scenario restored Mailpit, ran queue:retry for that UUID and verified one message arrived. queue:failed was empty after recovery. |
| make inventory-outage | Passed. The catalog stayed available while inventory was stopped. A genuine order attempt got HTTP 503. After restoring inventory, order 28 returned HTTP 201 and reduced real stock. |
| MySQL status and routing checks | Passed. SHOW REPLICA STATUS recorded Replica_IO_Running=Yes, Replica_SQL_Running=Yes and Seconds_Behind_Source=0 with no I/O/SQL errno. ReadRouter returned mysql_replica. The local optional Requirement 3 indexes migrated successfully. |
| Redis and RabbitMQ endpoint checks | Passed. Redis PING returned PONG and AOF reported enabled and last write OK. RabbitMQ management and Prometheus plugins were enabled. A direct app-network scrape returned broker identity metrics on rabbitmq:15692/metrics. |
| Secret-log check in make verify | Passed for the tested requests. The generated password and JWT were absent from the inspected application, proxy, inventory, publisher, worker and Reverb logs. The exact current secret values were also absent from the saved evidence files checked. |

## k6 and controlled HAProxy failover

| Scenario | Total | Successful | Failed | Error rate | p95 | app1 | app2 | app3 | No app header |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| make load | 500 | 500 | 0 | 0% | 22.67 ms | 164 | 168 | 168 | 0 |
| make failover | 500 | 494 | 6 | 1.20% | 22.38 ms | 228 | 38 | 228 | 6 |

Each scenario used the existing 500 shared iterations, 10 VUs and a 0.5-second pause per iteration. The failover command stopped app2 while k6 was generating traffic. After the health check window its direct probe saw app1 and app3 exclusively, and a later probe saw all three again after restart. The six failures occurred without an application header. HAProxy has zero proxy retries, so a POST order is never replayed automatically by the load balancer.

A Docker stats snapshot measured 1663.1 MiB across the 15 runtime containers, against a Docker VM limit of 7.748 GiB. Both MySQL services were the largest processes, at roughly 504 and 522 MiB in that sample.

## Failed and pending checks

- The early container builds encountered GitHub archive download timeouts. A subsequent build installed the locked dependencies successfully.
- An early PHPUnit invocation inherited the newly created development MySQL connection. It reset demo data created during this session. No project data existed beforehand. Re-seeding restored the demo, and the passing rerun used a separate Docker network, in-memory SQLite and a test application guard.
- Composer audit reported dependency advisories in the inherited dependency set. A resolution attempt with the existing Laravel 11 constraint and Composer's advisory blocking enabled could not produce a supported update. Review this separately before opening the system to external traffic. The baseline is bound to localhost for the university walkthrough. [Laravel support policy](https://laravel.com/docs/11.x/releases#support-policy)
- App metrics, alert delivery, JSON log ingestion and full correlation tracing are Phase 2 acceptance tests. See [the handoff](REQUIREMENT_6_HANDOFF.md).

## Final readiness verification

On 27 November 2026, GitHub CLI authenticated as Nasseb-baz over HTTPS and reported push permission on the fork. Git's existing credential configuration passed a noninteractive push dry run to origin. The active branch contained fa850c0 and 9678bfd and the working tree was clean before the verification notes.

- All 15 runtime services were running. GET /ready passed through HAProxy and on app, app2 and app3 individually. Redis returned PONG, RabbitMQ exported its identity metric, Reverb passed /up, and the inventory gRPC health call succeeded. Process inspection showed all three RabbitMQ queue workers and the database outbox publisher. Both initializer services previously exited 0.
- make order placed order 30, checked its persisted lines, observed one captured email and one notification, and cancelled it. REST and gRPC showed stock 10 → 8 → 10. The failed-job list was empty afterwards.
- The negative test ran the real OrderSecurityTest with DB_CONNECTION=mysql on the internal test network and PHPUnit configuration loading disabled. It stopped at the test guard before RefreshDatabase. make test then passed 47 tests and 147 assertions on in-memory SQLite and the gRPC test sidecar.
- Development row counts and ID sums for users, products, orders, items, notifications and migrations matched before and after the test suite. The primary generated 38 GTIDs during the check. Binary-log metadata attributed all 38 to the sessions table, with zero schema changes. Laravel serves /ready through web middleware with database sessions.
- Gitleaks 8.30.1 found zero matches in the tracked snapshot and fetched history using built-in rules with redaction. Exact matching of the current local secret values against tracked historical blobs also found zero matches. The local environment and evidence directory are ignored by Git.
- A fresh Composer audit reported 59 advisories in the inherited lockfile. See [the security review](BASELINE_SECURITY_REVIEW.md) for severity, reachability and deployment impact.

### Cause of the six recorded failover failures

The original k6 run recorded six failed requests out of 500. HAProxy's retained log shows that app2 still received traffic for a short period after its backend became unreachable. At 21:58:11.430–21:58:11.943 local time it logged six HTTP 503 records for app2 with SC--, the server-side connection-failure flag. At 21:58:13.241 it marked app2 DOWN after the layer 4 check timed out, leaving two active servers. It also logged six app2 connection-timeout entries with sC-- and zero response bytes, consistent with connections already in flight as the health state changed. The original run has no request-level link between the k6 and proxy logs, so the 12 proxy entries are not counted as 12 distinct failed k6 requests.

HAProxy recorded app2 UP at 21:58:37.450 after its HTTP readiness check returned 200. The configured one-second check interval, two consecutive failures to mark DOWN and zero retries explain the transient failure window. The proxy configuration was kept for this checkpoint. It avoids automatic replay of order POSTs. [HAProxy termination flags and checks](https://docs.haproxy.org/3.2/configuration.html)
