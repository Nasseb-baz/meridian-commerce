export const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);
export const money = value => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(value));
export const number = (value, digits = 0) => value == null || !Number.isFinite(Number(value))
    ? '—' : Number(value).toLocaleString('en-US', { maximumFractionDigits: digits });
export const when = value => value ? new Date(value).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
export const id = value => Number(value);
export const crumb = (title, body, actions = '') => `<header class="page-heading"><div><h1>${esc(title)}</h1><p>${esc(body)}</p></div>${actions}</header>`;
const paths = {
    logo: 'M12 2 22 7.5 12 13 2 7.5 12 2Z M2 12l10 5.5L22 12 M2 16.5 12 22l10-5.5',
    bag: 'M6 7h12l2 14H4L6 7Z M9 9V6a3 3 0 0 1 6 0v3',
    grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
    box: 'M12 22l9-5V7l-9-5-9 5v10l9 5Z M3 7l9 5 9-5 M12 12v10',
    layers: 'M12 3 3 8l9 5 9-5-9-5Z M3 12l9 5 9-5 M3 16l9 5 9-5',
    orders: 'M7 4H5v17h14V4h-2 M9 3h6v4H9z M8 12h8 M8 16h8',
    users: 'M16 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z M21 21v-2a4 4 0 0 0-3-4 M16 3a4 4 0 0 1 0 8',
    pulse: 'M2 12h5l3-8 4 16 3-8h5',
    play: 'm8 5 12 7-12 7V5Z',
    chart: 'M3 3v18h18 M8 17v-5 M13 17V8 M18 17V5',
    network: 'M9 3h6v5H9z M2 16h6v5H2z M16 16h6v5h-6z M12 8v4 M5 16v-4h14v4',
    check: 'm5 12 4 4L19 6',
    bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9 M10 21h4',
    user: 'M5 21v-2a7 7 0 0 1 14 0v2 M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
    arrow: 'M4 12h15 m-6-6 6 6-6 6',
    search: 'M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0Z m-2 5 6 6',
    plus: 'M12 5v14 M5 12h14',
    close: 'm6 6 12 12 M18 6 6 18',
    moon: 'M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10Z',
    link: 'M13 5h6v6 M19 5l-8 8 M9 5H5v14h14v-4',
    menu: 'M4 6h16 M4 12h16 M4 18h16',
    image: 'M3 4h18v16H3z m0 13 5-5 4 4 3-3 6 6 M15 8h2',
    refresh: 'M20 7v5h-5 M20 12a8 8 0 1 0-3 6',
};
export function icon(name, size = 19) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name] || paths.box}"/></svg>`;
}

export function badge(value) {
    const word = String(value ?? 'Unavailable');
    const variant = /^(available|active|delivered|paid|healthy|up|passed|pass|verified|resolved|completed|connected|online)$/i.test(word) ? 'green'
        : /^(down|failed|fail|firing|unavailable|out of stock)$/i.test(word) ? 'red'
        : /^(pending|running|queued|recovering|partially verified)$/i.test(word) ? 'amber' : 'neutral';
    return `<span class="badge ${variant}"><i></i>${esc(word)}</span>`;
}

export const empty = (title, message = '') => `<div class="empty"><span>${icon('box', 25)}</span><strong>${esc(title)}</strong>${message ? `<p>${esc(message)}</p>` : ''}</div>`;
export const loading = '<p class="loading" role="status"><span></span> Loading…</p>';
export const error = message => `<div class="inline-error" role="alert">${esc(message)}</div>`;
export const button = (label, action, attrs = '', mode = 'secondary') =>
    `<button type="button" class="btn ${mode}" data-action="${action}" ${attrs}>${label}</button>`;

export function table(head, rows, label = '') {
    return rows.length ? `<div class="table-scroll" tabindex="0" aria-label="${esc(label || 'Scrollable table')}"><table><thead><tr>${head.map(text => `<th scope="col">${esc(text)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => '<tr>' + row.map(cell => `<td>${cell}</td>`).join('') + '</tr>').join('')}</tbody></table></div>`
        : empty('No results', 'Try changing the filters or return after new activity.');
}

export function metrics(values) {
    return `<div class="metrics">${values.map(([label, value, detail, glyph]) =>
        `<article class="metric"><div class="metric-label">${glyph ? icon(glyph) : ''}${esc(label)}</div><strong>${value}</strong>${detail ? `<small>${esc(detail)}</small>` : ''}</article>`).join('')}</div>`;
}
export const panel = (title, content, extra = '') => `<section class="panel"><div class="panel-title"><h2>${esc(title)}</h2>${extra}</div>${content}</section>`;
export const external = (label, target) => `<a class="btn secondary" href="http://${esc(location.hostname)}:${target}" target="_blank" rel="noopener noreferrer">${esc(label)} ${icon('link', 15)}</a>`;

export function pageButtons(meta) {
    if (!meta || meta.last_page < 2) return '';
    return `<div class="pagination">${button('Previous', 'page', `data-page="${meta.current_page - 1}" ${meta.current_page <= 1 ? 'disabled' : ''}`)}
        <span>Page ${number(meta.current_page)} of ${number(meta.last_page)}</span>
        ${button('Next', 'page', `data-page="${meta.current_page + 1}" ${meta.current_page >= meta.last_page ? 'disabled' : ''}`)}</div>`;
}
