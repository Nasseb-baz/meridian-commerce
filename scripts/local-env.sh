#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

umask 077
if [ ! -e .env ]; then
    (
        set -C
        awk '!/^(APP_KEY|APP_DEBUG|APP_URL)=/' .env.example
        printf '\nAPP_KEY=base64:%s\n' "$(openssl rand -base64 32)"
        printf 'APP_DEBUG=false\nAPP_URL=http://localhost:8000\n'
        for key in JWT_SECRET DB_PASSWORD MYSQL_ROOT_PASSWORD RABBITMQ_PASSWORD REVERB_APP_ID REVERB_APP_KEY REVERB_APP_SECRET; do
            printf '%s=%s\n' "$key" "$(openssl rand -hex 24)"
        done
        printf 'REPLICATION_PASSWORD=%s\n' "$(openssl rand -hex 16)"
    ) > .env
    printf 'Created local .env.\n'
fi

for key in DEMO_ADMIN_PASSWORD DEMO_CUSTOMER_PASSWORD PERF_ADMIN_PASSWORD PERF_CUSTOMER_PASSWORD; do
    if ! grep -q "^$key=" .env; then
        printf '%s=%s\n' "$key" "$(openssl rand -hex 20)" >> .env
    fi
done
