#!/usr/bin/env python3
"""Local Requirement 6 checks with bounded workloads and recovery."""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import subprocess
import time
from urllib.parse import urlencode
from urllib.request import urlopen
import uuid

import phase1 as commerce


ROOT = commerce.ROOT
EVIDENCE = Path(os.environ.get("COMMERCE_EVIDENCE_DIR", ROOT / ".demo-runtime" / "evidence"))
GRAFANA = "http://localhost:3000/d/commerce-req6"
PROMETHEUS = "http://127.0.0.1:9090"
LOKI = "http://127.0.0.1:3100"
ALERTMANAGER = "http://127.0.0.1:9093"
RESPONSES = 'commerce_http_responses_total{job="laravel"}'
QUEUE = 'rabbitmq_detailed_queue_messages_ready{job="rabbitmq-queues",queue="emails"}'
POLL = 'sum(rate(rabbitmq_detailed_queue_get_empty_total{job="rabbitmq-queues"}[20s]))'
K6 = shutil.which("k6") or str(Path.home() / ".local/bin/k6")
require = commerce.require


def utc():
    return datetime.now(timezone.utc).isoformat()


def evidence(name, value):
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    (EVIDENCE / f"{name}.json").write_text(json.dumps({"recorded_at": utc(), **value}, indent=2) + "\n")


def get(base, path, **params):
    suffix = f"?{urlencode(params)}" if params else ""
    return commerce.request(base + path + suffix)[0]


def prom(query):
    return get(PROMETHEUS, "/api/v1/query", query=query)["data"]["result"]


def number(query):
    values = prom(query)
    return float(values[0]["value"][1]) if values else None


def healthy_replicas():
    return {item["metric"]["instance"]: int(item["value"][1]) for item in prom('up{job="laravel"}')}


def wait(predicate, message, seconds=45):
    return commerce.wait_for(predicate, message, timeout=seconds)


def order(token, product, count=1, expected=201, request_id=None):
    headers = {"X-Correlation-ID": request_id} if request_id else {}
    body, response = commerce.api(
        "/orders", "POST", {"items": [{"product_id": product, "quantity": count}]},
        token, expected, headers,
    )
    correlation_id = response.get("X-Correlation-ID")
    require(bool(correlation_id) and str(uuid.UUID(correlation_id)) == correlation_id.lower(),
            "Order response missing a valid Correlation ID")
    if request_id:
        require(correlation_id == request_id, "Valid incoming Correlation ID was replaced")
    return (body["data"]["id"] if expected == 201 else None), correlation_id


def loki_rows(query, start=None):
    result = get(LOKI, "/loki/api/v1/query_range", query=query,
                 start=start or time.time_ns() - 900_000_000_000,
                 direction="forward", limit=3000)["data"]["result"]
    lines = [(int(ts), line) for stream in result for ts, line in stream["values"]]
    return sorted(lines)


def trace_events(correlation_id, start=None):
    query = '{environment="local"} | json | correlation_id = "' + correlation_id + '"'
    rows = loki_rows(query, start)
    require(all(isinstance(json.loads(line), dict) for _, line in rows), "Invalid JSON log record")
    return [json.loads(line) for _, line in rows]


def assert_trace(rows, order_id):
    expected = {
        ("laravel", "http.request_received"), ("laravel", "order.persisted"),
        ("laravel", "outbox.event_created"), ("inventory", "inventory.rpc_completed"),
        ("outbox", "outbox.event_received"), ("outbox", "rabbitmq.message_published"),
        ("worker", "job.received"), ("worker", "job.completed"),
        ("worker", "notification.created"), ("worker", "mail.processed"),
    }
    actual = {(row["service"], row["event"]) for row in rows}
    require(all(row.get("order_id", order_id) == order_id for row in rows),
            "Order ID from another request appeared in the trace")
    require(all({"timestamp", "level", "service", "instance", "event", "message", "correlation_id"} <= row.keys()
                and row["timestamp"].endswith("Z") for row in rows), "Invalid common log schema")
    return expected <= actual


