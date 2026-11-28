import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { api, browser, desktop, evidence, loginAdmin, report, root, waitOptions } from './helpers.mjs';

const result = report('browser-commerce-scenarios.json');
const results = [];
const runEvidence = resolve(evidence, 'browser-commerce-runs.json');
const rerunFailure = process.argv.includes('--recheck-failed-job');
const prior = process.argv.includes('--resume') && existsSync(runEvidence)
    ? JSON.parse(readFileSync(runEvidence, 'utf8')) : [];
try {
    const page = await browser.newPage(desktop);
    await loginAdmin(page);
    await page.getByRole('link', { name: 'Testing & Demo Center', exact: true }).click();
    await page.getByRole('heading', { name: 'Distributed Systems — Testing & Demo Center' }).waitFor(waitOptions);

    for (const [test, confirm] of [
        ['rest', false], ['inventory', false], ['inventory-outage', true],
        ['cache', false], ['realtime', false], ['failed-job', true],
    ]) {
        let record;
        const completed = test === 'failed-job' && rerunFailure ? null : prior.find(run => run.test === test && run.state === 'Passed');
        if (completed) {
            const response = await api(page, '/admin/demo/runs/' + completed.id);
            assert.equal(response.status, 200);
            record = response.body;
        } else {
            await page.locator('#test-' + test + ' button[data-action="run-test"]').click();
            if (confirm) await page.getByRole('button', { name: 'Run local scenario' }).click();
            await page.locator('[data-running] progress').waitFor(waitOptions);
            const { body } = await api(page, '/admin/demo');
            const { id } = body.runs[0];
            for (let attempt = 0; attempt < 210; attempt++) {
                const response = await api(page, '/admin/demo/runs/' + id);
                if ([502, 503, 504].includes(response.status)) {
                    await new Promise(resolve => setTimeout(resolve, 1000));
                    continue;
                }
                assert.equal(response.status, 200);
                record = response.body;
                if (['Passed', 'Failed', 'Cancelled'].includes(record.state)) break;
                await new Promise(resolve => setTimeout(resolve, 1000));
            }
        }
        assert.ok(record, 'No recorded result for ' + test);
        results.push(record);
        writeFileSync(runEvidence, JSON.stringify(results, null, 2) + '\n');
        assert.equal(record.state, 'Passed', test + ' did not pass');
        if (test === 'inventory') {
            const measured = record.steps[0].evidence['inventory-web'];
            assert.deepEqual(measured.stock.map(row => row.units), [10, 8, 8, 10]);
            assert.deepEqual(measured.rpc.map(row => row.grpc_code), [0, 0, 9, 0]);
        }
        if (test === 'cache') {
            const measured = record.steps[0].evidence['cache-web'];
            assert.ok(measured.keyspace_hit_delta > 0);
            assert.equal(measured.etag_before_status, 304);
            assert.equal(measured.etag_after_status, 200);
            assert.deepEqual(measured.read_only, { mysql: 0, mysql_replica: 1 });
        }
        if (test === 'failed-job') {
            const orderId = record.output.join('\n').match(/Order (\d+): after retry exhaustion/)?.[1];
            assert.ok(orderId, 'Missing failed-job order number');
            const order = await api(page, '/orders/' + orderId);
            const correlationId = order.body.data.correlation_id;
            assert.match(correlationId, /^[a-f\d-]{36}$/i);
            let events;
            for (let attempt = 0; attempt < 35; attempt++) {
                const trace = await api(page, '/admin/monitoring/logs?correlation_id=' + correlationId);
                events = trace.body.records || [];
                if (events.some(row => row.service === 'laravel' && row.event === 'rabbitmq.message_published' && row.queue === 'emails')
                    && events.some(row => row.event === 'mail.processed')) break;
                await new Promise(resolve => setTimeout(resolve, 1000));
            }
            assert.ok(events.some(row => row.event === 'job.failed'));
            assert.ok(events.some(row => row.service === 'laravel' && row.event === 'rabbitmq.message_published' && row.queue === 'emails'),
                'No confirmed manual queue replay found under the original Correlation ID');
            assert.ok(events.some(row => row.event === 'mail.processed'));
            writeFileSync(resolve(evidence, 'verified-failed-job-trace.json'), JSON.stringify({
                order_id: Number(orderId), correlation_id: correlationId, records: events,
            }, null, 2) + '\n');
        }
        result.pass('Browser scenario · ' + test, { duration_seconds: record.duration_seconds, recovery: record.recovery });
    }
    const runner = action => execFileSync('make', ['web-demo-' + action], { cwd: root, timeout: 95000 });
    try {
        runner('stop');
        await page.reload();
        await page.getByText(/Start the local runner with make web-demo-start/).waitFor(waitOptions);
        assert.ok(await page.locator('#test-rest').getByText('make verify', { exact: true }).isVisible());
    } finally {
        runner('start');
    }
    await page.reload();
    const restored = await api(page, '/admin/demo/runs/' + results[0].id);
    assert.equal(restored.status, 200);
    assert.equal(restored.body.finished_at, results[0].finished_at);
    result.pass('Runner restart preserves results, with safe terminal commands shown during downtime');
    await page.getByRole('link', { name: 'Test Results', exact: true }).click();
    await page.getByRole('heading', { name: 'Historical Phase 1 baseline' }).waitFor(waitOptions);
    const filters = page.locator('[data-form="filter-results"]');
    await filters.getByLabel('Test', { exact: true }).selectOption('rest');
    await filters.getByRole('button', { name: 'Filter results' }).click();
    await page.getByRole('row', { name: /REST, JWT & permissions.*Passed/ }).first().waitFor(waitOptions);
    const downloading = page.waitForEvent('download', waitOptions);
    await page.getByRole('button', { name: 'Export JSON' }).click();
    const download = await downloading;
    const exported = readFileSync(await download.path(), 'utf8');
    assert.ok(JSON.parse(exported).some(run => run.id === results[0].id && run.state === 'Passed'));
    assert.doesNotMatch(exported, /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/);
    result.pass('Results filter and sanitized JSON download return persisted executions');
    result.finish();
} catch (failure) {
    result.finish(failure);
} finally {
    await browser.close();
}
