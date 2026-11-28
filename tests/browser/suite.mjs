import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { api, base, browser, desktop, evidence, login, loginAdmin, report, root, screenshot, waitOptions } from './helpers.mjs';

const result = report('browser-commerce.json');
const name = 'Playwright Catalog ' + randomUUID().slice(0, 8);
const email = 'web-' + randomUUID() + '@example.test';
const password = 'Web928-' + randomUUID();
const close = page => page.getByRole('button', { name: 'Close dialog' }).click();
const pageReady = (page, heading) => page.getByRole('heading', { name: heading, exact: true }).first().waitFor(waitOptions);
const adminSearch = async (page, text, label) => {
    await page.getByRole('searchbox', { name: label }).fill(text);
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
};
const exactStock = productId => Number(execFileSync('python3', [
    '-c', 'import sys; import phase1; print(phase1.grpc_stock(int(sys.argv[1])))', String(productId),
], { cwd: root, env: { ...process.env, PYTHONPATH: resolve(root, 'scripts') }, timeout: 15000, encoding: 'utf8' }).trim());
const imageProof = url => {
    const path = new URL(url, base).pathname;
    assert.match(path, /^\/storage\/products\/[a-f\d-]+\.webp$/);
    const wire = {};
    for (const service of ['app', 'app2', 'app3']) {
        const data = execFileSync('docker', ['compose', 'exec', '-T', 'app', 'curl', '-fsS', 'http://' + service + path], { cwd: root, timeout: 12000 });
        assert.equal(data.toString('ascii', 8, 12), 'WEBP');
        wire[service] = createHash('sha256').update(data).digest('hex');
    }
    assert.equal(new Set(Object.values(wire)).size, 1);
    return wire;
};
const servedImage = async path => {
    const response = await fetch(new URL(path, base));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /image\/webp/);
};
const published = (page, path, method = 'POST') => page.waitForResponse(r => new URL(r.url()).pathname === '/api/v1' + path && r.request().method() === method, waitOptions);