def trace():
    admin = commerce.admin()
    token, _, _ = commerce.customer()
    product = commerce.create_product(admin)
    started = time.time_ns()
    with commerce.stopped("publisher"):
        orders = [order(token, product), order(token, product, request_id=str(uuid.uuid4()))]
        ids = [item[0] for item in orders]
        code = (
            "foreach (DB::table('jobs')->where('queue','outbox')->pluck('payload') as $raw) {"
            "$job=json_decode($raw,true);"
            f"if (in_array($job['order_id'] ?? null, [{ids[0]}, {ids[1]}], true)) "
            "echo json_encode([$job['order_id'],$job['correlation_id'] ?? null]).PHP_EOL;}"
        )
        payload = commerce.compose("exec", "-T", "app", "php", "artisan", "tinker", "--execute", code)
        stored = {tuple(json.loads(line)) for line in payload.splitlines() if line.startswith("[")}
        require(stored == set(orders), "Original IDs were not stored in real database outbox rows")

    traces = []
    for order_id, correlation_id in orders:
        rows = wait(lambda: completed_trace(correlation_id, order_id, started), "Incomplete order trace", 60)
        require(all(row["correlation_id"] == correlation_id for row in rows), "Correlation ID mismatch")
        traces.append({"order_id": order_id, "correlation_id": correlation_id, "logs": rows})
        print(f"{correlation_id}  order={order_id}", flush=True)
    require(orders[0][1] != orders[1][1], "Distinct orders shared a Correlation ID")
    evidence("order-trace", {"command": "make demo-trace", "outbox_persisted": True,
                            "publisher_restarted": True, "orders": traces, "result": "PASS"})


def completed_trace(correlation_id, order_id, start):
    rows = trace_events(correlation_id, start)
    return rows if assert_trace(rows, order_id) else None


def retry_trace():
    token, _, _ = commerce.customer()
    product = commerce.create_product(commerce.admin())
    started = time.time_ns()
    with commerce.stopped("mailpit"):
        order_id, correlation_id = order(token, product)
        wait(lambda: any(row["event"] == "job.retry_scheduled" for row in trace_events(correlation_id, started)),
             "Mail failure was not recorded as a retry", 35)
    rows = wait(lambda: completed_trace(correlation_id, order_id, started), "Retry completion trace missing", 65)
    receives = [row for row in rows if row["event"] == "job.received" and row.get("queue") == "emails"]
    require({row["attempt"] for row in receives} >= {1, 2}, "Both attempts were not traced")
    require(all(row["correlation_id"] == correlation_id for row in rows), "Retry replaced the Correlation ID")
    require(commerce.caught_mail(order_id) == 1, "Retry did not produce exactly one email")
    evidence("retry-trace", {"command": "python3 scripts/requirement6.py retry", "order_id": order_id,
                             "correlation_id": correlation_id, "logs": rows, "result": "PASS"})


