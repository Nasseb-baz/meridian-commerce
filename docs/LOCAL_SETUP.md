# Local development

These are reference notes from the Phase 1 development workstation. For a new installation of the standalone repository, follow the [current README](../README.md).

The verification used branch `requirement-6`, based on upstream `requirement-5` at `f6b654f`. Both development remotes had full history.

| Remote | Repository |
| --- | --- |
| origin | https://github.com/Nasseb-baz/distributed-commerce |
| upstream | https://github.com/rafat-zyadah/distributed-commerce |

## Toolchain

| Tool | Verified version or location |
| --- | --- |
| Apple Command Line Tools and Git | 26.6.0 and Git 2.50.1 |
| VS Code | 1.147.0, Apple Silicon |
| Docker Desktop, Engine and Compose | 4.100.1, 29.9.3 and 5.7.1 with a native ARM64 Linux VM |
| GitHub CLI, k6 and grpcurl | 2.106.0, 2.4.0 and 1.9.4 in ~/.local/bin. Release archive checksums were validated. |
| Host Python, virtualenv, pip and jq | Python 3.9.6, pip 21.2.4 and jq 1.7.1-apple |
| Laravel and PHP | Laravel 11.44.2, PHP 8.2.30, Composer 2.11.3 and PHP gRPC 1.76.0, Redis 6.2.0, PCNTL, sockets, GD, PDO MySQL, PDO SQLite, mbstring and zip in the app image |
| Frontend | Node 22.23.5 and npm 10.9.9 in the assets stage. It runs npm ci with the repository lock and builds Vite assets. |
| Inventory | Python 3.12.16, grpcio and grpcio-tools 1.85.4, protoc 35.1 and Python protobuf 7.36.2 in the inventory image |

A new VS Code workspace terminal includes ~/.local/bin on this Mac. Docker supplies PHP, Composer, Node, the Python service runtime and protobuf tooling. The host Homebrew installation is unnecessary for these commands. MySQL, Redis and RabbitMQ run in containers.

GitHub CLI is authenticated as Nasseb-baz using the macOS keyring. The existing Git credential configuration passed a noninteractive push dry run to origin.

## Daily commands

Run the commands from the repository root.

| Command | Result |
| --- | --- |
| make up | Initialize local secrets when needed, build the app and inventory images, and wait for Compose readiness |
| make seed | Create missing demo accounts/products and seed two real orders for a customer with no orders |
| make health | Check Compose processes and the application readiness endpoint |
| make logs | Follow application, gRPC, publisher and worker logs |
| make stop | Stop services while keeping the named volumes |
| make test | Run PHPUnit against in-memory SQLite and a temporary gRPC sidecar on an isolated Docker network |
| make verify | Run live REST, authorization, stock, cache and credential-log checks |
| make order | Place, verify and cancel a real order, including local email and notification |
| make realtime | Subscribe to a private channel and verify live delivery from a genuine order |
| make load | Run the repository's 500-request k6 scenario |
| make failover | Stop app2 during the same load test and verify recovery |
| make backlog | Stop the three RabbitMQ workers, place three orders, then verify drain and replay protection |
| make queue-retry | Stop local SMTP, observe delayed redelivery, then restore Mailpit |
| python3 scripts/phase1.py retry-exhausted | Let a real confirmation exhaust its retries, restore Mailpit and recover the failed job |
| make inventory-outage | Verify the order API returns 503 while inventory is down and succeeds after restart |

Set BACKLOG_HOLD_SECONDS to any number from 0 through 60 to keep the three-order backlog visible during a demonstration. Keep the failure demonstrations sequential. Their cleanup restarts services even when assertions fail. Verify the result with make health.

## Access and data

| Interface | Address |
| --- | --- |
| Storefront and admin dashboard | http://localhost:8000/dashboard |
| REST | http://localhost:8000/api/v1 |
| OpenAPI viewer | http://localhost:8000/docs/index.html |
| Liveness and readiness | http://localhost:8000/up and http://localhost:8000/ready |
| RabbitMQ management | http://localhost:15672, user commerce |
| Mailpit | http://localhost:8025 |
| WebSocket | Same host and port as the dashboard. HAProxy forwards WebSocket upgrades at /app/ to Reverb. |

After make seed, log in with admin@demo.com or customer@demo.com. Read DEMO_ADMIN_PASSWORD or DEMO_CUSTOMER_PASSWORD from the ignored local .env in VS Code. RABBITMQ_PASSWORD is in the same file. Keep .env local and preserve it across restarts because the database and RabbitMQ initialize their users from these values. SMTP goes to Mailpit on the private Docker network.

The same app image serves three independent replicas behind HAProxy. Workers share RabbitMQ and MySQL. Inventory SQLite, both MySQL servers, Redis AOF, RabbitMQ, captured mail and product images use named volumes. The default startup migrator runs the base schemas. Use the following to apply the optional Requirement 3 performance indexes to a fresh environment.

    docker compose exec -T app php artisan migrate --path=database/migrations/performance --force

## Troubleshooting

- A 503 from /ready means the app could not verify MySQL primary or Redis. Check make health and recent application logs.
- An order-specific 503 can indicate an inventory outage while catalog reads remain available. Check the inventory health and logs.
- If an existing MySQL or RabbitMQ volume was created with another password, restore the matching local .env values before restarting. Compose credentials are applied during first-time initialization.
- If one-off services stop with an error, inspect docker compose logs app-migrate replica-setup. Exit 0 is expected for those services.
- If .env contains old demo account settings, demo:seed preserves existing account passwords. Use the password already assigned to each account.
- If any Compose fault demonstration is interrupted externally, use docker compose start app2 inventory mailpit worker1 worker2 worker3 and then make health.
- Read [test results](BASELINE_TEST_RESULTS.md) and the [Requirement 6 handoff](REQUIREMENT_6_HANDOFF.md).