let admin, customer, id, orderId;
try {
    customer = await browser.newPage(desktop);
    await customer.goto(base + '/');
    await customer.getByRole('heading', { name: 'Shop the collection' }).waitFor(waitOptions);
    await customer.getByRole('button', { name: 'View Wireless Headphones' }).waitFor(waitOptions);
    await customer.locator('.product-grid img').first().evaluate(image => image.decode());
    await screenshot(customer, 'storefront');
    await customer.getByRole('button', { name: 'View Wireless Headphones' }).click();
    await customer.getByRole('dialog').getByText('Wireless Headphones', { exact: true }).waitFor(waitOptions);
    await close(customer);
    await customer.getByRole('link', { name: 'Products', exact: true }).first().click();
    await pageReady(customer, 'Products');
    await customer.getByLabel('Category', { exact: true }).selectOption('Tech');
    await customer.getByLabel('Sort by', { exact: true }).selectOption('price_asc');
    await customer.getByRole('button', { name: 'Apply', exact: true }).click();
    await customer.waitForFunction(() => [...document.querySelectorAll('.product-category')].length > 0 &&
        [...document.querySelectorAll('.product-category')].every(node => node.textContent === 'Tech'));
    result.pass('Storefront catalog, locally served artwork, product details, category and price sort');

    assert.equal((await api(customer, '/admin/demo/runs', { test: 'load' })).status, 401);
    await customer.goto(base + '/dashboard#register');
    await customer.getByLabel('Full name').fill('Browser QA Customer');
    await customer.getByLabel('Email address').fill(email);
    await customer.getByLabel('Password', { exact: true }).fill(password);
    await customer.getByLabel('Confirm password').fill(password);
    const registration = published(customer, '/auth/register');
    await customer.getByRole('button', { name: 'Create account', exact: true }).click();
    assert.equal((await registration).status(), 201);
    await customer.getByRole('link', { name: 'My orders', exact: true }).waitFor(waitOptions);
    assert.equal((await api(customer, '/admin/demo/runs', { test: 'load' })).status, 403);
    assert.equal((await api(customer, '/admin/monitoring/logs')).status, 403);
    await customer.goto(base + '/dashboard#demo');
    await customer.getByRole('heading', { name: 'Shop the collection' }).waitFor(waitOptions);
    await customer.getByRole('link', { name: 'Account', exact: true }).first().click();
    await customer.getByRole('button', { name: 'Sign out' }).click();
    await customer.getByRole('link', { name: 'Sign in', exact: true }).first().waitFor(waitOptions);
    await login(customer, email, 'Invalid1234!');
    await customer.getByText('Invalid credentials.', { exact: true }).waitFor(waitOptions);
    await login(customer, email, password);
    await customer.getByRole('link', { name: 'My orders', exact: true }).waitFor(waitOptions);
    result.pass('Browser registration, customer login and logout, wrong credentials and server-side role enforcement', { registration: 201, unauthenticated: 401, customer_forbidden: 403 });

    admin = await browser.newPage(desktop);
    await loginAdmin(admin);
    const invalidImage = await admin.evaluate(async () => {
        const body = new FormData();
        for (const [key, value] of Object.entries({ name: 'Invalid photo fixture', category: 'Diagnostics', price: '1', stock: '1' })) body.set(key, value);
        body.set('image', new File(['plain text'], 'fixture.jpg', { type: 'image/jpeg' }));
        const response = await fetch('/api/v1/products', {
            method: 'POST', body, headers: { Accept: 'application/json', Authorization: 'Bearer ' + sessionStorage.getItem('dc_jwt') },
        });
        return { status: response.status, rejectedImage: Boolean((await response.json()).errors?.image) };
    });
    assert.deepEqual(invalidImage, { status: 422, rejectedImage: true });
    result.pass('An invalid image with a JPEG extension and claimed JPEG content type is rejected', { http: 422 });
    await screenshot(admin, 'admin-overview');
    await admin.getByRole('link', { name: 'Products', exact: true }).click();
    await admin.getByRole('button', { name: 'Add product' }).click();
    await admin.getByLabel('Product name').fill(name);
    await admin.getByLabel('Description').fill('Dedicated browser validation product, isolated from sample stock.');
    await admin.getByLabel('Category').fill('Diagnostics');
    await admin.getByLabel('Price (USD)').fill('18.50');
    await admin.getByLabel('Stock quantity').fill('8');
    await admin.locator('#dialog input[type=file]').setInputFiles(resolve(root, 'public/catalog/lamp.jpg'));
    await admin.getByRole('img', { name: 'Selected image preview' }).waitFor(waitOptions);
    const creation = published(admin, '/products');
    await admin.getByRole('button', { name: 'Create product' }).click();
    const created = await creation;
    assert.equal(created.status(), 201);
    const product = (await created.json()).data;
    id = product.id;
    const first = imageProof(product.image_url);
    assert.equal(exactStock(id), 8);
    const replica = (await created.allHeaders())['x-app-instance'];
    assert.match(replica, /^app[123]$/);
    await servedImage(product.image_url);
    result.pass('Admin product with preview and upload on one replica, identical WebP on all three', { product_id: id, upload_replica: replica, sha256_by_replica: first });

    await admin.getByRole('row', { name: new RegExp(name) }).getByRole('button', { name: 'Edit' }).click();
    await admin.getByLabel('Stock quantity').fill('12');
    await admin.locator('#dialog input[type=file]').setInputFiles(resolve(root, 'public/catalog/mug.jpg'));
    const edit = published(admin, '/products/' + id);
    await admin.getByRole('button', { name: 'Save changes' }).click();
    const edited = await edit;
    assert.equal(edited.status(), 200);
    const editedProduct = (await edited.json()).data;
    const second = imageProof(editedProduct.image_url);
    assert.notEqual(first.app, second.app);
    assert.equal(exactStock(id), 12);
    await admin.getByRole('link', { name: 'Inventory', exact: true }).click();
    await pageReady(admin, 'Inventory');
    await adminSearch(admin, name, 'Search products');
    await admin.getByRole('row', { name: new RegExp(name) }).getByRole('button', { name: 'Update stock' }).click();
    await admin.getByLabel('Stock quantity').fill('9');
    const stockUpdate = published(admin, '/products/' + id);
    await admin.getByRole('button', { name: 'Save changes' }).click();
    assert.equal((await stockUpdate).status(), 200);
    assert.equal(exactStock(id), 9);
    result.pass('Product edit, replacement image and inventory screen use real stock RPC', { authoritative_stock: [8, 12, 9], replacement_sha256: second.app });

    await customer.getByRole('link', { name: 'Notifications', exact: true }).click();
    await customer.getByText('Connected', { exact: true }).waitFor(waitOptions);
    const messages = [];
    customer.on('websocket', socket => socket.on('framereceived', frame => {
        if (typeof frame.payload === 'string' && frame.payload.includes('notification.created')) messages.push('notification.created');
    }));
    // Attach to a new socket so browser-side frames can be observed directly.
    await customer.reload();
    await customer.getByText('Connected', { exact: true }).waitFor(waitOptions);
    await customer.getByRole('link', { name: 'Products', exact: true }).first().click();
    await pageReady(customer, 'Products');
    await customer.getByRole('searchbox', { name: 'Search products' }).fill(name);
    await customer.getByRole('button', { name: 'Apply', exact: true }).click();
    await customer.locator('.product-card').filter({ hasText: name }).getByRole('button', { name: 'Add to cart' }).click();
    await customer.getByRole('link', { name: 'Cart', exact: true }).click();
    await customer.getByLabel('Quantity for ' + name).fill('2');
    await customer.getByLabel('Quantity for ' + name).press('Tab');
    await customer.getByText('$37.00', { exact: true }).first().waitFor(waitOptions);
    const purchase = published(customer, '/orders');
    await customer.getByRole('button', { name: 'Place order' }).click();
    const purchased = await purchase;
    assert.equal(purchased.status(), 201);
    const order = (await purchased.json()).data;
    orderId = order.id;
    assert.equal((await purchased.allHeaders())['x-correlation-id'], order.correlation_id);
    assert.equal(order.total, 37);
    const orderDialog = customer.getByRole('dialog');
    await orderDialog.getByText(order.correlation_id, { exact: true }).waitFor(waitOptions);
    await customer.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await orderDialog.getByRole('button', { name: 'Copy', exact: true }).click();
    assert.equal(await customer.evaluate(() => navigator.clipboard.readText()), order.correlation_id);
    await orderDialog.getByText('Confirmation notification received', { exact: false }).waitFor({ timeout: 25000 });
    assert.ok(messages.length >= 1, 'No private Reverb notification frames observed');
    assert.equal(exactStock(id), 7);
    await screenshot(customer, 'order-confirmation');
    await close(customer);
    await pageReady(customer, 'My orders');
    await customer.getByRole('row', { name: new RegExp('#' + orderId + ' ') }).getByRole('button', { name: 'View order' }).click();
    await orderDialog.getByText('pending', { exact: true }).waitFor(waitOptions);
    assert.equal(await orderDialog.getByRole('button', { name: 'Cancel order' }).count(), 0);
    result.pass('Actual customer checkout, own order, notification and stock reservation', { order_id: orderId, correlation_id: order.correlation_id, reverb_frames: messages.length, stock_after: 7 });

    await admin.getByRole('link', { name: 'Orders', exact: true }).click();
    await pageReady(admin, 'Orders');
    await adminSearch(admin, String(orderId), 'Order ID, customer, or email');
    await admin.getByRole('row', { name: new RegExp('#' + orderId + ' ') }).getByRole('button', { name: 'View order' }).click();
    await admin.getByRole('dialog').getByText(email, { exact: false }).waitFor(waitOptions);
    await admin.getByLabel('Update status').selectOption('paid');
    const paid = published(admin, '/orders/' + orderId + '/status', 'PATCH');
    await admin.getByRole('button', { name: 'Save status' }).click();
    assert.equal((await paid).status(), 200);
    await orderDialog.getByText('paid', { exact: true }).waitFor(waitOptions);
    await admin.getByRole('button', { name: 'Cancel order', exact: true }).click();
    const cancellation = published(admin, '/orders/' + orderId + '/status', 'PATCH');
    await admin.getByRole('dialog').getByRole('button', { name: 'Cancel order', exact: true }).click();
    assert.equal((await cancellation).status(), 200);
    await orderDialog.getByText('cancelled', { exact: true }).waitFor(waitOptions);
    assert.equal(exactStock(id), 9);
    await close(admin);
    result.pass('Admin order status changes and cancellation propagate through private Reverb; released stock is restored', { restored_stock: 9 });

    await admin.getByRole('link', { name: 'Monitoring', exact: true }).click();
    await pageReady(admin, 'Monitoring');
    await admin.getByText('Laravel replicas', { exact: true }).waitFor(waitOptions);
    const status = (await api(admin, '/admin/monitoring')).body;
    assert.equal(status.metrics.replicas.filter(sample => sample.value === 1).length, 3);
    assert.ok(status.rules.some(rule => rule.name === 'CommerceHighHttp5xxRate'));
    await screenshot(admin, 'monitoring');
    const grafanaPage = admin.waitForEvent('popup', waitOptions);
    await admin.getByRole('link', { name: 'Grafana dashboard' }).click();
    const grafana = await grafanaPage;
    await grafana.waitForURL(url => url.pathname.startsWith('/d/commerce-req6'), waitOptions);
    await grafana.getByText(/Replica requests per second/i).first().waitFor({ timeout: 30000 });
    await screenshot(grafana, 'grafana');
    await grafana.close();
    result.pass('Live Prometheus data for all replicas and verified provisioned Grafana page');
    await admin.getByLabel('Correlation ID').fill(order.correlation_id);
    await admin.getByRole('button', { name: 'Search logs', exact: true }).click();
    await admin.getByText('Laravel received the request', { exact: true }).first().waitFor({ timeout: 42000 });
    await admin.getByText('RabbitMQ message published', { exact: true }).first().waitFor(waitOptions);
    await admin.getByText('Worker received the message', { exact: true }).first().waitFor(waitOptions);
    await admin.locator('[data-trace-results]').scrollIntoViewIfNeeded();
    await screenshot(admin, 'commerce-order-trace');
    result.pass('Direct Correlation ID search returns Laravel, Publisher/RabbitMQ and worker log events');

    await admin.getByRole('link', { name: 'System Architecture', exact: true }).click();
    await pageReady(admin, 'System Architecture');
    await admin.getByText('Prometheus → Alertmanager', { exact: true }).waitFor(waitOptions);
    await admin.getByRole('link', { name: 'Requirements Checklist', exact: true }).click();
    await pageReady(admin, 'Requirements Checklist');
    await admin.getByText('Official Requirement 6 acceptance checklist · 16 criteria', { exact: true }).click();
    await admin.getByText('Trace a real order by one ID across services', { exact: true }).waitFor(waitOptions);
    result.pass('Architecture topology, order flow and authoritative 16-row checklist');

    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await mobile.goto(base + '/dashboard');
    await mobile.getByRole('heading', { name: 'Shop the collection' }).waitFor(waitOptions);
    assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await screenshot(mobile, 'store-mobile');
    await loginAdmin(mobile);
    await mobile.getByRole('button', { name: 'Toggle navigation' }).click();
    await mobile.getByRole('link', { name: 'Monitoring', exact: true }).click();
    await pageReady(mobile, 'Monitoring');
    assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await mobile.getByRole('button', { name: 'Toggle color theme' }).click();
    assert.equal(await mobile.locator('html').getAttribute('data-theme'), 'dark');
    await mobile.close();
    result.pass('390-pixel storefront and admin navigation without page overflow; dark theme toggles');

    await customer.evaluate(() => sessionStorage.setItem('dc_jwt', 'expired-test-token'));
    await customer.reload();
    await pageReady(customer, 'Sign in');
    assert.equal(await customer.evaluate(() => sessionStorage.getItem('dc_jwt')), null);
    result.pass('Invalid session is cleared and protected pages redirect to sign-in');
    result.finish();
} catch (failure) {
    for (const [name, page] of [['customer', customer], ['admin', admin]]) {
        if (page && !page.url().endsWith('#login') && !page.url().endsWith('#register')) {
            await page.screenshot({ path: resolve(evidence, name + '-debug.png') }).catch(() => {});
        }
    }
    result.finish(failure);
} finally {
    if (id && admin) await api(admin, '/products/' + id + '/status', { status: 'inactive' }, 'PATCH').catch(() => {});
    await browser.close();
}
