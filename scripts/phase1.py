#!/usr/bin/env python3
"""Bounded checks against the local Compose stack. Each run creates its own test data."""
import argparse
import base64
import json
import os
import secrets
import shutil
import signal
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent
BASE = "http://127.0.0.1:8000"
BROKER = "http://127.0.0.1:15672/api"
MAIL = "http://127.0.0.1:8025/api/v1/messages"
WORKERS = ("worker1", "worker2", "worker3")
ENV = dict(line.split("=", 1) for line in (ROOT / ".env").read_text().splitlines()
           if line and not line.startswith("#") and "=" in line)


def require(condition, description):
    if not condition:
        raise RuntimeError(description)


def compose(*args, input_data=None):
    return subprocess.run(
        ["docker", "compose", *args], cwd=ROOT, check=True,
        text=True, input=input_data, stdout=subprocess.PIPE, timeout=65,
    ).stdout


def request(url, method="GET", payload=None, headers=None, expected=200):
    headers = {"Accept": "application/json", **(headers or {})}
    if payload is not None:
        headers["Content-Type"] = "application/json"
    encoded = None if payload is None else json.dumps(payload).encode()
    try:
        response = urlopen(Request(url, encoded, headers, method=method), timeout=10)
    except HTTPError as error:
        response = error
    with response:
        status = response.code
        path = url.split("?", 1)[0]
        allowed = (expected,) if isinstance(expected, int) else expected
        require(status in allowed, f"{method} {path}: expected {expected}, received {status}")
        if os.environ.get("DEMO_HTTP_EVIDENCE") == "1" and "/api/v1/" in path:
            print(f"{method} {url[len(BASE):].split('?', 1)[0]} → HTTP {status}", flush=True)
        body = response.read()
        return (json.loads(body) if body else None), response.headers


def api(path, method="GET", payload=None, token=None, expected=200, headers=None):
    auth = {"Authorization": f"Bearer {token}"} if token else {}
    return request(BASE + "/api/v1" + path, method, payload, {**auth, **(headers or {})}, expected)


def login(email, password, expected=200):
    body, _ = api("/auth/login", "POST", {"email": email, "password": password}, expected=expected)
    return body.get("access_token")


def customer():
    email = f"phase1-{secrets.token_hex(6)}@example.test"
    password = "Phase1" + secrets.token_hex(20)
    api("/auth/register", "POST", {
        "name": "Phase 1 Customer", "email": email, "password": password,
        "password_confirmation": password,
    }, expected=201)
    return login(email, password), email, password


def admin():
    credentials = {"email": "admin@demo.com", "password": ENV["DEMO_ADMIN_PASSWORD"]}
    result, headers = api("/auth/login", "POST", credentials, expected=(200, 429))
    if "access_token" in result:
        return result["access_token"]

    retry_after = headers.get("Retry-After", "")
    require(retry_after.isascii() and retry_after.isdecimal() and 0 <= int(retry_after) <= 60,
            "Administrator login was throttled without a usable Retry-After.")
    wait_seconds = max(1, int(retry_after))
    print(f"Administrator login rate limit reached. Retrying once after {wait_seconds}s.", flush=True)
    time.sleep(wait_seconds + .5)
    result, _ = api("/auth/login", "POST", credentials)
    return result["access_token"]


def create_product(token, stock=10):
    body, _ = api("/products", "POST", {
        "name": "Phase 1 " + secrets.token_hex(4), "category": "phase1",
        "price": 9.95, "stock": stock,
    }, token, 201)
    return body["data"]["id"]


def grpc_stock(product):
    program = (
        "import sys, grpc, inventory_pb2 as pb, inventory_pb2_grpc as rpc; "
        "client = rpc.InventoryServiceStub(grpc.insecure_channel('127.0.0.1:50051')); "
        "print(client.GetStock(pb.GetStockRequest(product_id=sys.argv[1]), timeout=3).quantity)"
    )
    return int(compose("exec", "-T", "inventory", "python", "-c", program, str(product)))


