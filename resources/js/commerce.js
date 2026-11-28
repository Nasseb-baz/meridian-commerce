import { badge, button, crumb, empty, error, esc, icon, id, loading, metrics, money, number, pageButtons, panel, table, when } from './ui';
import { operations } from './operations';

const app = document.querySelector('#commerce-app');
const dialog = document.querySelector('#dialog');
const toasts = document.querySelector('#toasts');
const storePages = ['store', 'products', 'cart', 'orders', 'notifications', 'account', 'login', 'register'];
const adminNav = {
    overview: ['Overview', 'grid'], 'admin-products': ['Products', 'box'], inventory: ['Inventory', 'layers'],
    'admin-orders': ['Orders', 'orders'], users: ['Users', 'users'], monitoring: ['Monitoring', 'pulse'],
    demo: ['Testing & Demo Center', 'play'], results: ['Test Results', 'chart'],
    architecture: ['System Architecture', 'network'], requirements: ['Requirements Checklist', 'check'],
};
const states = ['pending', 'paid', 'shipped', 'delivered', 'cancelled'];
const filters = { store: {}, products: {}, 'admin-products': {}, inventory: {}, orders: {}, 'admin-orders': {}, users: {}, notifications: {} };
let user, current, viewGeneration = 0, orderChannel, liveChannel, checkoutOrder, notificationArrival, notificationGeneration = 0;
let connection = 'Connecting';
let nextAfterLogin;
let photoPreview;
let cart = {};
try {
    const saved = JSON.parse(localStorage.getItem('meridian_cart') || '{}');
    cart = Object.fromEntries(Object.entries(saved).filter(([key, quantity]) => /^\d+$/.test(key) && Number.isInteger(quantity) && quantity >= 1 && quantity <= 100).slice(0, 50));
} catch { /* Discard invalid browser data. */ }

const isAdmin = () => user?.role === 'admin';
const cartCount = () => Object.values(cart).reduce((sum, quantity) => sum + quantity, 0);
const nav = (label, page, glyph) => `<a href="#${page}" ${current === page ? 'aria-current="page"' : ''}>${glyph ? icon(glyph) : ''}<span>${label}</span></a>`;
const brand = page => `<a class="brand" href="#${page}" aria-label="Meridian Commerce home"><span class="brand-mark">${icon('logo', 23)}</span>Meridian<span class="brand-type"> Commerce</span></a>`;
const imgPath = url => {
    if (!url) return '';
    try {
        const path = new URL(url, location.origin).pathname;
        return /^\/(?:catalog|storage\/(?:demo-catalog|products))\/[a-z\d._-]+\.(?:webp|jpe?g|png)$/i.test(path) ? path : '';
    } catch { return ''; }
};
const image = (item, css = '') => {
    const path = imgPath(item.image_url);
    return path ? `<img class="${css}" src="${esc(path)}" alt="${esc(item.name)}" loading="lazy">`
        : `<div class="photo-placeholder ${css}" aria-label="No product image">${icon('image', 34)}</div>`;
};

function toPage(page) {
    if (location.hash === '#' + page) render(page);
    else location.hash = page;
}
function setCart(product, quantity) {
    if (quantity > 0 && (cart[product] || Object.keys(cart).length < 50)) cart[product] = Math.min(100, quantity);
    else if (!quantity) delete cart[product];
    else return toast('Add up to 50 different products per order.', true);
    localStorage.setItem('meridian_cart', JSON.stringify(cart));
    app.querySelectorAll('[data-cart-count]').forEach(node => { node.textContent = cartCount(); });
}

function toast(message, danger = false) {
    const note = document.createElement('div');
    note.className = 'toast ' + (danger ? 'danger' : '');
    note.innerHTML = icon(danger ? 'close' : 'check') + `<span>${esc(message)}</span>`;
    toasts.append(note);
    setTimeout(() => note.remove(), 5400);
}

