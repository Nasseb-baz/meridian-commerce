# Requirement 6 handoff

## University acceptance criteria

1. Prometheus scrapes application and RabbitMQ metrics. Grafana shows one dashboard with HTTP request counts by Laravel replica, p95 HTTP duration, server-side request errors and RabbitMQ queue depth.
2. Implement at least two alerts with justified thresholds. One fires on queue backlog and one on a sustained percentage of failed requests.
3. Laravel, inventory and worker logs emit valid structured JSON with consistent searchable fields.
4. Use one correlation ID across a real order from Laravel through inventory gRPC metadata, RabbitMQ and the worker.
5. Logs exclude passwords, JWTs, credential-bearing Authorization headers, login credentials, API keys and service secrets.
6. The live demonstration runs a load test with Grafana open, stops a local service to trigger a real alert, finds an order's application, inventory and worker logs using one correlation ID, and shows that credentials are absent.

Prometheus and Grafana are required. Alertmanager is an option for routing alerts. Loki and Grafana Alloy are optional choices for centralized JSON log collection and search. The existing k6 runner can generate demonstration traffic. Phase 1 enables the RabbitMQ metrics endpoint and leaves the monitoring services, rules and correlation propagation for Phase 2.

## Runtime map

| Compose service | Internal endpoint | Local access and purpose |
| --- | --- | --- |
| haproxy | haproxy:80 | 127.0.0.1:8000 for HTTP and WebSocket upgrade requests |
| app, app2, app3 | app:80, app2:80, app3:80 | Stable APP_INSTANCE values app1, app2, app3. Direct scrape targets. |
| db, db-replica | db:3306, db-replica:3306 | MySQL primary and GTID read replica. Both private. |
| redis | redis:6379 | Shared cache, JWT blacklist and dedicated cache database. AOF persists. |
| inventory | inventory:50051 | Native gRPC service with SQLite on the inventory volume |
| rabbitmq | rabbitmq:5672, :15672, :15692 | AMQP, management HTTP, Prometheus HTTP. Management maps to 127.0.0.1:15672. |
| worker1, worker2, worker3 | No app port used | Competing RabbitMQ pollers. All run queue:work rabbitmq --queue=emails,orders. |
| publisher | No app port used | Laravel queue:work database --queue=outbox,default. Publishes the committed work to RabbitMQ. |
| reverb | reverb:8080 | Browser clients connect through HAProxy /app/. Laravel publishes from inside Compose. |
| mailpit | mailpit:1025, :8025 | SMTP sink and UI at 127.0.0.1:8025 |
| app-migrate, replica-setup | One-off | Run the base migrations once and configure/verify replication respectively. |

Check the [test evidence](BASELINE_TEST_RESULTS.md) for the measured behavior. The mapping above is defined in [docker-compose.yml](../docker-compose.yml) and [haproxy.cfg](../docker/haproxy/haproxy.cfg).

## Real order path and source anchors

1. A JWT is issued by App\Modules\Users\Http\Controllers\AuthController. The customer calls POST /api/v1/orders. [routes/api.php](../routes/api.php) mounts the [order routes](../app/Modules/Orders/routes.php) under /api/v1. [OrderController::store](../app/Modules/Orders/Http/Controllers/OrderController.php) validates items and calls OrderService::place.
2. [OrderService](../app/Modules/Orders/Services/OrderService.php) locks the affected product rows and invokes InventoryGrpc::reserve for each line. [InventoryGrpc::quantity](../app/Modules/Orders/Services/InventoryGrpc.php) is the common gRPC client call. Its second argument is currently an empty metadata array. The generated client is in app/Grpc/Generated/Inventory/InventoryServiceClient.php.
3. [inventory.proto](../inventory-service/proto/inventory.proto) defines GetStock, SetStock, ReserveStock and ReleaseStock. Each handler has gRPC context in [server.py](../inventory-service/server.py). The server returns the authoritative quantity. SetStock is also used by [ProductInventory](../app/Modules/Products/Services/ProductInventory.php) for admin product writes and demo initialization.
4. OrderService writes the order and its lines and stages [PublishOrderEvents](../app/Jobs/PublishOrderEvents.php) in the database outbox within the same MySQL transaction. The publisher runs the job after the transaction becomes visible. The outbox job carries the real order ID and a stable notification event key.
5. PublishOrderEvents calls [NotificationService::send](../app/Modules/Notifications/Services/NotificationService.php). CreateNotificationJob goes to orders. OrderPlaced is also queued for private order broadcasting in orders. [AppServiceProvider](../app/Providers/AppServiceProvider.php) wires OrderPlaced to [SendOrderConfirmationEmail](../app/Modules/Orders/Listeners/SendOrderConfirmationEmail.php), whose viaQueue selects emails. [ConfirmingRabbitMQQueue](../app/Support/Queue/ConfirmingRabbitMQQueue.php) waits for broker acknowledgement on publish. [config/queue.php](../config/queue.php) defines both connections.
6. The RabbitMQ workers run [CreateNotificationJob::handle](../app/Jobs/CreateNotificationJob.php) and the email listener. The notification uses a unique event key and sends a private notification.created through Reverb after insertion. The email listener uses the order row and confirmation_sent_at. The normal output is Mailpit. [routes/channels.php](../routes/channels.php) authorizes private subscriptions, and /api/broadcasting/auth uses JWT.
7. Admin status changes enter PATCH /api/v1/orders/{order}/status and call OrderService::changeStatus. Cancellation invokes ReleaseStock, and the outbox publishes status notifications. GET /api/v1/orders/{order} shows persisted activity for the owner and admin. GET /api/v1/notifications shows the customer's results.