def place(token, lines, expected=201):
    items = [{"product_id": product, "quantity": count} for product, count in lines]
    body, _ = api("/orders", "POST", {"items": items}, token, expected)
    return body["data"]["id"] if expected == 201 else None


def cancel(token, order):
    body, _ = api(f"/orders/{order}/status", "PATCH", {"status": "cancelled"}, token)
    require(body["data"]["status"] == "cancelled", "Order did not reach cancelled status")


def wait_for(predicate, description, timeout=45):
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        try:
            result = predicate()
            if result:
                return result
        except (URLError, TimeoutError, HTTPError):
            pass
        time.sleep(1)
    raise RuntimeError(description)


def rabbit_queues():
    credentials = base64.b64encode(f"commerce:{ENV['RABBITMQ_PASSWORD']}".encode()).decode()
    queues, _ = request(BROKER + "/queues/%2F", headers={"Authorization": "Basic " + credentials})
    return {queue["name"]: queue for queue in queues}


def caught_mail(order):
    body, _ = request(MAIL + "?limit=100")
    return sum(mail["Subject"] == f"Order Confirmation #{order}" for mail in body["messages"])


def notice_count(token, order):
    body, _ = api("/notifications", token=token)
    return sum(f"Your order #{order} was placed successfully." == n["message"] for n in body["data"])


@contextmanager
def stopped(*services):
    try:
        compose("stop", "--timeout", "8", *services)
        yield
    finally:
        compose("start", *services)


def authenticated_replicas(token):
    for service, instance in zip(("app", "app2", "app3"), ("app1", "app2", "app3")):
        response = compose("exec", "-T", "app", "curl", "-sS", "--max-time", "5",
                           "-D", "-", "-o", "/dev/null", "-H", "@-",
                           f"http://{service}/api/v1/auth/me",
                           input_data=f"Accept: application/json\nAuthorization: Bearer {token}\n")
        require("HTTP/1.1 200" in response and f"x-app-instance: {instance}\n" in response.lower(),
                f"JWT authentication failed on {instance}")
    print("Registration, login and cross-replica JWT: app1 app2 app3", flush=True)


def order_lifecycle(admin_token, customer_token):
    product = create_product(admin_token)
    require(grpc_stock(product) == 10, "Product creation did not set gRPC stock")
    order = place(customer_token, [(product, 2)])
    body, _ = api(f"/orders/{order}", token=customer_token)
    require(body["data"]["items"][0]["quantity"] == 2, "Order did not persist its lines")
    require(grpc_stock(product) == 8, "Order did not reduce gRPC inventory")
    body, _ = api(f"/products/{product}")
    require(body["data"]["stock"] == 8, "Catalog does not reflect the reservation")
    wait_for(lambda: caught_mail(order) == 1 and notice_count(customer_token, order) == 1,
             f"Order {order} did not produce one email and one notification")
    cancel(admin_token, order)
    cancel(admin_token, order)
    require(grpc_stock(product) == 10, "Cancellation did not restore stock exactly once")
    print(f"Order {order} persisted, received one email and notification, and restored stock 10 → 8 → 10 on cancellation.")
    return order