def security():
    start = time.time_ns()
    token, email, password = commerce.customer()
    login_id = str(uuid.uuid4())
    failure_id = str(uuid.uuid4())
    login, _ = commerce.api("/auth/login", "POST", {"email": email, "password": password},
                            headers={"X-Correlation-ID": login_id})
    access_token = login["access_token"]
    wrong = "Wrong-" + secrets.token_urlsafe(24)
    commerce.api("/auth/login", "POST", {"email": email, "password": wrong}, expected=401,
                 headers={"X-Correlation-ID": failure_id})
    product = commerce.create_product(commerce.admin())
    _, invalid_order = order(access_token, product, count=100, expected=422)

    # Exercise the same production formatter and stderr stream with controlled nested data.
    marker = str(uuid.uuid4())
    nested = secrets.token_urlsafe(36)
    payload = (
        f"App\\Support\\Observability\\Correlation::set('{marker}'); "
        f"Log::warning('{nested}', ['nested'=>['password'=>'{nested}', 'Authorization'=>'{nested}'],"
        f" 'exception'=>new RuntimeException('{nested}')]);"
    )
    commerce.compose("exec", "-T", "app", "sh", "-c",
                     'php artisan tinker --execute "$(cat)" 2>/proc/1/fd/2', input_data=payload)

    expected = {
        login_id: "auth.login_succeeded", failure_id: "auth.login_failed",
        invalid_order: "inventory.rpc_failed", marker: "framework.event",
    }
    for correlation_id, event in expected.items():
        wait(lambda: any(row["event"] == event for row in trace_events(correlation_id, start)),
             f"Missing required real activity log {event}", 40)

    collected = "\n".join(line for _, line in loki_rows('{environment="local"}', start))
    docker_log = commerce.compose("logs", "--no-log-prefix", "--no-color", "--since", "5m",
                                  "app", "app2", "app3", "inventory", "publisher", *commerce.WORKERS)
    local_secrets = [commerce.ENV[key] for key in ("APP_KEY", "JWT_SECRET", "DB_PASSWORD",
                     "RABBITMQ_PASSWORD", "REVERB_APP_SECRET") if commerce.ENV.get(key)]
    categories = {"password": [password, wrong], "jwt": [token, access_token],
                  "other": [nested, *local_secrets]}
    counts = {source: {category: sum(log.count(value) for value in values)
                       for category, values in categories.items()}
              for source, log in (("docker", docker_log), ("loki", collected))}
    totals = {"docker_log_matches": sum(counts["docker"].values()),
              "loki_matches": sum(counts["loki"].values())}
    lines = {"docker": len(docker_log.splitlines()), "loki": len(collected.splitlines())}
    passed = not any(totals.values())
    evidence("security", {"command": "make demo-security", "observed_events": list(expected.values()),
                          "tested_values": sum(map(len, categories.values())), **totals,
                          "log_rows": lines, "matches_by_category": counts, "result": "PASS" if passed else "FAIL"})
    print(f"Inspected {lines['docker']} Docker and {lines['loki']} Loki rows. Matches: {counts}.")
    require(passed, "Sensitive value matched in collected logs")


def read_metrics(service):
    return commerce.compose("exec", "-T", "app", "curl", "-fsS", f"http://{service}/metrics")


def metric_totals(body):
    return (sum(int(line.split()[-1]) for line in body.splitlines()
                if line.startswith("commerce_http_responses_total{")),
            int(next(line.split()[-1] for line in body.splitlines()
                     if line.startswith("commerce_http_request_duration_seconds_count "))))


def verify():
    wanted_jobs = {"laravel", "rabbitmq", "rabbitmq-queues", "prometheus"}
    targets = get(PROMETHEUS, "/api/v1/targets")["data"]["activeTargets"]
    require(len(targets) == 6 and {t["labels"]["job"] for t in targets} == wanted_jobs
            and all(t["health"] == "up" for t in targets), "Prometheus targets are not healthy")
    require(healthy_replicas() == {"app1": 1, "app2": 1, "app3": 1}, "Direct scrape identity mismatch")
    require({item["metric"]["queue"] for item in prom('rabbitmq_detailed_queue_messages{job="rabbitmq-queues"}')}
            == {"emails", "orders"}, "Expected real RabbitMQ queues were not scraped")
    for metric in ("messages_ready", "messages_unacked", "consumers", "messages_acked_total"):
        require(len(prom(f'rabbitmq_detailed_queue_{metric}{{job="rabbitmq-queues"}}')) == 2,
                f"Missing RabbitMQ metric {metric}")

    services = ("app", "app2", "app3")
    # HEAD is routed and measured like GET, but storefront and runner polls use GET.
    # Keep an exact per-replica assertion on this label even during an open web demo.
    def sample(service):
        body = read_metrics(service)
        label = 'commerce_http_requests_total{method="HEAD",route="api/v1/products",status="200"} '
        probe = next((int(line[len(label):]) for line in body.splitlines() if line.startswith(label)), 0)
        route_total = sum(int(line.split()[-1]) for line in body.splitlines()
                          if line.startswith("commerce_http_requests_total{"))
        totals = metric_totals(body)
        require(totals == (route_total, route_total), f"{service} count and histogram disagree")
        return (*totals, probe)

    before = {name: sample(name) for name in services}
    for number_ in range(3):
        commerce.compose("exec", "-T", "app", "curl", "-fsSI", "-o", "/dev/null",
                         f"http://app/api/v1/products?page={number_ + 1}")
    concurrent = commerce.compose("exec", "-T", "app", "sh", "-c",
        'for i in $(seq 1 12); do curl -fsSI -o /dev/null -w "%{http_code}\\n" http://app/api/v1/products & done; wait')
    require(concurrent.split() == ["200"] * 12, "Concurrent Apache requests failed")
    after = {name: sample(name) for name in services}
    require(after["app"][2] == before["app"][2] + 15
            and all(end >= start + 15 for start, end in zip(before["app"][:2], after["app"][:2])),
            "Counter or histogram failed to persist")
    commerce.compose("exec", "-T", "app", "php", "artisan", "tinker", "--execute",
                     "app(App\\Modules\\Products\\Services\\ProductCatalogCache::class)->invalidate();")
    after_invalidation = sample("app")
    require(after_invalidation[2] == after["app"][2]
            and all(end >= start for start, end in zip(after["app"][:2], after_invalidation[:2])),
            "Catalog invalidation changed metric storage")
    require(all(before[name][2] == after[name][2] for name in ("app2", "app3")), "Replicas share counters")
    for endpoint in ("/metrics", "/%6detrics"):
        check_blocked_metrics(endpoint)

    dashboard = get("http://127.0.0.1:3000", "/api/dashboards/uid/commerce-req6")
    require(dashboard["meta"]["provisioned"] and len(dashboard["dashboard"]["panels"]) >= 24,
            "Grafana dashboard was not provisioned")
    for uid in ("commerce-prometheus", "commerce-loki"):
        require(get("http://127.0.0.1:3000", f"/api/datasources/uid/{uid}")["uid"] == uid,
                "Missing Grafana data source")
    sample = read_metrics("app")
    (EVIDENCE / "app-metrics.prom").write_text(sample)
    evidence("integration", {"command": "make test-req6", "targets": [
        {k: target[k] for k in ("scrapeUrl", "labels", "health")} for target in targets],
        "replica_metric_counts": {"before": before, "after": after, "values": ["request count", "histogram count", "catalog HEAD probe"]},
        "cache_invalidation_preserved_metrics": True, "concurrent_requests": 12,
        "grafana": {"uid": dashboard["dashboard"]["uid"], "provisioned": True,
                    "panels": len(dashboard["dashboard"]["panels"])}, "result": "PASS"})
    print("Six scrape targets, isolated persistent counters, histograms, internal metrics and dashboard verified.")