class ApiError extends Error {
    constructor(message, status) { super(message); this.status = status; }
}
async function api(path, options = {}) {
    const { method = 'GET', data, guest = false, authForm = false } = options;
    const headers = { Accept: 'application/json' };
    const token = sessionStorage.getItem('dc_jwt');
    if (token && !guest) headers.Authorization = 'Bearer ' + token;
    if (data && !(data instanceof FormData)) headers['Content-Type'] = 'application/json';
    const response = await fetch('/api/v1' + path, {
        method, headers, body: data instanceof FormData ? data : data ? JSON.stringify(data) : undefined,
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
        if (response.status === 401 && token && !authForm && !guest) {
            endSession();
            toast('Your session expired. Sign in to continue.', true);
            toPage('login');
        }
        const validation = body?.errors ? Object.values(body.errors).flat().join(' ') : null;
        throw new ApiError(validation || body?.message || `Request failed (HTTP ${response.status}).`, response.status);
    }
    return { body, headers: response.headers };
}
const request = async (path, options) => (await api(path, options)).body;

function openDialog(title, content) {
    closeOrderChannel();
    clearPreview();
    dialog.setAttribute('aria-label', title);
    dialog.innerHTML = `<div class="dialog-heading"><h2>${esc(title)}</h2>${button(icon('close'), 'close', 'aria-label="Close dialog"', 'icon-btn')}</div><div class="dialog-body">${content}</div>`;
    if (!dialog.open) dialog.showModal();
}
function clearPreview() {
    if (photoPreview) URL.revokeObjectURL(photoPreview);
    photoPreview = undefined;
}
function closeOrderChannel() {
    if (orderChannel) window.Echo?.leave(orderChannel);
    orderChannel = undefined;
}
document.querySelector('.skip').addEventListener('click', event => {
    event.preventDefault();
    document.querySelector('#content')?.focus();
});
dialog.addEventListener('close', () => {
    closeOrderChannel();
    clearPreview();
});
function confirmAction(title, message, confirm = 'Continue') {
    return new Promise(resolve => {
        openDialog(title, `<p>${esc(message)}</p><div class="dialog-actions"><button type="button" class="btn secondary" data-dismiss>Cancel</button><button type="button" class="btn primary" data-confirm>${esc(confirm)}</button></div>`);
        dialog.addEventListener('close', () => resolve(false), { once: true });
        dialog.querySelector('[data-dismiss]').onclick = () => dialog.close();
        dialog.querySelector('[data-confirm]').onclick = () => { resolve(true); dialog.close(); };
    });
}

function setConnection(value) {
    connection = value;
    const node = app.querySelector('[data-reverb]');
    if (node) node.innerHTML = badge(value);
}
function connectLive() {
    if (!user || !window.Echo || liveChannel) return;
    const activeUser = user.id;
    liveChannel = 'App.Models.User.' + activeUser;
    setConnection('Connecting');
    window.Echo.private(liveChannel)
        .subscribed(() => setConnection('Connected'))
        .error(() => setConnection('Unavailable'))
        .listen('.notification.created', async () => {
            if (user?.id !== activeUser) return;
            const generation = ++notificationGeneration;
            try {
                const notices = await request('/notifications');
                if (generation !== notificationGeneration || user?.id !== activeUser) return;
                toast(notices.data[0]?.title || 'New notification');
                if (checkoutOrder) {
                    const notice = notices.data.find(item => item.message === `Your order #${checkoutOrder.id} was placed successfully.`);
                    if (notice) {
                        notificationArrival = notice.created_at;
                        const node = dialog.querySelector('[data-order-processing]');
                        if (node) node.innerHTML = processingLabel();
                    }
                }
                if (current === 'notifications') render(current);
            } catch { /* The REST session can expire independently of Reverb. */ }
        });
    if (isAdmin()) window.Echo.private('admin.orders').listen('.OrderCreatedForAdmin', () => {
        toast('A new order was placed.');
        if (['overview', 'admin-orders'].includes(current) && !dialog.open) render(current);
    });
}
window.Echo?.connector.pusher.connection.bind('state_change', ({ current: state }) => {
    if (user && state !== 'connected') setConnection(state === 'connecting' ? 'Connecting' : 'Unavailable');
});
function endSession() {
    sessionStorage.removeItem('dc_jwt');
    if (liveChannel) window.Echo?.leave(liveChannel);
    window.Echo?.leave('admin.orders');
    liveChannel = undefined;
    closeOrderChannel();
    if (dialog.open) dialog.close();
    user = checkoutOrder = notificationArrival = undefined;
    setConnection('Connecting');
}

function shell(page) {
    const theme = button(icon('moon'), 'theme', 'aria-label="Toggle color theme" title="Toggle color theme"', 'icon-btn');
    const account = user ? nav('Account', 'account', 'user') : nav('Sign in', 'login', 'user');
    if (isAdmin()) {
        const groups = [Object.keys(adminNav).slice(0, 5), Object.keys(adminNav).slice(5)];
        return `<div class="admin-shell"><aside class="sidebar">${brand('overview')}
          <nav aria-label="Administration">${groups.map((keys, index) => `<div class="nav-group"><div class="nav-label">${index ? 'Distributed systems' : 'Commerce'}</div>${keys.map(key => nav(adminNav[key][0], key, adminNav[key][1])).join('')}</div>`).join('')}</nav>
          <div class="sidebar-bottom"><a href="#store">${icon('bag')} Storefront ${icon('arrow', 14)}</a></div></aside>
          <div class="admin-main"><header class="admin-top"><div>${button(icon('menu'), 'menu', 'aria-label="Toggle navigation" aria-expanded="false"', 'icon-btn menu-toggle')}<span>Workspace</span><span class="slash">/</span><strong>${esc(adminNav[page]?.[0] || 'Administration')}</strong></div>
          <div>${theme}<button class="profile" type="button" data-action="account" title="Account"><span class="avatar">${esc(user.name.slice(0, 1))}</span><span><strong>${esc(user.name)}</strong><small>Administrator</small></span></button>${button('Sign out', 'logout')}</div></header>
          <main id="content" class="workspace" tabindex="-1">${loading}</main></div></div>`;
    }
    return `<div class="store-shell"><header class="store-top"><div class="store-nav">${brand('store')}<nav aria-label="Storefront">${nav('Store', 'store')}${nav('Products', 'products')}${user?.role === 'customer' ? nav('My orders', 'orders') : ''}</nav>
       <div class="store-actions">${theme}${user ? `<a class="icon-btn" href="#notifications" aria-label="Notifications" title="Notifications">${icon('bell')}</a>` : ''}
       ${isAdmin() ? '<a href="#overview" class="btn secondary">Workspace</a>' : account}${!isAdmin() ? `<a class="cart-link" href="#cart" aria-label="Cart">${icon('bag')}<span data-cart-count>${cartCount()}</span></a>` : ''}</div></div></header>
       <main id="content" class="store-content" tabindex="-1">${loading}</main>
       <footer class="store-footer"><div>${brand('store')}<span>Storefront</span></div><nav aria-label="Footer">${nav('Products', 'products')}${nav(user ? 'Account' : 'Sign in', user ? 'account' : 'login')}</nav></footer></div>`;
}

function pageFromHash() {
    return location.hash.slice(1).split('?')[0] || (isAdmin() ? 'overview' : 'store');
}

async function render(page = pageFromHash()) {
    if (Object.hasOwn(adminNav, page) && !isAdmin()) {
        if (!user) nextAfterLogin = page;
        page = user ? 'store' : 'login';
        toast('Administrator sign-in required.', true);
        history.replaceState(null, '', '#' + page);
    }
    if (['account', 'orders', 'notifications'].includes(page) && !user) {
        nextAfterLogin = page;
        page = 'login';
        history.replaceState(null, '', '#login');
    }
    if (!storePages.includes(page) && !Object.hasOwn(adminNav, page)) page = 'store';
    const generation = ++viewGeneration;
    const switched = current !== page || !app.querySelector('#content');
    current = page;
    if (switched) {
        app.innerHTML = shell(page);
        window.scrollTo(0, 0);
    }
    const menuTitle = adminNav[page]?.[0] || ({ orders: 'My orders', login: 'Sign in', register: 'Create account' })[page] || (page.charAt(0).toUpperCase() + page.slice(1));
    document.title = menuTitle + ' · Meridian Commerce';
    const content = app.querySelector('#content');
    content.setAttribute('aria-busy', 'true');
    try {
        const html = await views[page]();
        if (generation !== viewGeneration) return;
        content.innerHTML = html;
        ops.afterRender(page);
    } catch (failure) {
        if (generation !== viewGeneration) return;
        content.innerHTML = crumb(menuTitle, '') + error(failure.message) + button('Try again', 'refresh');
    } finally {
        if (generation === viewGeneration) content.removeAttribute('aria-busy');
    }
}

const searchForm = (placeholder, options = '') => `<form class="search-form" data-form="filter"><label class="search-field">${icon('search', 18)}<input name="search" type="search" aria-label="${esc(placeholder)}" placeholder="${esc(placeholder)}" maxlength="80" value="${esc(filters[current]?.search || '')}"></label>${options}<button class="btn secondary" type="submit">Apply</button></form>`;
const select = (name, label, options, value) => `<label class="sr-only" for="filter-${name}">${esc(label)}</label><select name="${name}" id="filter-${name}">${options.map(([key, text]) => `<option value="${esc(key)}" ${key === value ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select>`;
function params(page, perPage = 12) {
    return new URLSearchParams(Object.entries({ per_page: perPage, ...filters[page] }).filter(([, value]) => value !== ''));
}
const sortOptions = [['featured', 'Featured'], ['newest', 'Newest'], ['price_asc', 'Price low to high'], ['price_desc', 'Price high to low'], ['name', 'Name A–Z']];
function catalogCard(product) {
    return `<article class="product-card"><button type="button" data-action="product" data-id="${id(product.id)}" class="product-photo" aria-label="View ${esc(product.name)}">${image(product)}</button>
      <div class="product-info"><div class="product-category">${esc(product.category)}</div><h3><button class="text-link" type="button" data-action="product" data-id="${id(product.id)}">${esc(product.name)}</button></h3>
      <p>${esc(product.description || 'Product details available in the catalog.')}</p><div class="product-meta"><strong>${money(product.price)}</strong><span>${product.stock > 0 ? 'In stock · ' + number(product.stock) : 'Out of stock'}</span></div>
      ${!isAdmin() ? button(icon('plus', 16) + ' Add to cart', 'add', `data-id="${id(product.id)}" data-stock="${id(product.stock)}" ${product.stock < 1 ? 'disabled' : ''}`, 'secondary add-button') : ''}</div></article>`;
}
async function catalog(page) {
    const guest = { guest: true };
    const productQuery = params(page, page === 'store' ? 8 : 12);
    const data = await request('/products?' + productQuery, guest);
    return `${page === 'store' ? `<section class="hero"><div class="hero-copy"><div class="eyebrow">The Meridian collection</div><h1>Good design.<br>Every day.</h1><p>Explore everyday essentials for work, home, and wherever life takes you.</p><a class="btn primary" href="#products">Shop products ${icon('arrow', 17)}</a></div><div class="hero-photo"><img src="/catalog/headphones.jpg" alt="Wireless over-ear headphones"></div></section>` : crumb('Products', 'Browse the full collection by name, category, or price.')}
      <section class="catalog"><div class="catalog-toolbar"><div>${page === 'store' ? '<h2>Shop the collection</h2>' : ''}<p>${number(data.meta?.total)} products</p></div>
      ${searchForm('Search products', select('category', 'Category', [['', 'All categories'], ...['Fashion', 'Tech', 'Home', 'Accessories'].map(value => [value, value])], filters[page].category) + select('sort', 'Sort by', sortOptions, filters[page].sort || 'featured'))}</div>
      ${data.data.length ? `<div class="product-grid">${data.data.map(catalogCard).join('')}</div>` : empty('No products found', 'Try a different search or category.')}
      ${pageButtons(data.meta)}</section>`;
}
async function productDetails(productId) {
    openDialog('Product details', loading);
    const { data: product } = await request('/products/' + productId, { guest: !isAdmin() });
    if (!dialog.open) return;
    dialog.querySelector('.dialog-body').innerHTML = `<div class="product-detail">${image(product)}<div><div class="product-category">${esc(product.category)}</div><h3>${esc(product.name)}</h3><p>${esc(product.description)}</p><div class="product-meta"><strong>${money(product.price)}</strong>${badge(product.stock > 0 ? 'Available' : 'Out of stock')}</div><p>${number(product.stock)} units available</p>
      ${!isAdmin() ? button('Add to cart', 'add', `data-id="${id(product.id)}" data-stock="${id(product.stock)}" ${product.stock < 1 ? 'disabled' : ''}`, 'primary') : ''}</div></div>`;
}
async function cartView() {
    if (!cartCount()) return crumb('Shopping cart', 'Review your selections before you place an order.') + empty('Your cart is empty', 'Browse products to find something you like.') + '<a class="btn primary" href="#products">Browse products</a>';
    const lines = await Promise.all(Object.entries(cart).map(async ([productId, quantity]) => {
        try {
            const { data: product } = await request('/products/' + productId, { guest: true });
            return { productId, product, quantity };
        } catch (failure) {
            if (failure.status !== 404) throw failure;
            return { productId, quantity };
        }
    }));
    const allowed = lines.every(({ product, quantity }) => product && product.stock >= quantity);
    const total = lines.reduce((sum, line) => sum + (line.product?.price || 0) * line.quantity, 0);
    const rows = lines.map(({ productId, product, quantity }) => [
        `<div class="table-product">${image(product || {}, 'thumb')}<div><strong>${esc(product?.name || 'Product #' + productId)}</strong><small>${product ? number(product.stock) + ' available' : 'Unavailable'}</small></div></div>`,
        product ? money(product.price) : '—',
        `<input class="quantity" type="number" name="quantity" min="1" max="${Math.min(100, Math.max(quantity, product?.stock || 1))}" value="${quantity}" data-quantity="${id(productId)}" aria-label="Quantity for ${esc(product?.name || 'product #' + productId)}">`,
        product && quantity <= product.stock ? money(product.price * quantity) : badge('Unavailable'),
        button('Remove', 'remove', `data-id="${id(productId)}"`, 'text-btn'),
    ]);
    return crumb('Shopping cart', 'Review your selections before you place an order.') + `<div class="cart-layout">${panel('Items in your cart', table(['Product', 'Unit price', 'Quantity', 'Subtotal', 'Action'], rows))}
      ${panel('Order summary', `<div class="summary-line"><span>Estimated total</span><strong>${money(total)}</strong></div><p class="muted">Final price and availability are confirmed by the server.</p>
      ${!allowed ? error('Adjust the quantities or remove unavailable items.') : ''}
      ${button(user ? 'Place order' : 'Sign in to checkout', 'checkout', allowed ? '' : 'disabled', 'primary full')}`)}</div>`;
}
function processingLabel() {
    return notificationArrival ? badge('Completed') + `<span>Confirmation notification received at ${esc(when(notificationArrival))}.</span>`
        : badge('Queued') + '<span>Waiting for the confirmation notification.</span>';
}
function orderBody(order, placed = false) {
    const items = (order.items || []).map(item => [esc(item.product_name || '#' + item.product_id), number(item.quantity), money(item.unit_price), money(item.unit_price * item.quantity)]);
    let actions = '';
    if (isAdmin() && order.status !== 'cancelled') {
        actions = `<form class="status-form" data-form="order-status" data-id="${id(order.id)}">
           <label>Update status<select name="status">${states.filter(state => state !== 'cancelled').map(state => `<option ${state === order.status ? 'selected' : ''}>${state}</option>`).join('')}</select></label>
           <button class="btn primary" type="submit">Save status</button>
           ${button('Cancel order', 'cancel-order', `data-id="${id(order.id)}"`, 'danger-btn')}</form>`;
    }
    return `<div class="order-status"><span data-order-state>${badge(order.status)}</span><span>${esc(when(order.created_at))}</span></div>
      ${order.customer ? `<p><strong>Customer</strong> · ${esc(order.customer.name)} · ${esc(order.customer.email)}</p>` : ''}
      ${table(['Product', 'Quantity', 'Unit price', 'Total'], items)}
      <div class="summary-line"><span>Total</span><strong>${money(order.total)}</strong></div>
      ${order.correlation_id ? `<div class="correlation"><strong>Correlation ID</strong><code>${esc(order.correlation_id)}</code>${button('Copy', 'copy', `data-value="${esc(order.correlation_id)}"`)}${isAdmin() ? button('Search logs', 'trace-link', `data-value="${esc(order.correlation_id)}"`) : ''}</div>` : ''}
      ${placed ? `<div class="order-status" data-order-processing>${processingLabel()}</div>` : ''}
      <div class="form-error" role="alert"></div>${actions}`;
}
function showOrder(order, placed = false) {
    openDialog((placed ? 'Order placed · #' : 'Order #') + order.id, orderBody(order, placed));
    if (user && window.Echo) {
        orderChannel = 'orders.' + order.id;
        window.Echo.private(orderChannel).listen('.OrderStatusUpdated', ({ order: updated }) => {
            const status = dialog.querySelector('[data-order-state]');
            if (status) status.innerHTML = badge(updated.status);
            if (['orders', 'admin-orders'].includes(current)) render(current);
        });
    }
}
async function checkout() {
    if (!user) { nextAfterLogin = 'cart'; return toPage('login'); }
    if (isAdmin() || !cartCount()) return;
    const { body, headers } = await api('/orders', { method: 'POST', data: { items: Object.entries(cart).map(([product, quantity]) => ({ product_id: Number(product), quantity })) } });
    checkoutOrder = { ...body.data, correlation_id: body.data.correlation_id || headers.get('X-Correlation-ID') };
    notificationArrival = undefined;
    Object.keys(cart).forEach(product => setCart(product, 0));
    showOrder(checkoutOrder, true);
    toPage('orders');
    request('/notifications').then(notices => {
        const notice = notices.data.find(item => item.message === `Your order #${checkoutOrder?.id} was placed successfully.`);
        if (notice) {
            notificationArrival = notice.created_at;
            const node = dialog.querySelector('[data-order-processing]');
            if (node) node.innerHTML = processingLabel();
        }
    }).catch(() => {});
}

