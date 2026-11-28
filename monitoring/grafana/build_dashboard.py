"""Generate the provisioned Grafana dashboard from panel and query definitions."""
import json
from pathlib import Path

PROM = {"type": "prometheus", "uid": "commerce-prometheus"}
LOKI = {"type": "loki", "uid": "commerce-loki"}
RESPONSES = 'commerce_http_responses_total{job="laravel"}'
ERRORS = 'commerce_http_responses_total{job="laravel",status_class="5xx"}'
BUCKETS = 'commerce_http_request_duration_seconds_bucket{job="laravel"}'
QUEUE_JOB = 'job="rabbitmq-queues"'

panels = []
y = 0
x = 0


def section(title):
    global y, x
    panels.append({"id": len(panels) + 1, "title": title, "type": "row",
                   "gridPos": {"x": 0, "y": y, "w": 24, "h": 1}, "collapsed": False, "panels": []})
    y += 1
    x = 0


def panel(title, query, unit, width, description, kind="timeseries", height=7, legend="",
          thresholds=None):
    global x, y
    thresholds = thresholds or [{"color": "green", "value": None}]
    queries = [(query, legend)] if isinstance(query, str) else query
    targets = [{"refId": chr(ord('A') + i), "expr": expr, "legendFormat": name, "datasource": PROM,
                "range": kind != "stat", "instant": kind == "stat"} for i, (expr, name) in enumerate(queries)]
    options = ({"reduceOptions": {"calcs": ["lastNotNull"], "values": False},
                "colorMode": "value", "graphMode": "none", "textMode": "value_and_name" if legend else "value"} if kind == "stat" else
               {"legend": {"displayMode": "list", "placement": "bottom"},
                "tooltip": {"mode": "multi"}})
    panels.append({"id": len(panels) + 1, "title": title, "type": kind, "datasource": PROM,
                   "description": description, "gridPos": {"x": x, "y": y, "w": width, "h": height},
                   "targets": targets, "options": options, "fieldConfig": {
                       "defaults": {"unit": unit, "min": 0, "noValue": "No data",
                                    "thresholds": {"mode": "absolute", "steps": thresholds}}, "overrides": []}})
    x += width
    if x == 24:
        x = 0
        y += height


section("System overview")
panel("Replicas up / 3", 'sum(up{job="laravel"})', "none", 4,
      "Direct Prometheus scrape status for the three Laravel services.", "stat", 4,
      thresholds=[{"color": "red", "value": None}, {"color": "green", "value": 3}])
panel("Requests/s", "commerce:http_requests:rate1m", "reqps", 4,
      "Completed Laravel HTTP requests. Routine probes and scraping are excluded.", "stat", 4)
panel("Fleet p95", f"histogram_quantile(0.95, sum by (le) (rate({BUCKETS}[1m])))",
      "s", 4, "95th percentile from the combined duration histogram.", "stat", 4)
panel("HTTP 5xx", "commerce:http_5xx:ratio1m", "percentunit", 4,
      "Server responses divided by all Laravel responses in one minute. No data when traffic is zero.",
      "stat", 4, thresholds=[{"color": "green", "value": None}, {"color": "red", "value": 0.05}])
panel("Emails ready", 'rabbitmq_detailed_queue_messages_ready{queue="emails",job="rabbitmq-queues"}',
      "short", 4, "Ready confirmations. More than two for 30 seconds opens the backlog alert.",
      "stat", 4, thresholds=[{"color": "green", "value": None}, {"color": "orange", "value": 3}])
panel("Firing alerts", 'sum(ALERTS{alertstate="firing"}) or (0 * sum(up{job="prometheus"} == 1))',
      "short", 4, "Firing Prometheus rules. Alertmanager handles delivery and recovery.", "stat", 4,
      thresholds=[{"color": "green", "value": None}, {"color": "red", "value": 1}])

section("Replica traffic and availability")
rate = f"sum by (instance) (rate({RESPONSES}[$__rate_interval]))"
count = f"sum by (instance) (increase({RESPONSES}[$__range]))"
panel("Replica requests per second", rate, "reqps", 12,
      "Counts come from each replica's own Redis namespace.", legend="{{instance}}")
panel("Replica availability", 'up{job="laravel"}', "none", 12,
      "1 means scrape success. 0 means the target did not respond successfully.", legend="{{instance}}")
panel("Requests in selected range", count, "short", 12,
      "Prometheus estimates the increase and handles counter resets.", "stat", 4, "{{instance}}")
panel("Traffic share of selected range", f"{count} / scalar(sum(increase({RESPONSES}[$__range])))",
      "percentunit", 12, "Requests handled by each replica divided by fleet requests.",
      "stat", 4, "{{instance}}")

section("Performance")
panel("Fleet p95 response time",
      f"histogram_quantile(0.95, sum by (le) (rate({BUCKETS}[$__rate_interval])))",
      "s", 12, "Sum histogram bucket rates before calculating p95.", legend="p95")
