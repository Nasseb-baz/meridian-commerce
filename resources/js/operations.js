import { badge, button, crumb, empty, error, esc, external, icon, loading, metrics, number, panel, table, when } from './ui';

const activeStates = ['Queued', 'Running', 'Recovering'];
const requirements = [
    ['REST API and authorization', 'Authenticate and enforce access, validation, and order ownership.', 'Laravel REST, JWT, role middleware and policies.'],
    ['Inventory service', 'Keep inventory authoritative through reservation, cancellation, and dependency outage.', 'Python gRPC, SQLite, Laravel inventory integration.'],
    ['Caching and read scaling', 'Validate catalog caching, conditional reads, replication, and query performance.', 'Redis, ETag, MySQL GTIDs, read routing and PHPUnit.'],
    ['Asynchronous messaging', 'Publish real order work, process it reliably, and deliver private updates.', 'Transactional outbox, RabbitMQ, three workers, Mailpit and Reverb.'],
    ['Load balancing and failover', 'Distribute the existing load workload and measure a controlled replica interruption.', 'HAProxy round-robin, three Laravel replicas and k6.'],
    ['Monitoring and observability', 'Measure traffic and dependencies, exercise alerts and trace business events.', 'Prometheus, Grafana, Alertmanager, Alloy, Loki and correlation IDs.'],
];
const eventTitles = {
    'http.request_received': 'Laravel received the request',
    'inventory.reservation_started': 'Inventory reservation started',
    'inventory.reserve_started': 'Inventory reservation started',
    'order.inventory_reservation_started': 'Inventory reservation started',
    'inventory.rpc_completed': 'Inventory gRPC processed the request',
    'order.persisted': 'Order persisted',
    'outbox.event_created': 'Transactional outbox event created',
    'outbox.event_received': 'Publisher processed the event',
    'rabbitmq.message_published': 'RabbitMQ message published',
    'job.received': 'Worker received the message',
    'notification.created': 'Notification created',
    'mail.processed': 'Email processed',
    'job.completed': 'Worker completed the job',
};
const tools = [
    ['Grafana dashboard', '3000/d/commerce-req6'], ['Prometheus targets', '9090/targets'],
    ['Alertmanager', '9093/'], ['RabbitMQ management', '15672/'], ['Mailpit', '8025/'],
];
const resources = indices => `<div class="resources">${indices.map(index => external(...tools[index])).join('')}</div>`;
const runActive = run => activeStates.includes(run?.state);
const percent = value => value == null ? '—' : number(value * 100, 2) + '%';
const scalar = (m, key) => m[key]?.[0]?.value;
const total = values => values == null ? null : values.reduce((sum, { value }) => sum + value, 0);
const labels = values => Object.fromEntries((values || []).map(({ label, value }) => [label, value]));
const bullets = value => esc(value).replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)');
const finish = run => run.finished_at || run.started_at || run.created_at;

function bars(series, max = Math.max(1, ...series.map(item => item[1]))) {
    if (!series.length) return empty('No measured samples');
    return `<div class="bars">${series.map(([label, value, shown, color]) => {
        const width = value == null ? 0 : Math.min(100, Math.max(0, value * 100 / max));
        return `<div class="bar-row"><span>${esc(label)}</span><span class="bar-track" aria-hidden="true"><span class="bar-fill ${color || ''}" style="width:${width}%"></span></span><strong>${shown || number(value, 2)}</strong></div>`;
    }).join('')}</div>`;
}

function traceTable(records, detailed) {
    const columns = ['Time', 'Service / instance', 'Observed event', 'Order ID', 'Correlation ID'];
    return table(columns, records.map(record => [
        `<time datetime="${esc(record.timestamp)}" title="${esc(record.timestamp)}">${esc(new Date(record.timestamp).toLocaleTimeString('en-GB', { hour12: false, fractionalSecondDigits: 3 }))}</time>`,
        `<strong>${esc(record.service)}</strong><small>${esc(record.instance)}</small>`,
        detailed ? `<strong>${esc((record.event === 'inventory.rpc_requested' && record.rpc === 'ReserveStock' ? 'Inventory reservation started' : eventTitles[record.event] || record.event))}</strong><small>${esc(record.event)}${record.rpc ? ' · ' + esc(record.rpc) + ' / gRPC ' + number(record.grpc_code) : ''}</small>` : esc(record.event),
        record.order_id == null ? '—' : '#' + number(record.order_id),
        `<code>${esc(record.correlation_id || '—')}</code>`,
    ]), detailed ? 'Chronological order trace' : 'Recent structured logs');
}