def check_blocked_metrics(endpoint):
    from urllib.error import HTTPError

    try:
        urlopen(commerce.BASE + endpoint, timeout=5)
    except HTTPError as error:
        with error:
            require(error.code == 404, "Unexpected public metrics status")
    else:
        raise RuntimeError("Metrics were available through HAProxy")


def k6_result(stdout):
    result = json.loads(stdout)
    require(result["http_requests"] == 500 and result["iterations"] == 500, "Incomplete k6 workload")
    return result


def launch_k6():
    return subprocess.Popen(
        [K6, "run", "--quiet", "loadtest/k6/req5-failover.js"], cwd=ROOT, text=True,
        env={**os.environ, "BASE_URL": commerce.BASE, "TOTAL_REQUESTS": "500", "VUS": "10"},
        stdout=subprocess.PIPE,
    )


def load():
    snapshot = {x["metric"]["instance"]: float(x["value"][1]) for x in prom(f"sum by (instance) ({RESPONSES})")}
    with launch_k6() as process:
        stdout, _ = process.communicate(timeout=65)
        require(process.returncode == 0, "k6 failed")
    result = k6_result(stdout)
    require(result["failed_requests"] == 0, "Normal load contained failed requests")
    after = wait(lambda: counter_delta(snapshot), "Prometheus counters did not observe k6 requests", 20)
    p95 = number('histogram_quantile(0.95, sum by (le) (rate(commerce_http_request_duration_seconds_bucket{job="laravel"}[1m])))')
    throughput = number('commerce:http_requests:rate1m')
    require(p95 is not None and 0 < p95 < 5 and throughput is not None and throughput > 0,
            "No live p95 or throughput was measured")
    evidence("k6-normal", {"command": "make demo-load", "k6": result,
                           "prometheus": {"delta_per_replica": after, "p95_seconds": p95,
                                          "requests_per_second": throughput, "up": healthy_replicas()},
                           "result": "PASS"})
    print(json.dumps({"k6": result, "prometheus_delta": after, "server_p95_ms": p95 * 1000}, indent=2))


