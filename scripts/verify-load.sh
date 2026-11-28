#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/bin:$PATH"
export BASE_URL="http://127.0.0.1:8000"
mode=${1:-load}
folder=.phase1-evidence
mkdir -p "$folder"

case "$mode" in
    load) ;;
    failover)
        trap 'docker compose start app2 >/dev/null; wait || true' EXIT
        trap 'exit 130' INT
        trap 'exit 143' TERM
        ;;
    *) echo 'Use load or failover.' >&2; exit 2 ;;
esac

k6 run --quiet loadtest/k6/req5-failover.js > "$folder/$mode.json" &
load_pid=$!

if [ "$mode" = failover ]; then
    sleep 5
    kill -0 "$load_pid"
    docker compose stop --timeout 3 app2
    sleep 3
    observed=$(
        for request in 1 2 3 4 5 6 7 8 9 10 11 12; do
            curl -fsS --max-time 3 -D - -o /dev/null "$BASE_URL/api/v1/products" |
                awk 'tolower($1) == "x-app-instance:" {gsub(/\r/, "", $2); print $2}'
        done | sort -u
    )
    printf 'Replicas serving while app2 was stopped:\n%s\n' "$observed"
    [ "$observed" = "$(printf 'app1\napp3')" ]
fi

wait "$load_pid"
cat "$folder/$mode.json"

if [ "$mode" = failover ]; then
    jq -e '.http_requests == .expected_requests and .iterations == .expected_requests and .http_failure_rate < 0.05' "$folder/$mode.json" > /dev/null
    docker compose start app2
    tries=0
    while [ "$tries" -lt 20 ]; do
        for request in 1 2 3 4 5 6; do
            curl -fsS --max-time 3 -D - -o /dev/null "$BASE_URL/api/v1/products" |
                awk 'tolower($1) == "x-app-instance:" {gsub(/\r/, "", $2); print $2}'
        done > "$folder/recovered-instances.txt"
        if [ "$(sort -u "$folder/recovered-instances.txt" | wc -l | tr -d ' ')" = 3 ]; then
            printf 'All three replicas recovered.\n'
            exit 0
        fi
        tries=$((tries + 1))
        sleep 1
    done
    echo 'Replica recovery was not observed.' >&2
    exit 1
fi

jq -e '.failed_requests == 0 and .http_requests == .expected_requests and .instances.app1 > 0 and .instances.app2 > 0 and .instances.app3 > 0' "$folder/$mode.json" > /dev/null