Other demonstration routes include GET /api/v1/products and /api/v1/products/{product}, GET /api/v1/auth/me, GET /up and GET /ready. The dashboard lives at /dashboard. Liveness is registered in [bootstrap/app.php](../bootstrap/app.php). Readiness checks the primary and Redis in [routes/web.php](../routes/web.php), which allows the catalog and authentication to stay available if inventory is down.

## Metrics and dashboard plan

- Register a global HTTP middleware in bootstrap/app.php. Time requests with hrtime and observe exactly once after response construction, including rendered errors. Inspect Laravel's exception pipeline and use a terminable middleware or integrate with the existing exception renderer if needed for those paths. Use the route template, verb, numeric status or status class, and APP_INSTANCE. Exclude probes and metrics endpoint requests. Use a bounded fallback for unmatched routes. Keep order IDs, emails, raw URLs and correlation IDs out of metric labels.
- Export commerce_http_requests_total and a histogram commerce_http_request_duration_seconds with buckets such as 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2 and 5 seconds. The inventory client has a 2-second deadline, so include buckets around it and tune using real samples. A Laravel Apache instance has several PHP processes. Put the registry in shared process storage using a Redis key namespace unique to each APP_INSTANCE and a separate Redis namespace from the catalog. Each /metrics response must export only its own replica's series. Validate counter accumulation across two requests handled by different Apache children.
- Scrape direct targets app:80, app2:80 and app3:80. Keep /metrics inaccessible on HAProxy's host listener by denying this path in its frontend. Use sum by (instance) (increase(commerce_http_requests_total[5m])) for the request panel. Use sum by (instance) (rate(commerce_http_requests_total{status=~"5.."}[5m])) for the server-error panel. Give the display a stable target label tied to the Compose service and distinguish it from the app1/app2/app3 runtime field if exporting both.
- Aggregate classic histogram buckets before applying histogram_quantile. For fleet p95 use histogram_quantile(0.95, sum by (le) (rate(commerce_http_request_duration_seconds_bucket[5m]))). To render one line per replica aggregate by (le, instance). Grafana displays seconds or converts to milliseconds. [Prometheus histogram guidance](https://prometheus.io/docs/practices/histograms/)
- Scrape rabbitmq:15692/metrics for broker metrics and /metrics/detailed with family=queue_coarse_metrics and vhost=/ for queue depth. Use rabbitmq_detailed_queue_messages_ready and rabbitmq_detailed_queue_messages_unacked by queue, or rabbitmq_detailed_queue_messages for the total. Include emails and orders, while treating delay queues separately. Workers use AMQP basic.get polling. The push-consumer count alone cannot detect their operation. [RabbitMQ Prometheus metrics](https://www.rabbitmq.com/docs/prometheus)

Start the local backlog alert with emails ready > 2 for 30 seconds. The tested demo creates three real confirmations, and normal local demand drains quickly. Use a 5-second scrape interval for predictable measurement and BACKLOG_HOLD_SECONDS=50 make backlog to give the rule time to fire. Revisit the threshold using sustained throughput and acceptable queue delay if the workload changes.

Start the failed-request alert at a 5xx rate above 5% for one minute with a rate-based minimum equivalent to at least 20 requests per minute. Match numerator and denominator windows and treat no/low traffic as non-firing. Generate genuine authenticated order attempts while inventory is stopped to get predictable 503s. The catalog-only load scenario normally stays healthy during inventory failure and may have only transient errors during a replica restart. Test the rule firing and clearing and record the exact live command.

## Structured logging and correlation plan

- Add a global correlation middleware before business/metrics middleware. Accept a bounded, validated incoming X-Correlation-ID or generate one server-side. Put it in Laravel Context, set the response header and attach it to HTTP and order lifecycle logs. Use one ID across the whole order.
- In InventoryGrpc::quantity, pass metadata x-correlation-id as an array of single string value to the generated PHP stub. In the Python handlers or a server interceptor read context.invocation_metadata(), validate the same format and emit one JSON record with service, RPC method, result, duration and correlation ID. Treat an absent caller ID as absent. The request/reply messages can stay unchanged. [gRPC metadata guidance](https://grpc.io/docs/guides/metadata/)
- Propagate the same value across both queue boundaries. Verify Laravel Context dehydration during database outbox dispatch and hydration in publisher. Verify again when the publisher enqueues RabbitMQ jobs and workers hydrate the payload. If needed, explicitly add a top-level correlation_id via queue payload hooks or a primitive field passed by the outbox and producers. Cover the queued event listener and BroadcastEvent payload types. Reserve broker-generated AMQP correlation properties used by the queue driver for its own tracking and keep the request ID in a dedicated field. Clear per-job context on JobProcessed and JobExceptionOccurred to avoid leakage to later jobs in long-running workers. [Laravel Context](https://laravel.com/docs/11.x/context)
- Use one valid JSON object per log line through stderr in Laravel and stdout or stderr in Python. Standardize timestamp, level, service, instance, event and correlation_id. Use order_id and job_id where meaningful. Attach Monolog's JsonFormatter in config/logging.php and a common safe-field processor. The Compose override is currently LOG_CHANNEL=stderr with the default formatter.
- Use a structured-field allowlist and discard Authorization, Cookie, headers, payloads and command arguments. Mask sensitive fields recursively in additional context and replace raw database, HTTP client and broker exceptions with safe classifications. Existing protections include APP_DEBUG=false, zend.exception_ignore_args=On, fixed SQLSTATE-only application reporting and access formats without request targets. Keep Apache, HAProxy and broker operational log streams separately labeled if JSON formatting them is out of scope for the app/service requirement.
- Log application order acceptance, inventory reserve/release completion and worker processing with the same correlation field. Verify each timestamp and order association. Exercise valid and invalid login, a JWT-authenticated order and controlled 503. Search captured logs for the exact dynamically generated password and JWT canaries. APIs and email confirmations should never log raw request or mail bodies.

## File-by-file implementation plan

| File | Phase 2 work |
| --- | --- |
| bootstrap/app.php | Register correlation and metrics middleware. Ensure handled exceptions are measured and logging preserves safe fields. |
| app/Http/Middleware/IdentifyInstance.php, config/app.php | Reuse stable APP_INSTANCE and response identification. |
| app/Http/Middleware/ plus a metrics registry service | Add ID handling, duration observation and bounded label construction. Test matched, unmatched and exception responses. |
| routes/web.php and docker/haproxy/haproxy.cfg | Add an internal app metrics endpoint and block it through the published frontend. Preserve /ready and /up behavior. |
| config/logging.php and logging processor | Apply JSON formatting and allowlist/redaction for Laravel HTTP, publisher and worker processes. |
| app/Modules/Orders/Services/InventoryGrpc.php and inventory-service/server.py | Forward and read gRPC metadata and log the same correlation field at each real call. |
| app/Modules/Orders/Services/OrderService.php, app/Jobs/PublishOrderEvents.php | Log successful order commit and publisher execution with the same ID. Preserve the database outbox and stock compensation paths. |
| config/queue.php, app/Providers/AppServiceProvider.php, app/Support/Queue/ConfirmingRabbitMQQueue.php | Verify context serializes through the existing Laravel and AMQP boundaries. Register payload or worker hooks if needed. Retain publish confirms. |
| app/Jobs/CreateNotificationJob.php and app/Modules/Orders/Listeners/SendOrderConfirmationEmail.php | Log safe order or event identifiers with the context restored from the message. Check repeated delivery and reset context. |
| docker-compose.yml and new monitoring configuration | Add Prometheus, Grafana and optional Alertmanager/Loki/Alloy with local ports, isolated networks where appropriate and persistent state. Provision the dashboard, scrape jobs and alert rules. |
| scripts/phase1.py and loadtest/k6/req5-failover.js | Reuse live fixtures and failure scenarios. Add Phase 2 acceptance checks for the returned ID, three log streams, secret canaries and alert firing/recovery. |

## Failure demonstrations and limits

- make load emits a bounded 500-request catalog scenario with per-replica totals and p95. make failover stops app2 under the same workload and checks the return of all replicas. Keep the direct scrape targets during the outage to see the instance-specific up series.
- make backlog stops worker1 through worker3 and lets the publisher continue. Ready messages accumulate in real RabbitMQ. The script restarts workers and verifies acknowledgement and side effects.
- make inventory-outage stops inventory, exercises a real order 503 and checks recovery. Use a bounded repeated authorized order scenario during the outage to keep the rate alert active.
- make queue-retry stops Mailpit and observes a genuine delayed confirmation retry before restoration.
- The test suite and live scripts are independent of Prometheus/Grafana. App metrics, per-RPC JSON logs and propagated request IDs remain Phase 2 work. Inventory cross-database crash recovery and ambiguous SMTP delivery are documented in the [baseline audit](BASELINE_AUDIT.md).