function monitoringContent(summary) {
    const { metrics: m, rules, recent_transitions, active_alerts } = summary;
    const counts = labels(m.requests);
    const replicaP95 = labels(m.replica_p95);
    const errors = labels(m.errors);
    const requestTotal = total(m.requests);
    const replicaRows = (m.replicas || []).map(({ label, value }) => [
        esc(label), badge(value === 1 ? 'Up' : 'Down'), number(counts[label]),
        requestTotal ? percent((counts[label] || 0) / requestTotal) : '—',
        replicaP95[label] == null ? '—' : number(replicaP95[label] * 1000, 2) + ' ms', number(errors[label]),
    ]);
    const queueNames = [...new Set([...(m.queue_depth || []), ...(m.queue_ready || [])].map(sample => sample.label))].sort();
    const queueFields = ['queue_depth', 'queue_ready', 'queue_unacked', 'queue_consumers', 'polling', 'acknowledgements'].map(field => labels(m[field]));
    return `<div class="status-line"><span>Updated ${esc(when(summary.sampled_at))} · every 10 seconds on this page</span><span>RabbitMQ scrape ${badge(scalar(m, 'broker') === 1 ? 'Up' : scalar(m, 'broker') === 0 ? 'Down' : 'Unavailable')}</span></div>
    ${m.replicas == null ? error('Prometheus data is unavailable.') : ''}
    ${metrics([
        ['Request rate', number(scalar(m, 'throughput'), 2), 'Requests/s · 1 minute', 'pulse'],
        ['Overall p95', scalar(m, 'p95') == null ? '—' : number(scalar(m, 'p95') * 1000, 2) + ' ms', 'Laravel handling · 1 minute', 'chart'],
        ['HTTP 5xx', number(total(m.errors)), 'Prometheus estimate · 15 minutes', 'orders'],
        ['HTTP 5xx rate', percent(scalar(m, 'error_ratio')), '1-minute request ratio', 'pulse'],
    ])}
    <div class="two-columns">${panel('Laravel replicas', table(['Target', 'Health', 'Requests', 'Traffic', 'p95', '5xx'], replicaRows), '<small>Round-robin · 15-minute counts</small>')}
    ${panel('Replica traffic distribution', bars((m.requests || []).map(({ label, value }) => [label, value, requestTotal ? percent(value / requestTotal) + ' · ' + number(value) : '0']), requestTotal || 1))}</div>
    ${panel('RabbitMQ queues', m.queue_depth == null ? error('Detailed queue metrics unavailable.') : table(['Queue', 'Depth', 'Ready', 'Unacked', 'Consumers', 'Polls/s', 'ACKs/s'], queueNames.map(name => [esc(name), ...queueFields.map(field => number(field[name], 2))])),
        resources([3]))}
    <div class="two-columns">${panel('Prometheus alert rules', rules == null ? error('Rule data unavailable.') : table(['Rule', 'State', 'Summary'], rules.map(rule => [esc(rule.name), badge(rule.state), esc(rule.summary)])))}
    ${panel('Active Alertmanager alerts', active_alerts == null ? error('Alertmanager unavailable.') : active_alerts.length ? table(['Alert', 'Target', 'State', 'Since'], active_alerts.map(alert => [esc(alert.name), esc(alert.instance || '—'), badge(alert.state), esc(when(alert.since))])) : empty('No active alerts'), resources([2]))}</div>
    ${panel('Recent alert transitions', recent_transitions == null ? error('Alert samples unavailable.') : recent_transitions.length
        ? table(['Time', 'Alert', 'Target', 'Sample'], recent_transitions.map(row => [esc(when(row.at)), esc(row.name), esc(row.target || '—'), badge(row.state)]))
        : empty('No transitions in the last 15 minutes'), '<small>Sampled from Prometheus</small>')}`;
}

