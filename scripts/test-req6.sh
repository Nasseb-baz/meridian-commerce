#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

# Bypass PHPUnit's SQLite override to exercise the guard itself. The internal
# test network also cannot reach MySQL, even if the guard regresses.
log=$(mktemp)
trap 'unlink "$log"' EXIT
if docker compose --profile test run --rm --no-deps \
    -e DB_CONNECTION=mysql -e DB_HOST=db -e DB_DATABASE=ecommerce test \
    php vendor/bin/phpunit --no-configuration --bootstrap vendor/autoload.php \
    --filter test_customer_cannot_view_another_customers_order tests/Feature/OrderSecurityTest.php > "$log" 2>&1
then
    printf '%s\n' 'FAIL: MySQL configuration passed the test guard.' >&2
    exit 1
fi
if ! grep -q 'The suite requires isolated SQLite and gRPC.' "$log"; then
    cat "$log" >&2
    exit 1
fi
printf '%s\n' 'PASS: test guard rejected MySQL before RefreshDatabase.'
make test
docker compose exec -T prometheus promtool check config /etc/prometheus/prometheus.yml
docker compose exec -T prometheus promtool test rules /etc/prometheus/rules.test.yml
docker compose exec -T alertmanager amtool check-config /etc/alertmanager/alertmanager.yml
python3 scripts/requirement6.py verify
