import { chromium } from 'playwright';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const root = resolve(import.meta.dirname, '../..');
export const base = process.env.COMMERCE_BASE_URL || 'http://localhost:8000';
export const evidence = resolve(root, process.env.COMMERCE_EVIDENCE_DIR || '.demo-runtime/evidence/browser');
const password = readFileSync(resolve(root, '.env'), 'utf8')
    .match(/^DEMO_ADMIN_PASSWORD=([^\r\n]*)/m)?.[1].replace(/^(["'])(.*)\1$/, '$2');
export const waitOptions = { timeout: 15000 };
if (!password) throw Error('Missing local administrator credential in .env');
mkdirSync(evidence, { recursive: true });

export const browser = await chromium.launch({
    executablePath: process.env.COMMERCE_CHROME,
    headless: true,
});
export const desktop = { viewport: { width: 1440, height: 1050 }, locale: 'en-US' };

export async function login(page, email, secret) {
    await page.goto(base + '/dashboard#login');
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(secret);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

export const loginAdmin = async page => {
    await login(page, 'admin@demo.com', password);
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor(waitOptions);
};

export async function api(page, path, data, method = data ? 'POST' : 'GET') {
    return page.evaluate(async ({ path, data, method }) => {
        const jwt = sessionStorage.getItem('dc_jwt');
        const response = await fetch('/api/v1' + path, {
            method,
            headers: { Accept: 'application/json', ...(jwt ? { Authorization: 'Bearer ' + jwt } : {}),
                ...(data ? { 'Content-Type': 'application/json' } : {}) },
            body: data ? JSON.stringify(data) : undefined,
        });
        return { status: response.status, body: await response.json().catch(() => null) };
    }, { path, data, method });
}

export const screenshot = (page, name) => page.screenshot({ path: resolve(evidence, name + '.png'), animations: 'disabled' });

export function report(file) {
    const findings = [];
    return {
        pass(label, details) {
            findings.push({ check: label, result: 'PASS', ...(details == null ? {} : { details }) });
            console.log('PASS · ' + label, details ?? '');
        },
        finish(error) {
            const failure = error && String(error.message).replaceAll(password, '[redacted]')
                .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/g, '[redacted]');
            if (failure) console.error(failure);
            writeFileSync(resolve(evidence, file), JSON.stringify({
                recorded_at: new Date().toISOString(), browser: browser.version(),
                result: failure ? 'FAIL' : 'PASS', checks: findings, ...(failure ? { failure } : {}),
            }, null, 2) + '\n');
            if (failure) process.exitCode = 1;
        },
    };
}
