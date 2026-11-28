import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { api, browser, desktop, evidence, loginAdmin, report, screenshot, waitOptions } from './helpers.mjs';

const result = report('browser-scenarios.json');
let page;
try {
    page = await browser.newPage(desktop);
    await loginAdmin(page);
    const grafana = await browser.newPage(desktop);
    await grafana.goto('http://localhost:3000/d/commerce-req6');
    await grafana.getByText(/Replica requests per second/i).first().waitFor({ timeout: 30000 });
    await page.getByRole('link', { name: 'Testing & Demo Center', exact: true }).click();
    await page.getByRole('heading', { name: 'Distributed Systems — Testing & Demo Center' }).waitFor(waitOptions);
    assert.equal((await api(page, '/admin/demo')).body.runner_available, true);
    const bad = await api(page, '/admin/demo/runs', { test: 'load', arguments: ['unexpected'] });
    assert.equal(bad.status, 422);
    assert.equal((await api(page, '/admin/demo/runs', { test: 'unsupported-id' })).status, 422);
    assert.equal((await api(page, '/admin/demo/runs', { test: 'all-req6', confirmed: false })).status, 422);
    assert.equal((await fetch('http://127.0.0.1:7316/runs')).status, 401);
    result.pass('Allowlist, confirmation, and runner authentication', { unexpected_arguments: 422, unknown_id: 422, missing_confirmation: 422, direct_unauthenticated: 401 });

    await page.locator('#test-all-req6 button[data-action="run-test"]').click();
    await page.getByRole('button', { name: 'Run local scenario' }).click();
    await page.locator('[data-running] progress').waitFor(waitOptions);
    const history = await api(page, '/admin/demo');
    const current = history.body.runs.find(run => run.test === 'all-req6' && ['Queued', 'Running'].includes(run.state));
    assert.ok(current, 'No browser-started run found');
    const conflict = await api(page, '/admin/demo/runs', { test: 'load', confirmed: false });
    assert.equal(conflict.status, 409);
    await screenshot(page, 'demo-running');
    result.pass('Browser starts asynchronous runner and a conflicting job returns 409', { run_id: current.id });

    let capturedLoad = false;
    for (let i = 0; i < 600; i++) {
        await new Promise(resolve => setTimeout(resolve, 1300));
        const response = await api(page, '/admin/demo/runs/' + current.id);
        if (response.status !== 200) continue;
        const run = response.body;
        if (!capturedLoad && run.active_test === 'load' && Date.now() - Date.parse(run.started_at) > 9000) {
            await screenshot(grafana, 'grafana-live-load');
            capturedLoad = true;
        }
        if (run.steps.length && i % 10 === 0) console.log('Scenario progress ·', run.steps.map(step => step.test + '=' + step.passed).join(', '), '·', run.stage);
        if (['Passed', 'Failed', 'Cancelled'].includes(run.state)) {
            writeFileSync(resolve(evidence, 'browser-requirement6-run.json'), JSON.stringify(run, null, 2) + '\n');
            await page.waitForFunction(() => !document.querySelector('[data-running] progress'), undefined, waitOptions);
            assert.equal(run.state, 'Passed', 'At least one Requirement 6 step failed');
            assert.equal(run.steps.length, 8);
            assert.ok(capturedLoad, 'Grafana did not capture the active load stage');
            await grafana.close();
            for (const key of ['replica', 'queue', 'errors']) {
                const record = run.steps.flatMap(step => Object.entries(step.evidence)).find(([name]) => name === 'alert-' + key)?.[1];
                assert.ok(record, 'Missing actual alert evidence · ' + key);
                assert.deepEqual(record.transitions.map(item => item.state), ['inactive', 'pending', 'firing', 'inactive']);
                assert.ok(record.notifications.firing && record.notifications.resolved);
            }
            await screenshot(page, 'demo-completed');
            result.pass('Complete Requirement 6 browser run passed, with firing and resolution mail for three real alerts',
                { steps: run.steps.map(step => step.test), elapsed_seconds: run.duration_seconds });
            break;
        }
    }
    assert.ok((await api(page, '/admin/demo/runs/' + current.id)).body.finished_at, 'Scenario timed out before completion');
    await page.getByRole('link', { name: 'Test Results', exact: true }).first().click();
    await page.getByRole('heading', { name: 'Historical Phase 1 baseline' }).waitFor(waitOptions);
    await page.getByRole('row', { name: /Run All Requirement 6 Tests.*Passed/ }).first().waitFor(waitOptions);
    await screenshot(page, 'test-results');
    await page.getByRole('row', { name: /Run All Requirement 6 Tests.*Passed/ }).first().getByRole('button', { name: 'View result' }).click();
    await page.getByRole('button', { name: 'Search logs', exact: true }).first().click();
    await page.locator('[aria-label="Chronological order trace"] table').waitFor(waitOptions);
    await page.getByText('Worker received the message', { exact: true }).first().waitFor(waitOptions);
    await page.getByText('Inventory reservation started', { exact: true }).first().waitFor(waitOptions);
    await page.locator('[data-trace-results]').scrollIntoViewIfNeeded();
    await screenshot(page, 'order-trace');
    result.pass('Persisted run and historical results reopened, and its correlation ID resolved to real Loki rows');

    await page.getByRole('link', { name: 'Testing & Demo Center', exact: true }).click();
    await page.locator('#test-replica-alert button[data-action="run-test"]').click();
    await page.getByRole('button', { name: 'Run local scenario' }).click();
    await page.getByRole('button', { name: 'Cancel run' }).waitFor(waitOptions);
    const cancelled = (await api(page, '/admin/demo')).body.runs[0];
    const availability = async expected => {
        for (let attempt = 0; attempt < 35; attempt++) {
            const response = await fetch('http://127.0.0.1:9090/api/v1/query?query=' +
                encodeURIComponent('up{job="laravel",instance="app2"}'));
            if ((await response.json()).data.result[0]?.value[1] === String(expected)) return;
            await new Promise(resolve => setTimeout(resolve, 1000));
        }
        assert.fail('Prometheus did not sample the expected app2 availability');
    };
    await availability(0);
    await page.getByRole('button', { name: 'Cancel run' }).click();
    await page.locator('[data-test-state="replica-alert"]').getByText('Cancelled', { exact: true }).waitFor({ timeout: 90000 });
    const recorded = (await api(page, '/admin/demo/runs/' + cancelled.id)).body;
    assert.equal(recorded.state, 'Cancelled');
    assert.equal(recorded.recovery, 'Restored app2.');
    await availability(1);
    const monitoring = (await api(page, '/admin/monitoring')).body;
    assert.equal(monitoring.metrics.replicas.filter(item => item.value === 1).length, 3);
    result.pass('Browser cancellation restored an observed app2 outage, with three healthy Prometheus targets', { recovery: recorded.recovery });
    result.finish();
} catch (failure) {
    if (page) await page.screenshot({ path: resolve(evidence, 'scenario-debug.png') }).catch(() => {});
    result.finish(failure);
} finally {
    await browser.close();
}