function authForm(register) {
    const name = register ? '<label>Full name<input name="name" required maxlength="100" autocomplete="name"></label>' : '';
    const password = register ? 'new-password' : 'current-password';
    return `<div class="auth-layout"><section class="auth-aside"><span class="brand-mark">${icon('logo', 25)}</span><h2>Meridian<br>Commerce</h2><p>Your orders, notifications, and account in one place.</p></section>
       <section class="auth-card"><h1>${register ? 'Create an account' : 'Sign in'}</h1><p>${register ? 'Create a customer account to place orders.' : 'Sign in to your customer or administrator account.'}</p>
       <form data-form="${register ? 'register' : 'login'}">${name}<label>Email address<input name="email" type="email" required maxlength="191" autocomplete="email"></label>
       <label>Password<input name="password" type="password" required ${register ? 'minlength="8"' : ''} autocomplete="${password}"></label>
       ${register ? '<small>Use 8 or more characters with letters and numbers.</small><label>Confirm password<input name="password_confirmation" type="password" minlength="8" autocomplete="new-password" required></label>' : ''}
       <div class="form-error" role="alert"></div><button class="btn primary full" type="submit">${register ? 'Create account' : 'Sign in'}</button></form>
       <p>${register ? 'Already registered? <a href="#login">Sign in</a>' : 'New to Meridian? <a href="#register">Create an account</a>'}</p></section></div>`;
}
async function authenticate(form, which) {
    const data = Object.fromEntries(new FormData(form));
    const session = await request('/auth/' + which, { method: 'POST', data, authForm: true, guest: true });
    endSession();
    sessionStorage.setItem('dc_jwt', session.access_token);
    user = session.user;
    connectLive();
    const target = nextAfterLogin;
    nextAfterLogin = undefined;
    toPage(isAdmin() ? (Object.hasOwn(adminNav, target) ? target : 'overview') : (storePages.includes(target) ? target : 'store'));
    toast(which === 'register' ? 'Your customer account is ready.' : 'Signed in.');
}
async function orders(page) {
    const admin = page === 'admin-orders';
    const data = await request('/orders?' + params(page));
    const columns = ['Order', ...(admin ? ['Customer'] : []), 'Placed', 'Status', 'Items', 'Total', 'Details'];
    const rows = data.data.map(order => [
        `<strong>#${id(order.id)}</strong>`,
        ...(admin ? [`${esc(order.customer?.name)}<small>${esc(order.customer?.email)}</small>`] : []),
        esc(when(order.created_at)), badge(order.status), number(order.items?.reduce((sum, item) => sum + item.quantity, 0)),
        money(order.total), button('View order', 'open-order', `data-id="${id(order.id)}"`),
    ]);
    return crumb(admin ? 'Orders' : 'My orders', admin ? 'Review purchases, update order status, and inspect Correlation IDs.' : 'See your purchases and follow their status.') +
        searchForm(admin ? 'Order ID, customer, or email' : 'Search order ID', select('status', 'Status', [['', 'All statuses'], ...states.map(state => [state, state])], filters[page].status)) +
        panel('Order history', table(columns, rows)) + pageButtons(data.meta);
}
async function notices() {
    const data = await request('/notifications?' + params('notifications', 10));
    return crumb('Notifications', 'Order confirmations and status updates delivered to your account.') +
        panel('Inbox', data.data.length ? `<ul class="list">${data.data.map(note => `<li><span class="list-icon">${icon('bell')}</span><div><strong>${esc(note.title)}</strong><p>${esc(note.message)}</p><small>${esc(when(note.created_at))}</small></div>${!note.read_at ? button('Mark as read', 'read', `data-id="${id(note.id)}"`) : badge('Read')}</li>`).join('')}</ul>` : empty('You are up to date.'),
        `<div class="reverb-label">Reverb <span data-reverb>${badge(connection)}</span></div>`) + pageButtons(data);
}
async function overview() {
    const data = await request('/admin/overview');
    const action = `<a class="btn primary" href="#monitoring">${icon('pulse')} Open monitoring</a>`;
    return crumb('Overview', 'Sales, inventory, and recent activity across the store.', action) +
        metrics([['Products', number(data.products), 'Catalog records', 'box'], ['Users', number(data.users), 'Registered accounts', 'users'],
            ['Orders', number(data.orders), 'All statuses', 'orders'], ['Revenue', money(data.revenue), 'Delivered orders only', 'chart'],
            ['Completed', number(data.completed), 'Delivered', 'check'], ['Pending', number(data.pending), 'Awaiting processing', 'orders'],
            ['Cancelled', number(data.cancelled), 'Cancelled orders', 'orders'], ['Low stock', number(data.low_stock_count), 'Active products with ≤5 units', 'layers']]) +
        `<div class="two-columns">${panel('Recent orders', table(['Order', 'Customer', 'Status', 'Total'], data.recent_orders.map(order => [
            button('#' + id(order.id), 'open-order', `data-id="${id(order.id)}"`, 'text-btn'), esc(order.user?.name), badge(order.status), money(order.total)])), '<a href="#admin-orders">All orders</a>')}
        ${panel('Low-stock products', table(['Product', 'Available'], data.low_stock.map(product => [esc(product.name), number(product.stock)])), '<a href="#inventory">Inventory</a>')}</div>
        ${panel('Recent notifications', data.recent_notifications.length ? `<ul class="list">${data.recent_notifications.map(note => `<li><span class="list-icon">${icon('bell')}</span><div><strong>${esc(note.title)}</strong><p>${esc(note.message)}</p></div><small>${esc(when(note.created_at))}</small></li>`).join('')}</ul>` : empty('No recent notifications'))}`;
}
async function manageProducts(page) {
    const data = await request('/products?' + params(page));
    const inventory = page === 'inventory';
    const rows = data.data.map(product => [
        `<div class="table-product">${image(product, 'thumb')}<div><strong>${esc(product.name)}</strong><small>#${id(product.id)}</small></div></div>`,
        esc(product.category), money(product.price), number(product.stock), badge(product.status),
        `<div class="actions">${button(inventory ? 'Update stock' : 'Edit', 'edit-product', `data-id="${id(product.id)}"`)}${inventory ? '' : button(product.status === 'active' ? 'Deactivate' : 'Activate', 'product-status', `data-id="${id(product.id)}" data-status="${esc(product.status)}"`, 'text-btn')}</div>`,
    ]);
    return crumb(inventory ? 'Inventory' : 'Products', inventory ? 'Inspect the catalog stock projection and update units through Inventory gRPC.' : 'Add and edit products, images, prices, and availability.',
        inventory ? '' : button(icon('plus') + ' Add product', 'edit-product', '', 'primary')) +
        searchForm('Search products', select('sort', 'Sort by', sortOptions, filters[page].sort || 'featured')) +
        panel(inventory ? 'Stock levels' : 'Product catalog', table(['Product', 'Category', 'Price', 'Units', 'Status', 'Actions'], rows)) + pageButtons(data.meta);
}
async function editProduct(productId) {
    const stockOnly = current === 'inventory';
    const product = productId ? (await request('/products/' + productId)).data : {};
    const photo = `<div class="upload"><div class="upload-preview" data-preview>${image(product)}</div><label>Product image<input type="file" name="image" accept="image/jpeg,image/png,image/webp"><small>JPEG, PNG, or WebP. Up to 2 MB and 2048 × 2048.</small></label></div>`;
    const input = (name, title, attrs) => `<label>${title}<input name="${name}" value="${esc(product[name] ?? '')}" ${attrs} required></label>`;
    openDialog(stockOnly ? 'Update stock' : (productId ? 'Edit product' : 'New product'), `<form data-form="product" data-id="${productId || ''}">
      ${stockOnly ? `<p>${esc(product.name)} · #${id(product.id)}</p>` : photo + input('name', 'Product name', 'maxlength="150"') + `<label>Description<textarea name="description" rows="3" maxlength="5000">${esc(product.description)}</textarea></label><div class="form-grid">
      ${input('category', 'Category', 'maxlength="50"')}${input('price', 'Price (USD)', 'type="number" min="0" max="999999.99" step=".01"')}</div>`}
      ${input('stock', 'Stock quantity', 'type="number" min="0" max="2147483647" step="1"')}<div class="form-error" role="alert"></div><div class="dialog-actions">${button('Close', 'close')}<button class="btn primary" type="submit">${productId ? 'Save changes' : 'Create product'}</button></div></form>`);
}
async function users() {
    const data = await request('/admin/users?' + params('users', 15));
    return crumb('Users', 'Review registered accounts and their existing roles.') +
        searchForm('Search by name or email') + panel('User directory', table(['Name', 'Email', 'Role', 'Registered'], data.data.map(account => [
            esc(account.name), esc(account.email), badge(account.role), esc(when(account.created_at)),
        ]))) + pageButtons(data);
}
const account = () => crumb('Account', 'Your Meridian Commerce profile.') + panel('Profile', `<dl class="profile-details"><dt>Name</dt><dd>${esc(user.name)}</dd><dt>Email</dt><dd>${esc(user.email)}</dd><dt>Role</dt><dd>${badge(user.role)}</dd><dt>Notifications</dt><dd class="reverb-label">Reverb <span data-reverb>${badge(connection)}</span></dd></dl>${button('Sign out', 'logout', '', 'primary')}`);
const ops = operations({ api: request, button, confirmAction, dialog, render, getPage: () => current, openDialog, toPage, toast });
const views = {
    store: () => catalog('store'), products: () => catalog('products'), cart: cartView,
    login: () => authForm(false), register: () => authForm(true),
    orders: () => orders('orders'), notifications: notices, account, overview,
    'admin-orders': () => orders('admin-orders'), 'admin-products': () => manageProducts('admin-products'),
    inventory: () => manageProducts('inventory'), users, ...ops.views,
};