def counter_delta(before):
    now = {x["metric"]["instance"]: float(x["value"][1]) for x in prom(f"sum by (instance) ({RESPONSES})")}
    diff = {name: now.get(name, 0) - before.get(name, 0) for name in ("app1", "app2", "app3")}
    return diff if min(diff.values()) > 0 and sum(diff.values()) >= 500 else None


def caught(subject):
    result = get("http://127.0.0.1:8025", "/api/v1/messages", limit=100)
    return {row["ID"]: row for row in result["messages"] if row["Subject"] == subject}


class AlertRun:
    def __init__(self, name):
        self.name = name
        self.transitions = []
        self.mail = {}
        self.prior = {state: set(caught(self.subject(state))) for state in ("FIRING", "RESOLVED")}
        self.await_state("inactive", 60)

    def subject(self, state):
        return f"[Commerce {state}] {self.name}"

    def sample(self):
        data = get(PROMETHEUS, "/api/v1/rules", type="alert")["data"]
        rule = next(rule for group in data["groups"] for rule in group["rules"] if rule["name"] == self.name)
        state = rule["state"]
        if not self.transitions or self.transitions[-1]["state"] != state:
            self.transitions.append({"state": state, "timestamp": utc()})
            print(f"{self.name}: {state}", flush=True)
        return state

    def await_state(self, state, seconds, tick=None):
        def matches():
            if tick:
                tick()
            return self.sample() == state
        wait(matches, f"{self.name} never reached {state}", seconds)

    def delivered(self, state):
        def new_mail():
            hits = caught(self.subject(state))
            new = hits.keys() - self.prior[state]
            if new:
                row = hits[sorted(new)[0]]
                return {"subject": row["Subject"], "created": row.get("Created")}
            return None

        self.mail[state.lower()] = wait(new_mail, f"Alert {state} message missing in Mailpit", 30)
        print(f"Mailpit: {self.subject(state)}", flush=True)

    def fired(self, seconds=65, tick=None):
        self.await_state("pending", seconds, tick)
        self.await_state("firing", seconds + 15, tick)
        alerts = get(ALERTMANAGER, "/api/v2/alerts")
        require(any(a["labels"]["alertname"] == self.name for a in alerts)
                or wait(lambda: any(a["labels"]["alertname"] == self.name
                         for a in get(ALERTMANAGER, "/api/v2/alerts")), "Alertmanager did not receive alert", 20),
                "Alertmanager did not receive alert")
        self.delivered("FIRING")

    def finish(self, name, measurements):
        self.await_state("inactive", 95)
        self.delivered("RESOLVED")
        evidence(name, {"alert": self.name, "transitions": self.transitions,
                        "notifications": self.mail, **measurements, "result": "PASS"})


def replica():
    alert = AlertRun("CommerceReplicaUnavailable")
    require(healthy_replicas() == {"app1": 1, "app2": 1, "app3": 1}, "Replicas must start healthy")
    with launch_k6() as load_process:
        time.sleep(5)
        with commerce.stopped("app2"):
            alert.fired()
            observed = healthy_replicas()
            require(observed == {"app1": 1, "app2": 0, "app3": 1}, "Prometheus did not isolate app2")
            survivors = {commerce.api("/products")[1]["X-App-Instance"] for _ in range(8)}
            require(survivors == {"app1", "app3"}, "HAProxy did not continue using both survivors")
            stdout, _ = load_process.communicate(timeout=65)
            require(load_process.returncode == 0, "k6 failed")
            result = k6_result(stdout)
            require(result["successful_requests"] > 0 and result["http_failure_rate"] < .05,
                    "Failover exceeded the 5% demonstration error budget")

    wait(lambda: healthy_replicas() == {"app1": 1, "app2": 1, "app3": 1}, "Replica did not recover")
    alert.finish("alert-replica", {"command": "make demo-replica-failure", "down": observed,
                                  "restored": healthy_replicas(), "k6": result})
    print(f"HAProxy served {result['successful_requests']}/500 requests. All three replicas recovered.")