def functional():
    admin_token = admin()
    token, email, password = customer()
    login(email, "Wrong-" + password, 401)
    api("/auth/me", expected=401)
    api("/products", "POST", {}, token, 403)
    api("/orders", "POST", {"items": []}, token, 422)
    authenticated_replicas(token)

    product = create_product(admin_token)
    api("/products")
    compose("exec", "-T", "redis", "redis-cli", "ping")
    def cache_hits():
        info = compose("exec", "-T", "redis", "redis-cli", "INFO", "stats")
        return int(next(line.split(":")[1] for line in info.splitlines() if line.startswith("keyspace_hits:")))
    api(f"/products/{product}")
    hits = cache_hits()
    _, headers = api(f"/products/{product}")
    require(cache_hits() > hits, "Warm catalog read did not record a Redis cache hit")
    etag = headers["ETag"]
    api(f"/products/{product}", expected=304, headers={"If-None-Match": etag})
    api(f"/products/{product}", "PUT", {"stock": 7}, admin_token)
    body, headers = api(f"/products/{product}", headers={"If-None-Match": etag})
    require(grpc_stock(product) == 7 and body["data"]["stock"] == 7 and headers["ETag"] != etag,
            "Stock update did not invalidate the ETag or sync inventory")

    blocker = create_product(admin_token, 0)
    place(token, [(product, 2), (blocker, 1)], expected=422)
    require(grpc_stock(product) == 7, "Failed multiline order left a partial reservation")
    final_unit = create_product(admin_token, 1)
    with ThreadPoolExecutor(max_workers=2) as executor:
        def attempt():
            try:
                return place(token, [(final_unit, 1)])
            except RuntimeError as error:
                if "received 422" not in str(error):
                    raise
                return None
        attempts = list(executor.map(lambda _: attempt(), range(2)))
    winners = [order for order in attempts if order is not None]
    require(len(winners) == 1 and grpc_stock(final_unit) == 0, "Concurrent buys did not reserve exactly one unit")
    cancel(admin_token, winners[0])

    order = order_lifecycle(admin_token, token)
    other_token, _, _ = customer()
    api(f"/orders/{order}", token=other_token, expected=403)
    api(f"/orders/{order}/status", "PATCH", {"status": "paid"}, token, 403)
    body, _ = api("/notifications", token=token)
    notice = next(n for n in body["data"] if n["message"] == f"Your order #{order} was placed successfully.")
    api(f"/notifications/{notice['id']}/read", "PATCH", token=other_token, expected=403)
    print("Admin and ownership restrictions, ETag, stock updates, compensation and concurrent purchase passed.")

    logs = compose("logs", "--no-color", "--since", "10m", "app", "app2", "app3",
                   "haproxy", "inventory", "publisher", *WORKERS, "reverb")
    require(password not in logs and token not in logs, "Canary credential detected in service logs")
    print("Password and JWT canaries were absent from the inspected service logs.")


def backlog():
    token, _, _ = customer()
    product = create_product(admin(), 10)
    before = rabbit_queues().get("emails", {}).get("message_stats", {}).get("ack", 0)
    with stopped(*WORKERS):
        orders = [place(token, [(product, 1)]) for _ in range(3)]
        def queued():
            queues = rabbit_queues()
            if queues.get("emails", {}).get("messages_ready", 0) >= 3:
                return {name: queues[name]["messages_ready"] for name in ("emails", "orders")}
        print("RabbitMQ ready messages with workers stopped:", wait_for(queued, "No real backlog appeared"), flush=True)
        hold = int(os.environ.get("BACKLOG_HOLD_SECONDS", "0"))
        require(0 <= hold <= 60, "BACKLOG_HOLD_SECONDS must be between 0 and 60")
        time.sleep(hold)
    wait_for(lambda: all(caught_mail(order) == 1 and notice_count(token, order) == 1 for order in orders),
             "Workers did not process all real orders")
    def drained():
        queues = rabbit_queues()
        stats = queues.get("emails", {}).get("message_stats", {})
        if (stats.get("ack", 0) >= before + 3 and
                all(queues[name].get("messages", -1) == 0 for name in ("emails", "orders"))):
            return stats["ack"] - before
    print("Queues drained. Email acknowledgements observed:", wait_for(drained, "Missing broker acknowledgements"))

    order = orders[0]
    command = (
        f"$key = DB::table('app_notifications')->where('message', 'Your order #{order} was placed successfully.')->value('event_key');"
        f"App\\Jobs\\PublishOrderEvents::dispatch({order}, null, $key)->onConnection('database')->onQueue('outbox');"
    )
    prior = rabbit_queues()["emails"]["message_stats"]["ack"]
    compose("exec", "-T", "app", "php", "artisan", "tinker", "--execute", command)
    wait_for(lambda: rabbit_queues()["emails"]["message_stats"]["ack"] > prior,
             "Replayed confirmation was not acknowledged")
    require(caught_mail(order) == 1 and notice_count(token, order) == 1, "A replay duplicated order side effects")
    print(f"Order {order} relay replay was acknowledged and retained one email and one notification.")


