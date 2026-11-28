# Requirement 6 progress

- [x] Verify clean requirement-6 branch and phase-1-verified baseline, read Phase 1 documentation and inspect the running services.
- [x] Capture clean comparable load and resource baseline.
- [x] Implement and verify internal per-replica Laravel metrics and RabbitMQ scraping.
- [x] Implement and verify structured logging and correlation across both queues and gRPC.
- [x] Start Prometheus, Alertmanager, Loki, Alloy and provision Grafana.
- [x] Verify test isolation, rule cases and application regression suite.
- [x] Run and capture normal load, replica down, queue backlog and high 5xx alert lifecycles with local delivery.
- [x] Verify two real order traces, async retries and secret exclusion.
- [x] Record comparable performance, dashboard evidence and write interview documentation.
- [x] Verify recovery, scan evidence for secrets and create local commits.

First pass recorded the normal-load and two-order traces, secret checks, and the replica alert with delivery and recovery. The queue drained before the next scrape, and long inventory downtime exposed stale native PHP gRPC channels on recovery. The demo now waits for the queue scrape, and the inventory stub uses a request-scoped native channel. Live rechecks are in progress.

The final reruns passed all live alert lifecycles and restored 20 services. The 52-test suite, baseline regressions, real retry, two traces, idempotent backlog replay and secret scan are captured in evidence. The local commits preserve phase-1-verified. The Phase 2 branch is local pending review.

The browser rerun on 28 November 2026 passed the eight-step sequence and the actual replica cancellation and recovery check. The new [web demonstration checklist](../web-demo/PROGRESS.md) and [Arabic results](../web-demo/RESULTS_AR.md) cover the storefront and administrative verification.