const actions = {
    theme: () => {
        const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        document.documentElement.dataset.theme = theme;
        localStorage.setItem('meridian_theme', theme);
    },
    menu: buttonNode => {
        const expanded = app.classList.toggle('navigation-open');
        buttonNode.setAttribute('aria-expanded', expanded);
    },
    refresh: () => render(),
    account: () => toPage('account'),
    logout: async () => {
        try { await request('/auth/logout', { method: 'POST' }); }
        finally { endSession(); toPage('store'); }
    },
    product: node => productDetails(id(node.dataset.id)),
    add: node => {
        const product = id(node.dataset.id);
        if ((cart[product] || 0) >= id(node.dataset.stock)) return toast('No more units are available.', true);
        setCart(product, (cart[product] || 0) + 1);
        toast('Added to your cart.');
    },
    remove: node => { setCart(id(node.dataset.id), 0); render('cart'); },
    checkout,
    'open-order': async node => showOrder((await request('/orders/' + id(node.dataset.id))).data),
    copy: async node => { await navigator.clipboard.writeText(node.dataset.value); toast('Correlation ID copied.'); },
    'trace-link': node => { dialog.close(); ops.searchTrace(node.dataset.value); },
    close: () => dialog.close(),
    page: node => { filters[current].page = id(node.dataset.page); render(); },
    read: async node => { await request('/notifications/' + id(node.dataset.id) + '/read', { method: 'PATCH' }); render(current); },
    'edit-product': node => editProduct(id(node.dataset.id)),
    'product-status': async node => {
        const next = node.dataset.status === 'active' ? 'inactive' : 'active';
        if (await confirmAction('Change product availability', next === 'active' ? 'Show this product in the public catalog?' : 'Hide this product from the public catalog?', 'Confirm')) {
            await request('/products/' + id(node.dataset.id) + '/status', { method: 'PATCH', data: { status: next } });
            toast('Product availability updated.');
            render();
        }
    },
    'cancel-order': async node => {
        const orderId = id(node.dataset.id);
        if (await confirmAction('Cancel order #' + orderId, 'The order will be cancelled and reserved inventory will be released.', 'Cancel order')) {
            const { data } = await request('/orders/' + orderId + '/status', { method: 'PATCH', data: { status: 'cancelled' } });
            toast('Order cancelled and stock released.');
            await render();
            showOrder(data);
        }
    },
    ...ops.actions,
};
const forms = {
    filter: form => {
        filters[current] = { ...Object.fromEntries(new FormData(form)), page: 1 };
        return render();
    },
    login: form => authenticate(form, 'login'),
    register: form => authenticate(form, 'register'),
    product: async form => {
        const data = new FormData(form);
        if (data.get('image') instanceof File && !data.get('image').size) data.delete('image');
        const productId = id(form.dataset.id);
        if (productId) data.set('_method', 'PUT');
        await request('/products' + (productId ? '/' + productId : ''), { method: 'POST', data });
        dialog.close();
        toast(productId ? 'Product updated.' : 'Product created.');
        if (!productId) filters['admin-products'] = { sort: 'newest' };
        await render();
    },
    'order-status': async form => {
        const { data } = await request('/orders/' + id(form.dataset.id) + '/status', { method: 'PATCH', data: Object.fromEntries(new FormData(form)) });
        toast('Order status updated.');
        await render();
        showOrder(data);
    },
    ...ops.forms,
};

