// Small DOM helpers. Everything user-provided goes through text nodes,
// never through innerHTML, so stored data can't inject scripts.

/**
 * el('div', { class: 'x', onclick: fn }, 'text', childNode, [more, children])
 * Attributes starting with "on" become event listeners. null/false children are skipped.
 */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'class') {
      node.className = value;
    } else if (key === 'dataset') {
      Object.assign(node.dataset, value);
    } else if (key === 'style' && typeof value === 'object') {
      Object.assign(node.style, value);
    } else if (value === true) {
      node.setAttribute(key, '');
    } else {
      node.setAttribute(key, String(value));
    }
  }
  appendChildren(node, children);
  return node;
}

/** Like node.replaceChildren(), but skips null/false (the DOM would print "null"). */
export function setChildren(node, ...children) {
  node.replaceChildren();
  appendChildren(node, children);
  return node;
}

function appendChildren(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) appendChildren(node, child);
    else if (child instanceof Node) node.appendChild(child);
    else node.appendChild(document.createTextNode(String(child)));
  }
}

/** Inline SVG icons (static markup, no user data). */
const ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
  wallet: '<path d="M20 7H5a2 2 0 0 1 0-4h13v4"/><path d="M3 5v14a2 2 0 0 0 2 2h15V7"/><circle cx="16" cy="14" r="1.2"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  expand: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
  ext: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  flame: '<path d="M12 2s5 5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5 0 2 1 3 2 3 0-4 1-6.5 1-8.5Z"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8Z"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  gift: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
};

export function icon(name, size = 18) {
  const span = document.createElement('span');
  span.className = 'icon';
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</svg>`;
  return span;
}

// ---------- toasts ----------
export function toast(message, type = 'info', ms = 4000) {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = el('div', { id: 'toast-container', role: 'status', 'aria-live': 'polite' });
    document.body.appendChild(container);
  }
  const node = el('div', { class: `toast ${type}` }, message);
  container.appendChild(node);
  setTimeout(() => {
    node.classList.add('leaving');
    setTimeout(() => node.remove(), 300);
  }, ms);
}

// ---------- modals ----------
let openModals = 0;

/**
 * Opens a modal. `build(close)` returns { title, body, footer? } nodes.
 * Returns the close function. Escape / click outside closes it.
 */
export function openModal({ title, body, footer, size = '', onClose }) {
  const overlay = el('div', { class: 'overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
    openModals = Math.max(0, openModals - 1);
    if (!openModals) document.body.style.overflow = '';
    onClose?.();
  };
  const onKey = (e) => {
    if (e.key === 'Escape' && overlay === document.querySelector('.overlay:last-of-type')) close();
  };
  const modal = el(
    'div',
    { class: `modal ${size}` },
    el('div', { class: 'modal-head' },
      el('h2', {}, title),
      el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: close }, icon('x')),
    ),
    el('div', { class: 'modal-body' }, body),
    footer ? el('div', { class: 'modal-foot' }, footer) : null,
  );
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', onKey);
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
  openModals += 1;
  document.body.style.overflow = 'hidden';
  const first = modal.querySelector('input, select, textarea');
  if (first) setTimeout(() => first.focus(), 30);
  return close;
}

export function confirmDialog(message, { okLabel = 'OK', danger = false } = {}) {
  return new Promise((resolve) => {
    let result = false;
    const close = openModal({
      title: 'Please confirm',
      size: 'sm',
      body: el('p', { style: { margin: 0 } }, message),
      footer: el('div', { class: 'right' },
        el('button', { class: 'btn btn-ghost', type: 'button', onclick: () => close() }, 'Cancel'),
        el('button', {
          class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, type: 'button',
          onclick: () => { result = true; close(); },
        }, okLabel),
      ),
      onClose: () => resolve(result),
    });
  });
}

// ---------- formatting ----------
export function shortAddress(address = '') {
  if (!address) return '';
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

/** Only http(s) links are ever rendered as clickable. Returns null otherwise. */
export function safeUrl(value) {
  if (!value) return null;
  const raw = String(value).trim();
  for (const candidate of [raw, `https://${raw}`]) {
    try {
      const url = new URL(candidate);
      if ((url.protocol === 'https:' || url.protocol === 'http:') && url.hostname.includes('.')) return url.href;
    } catch { /* try next */ }
  }
  return null;
}

export function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

export function formatMoney(n) {
  const v = Number(n) || 0;
  return v.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: v % 1 ? 2 : 0 });
}

export function formatDate(d, withTime = false) {
  if (!d) return '';
  const date = new Date(d);
  return date.toLocaleDateString(undefined, {
    day: '2-digit', month: 'short', year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  });
}

/** "in 3d", "in 5h", "2d ago" */
export function relativeTime(d, now = new Date()) {
  if (!d) return '';
  const diff = new Date(d).getTime() - now.getTime();
  const abs = Math.abs(diff);
  const units = [['d', 86400000], ['h', 3600000], ['m', 60000]];
  let text = 'now';
  for (const [u, ms] of units) {
    if (abs >= ms) { text = `${Math.floor(abs / ms)}${u}`; break; }
  }
  if (text === 'now') return 'now';
  return diff >= 0 ? `in ${text}` : `${text} ago`;
}

/** value for <input type="datetime-local"> from an ISO string */
export function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromLocalInput(value) {
  return value ? new Date(value).toISOString() : null;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied to clipboard', 'success', 1800);
  } catch {
    toast('Copy failed', 'error');
  }
}

export function friendlyError(err) {
  const msg = (err && (err.message || err.error_description || String(err))) || 'Unknown error';
  if (err?.code === 4001 || /reject|denied|cancel/i.test(msg)) return 'Request cancelled in the wallet.';
  if (/provider is disabled|web3_provider_disabled/i.test(msg)) {
    return 'Wallet login is not enabled on the server yet (Supabase → Authentication → Providers → Web3).';
  }
  if (/not allowed on this server|another app|does not match the one in URI|does not use HTTPS/i.test(msg) ||
      (/redirect|uri|domain/i.test(msg) && /web3|siwe|sign in/i.test(msg))) {
    return 'This site URL is not allowed for wallet login yet (Supabase → Authentication → URL Configuration).';
  }
  if (/rate limit/i.test(msg)) return 'Too many attempts. Please wait a few minutes and try again.';
  const LIMITS = {
    limit_projects_hour: 'You created many projects in the last hour (max 20). Please wait a bit.',
    limit_projects: 'You reached the maximum of 300 project cards. Delete old ones to add new ones.',
    limit_tasks: 'A project can have at most 50 tasks.',
    limit_links: 'A project can have at most 10 links.',
    limit_wallets: 'A project can have at most 10 wallets.',
    limit_text: 'The description (max 1000 characters) or the notes (max 5000) are too long.',
  };
  const limit = Object.keys(LIMITS).find((k) => msg.startsWith(`${k}:`) || msg.includes(` ${k}:`) || msg.startsWith(k));
  if (limit) return LIMITS[limit];
  return msg;
}