function k6Evidence(payload) {
    const data = payload.k6;
    const description = payload.down
        ? `<div class="callout"><p>HAProxy can briefly route requests to app2 before its readiness checks mark it down. The proxy has zero retries. Order POST requests are never replayed automatically.</p></div>
        ${table(['Target', 'During interruption', 'After recovery'], [...new Set([...Object.keys(payload.down), ...Object.keys(payload.restored || {})])].map(name => [
            esc(name), badge(payload.down[name] === 1 ? 'Up' : 'Down'), badge(payload.restored?.[name] === 1 ? 'Up' : 'Down'),
        ]))}` : '';
    return metrics([
        ['Requests', number(data.http_requests), 'k6', 'chart'], ['Successful', number(data.successful_requests), 'HTTP 200', 'check'],
        ['Failed', number(data.failed_requests), percent(data.http_failure_rate) + ' of requests', 'pulse'],
        ['Throughput', number(data.requests_per_second, 2), 'Requests/s', 'pulse'],
        ['Average latency', number(data.avg_ms, 2), 'ms · client-side', 'chart'], ['p95 latency', number(data.p95_ms, 2), 'ms · client-side', 'chart'],
        ['p99 latency', number(data.p99_ms, 2), 'ms · client-side', 'chart'],
    ]) + panel('Traffic by replica', bars(Object.entries(data.instances || {}).map(([label, value]) => [
        label === 'unknown' ? 'No app header' : label, value, number(value) + ' · ' + percent(value / (data.http_requests || 1)),
    ]), data.http_requests || 1)) + description;
}

function evidencePanel(name, payload) {
    let content = payload.k6 ? k6Evidence(payload) : '';
    if (payload.transitions) {
        content += panel('Observed alert transitions', `<ol class="timeline-list">${payload.transitions.map((transition, index) => `<li>${badge(index && transition.state === 'inactive' ? 'Resolved' : transition.state)}<small>${esc(when(transition.timestamp))}</small></li>`).join('')}</ol>` +
            (payload.notifications ? `<p class="muted">Mailpit notifications · ${Object.keys(payload.notifications).length}</p>` : ''));
    }
    if (name === 'alert-queue') content += panel('Ready messages', bars([['Before', payload.ready_normal], ['Workers paused', payload.ready_during], ['Workers restored', payload.ready_after]]));
    if (name === 'alert-errors') content += panel('Server errors and recovery', metrics([
        ['HTTP 503', number(payload.http_503), 'Authenticated order attempts'], ['HTTP 5xx', percent(payload.prometheus_5xx_ratio), 'At firing'],
        ['Recovered order', number(payload.recovered_order), 'HTTP ' + number(payload.recovery_http_status)],
    ]));
    if (name === 'cache-web') content += panel('Catalog measurements', bars([['Cold read', payload.cold_ms], ['Warm read', payload.warm_ms]].map(([label, value]) => [label, value, number(value, 2) + ' ms'])) +
        `<p class="muted">Redis keyspace hits +${number(payload.keyspace_hit_delta)} · HTTP ${number(payload.etag_before_status)} then ${number(payload.etag_after_status)} · ${esc(payload.routing)}</p>`);
    if (name === 'inventory-web') {
        content += panel('Authoritative inventory', bars(payload.stock.map(item => [item.stage, item.units])) +
            table(['RPC', 'gRPC code', 'Server ms', 'Correlation ID'], payload.rpc.map(item => [esc(item.rpc), number(item.grpc_code),
                number(item.duration_ms, 3), button('Trace', 'trace-link', `data-value="${esc(item.correlation_id)}"`) + ` <code>${esc(item.correlation_id)}</code>`])));
    }
    if (name.endsWith('-trace')) {
        const entries = payload.orders || [payload];
        content += panel('Real order traces', table(['Order', 'Correlation ID', 'Logs'], entries.map(order => [
            '#' + number(order.order_id), `<code>${esc(order.correlation_id)}</code>`,
            button('Search logs', 'trace-link', `data-value="${esc(order.correlation_id)}"`),
        ])));
    }
    if (name === 'security') {
        content += panel('Credential match counts', table(['Source', 'Rows', 'Password', 'JWT', 'Other'],
            Object.entries(payload.matches_by_category || {}).map(([source, category]) => [esc(source), number(payload.log_rows?.[source]),
                number(category.password), number(category.jwt), number(category.other)])) + `<p class="muted">${esc((payload.observed_events || []).join(' · '))}</p>`);
    }
    return content + `<details><summary>Measured evidence · ${esc(name)}</summary><pre>${esc(JSON.stringify(payload, null, 2))}</pre></details>`;
}