panel("p95 response time per replica",
      f"histogram_quantile(0.95, sum by (instance, le) (rate({BUCKETS}[$__rate_interval])))",
      "s", 12, "Server-side handling duration grouped by the scrape target.", legend="{{instance}}")

section("Server errors")
panel("5xx responses in selected range", f"sum(increase({ERRORS}[$__range]))",
      "short", 8, "Actual server-side errors from Laravel. Proxy-only failures are recorded by k6.",
      "stat", 4, thresholds=[{"color": "green", "value": None}, {"color": "red", "value": 1}])
panel("5xx per replica per second", f"sum by (instance) (rate({ERRORS}[$__rate_interval]))",
      "reqps", 16, "Server error throughput per replica.", height=4, legend="{{instance}}")
panel("HTTP 5xx percentage", "commerce:http_5xx:ratio1m", "percentunit", 12,
      "The series is absent when the one-minute traffic rate is zero.", legend="Fraction of HTTP responses")
panel("Fleet throughput by status", f"sum by (status_class) (rate({RESPONSES}[$__rate_interval]))",
      "reqps", 12, "5xx is shown separately from 4xx client responses.", legend="{{status_class}}")

section("RabbitMQ")
panel("Total queue depth by queue", f'rabbitmq_detailed_queue_messages{{{QUEUE_JOB}}}', "short", 12,
      "Total includes ready and unacknowledged messages. The scrape selects emails and orders.",
      legend="{{queue}}")
panel("Ready and unacknowledged", [
    (f'rabbitmq_detailed_queue_messages_ready{{{QUEUE_JOB}}}', "{{queue}} ready"),
    (f'rabbitmq_detailed_queue_messages_unacked{{{QUEUE_JOB}}}', "{{queue}} unacknowledged")],
      "short", 12, "Ready messages wait for delivery. Unacknowledged messages are in progress.")
panel("Push consumers", f'rabbitmq_detailed_queue_consumers{{{QUEUE_JOB}}}', "short", 12,
      "AMQP push-consumer registrations. The Laravel workers use basic.get polling and normally show zero here.",
      legend="{{queue}}")
panel("Polling and acknowledgements", [
    (f'rate(rabbitmq_detailed_queue_get_empty_total{{{QUEUE_JOB}}}[$__rate_interval])'
     f' + rate(rabbitmq_detailed_queue_get_ack_total{{{QUEUE_JOB}}}[$__rate_interval])', "{{queue}} polls"),
    (f'rate(rabbitmq_detailed_queue_messages_acked_total{{{QUEUE_JOB}}}[$__rate_interval])',
     "{{queue}} acknowledgements")], "ops", 12,
      "Empty and successful basic.get calls measure real polling. Acknowledgements measure completed delivery.")

section("Order logs")
panels.append({
    "id": len(panels) + 1, "title": "Order journey by Correlation ID", "type": "logs",
    "description": "Enter an ID returned by make demo-trace to follow the same order across Laravel, inventory, the publisher and workers.",
    "datasource": LOKI, "gridPos": {"x": 0, "y": y, "w": 24, "h": 13},
    "targets": [{"refId": "A", "datasource": LOKI, "queryType": "range", "direction": "forward",
                 "expr": '{environment="local"} | json | correlation_id != "" | correlation_id =~ "^${correlation_id:regex}$" '
                         '| line_format "{{.service}}/{{.instance}} {{.level}} {{.event}}{{if .order_id}} order={{.order_id}}{{end}} {{.message}}"'}],
    "options": {"showTime": True, "showLabels": True, "enableLogDetails": True, "sortOrder": "Ascending",
                "wrapLogMessage": True, "dedupStrategy": "none"},
})

dashboard = {
    "uid": "commerce-req6", "title": "Distributed Commerce — Requirement 6 Observability",
    "description": "Live Laravel, RabbitMQ and order correlation for the local commerce stack.",
    "tags": ["distributed-commerce", "requirement-6"], "schemaVersion": 39, "version": 1,
    "refresh": "5s", "time": {"from": "now-10m", "to": "now"}, "timezone": "browser",
    "timepicker": {"refresh_intervals": ["5s", "10s", "30s", "1m"]},
    "links": [
        {"title": "Alertmanager", "type": "link", "url": "http://localhost:9093", "targetBlank": True},
        {"title": "RabbitMQ", "type": "link", "url": "http://localhost:15672", "targetBlank": True},
        {"title": "Mailpit", "type": "link", "url": "http://localhost:8025", "targetBlank": True},
    ],
    "templating": {"list": [{"name": "correlation_id", "label": "Correlation ID", "type": "textbox",
                             "query": "", "current": {"text": "", "value": ""}}]},
    "panels": panels,
}
output = Path(__file__).parent / "dashboards" / "commerce-req6.json"
output.write_text(json.dumps(dashboard, ensure_ascii=False, indent=2) + "\n")