document.addEventListener('click', async event => {
    const control = event.target.closest('[data-action]');
    if (!control || control.disabled) return;
    const action = actions[control.dataset.action];
    if (!action) return;
    control.disabled = true;
    try { await action(control); }
    catch (failure) {
        if (control.dataset.action === 'product' && dialog.open) dialog.querySelector('.dialog-body').innerHTML = error(failure.message);
        else toast(failure.message, true);
    } finally { control.disabled = false; }
});

document.addEventListener('submit', async event => {
    const form = event.target.closest('[data-form]');
    if (!form || !forms[form.dataset.form]) return;
    event.preventDefault();
    const submit = form.querySelector('button[type="submit"]');
    const feedback = form.querySelector('.form-error');
    if (feedback) feedback.textContent = '';
    if (submit) submit.disabled = true;
    try { await forms[form.dataset.form](form); }
    catch (failure) {
        if (feedback) feedback.textContent = failure.message;
        else toast(failure.message, true);
    } finally { if (submit) submit.disabled = false; }
});

document.addEventListener('change', event => {
    const node = event.target;
    if (node.matches('[data-quantity]')) {
        setCart(id(node.dataset.quantity), Math.max(1, Math.min(100, Math.trunc(Number(node.value) || 1))));
        render('cart');
    }
    if (node.matches('input[name="image"]')) {
        clearPreview();
        const file = node.files[0];
        if (!file) return;
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 2 * 1024 * 1024) {
            node.value = '';
            toast('Choose a JPEG, PNG, or WebP image up to 2 MB.', true);
            return;
        }
        photoPreview = URL.createObjectURL(file);
        dialog.querySelector('[data-preview]').innerHTML = `<img src="${esc(photoPreview)}" alt="Selected image preview">`;
    }
});
document.documentElement.dataset.theme = localStorage.getItem('meridian_theme') === 'dark' ? 'dark' : 'light';
localStorage.removeItem('dc_jwt');
window.addEventListener('hashchange', () => { app.classList.remove('navigation-open'); render(); });

async function start() {
    if (sessionStorage.getItem('dc_jwt')) {
        try { user = (await request('/auth/me')).data; connectLive(); }
        catch { /* The protected route will request sign-in. */ }
    }
    await render();
}
start();