def inventory_outage():
    token, _, _ = customer()
    product = create_product(admin())
    with stopped("inventory"):
        api("/products")
        place(token, [(product, 1)], expected=503)
        print("Inventory stopped: order returned 503 while catalog remained available.")
    wait_for(lambda: inventory_ready(), "Inventory health did not recover", timeout=30)
    order = place(token, [(product, 1)])
    require(grpc_stock(product) == 9, "Inventory did not resume genuine reservations")
    print(f"Inventory restored: order {order} returned 201 and stock decreased.")


def inventory_ready():
    result = subprocess.run(
        ["docker", "compose", "exec", "-T", "inventory", "python", "healthcheck.py"],
        cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=6,
    )
    return result.returncode == 0


def retry(exhaust=False):
    token, _, _ = customer()
    product = create_product(admin())
    def failed_email_jobs():
        command = "echo DB::table('failed_jobs')->where('connection', 'rabbitmq')->where('queue', 'emails')->pluck('uuid')->implode(PHP_EOL);"
        return set(compose("exec", "-T", "app", "php", "artisan", "tinker", "--execute", command).split())

    prior_failures = failed_email_jobs() if exhaust else set()
    with stopped("mailpit"):
        order = place(token, [(product, 1)])
        def delayed_queue():
            for name, queue in rabbit_queues().items():
                if name.startswith("emails") and name != "emails" and queue.get("messages", 0):
                    return name
            return None
        queue = wait_for(delayed_queue, "The SMTP failure produced no RabbitMQ retry", timeout=30)
        print(f"Order {order}: SMTP failure placed its confirmation in {queue}.", flush=True)
        if exhaust:
            failed = wait_for(lambda: failed_email_jobs() - prior_failures,
                              "Retry exhaustion did not persist a failed job", timeout=85)
            require(len(failed) == 1, "More than one new failed email job appeared")
            failed_id = failed.pop()
            print(f"Order {order}: after retry exhaustion, failed_jobs recorded UUID {failed_id}.", flush=True)
    if exhaust:
        wait_for(lambda: request(MAIL), "Mailpit did not recover", timeout=20)
        compose("exec", "-T", "app", "sh", "-c",
                'php artisan queue:retry "$1" 2>/proc/1/fd/2', "queue-retry", failed_id)
    wait_for(lambda: caught_mail(order) == 1, "The SMTP retry did not deliver the confirmation", timeout=65)
    print(f"Order {order}: one email delivered after Mailpit recovery.")


def realtime():
    token, _, _ = customer()
    product = create_product(admin())
    identity, _ = api("/auth/me", token=token)
    executable = shutil.which("k6") or str(Path.home() / ".local/bin/k6")
    subprocess.run([executable, "run", "--quiet", "scripts/verify-reverb.js"], cwd=ROOT, check=True, timeout=35,
                   env={**os.environ, "TEST_USER_ID": str(identity["data"]["id"]),
                        "TEST_TOKEN": token, "TEST_PRODUCT": str(product),
                        "TEST_REVERB_KEY": ENV["REVERB_APP_KEY"]})


def terminate(signum, frame):
    raise SystemExit(128 + signum)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, terminate)
    checks = {"functional": functional, "backlog": backlog, "inventory-outage": inventory_outage,
              "retry": retry, "retry-exhausted": lambda: retry(exhaust=True), "realtime": realtime, "order": lambda: order_lifecycle(admin(), customer()[0])}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scenario", choices=checks)
    checks[parser.parse_args().scenario]()
