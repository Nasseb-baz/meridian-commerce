.PHONY: up stop health logs seed test verify load failover backlog order inventory-outage queue-retry

up:
	./scripts/local-env.sh
	docker compose build app inventory
	docker compose up -d --no-build --wait --wait-timeout 150

stop:
	docker compose stop

health:
	docker compose ps -a
	curl -fsS http://127.0.0.1:8000/ready
	@printf '\n'

logs:
	docker compose logs --tail 30 -f app app2 app3 inventory publisher worker1 worker2 worker3

seed:
	docker compose exec -T app php artisan demo:seed

test:
	docker compose --profile test up -d --wait --wait-timeout 45 inventory-test
	@trap 'docker compose --profile test stop inventory-test >/dev/null' EXIT; \
	  docker compose --profile test run --rm --no-deps test

verify:
	python3 scripts/phase1.py functional

order:
	python3 scripts/phase1.py order

backlog:
	python3 scripts/phase1.py backlog

inventory-outage:
	python3 scripts/phase1.py inventory-outage

queue-retry:
	python3 scripts/phase1.py retry

load:
	./scripts/verify-load.sh load

failover:
	./scripts/verify-load.sh failover

.PHONY: realtime
realtime:
	python3 scripts/phase1.py realtime

.PHONY: start monitoring test-req6 demo-load demo-replica-failure demo-queue-alert demo-error-alert demo-trace demo-security demo-reset

start: up

monitoring:
	docker compose up -d prometheus alertmanager loki alloy grafana
	@printf '%s\n' 'Grafana  http://localhost:3000/d/commerce-req6' 'Prometheus  http://localhost:9090/targets' 'Alertmanager  http://localhost:9093' 'Mailpit  http://localhost:8025'

test-req6:
	./scripts/test-req6.sh

demo-load:
	python3 scripts/requirement6.py load

demo-replica-failure:
	python3 scripts/requirement6.py replica

demo-queue-alert:
	python3 scripts/requirement6.py queue

demo-error-alert:
	python3 scripts/requirement6.py errors

demo-trace:
	python3 scripts/requirement6.py trace

demo-security:
	python3 scripts/requirement6.py security

demo-reset:
	docker compose up -d --no-build --wait --wait-timeout 150
	$(MAKE) health

.PHONY: web-demo-start web-demo-stop web-demo-all

web-demo-start:
	python3 scripts/demo_runner.py start

web-demo-stop:
	python3 scripts/demo_runner.py stop

web-demo-all:
	@evidence="$(CURDIR)/.demo-runtime/evidence/manual-$$(date -u +%Y%m%dT%H%M%SZ)"; \
	  export COMMERCE_EVIDENCE_DIR="$${COMMERCE_EVIDENCE_DIR:-$$evidence}"; \
	  mkdir -p "$$COMMERCE_EVIDENCE_DIR" && \
	  $(MAKE) -j1 test-req6 demo-load demo-replica-failure demo-queue-alert demo-error-alert demo-trace demo-security && \
	  python3 scripts/requirement6.py retry