def queue():
    alert = AlertRun("CommerceQueueBacklog")
    normal = number(QUEUE)
    polling_before = wait(lambda: number(POLL), "No baseline RabbitMQ polling observed")
    process = subprocess.Popen(["python3", "scripts/phase1.py", "backlog"], cwd=ROOT,
                               env={**os.environ, "BACKLOG_HOLD_SECONDS": "50"}, stdout=subprocess.PIPE, text=True)
    try:
        alert.fired()
        depth = number(QUEUE)
        polling_during = number(POLL)
        require(depth is not None and depth > 2, "Backlog was below its cited threshold")
        require(polling_during is not None and polling_during < polling_before, "Worker polling did not drop")
        output, _ = process.communicate(timeout=90)
        require(process.returncode == 0, "Real backlog scenario failed")
        print(output, end="")
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=60)
    polling_after = wait(lambda: number(POLL), "RabbitMQ polling did not resume")
    wait(lambda: number(QUEUE) == 0, "Prometheus did not observe the drained email queue", 35)
    alert.finish("alert-queue", {"command": "make demo-queue-alert", "ready_normal": normal,
                                 "ready_during": depth, "ready_after": number(QUEUE),
                                 "polls_per_second": [polling_before, polling_during, polling_after]})


def errors():
    alert = AlertRun("CommerceHighHttp5xxRate")
    token, _, _ = commerce.customer()
    admin = commerce.admin()
    product = commerce.create_product(admin)
    failures = []

    def failed_attempt():
        require(len(failures) < 150, "Reached the fixed order attempt cap")
        _, request_id = order(token, product, expected=503)
        failures.append(request_id)

    with commerce.stopped("inventory"):
        alert.fired(65, failed_attempt)
        ratio = number("commerce:http_5xx:ratio1m")
        observed = number(f"sum(increase({RESPONSES}[1m]))")
        require(ratio is not None and ratio > .05 and observed is not None and observed >= 20,
                "Actual server-side metrics did not reach the alert threshold")
        orders, _ = commerce.api("/orders", token=token)
        require(not orders["data"], "Failed attempts created orders")
    wait(commerce.inventory_ready, "Inventory did not recover", 35)
    require(commerce.grpc_stock(product) == 10, "Failed attempts changed stock")
    recovered_order, _ = order(token, product)
    require(commerce.grpc_stock(product) == 9, "Recovered order did not reserve inventory")
    commerce.cancel(admin, recovered_order)
    alert.finish("alert-errors", {"command": "make demo-error-alert", "http_503": len(failures),
                                  "prometheus_5xx_ratio": ratio, "prometheus_one_minute_requests": observed,
                                  "recovered_order": recovered_order, "recovery_http_status": 201,
                                  "stock_after_cancel": commerce.grpc_stock(product)})
    print(f"{len(failures)} genuine 503 responses. Order {recovered_order} returned 201 after recovery.")


def main():
    checks = {"verify": verify, "load": load, "replica": replica, "queue": queue, "errors": errors,
              "trace": trace, "security": security, "retry": retry_trace}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scenario", choices=checks)
    args = parser.parse_args()
    signal.signal(signal.SIGTERM, commerce.terminate)
    if args.scenario != "trace":
        descriptions = {
            "verify": "Check direct targets, dashboard, internal-only metrics and Redis isolation.",
            "load": "Send 500 catalog requests through HAProxy and compare k6 with Prometheus.",
            "replica": "Stop app2 during k6, then restore it after the availability alert fires.",
            "queue": "Stop all three RabbitMQ workers and add three real confirmation emails.",
            "errors": "Stop inventory, produce actual order 503 responses and verify recovery.",
            "security": "Exercise authentication and order failures, then scan Docker and Loki.",
            "retry": "Stop Mailpit temporarily and follow one email across its real job attempts.",
        }
        print(descriptions[args.scenario], flush=True)
        print(f"Grafana: {GRAFANA}", flush=True)
        if args.scenario in {"replica", "queue", "errors"}:
            print("Alert states: http://localhost:9090/alerts. Delivery: http://localhost:8025.", flush=True)
    try:
        checks[args.scenario]()
    except Exception as error:
        print(f"FAIL: {args.scenario}: {error}", flush=True)
        raise SystemExit(1)
    if args.scenario != "trace":
        print(f"PASS: {args.scenario}", flush=True)


if __name__ == "__main__":
    main()
