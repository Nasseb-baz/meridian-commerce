# Requirement 6 architecture

HAProxy routes user and k6 traffic to app, app2 and app3. Laravel writes orders and its transactional outbox to MySQL and uses the read replica when its GTIDs are current. Redis caches catalog reads. The Python inventory service owns stock operations over gRPC. The outbox publisher submits confirmed jobs to RabbitMQ. Three polling workers process notifications, broadcasts and email. Reverb handles private WebSocket events and Mailpit accepts local SMTP.

## Runtime flows

~~~mermaid
flowchart LR
    client[Browser and k6] --> proxy[HAProxy :8000]
    proxy --> app1[app / app1]
    proxy --> app2[app2 / app2]
    proxy --> app3[app3 / app3]
    proxy --> reverb[Reverb]
    app1 & app2 & app3 --> mysql[(MySQL primary)]
    mysql --> replica[(MySQL replica)]
    app1 & app2 & app3 --> redis[(Redis cache DB 1 / metrics DB 2)]
    app1 & app2 & app3 --> inventory[Inventory gRPC]
    mysql --> publisher[Database outbox publisher]
    publisher --> broker[RabbitMQ emails and orders]
    broker --> workers[Three polling workers]
    workers --> reverb
    workers --> mailpit[Mailpit :8025]
    prom[Prometheus :9090] -. scrape .-> app1 & app2 & app3 & broker
    prom --> alertmanager[Alertmanager :9093]
    alertmanager --> mailpit
    alloy[Alloy :12345] -. Docker JSON streams .-> app1 & app2 & app3 & inventory & publisher & workers
    alloy --> loki[Loki :3100]
    grafana[Grafana :3000] --> prom & loki
~~~

| Service | Internal endpoint | Loopback interface |
| --- | --- | --- |
| Grafana | grafana:3000 | [Requirement 6 dashboard](http://localhost:3000/d/commerce-req6) |
| Prometheus | prometheus:9090 | [Targets](http://localhost:9090/targets), [rules](http://localhost:9090/alerts) |
| Alertmanager | alertmanager:9093 | [Alert state](http://localhost:9093/) |
| Loki | loki:3100 | [Readiness](http://localhost:3100/ready) |
| Alloy | alloy:12345 | [Collector UI](http://localhost:12345/) |
| Laravel | app:80, app2:80, app3:80 | HAProxy on 8000. The proxy blocks /metrics. |
| RabbitMQ | rabbitmq:15692 for metrics | [Management UI](http://localhost:15672/) |
| Mailpit | mailpit:1025 SMTP | [Captured messages](http://localhost:8025/) |

## HTTP and queue metrics

ObserveHttp measures completed requests with a monotonic clock. The terminating middleware sees the status after Laravel renders exceptions. One Redis namespace per APP_INSTANCE persists the response-class counter, a bounded route/method/status counter and histogram bins. A Lua script records one observation atomically. The metrics connection uses database 2 and the catalog uses database 1. Export turns the individual bins into cumulative bucket values. Health, readiness and scrape paths are excluded. Prometheus sets instance to app1, app2 and app3. The separate commerce_app_info gauge exposes app_instance.

The histogram covers 2.5 ms to 5 s with fine spacing around 10–50 ms. The fleet p95 combines rates of histogram buckets by le before histogram_quantile. Per-replica p95 additionally groups by instance. The 5xx ratio only exists with positive traffic. Proxy-generated responses before Laravel are visible in k6 and HAProxy. [Prometheus histogram guidance](https://prometheus.io/docs/practices/histograms/)

The aggregate RabbitMQ scrape measures broker status. A separate detailed job selects vhost / and the emails and orders queues. It exports ready, unacknowledged, total depth, push consumers, basic.get and acknowledgements. Delay queues are excluded from business depth. A push-consumer count of zero is expected from the existing polling workers; rates of basic.get and acknowledgements demonstrate worker activity. [RabbitMQ detailed metrics](https://www.rabbitmq.com/docs/prometheus)

## Alerting

Prometheus evaluates every five seconds and sends firing and resolved events to Alertmanager. Alertmanager groups them and uses Mailpit SMTP. The backlog alert is emails ready > 2 for 30 seconds. Idle ready depth was zero and the delay separates a brief three-order burst from a stalled queue. The 5xx alert requires over 5% in a one-minute window with at least 20 requests and a one-minute hold. The availability alert requires a failed direct scrape for 15 seconds. Production thresholds should additionally use measured throughput, backlog age, service objectives and escalation needs. The action annotations tell the operator where to check.

## Correlation and safe logging

~~~mermaid
sequenceDiagram
    participant C as Customer
    participant A as Laravel
    participant I as Python inventory
    participant D as MySQL transaction and outbox
    participant P as Outbox publisher
    participant R as RabbitMQ
    participant W as Queue worker
    C->>A: POST order
    Note over A: Generate UUID or retain a valid supplied one
    A->>I: ReserveStock with x-correlation-id
    I-->>A: Authoritative stock or gRPC error
    A->>D: Commit order and queue job with correlation_id
    A-->>C: 201 and X-Correlation-ID
    D->>P: Load job and restore correlation_id
    P->>R: Send RabbitMQ payload with the same ID
    R-->>P: Publisher confirmation
    R->>W: basic.get delivers job
    W->>W: Restore ID and process email or notification
    W-->>R: ACK or release original payload for retry
    Note over W: JobAttempted clears scoped context
~~~

QueueObservation adds top-level correlation_id and optional order_id to existing queue payloads. This needs no schema migration. Laravel's native Context repository has its own dehydration path. The explicit fields are shared by both queue implementations and leave AMQP's own tracking property untouched. The Python interceptor reads only the validated metadata value.

SafeJsonFormatter writes UTC single-line JSON with a fixed event message and typed fields. It excludes raw exception messages, complete requests, headers, credentials and arbitrary nested data. SafeFailedJobs keeps only an exception type summary beside the retryable payload. Python logs the common schema around real RPC calls. Apache, HAProxy and infrastructure-native output keep their established formats. Alloy forwards JSON logs from the named application services and Loki labels streams with environment, service and instance. Correlation and business IDs remain searchable JSON fields.

Alloy uses a read-only bind mount of the Docker socket for discovery and log reads. Filesystem read-only mode does not limit Docker API authorization. The collector and monitoring endpoints are for the local demo host and bind loopback. Grafana allows anonymous local viewing. Loki retention is 48 hours, Prometheus has a 48-hour and 512 MB retention budget, and application logs rotate at 10 MB with three files. [Alloy Docker source](https://grafana.com/docs/alloy/latest/reference/components/loki/loki.source.docker/) · [Loki retention](https://grafana.com/docs/loki/latest/operations/storage/retention/)