export function operations({ api, confirmAction, dialog, render, getPage, openDialog, toPage, toast }) {
    let demo, archive, summary, runId, selectedRun, logCorrelation = '', timer;
    let resultFilters = {};
    let latestDemoMetrics = 0;
    let liveTraceUntil = 0;
    let logRequest = 0;
    const latest = test => demo?.runs.find(run => run.test === test);
    const testName = id => demo?.tests.find(test => test.id === id)?.title || id;

    function runContent(run) {
        const elapsed = run.duration_seconds ?? (run.started_at ? (Date.now() - Date.parse(run.started_at)) / 1000 : null);
        return `<div class="run-header"><h2>${esc(testName(run.test))}</h2>${badge(run.state)}</div>
            <div class="run-body"><p class="run-message"><strong>${esc(run.stage)}</strong> · ${number(elapsed, 1)} s · ${esc(when(finish(run)))}</p>
            ${runActive(run) ? `<progress aria-label="Execution progress" max="${Math.max(1, Number(run.total_steps))}" value="${Math.max(0, Number(run.steps.length))}"></progress>
            <p class="run-message">Stage ${number(run.current_step)} of ${number(run.total_steps)} · ${esc(run.recovery || 'Service recovery is checked after each step.')}</p>
            ${button('Cancel run', 'cancel-run', `data-run="${esc(run.id)}"`, 'danger-btn')}` : `<p class="run-message">${esc(run.recovery || '')}</p>`}
            ${run.steps.map((step, index) => `<div><div class="run-header"><strong>${esc(testName(step.test))}</strong> ${badge(step.passed ? 'Passed' : run.state === 'Cancelled' ? 'Cancelled' : 'Failed')}</div>
            ${Object.entries(step.evidence || {}).map(([key, value]) => evidencePanel(key, value)).join('')}</div>`).join('')}
            <details data-output ${runActive(run) ? 'open' : ''}><summary>Technical output · ${number(run.output?.length || 0)} lines</summary><pre data-output-text>${esc((run.output || []).join('\n') || 'Waiting for command output…')}</pre></details></div>`;
    }

    function testCard(test, busy) {
        const record = latest(test.id);
        return `<article class="test-card" id="test-${esc(test.id)}"><div><h3>${esc(test.title)}</h3><span data-test-state="${esc(test.id)}">${badge(record?.state || 'Not Run')}</span></div>
            <p>${esc(test.description)}</p><p><strong>Expected</strong> · ${esc(test.expected)}</p>
            ${test.disruptive ? '<small>Controlled local service interruption</small>' : ''}
            ${!demo.runner_available ? `<p><code>${esc(test.command)}</code></p>` : ''}
            <footer>${button('Run Test', 'run-test', `data-test="${esc(test.id)}" aria-label="${esc(test.title === 'Run Live Load Test' ? test.title : 'Run ' + test.title)}" ${busy || !demo.runner_available ? 'disabled' : ''}`, 'primary')}
            ${record ? button('View result', 'view-run', `data-run="${esc(record.id)}"`) : ''}
            <small>${record ? esc(when(finish(record))) + (record.duration_seconds != null ? ' · ' + number(record.duration_seconds, 1) + ' s' : '') : 'Awaiting first run'}</small></footer></article>`;
    }

    async function demoView() {
        demo = await api('/admin/demo');
        const busy = demo.runs.find(runActive);
        if (busy) runId = busy.id;
        const running = runId ? await api('/admin/demo/runs/' + runId).catch(() => null) : null;
        selectedRun = running;
        const heading = crumb('Distributed Systems — Testing & Demo Center', 'Run real local scenarios and inspect their progress, measurements, and recovery.',
            '<a class="btn secondary" href="#results">Test results</a>');
        const runnerState = `<div class="status-line"><span>Local demonstration runner ${badge(demo.runner_available ? 'Online' : 'Unavailable')}</span>${resources([0, 3, 4])}</div>`;
        const groups = requirements.map(([title], index) => {
            const entries = demo.tests.filter(test => test.requirement === index + 1 || index === 5 && test.id === 'load');
            return `<section class="section-gap" id="requirement-${index + 1}"><h2>Requirement ${index + 1} · ${esc(title)}</h2><div class="test-grid">${entries.map(test => testCard(test, busy)).join('')}</div></section>`;
        });
        // The load test serves both requirements. Keep the same control and run history on both cards.
        groups[5] = groups[5].replace('id="test-load"', 'id="test-load-monitoring"');
        return heading + runnerState + (!demo.runner_available ? error('Start the local runner with make web-demo-start, or use the fallback command shown on each card.') : '')
            + '<section data-demo-metrics class="panel" hidden></section>' + `<section data-running class="panel" ${running ? '' : 'hidden'}>${running ? runContent(running) : ''}</section>` + groups.join('');
    }

    async function loadLogs(showLoading = true) {
        const target = document.querySelector('[data-trace-results]');
        if (!target || getPage() !== 'monitoring') return;
        if (showLoading) target.innerHTML = loading;
        const generation = ++logRequest;
        const correlation = logCorrelation;
        try {
            const data = await api('/admin/monitoring/logs' + (correlation ? '?' + new URLSearchParams({ correlation_id: correlation }) : ''));
            if (!target.isConnected || generation !== logRequest || correlation !== logCorrelation) return;
            target.innerHTML = (correlation ? `<div class="status-line"><span>${number(data.records.length)} collected records · oldest first</span><code>${esc(correlation)}</code></div>` : '')
                + (data.records.length ? traceTable(data.records, Boolean(correlation)) : empty('No matching Loki records', correlation ? 'The most recent events can take a few seconds to arrive. Searches cover collected logs for the last 48 hours.' : 'No recent records were returned.'));
        } catch (failure) {
            if (target.isConnected && generation === logRequest && correlation === logCorrelation) {
                if (failure.status === 422) liveTraceUntil = 0;
                target.innerHTML = error(failure.message);
            }
        }
    }

    async function monitoring() {
        summary = await api('/admin/monitoring');
        return crumb('Monitoring', 'Live application, queue, alert, and correlated log data.', resources([0, 1, 2, 3, 4])) +
            `<div data-monitoring>${monitoringContent(summary)}</div>` + panel('Loki log search',
            `<form class="filter-row" data-form="correlation"><label>Correlation ID<input name="correlation_id" type="search" maxlength="36" value="${esc(logCorrelation)}" placeholder="UUID"></label>
            <button class="btn primary" type="submit">Search logs</button>${button('Recent logs', 'recent-logs')}</form><div data-trace-results>${loading}</div>`);
    }

    async function results() {
        [demo, archive] = await Promise.all([api('/admin/demo'), archive || api('/admin/demo/archive')]);
        const runs = demo.runs;
        const passed = runs.filter(run => run.state === 'Passed').length;
        const failed = runs.filter(run => run.state === 'Failed').length;
        const untested = requirements.map((_, index) => index + 1).filter(requirement => !runs.some(run => run.requirement === requirement && ['Passed', 'Failed'].includes(run.state)));
        const choose = (name, placeholder, options) => `<label>${esc(placeholder)}<select name="${name}" aria-label="${esc(placeholder)}"><option value="">All</option>${options.map(([value, label]) => `<option value="${esc(value)}" ${resultFilters[name] === String(value) ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label>`;
        const filtered = runs.filter(run => (!resultFilters.requirement || String(run.requirement) === resultFilters.requirement)
            && (!resultFilters.test || run.test === resultFilters.test) && (!resultFilters.state || run.state === resultFilters.state)
            && (!resultFilters.date || new Date(finish(run)).toLocaleDateString('en-CA') === resultFilters.date));
        const groups = requirements.map(([title], index) => {
            const rows = filtered.filter(run => run.requirement === index + 1);
            if (!rows.length) return '';
            return panel('Requirement ' + (index + 1) + ' · ' + title, table(['Test', 'Status', 'Last update', 'Duration', 'Technical evidence'], rows.map(run => [
                esc(testName(run.test)), badge(run.state), esc(when(finish(run))), run.duration_seconds == null ? '—' : number(run.duration_seconds, 2) + ' s',
                button('View result', 'view-run', `data-run="${esc(run.id)}"`),
            ])));
        }).join('');
        const phase1 = panel('Historical Phase 1 baseline', table(
            ['Scenario', 'Requests', 'Successful', 'Failed', 'Error rate', 'p95', 'app1', 'app2', 'app3', 'No app header'],
            archive.phase_1_load.map(row => row.map(esc)),
        ) + `<p class="muted">Source · <code>${esc(archive.phase_1_source)}</code></p>`);
        return crumb('Test Results', 'Review measurements and evidence saved by the local runner.', button('Export JSON', 'export-runs') + button('Print', 'print-results')) +
            (!demo.runner_available ? error('The runner is unavailable. Start it to retrieve persisted results.') : '') +
            metrics([['Executed', number(runs.filter(run => run.finished_at).length), 'Current runner history'], ['Passed', number(passed), 'Completed successfully'],
                ['Failed', number(failed), 'Completed with a failure'], ['Pass rate', passed + failed ? percent(passed / (passed + failed)) : '—', 'Passed / (passed + failed)']]) +
            panel('Phase 2 execution summary', bars([['Passed', passed, '', 'green-fill'], ['Failed', failed, '', 'red-fill'],
                ['Cancelled', runs.filter(run => run.state === 'Cancelled').length]]) +
                `<p class="muted">Most recent run · ${esc(when(runs[0] && finish(runs[0])))} · Untested requirements ${untested.length ? esc(untested.join(', ')) : 'None in this runner history'}</p>`) +
            `<form class="filter-row" data-form="filter-results">${choose('requirement', 'Requirement', requirements.map((_, i) => [i + 1, 'Requirement ' + (i + 1)]))}
             ${choose('test', 'Test', demo.tests.map(test => [test.id, test.title]))}${choose('state', 'Status', [...activeStates, 'Passed', 'Failed', 'Cancelled'].map(state => [state, state]))}
             <label>Execution date<input name="date" type="date" value="${esc(resultFilters.date || '')}"></label><button type="submit" class="btn primary">Filter results</button></form>` +
            (groups || empty('No runs match these filters', 'Use the Testing & Demo Center to record a new run.')) + phase1;
    }

    async function architecture() {
        const data = await api('/admin/monitoring');
        const replica = label => data.metrics.replicas?.find(item => item.label === label + ':80' || item.label === label)?.value;
        const live = value => value === 1 ? 'Up' : value === 0 ? 'Down' : 'Unavailable';
        const node = (name, detail = '') => `<div class="diagram-node"><strong>${esc(name)}</strong>${detail ? `<small>${detail}</small>` : ''}</div>`;
        const row = (...items) => `<div class="diagram-row">${items.join('')}</div>`;
        const edge = description => `<div class="diagram-connector"><b>↓</b> ${esc(description)}</div>`;
        const flow = (...lines) => `<div class="diagram">${lines.join('')}</div>`;
        return crumb('System Architecture', 'Follow a request through the commerce stack and observe the services that measure it.', resources([0])) +
            panel('Topology', flow(row(node('Customer'), node('Administrator')), edge('HTTP and WebSocket upgrade'), row(node('HAProxy', 'Round-robin')),
                edge('App traffic over the Compose network'),
                row(node('Laravel app1', badge(live(replica('app1')))), node('Laravel app2', badge(live(replica('app2')))), node('Laravel app3', badge(live(replica('app3'))))),
                edge('Reads, writes, cache, and inventory calls'),
                row(node('MySQL primary'), node('MySQL read replica'), node('Redis'), node('Inventory gRPC')),
                edge('Published jobs and application events'),
                row(node('Transactional outbox'), node('Publisher'), node('RabbitMQ', badge(live(scalar(data.metrics, 'broker'))))),
                edge('Queue delivery, WebSocket, and local SMTP'),
                row(node('Worker 1'), node('Worker 2'), node('Worker 3'), node('Reverb'), node('Mailpit'))),
                `<small>Replica and broker badges sampled ${esc(when(data.sampled_at))}. Other nodes show configured services.</small>`) +
            panel('Order lifecycle', flow(row(node('Order POST'), node('Laravel validates JWT')), edge('ReserveStock over gRPC'),
                row(node('Inventory'), node('MySQL order + outbox')), edge('Publisher reads the committed outbox'),
                row(node('RabbitMQ confirmation jobs'), node('Worker ACK')), edge('Customer delivery'),
                row(node('Notification via Reverb'), node('Confirmation via Mailpit')))) +
            panel('Correlation and telemetry', flow(row(node('HTTP Correlation ID'), node('Laravel structured log')),
                edge('Metadata in gRPC, outbox payload and RabbitMQ headers'), row(node('Inventory'), node('Publisher'), node('Worker')),
                edge('Alloy ships structured logs and Prometheus scrapes service metrics'),
                row(node('Alloy → Loki'), node('Prometheus → Alertmanager'), node('Grafana reads Prometheus and Loki'))),
                '<a href="#monitoring">Search a real trace</a>');
    }

    async function checklist() {
        [demo, archive] = await Promise.all([api('/admin/demo'), archive || api('/admin/demo/archive')]);
        return crumb('Requirements Checklist', 'Review the implementation, the scope of evidence, and the latest observed results.') +
            requirements.map(([name, objective, technologies], index) => {
                const req = index + 1;
                const linked = demo.tests.filter(test => test.requirement === req || req === 6 && test.id === 'load');
                const previous = linked.map(test => latest(test.id)).filter(Boolean);
                const verified = req === 6 && archive.phase_2_criteria.length === 16 && archive.phase_2_criteria.every(row => row[4] === 'PASS');
                const state = previous.some(run => run.state === 'Failed') ? 'Failed' : verified ? 'Verified'
                    : previous.some(run => run.state === 'Passed') || req <= 5 ? 'Partially Verified' : 'Not Tested';
                const source = req === 6 ? archive.phase_2_source : archive.phase_1_source;
                const checks = req === 6 ? `<details><summary>Official Requirement 6 acceptance checklist · ${number(archive.phase_2_criteria.length)} criteria</summary>
                    <ol class="criteria-list">${archive.phase_2_criteria.map(row => `<li><strong>${esc(row[1])}</strong> ${badge(row[4])}<p>${bullets(row[2])}</p><p>${bullets(row[3])}</p></li>`).join('')}</ol></details>`
                    : '<p class="muted">Verification covers the inherited behavior exercised by these checks. The full original specification for this requirement was unavailable.</p>';
                return panel('Requirement ' + req + ' · ' + name, `<p>${esc(objective)}</p><p class="muted">${esc(technologies)}</p>
                <p class="section-gap">Evidence · <code>${esc(source)}</code></p>${checks}
                ${table(['Related test', 'Implemented behavior', 'Last result', 'When', 'Action'], linked.map(test => {
                    const run = latest(test.id);
                    return [esc(test.title), esc(test.description), badge(run?.state || 'Not Run'), esc(run && when(finish(run))),
                        run ? button('View result', 'view-run', `data-run="${esc(run.id)}"`) : `<a class="btn secondary" href="#demo?test=${esc(test.id)}">Open test</a>`];
                }))}`, badge(state));
            }).join('');
    }

    function refreshRun(run) {
        selectedRun = run;
        const target = document.querySelector('[data-running]');
        if (!target) return;
        target.hidden = false;
        if (runActive(run) && target.querySelector('[data-output]') && target.dataset.state === run.state && run.steps.length === Number(target.dataset.completed)) {
            target.querySelector('progress').value = run.steps.length;
            target.querySelector('.run-message strong').textContent = run.stage;
            const elapsed = run.started_at ? Math.max(0, (Date.now() - Date.parse(run.started_at)) / 1000) : 0;
            const elapsedText = target.querySelector('.run-message strong').nextSibling;
            if (elapsedText) elapsedText.textContent = ' · ' + number(elapsed, 1) + ' s · ' + when(finish(run));
            const lines = target.querySelector('[data-output-text]');
            const atBottom = lines.scrollHeight - lines.scrollTop - lines.clientHeight < 15;
            lines.textContent = (run.output || []).join('\n') || 'Waiting for command output…';
            if (atBottom) lines.scrollTop = lines.scrollHeight;
            target.querySelector('[data-output] summary').textContent = 'Technical output · ' + number(run.output?.length || 0) + ' lines';
        } else {
            target.innerHTML = runContent(run);
            target.dataset.state = run.state;
            target.dataset.completed = run.steps.length;
        }
        document.querySelectorAll('[data-test-state]').forEach(node => {
            if (node.dataset.testState === run.test) node.innerHTML = badge(run.state);
        });
    }

    async function loadDemoMetrics() {
        const target = document.querySelector('[data-demo-metrics]');
        if (!target || !runActive(selectedRun) || Date.now() - latestDemoMetrics < 10000) return;
        latestDemoMetrics = Date.now();
        try {
            const { metrics: messages } = await api('/admin/monitoring');
            if (!target.isConnected) return;
            const healthy = messages.replicas?.filter(sample => sample.value === 1).length;
            const ready = labels(messages.queue_ready).emails;
            target.hidden = false;
            target.innerHTML = '<div class="panel-title"><h2>Live scenario metrics</h2><a href="#monitoring">Open monitoring</a></div>' +
                metrics([['Healthy replicas', number(healthy), 'Prometheus'], ['Requests/s', number(scalar(messages, 'throughput'), 2), '1 minute'],
                    ['HTTP 5xx', percent(scalar(messages, 'error_ratio')), '1-minute ratio'], ['Email jobs ready', number(ready), 'RabbitMQ'],
                    ['Response p95', scalar(messages, 'p95') == null ? '—' : number(scalar(messages, 'p95') * 1000, 2) + ' ms', 'Laravel · 1 minute'],
                    ['Application responses', number(total(messages.requests)), 'Prometheus · 15 minutes']]);
        } catch {
            if (target.isConnected) {
                target.hidden = false;
                target.innerHTML = error('Live scenario metrics temporarily unavailable.');
            }
        }
    }

    async function tick() {
        const page = getPage();
        try {
            if (page === 'monitoring') {
                const data = await api('/admin/monitoring');
                const target = document.querySelector('[data-monitoring]');
                if (target && getPage() === page) target.innerHTML = monitoringContent(data);
                if (!logCorrelation || Date.now() < liveTraceUntil) await loadLogs(false);
            }
            if (page === 'demo' && runId && runActive(selectedRun)) {
                const run = await api('/admin/demo/runs/' + runId);
                if (getPage() !== page) return;
                refreshRun(run);
                if (runActive(run)) loadDemoMetrics();
                if (!runActive(run)) {
                    await render(page);
                    toast(testName(run.test) + ' · ' + run.state, run.state === 'Failed');
                }
            } else if (page === 'demo' && !dialog.open) {
                const now = await api('/admin/demo');
                if (getPage() !== page) return;
                if (now.runner_available !== demo.runner_available || now.runs[0]?.id !== demo.runs[0]?.id || now.runs[0]?.state !== demo.runs[0]?.state) await render(page);
            }
        } catch (failure) {
            if (getPage() === page && page === 'demo' && runActive(selectedRun)) {
                const node = document.querySelector('[data-running] .run-message strong');
                if (node) node.textContent = failure.message;
            }
        } finally {
            schedule();
        }
    }

    function schedule() {
        clearTimeout(timer);
        const page = getPage();
        if (page === 'monitoring' || page === 'demo') {
            timer = setTimeout(tick, page === 'demo' && runActive(selectedRun) ? 1200 : 10000);
        }
    }

    function searchTrace(correlation) {
        logCorrelation = correlation;
        liveTraceUntil = Date.now() + 35000;
        toPage('monitoring');
    }

    return {
        views: { monitoring, demo: demoView, results, architecture, requirements: checklist },
        afterRender(page) {
            if (page === 'monitoring') loadLogs();
            if (page === 'demo') {
                latestDemoMetrics = 0;
                loadDemoMetrics();
                const target = new URLSearchParams(location.hash.split('?')[1]).get('test');
                if (target) document.getElementById('test-' + target)?.scrollIntoView({ block: 'center' });
            }
            schedule();
        },
        searchTrace,
        actions: {
            'recent-logs': () => { logCorrelation = ''; return render('monitoring'); },
            'view-run': async node => {
                const run = await api('/admin/demo/runs/' + node.dataset.run);
                openDialog('Run details', runContent(run));
            },
            'run-test': async node => {
                const test = demo.tests.find(entry => entry.id === node.dataset.test);
                if (!test) return;
                if (test.disruptive && !await confirmAction(test.title, 'This will intentionally interrupt local services. The runner will restore them when the scenario finishes or is cancelled.', 'Run local scenario')) return;
                const run = await api('/admin/demo/runs', { method: 'POST', data: { test: test.id, confirmed: test.disruptive } });
                runId = run.id;
                await render('demo');
                document.querySelector('[data-running]')?.scrollIntoView({ block: 'start' });
            },
            'cancel-run': async node => {
                await api('/admin/demo/runs/' + node.dataset.run + '/cancel', { method: 'POST' });
                toast('Cancellation requested. The runner is checking recovery.');
                if (dialog.open) dialog.close();
            },
            'export-runs': async () => {
                const results = [];
                for (let offset = 0; offset < demo.runs.length; offset += 5) {
                    const batch = demo.runs.slice(offset, offset + 5);
                    results.push(...await Promise.all(batch.map(run => api('/admin/demo/runs/' + run.id))));
                }
                const url = URL.createObjectURL(new Blob([JSON.stringify(results, null, 2)], { type: 'application/json' }));
                const download = document.createElement('a');
                download.href = url;
                download.download = 'meridian-demo-results.json';
                download.click();
                setTimeout(() => URL.revokeObjectURL(url), 3000);
            },
            'print-results': () => window.print(),
        },
        forms: {
            correlation: form => {
                logCorrelation = new FormData(form).get('correlation_id').trim();
                liveTraceUntil = Date.now() + 35000;
                return loadLogs();
            },
            'filter-results': form => { resultFilters = Object.fromEntries(new FormData(form)); return render('results'); },
        },
    };
}
