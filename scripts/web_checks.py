"""Measured catalog and inventory fixtures for the browser demo."""
import sys
import time
import uuid

import phase1 as commerce
import requirement6 as observation


def inventory():
    start = time.time_ns()
    admin = commerce.admin()
    token, _, _ = commerce.customer()
    request_id = str(uuid.uuid4())
    created, _ = commerce.api(
        "/products", "POST", {"name": "Inventory demo " + request_id[:8],
                             "category": "Diagnostics", "price": 12.5, "stock": 10},
        admin, 201, {"X-Correlation-ID": request_id},
    )
    product = created["data"]["id"]
    result = {"product_id": product, "stock": [], "rpc": []}

    def sample(stage, expected):
        begin = time.perf_counter()
        count = commerce.grpc_stock(product)
        elapsed = (time.perf_counter() - begin) * 1000
        commerce.require(count == expected, f"{stage}: expected {expected}, got {count}")
        result["stock"].append({"stage": stage, "units": count, "elapsed_ms": round(elapsed, 2)})
        print(f"GetStock {stage}: {count} units ({elapsed:.1f} ms including Docker exec)", flush=True)

    sample("after SetStock", 10)
    order_id, reserved = observation.order(token, product, 2)
    sample("after ReserveStock", 8)
    _, rejected = observation.order(token, product, 100, expected=422)
    sample("after rejected reservation", 8)
    _, headers = commerce.api(f"/orders/{order_id}/status", "PATCH", {"status": "cancelled"}, admin)
    released = headers["X-Correlation-ID"]
    sample("after ReleaseStock", 10)
    for method, correlation, code in (
        ("SetStock", request_id, 0), ("ReserveStock", reserved, 0),
        ("ReserveStock", rejected, 9), ("ReleaseStock", released, 0),
    ):
        def match():
            return next((row for row in observation.trace_events(correlation, start)
                         if row["service"] == "inventory" and row.get("rpc") == method
                         and row.get("grpc_code") == code), None)

        row = commerce.wait_for(match, f"Waiting for {method} in Loki", 30)
        result["rpc"].append({key: row[key] for key in ("rpc", "grpc_code", "duration_ms", "correlation_id")})
        print(f"{method}: gRPC {code}, {row['duration_ms']} ms, {correlation}", flush=True)
    commerce.api(f"/products/{product}/status", "PATCH", {"status": "inactive"}, admin)
    observation.evidence("inventory-web", result)


def cache():
    admin = commerce.admin()
    product = commerce.create_product(admin)
    endpoint = f"/products/{product}"

    def hits():
        output = commerce.compose("exec", "-T", "redis", "redis-cli", "INFO", "stats")
        return int(next(line.split(":")[1] for line in output.splitlines() if line.startswith("keyspace_hits:")))

    def read():
        start = time.perf_counter()
        _, response = commerce.api(endpoint)
        return response["ETag"], round((time.perf_counter() - start) * 1000, 2)

    cold_tag, cold_ms = read()
    before = hits()
    warm_tag, warm_ms = read()
    hit_delta = hits() - before
    commerce.require(cold_tag == warm_tag and hit_delta > 0, "No observed Redis hit for the warm catalog read")
    commerce.api(endpoint, expected=304, headers={"If-None-Match": warm_tag})
    commerce.api(endpoint, "PUT", {"stock": 7}, admin)
    updated, headers = commerce.api(endpoint, headers={"If-None-Match": warm_tag})
    commerce.require(headers["ETag"] != warm_tag and updated["data"]["stock"] == 7, "Stale catalog read after write")
    routing = commerce.compose(
        "exec", "-T", "app", "php", "artisan", "tinker", "--execute",
        r"echo (app(App\Support\Replication\ReadRouter::class)->readConnection() ?? 'mysql');"
        r" echo ' / '.DB::connection()->getName();",
    ).strip()
    commerce.require(routing == "mysql_replica / mysql", "Expected reads on the replica and writes on the primary")
    read_only = commerce.compose(
        "exec", "-T", "app", "php", "artisan", "tinker", "--execute",
        "echo DB::selectOne('SELECT @@global.read_only AS state')->state.' / '."
        "DB::connection('mysql_replica')->selectOne('SELECT @@global.read_only AS state')->state;",
    ).strip()
    commerce.require(read_only == "0 / 1", "Primary or replica role is incorrect")
    commerce.require(commerce.grpc_stock(product) == 7, "Catalog write did not reach authoritative inventory")
    commerce.api(f"{endpoint}/status", "PATCH", {"status": "inactive"}, admin)
    print(f"Cold {cold_ms} ms, warm {warm_ms} ms, Redis keyspace hits +{hit_delta}.")
    print("Read route: mysql_replica. Default write route: mysql. Read-only: primary 0, replica 1.")
    print("ETag: HTTP 304 before write, HTTP 200 after.")
    observation.evidence("cache-web", {"cold_ms": cold_ms, "warm_ms": warm_ms, "keyspace_hit_delta": hit_delta,
                                      "etag_before_status": 304, "etag_after_status": 200, "routing": routing,
                                      "read_only": {"mysql": 0, "mysql_replica": 1}})


if __name__ == "__main__":
    {"inventory": inventory, "cache": cache}[sys.argv[1]]()
