// Protocol catalog from DeFiLlama (public, free, no key) used to auto-fill projects.
// Trimmed and cached in the browser for 24h so it is downloaded rarely.
const SOURCE_URL = 'https://api.llama.fi/protocols';
const CACHE_KEY = 'edz:catalog:v1';
const TTL = 24 * 3600 * 1000;
const SKIP_CATEGORIES = new Set(['CEX']);

let memo = null;
let pending = null;

function domainOf(url) {
  try { return new URL(url).hostname.replace(/^(www|app)\./, '').toLowerCase(); } catch { return ''; }
}

function trim(list) {
  return (Array.isArray(list) ? list : [])
    .filter((p) => p && p.name && !SKIP_CATEGORIES.has(p.category))
    .map((p) => ({
      name: String(p.name).slice(0, 60),
      slug: p.slug || null,
      url: typeof p.url === 'string' ? p.url : null,
      domain: typeof p.url === 'string' ? domainOf(p.url) : '',
      logo: typeof p.logo === 'string' ? p.logo : null,
      category: p.category || null,
      chains: Array.isArray(p.chains) ? p.chains.slice(0, 8) : [],
      token: p.symbol && p.symbol !== '-' ? String(p.symbol).slice(0, 12) : null,
      tvl: Math.round(Number(p.tvl) || 0),
      twitter: typeof p.twitter === 'string' ? p.twitter : null,
    }));
}

/** Resolves to the catalog array ([] if it can't be loaded). Never rejects. */
export function loadCatalog() {
  if (memo) return Promise.resolve(memo);
  if (pending) return pending;
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (cached && Date.now() - cached.at < TTL && Array.isArray(cached.list) && cached.list.length) {
      memo = cached.list;
      return Promise.resolve(memo);
    }
  } catch { /* ignore */ }
  pending = fetch(SOURCE_URL)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((raw) => {
      memo = trim(raw);
      try { localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), list: memo })); } catch { /* quota: keep in memory */ }
      return memo;
    })
    .catch((err) => {
      console.warn('Catalog unavailable', err);
      pending = null;
      return [];
    });
  return pending;
}

export function looksLikeUrl(q) {
  return /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(q.trim());
}

export function domainFromInput(q) {
  const s = q.trim();
  return domainOf(/^https?:\/\//i.test(s) ? s : `https://${s}`);
}

/** Best matches for a name or a pasted website. */
export function searchCatalog(list, query, limit = 8) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const domain = looksLikeUrl(q) ? domainFromInput(q) : '';
  const scored = [];
  for (const p of list) {
    const name = p.name.toLowerCase();
    let score = 0;
    if (domain) {
      if (p.domain && (p.domain === domain || domain.endsWith(`.${p.domain}`) || p.domain.endsWith(`.${domain}`))) score = 100;
    } else if (name === q) score = 100;
    else if (name.startsWith(q)) score = 80;
    else if (name.split(/[\s-]+/).some((w) => w.startsWith(q))) score = 60;
    else if (q.length > 2 && name.includes(q)) score = 40;
    else if (q.length > 2 && p.domain.includes(q)) score = 30;
    if (score) scored.push([score, p]);
  }
  return scored
    .sort((a, b) => b[0] - a[0] || b[1].tvl - a[1].tvl)
    .slice(0, limit)
    .map(([, p]) => p);
}

/**
 * Protocols without a token, by TVL: a common heuristic for possible future
 * airdrops. Not a guarantee.
 */
export function tokenlessByTvl(list, limit = 6, exclude = new Set()) {
  return list
    .filter((p) => !p.token && p.tvl > 0 && p.category !== 'Chain' && !exclude.has(p.slug))
    .sort((a, b) => b.tvl - a.tvl)
    .slice(0, limit);
}

export function chainLabel(chains) {
  if (!chains?.length) return null;
  return chains.length === 1 ? chains[0] : 'Multichain';
}

export function compactUsd(n) {
  const v = Number(n) || 0;
  if (v >= 1e9) return `$${(v / 1e9).toFixed(1)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
  return `$${v}`;
}

/** Project row built from a catalog entry. */
export function projectFromCatalog(p) {
  const links = [p.url, p.twitter ? `https://x.com/${p.twitter}` : null].filter(Boolean);
  return {
    project_name: p.name,
    status: 'farming',
    chain: chainLabel(p.chains),
    category: p.category,
    links,
    logo_url: p.logo,
    source: 'defillama',
    source_slug: p.slug,
    token_symbol: p.token,
    tags: p.chains.length > 1 ? p.chains.slice(0, 4).map((c) => c.toLowerCase().replace(/\s+/g, '-')) : [],
  };
}

/** Project row from free text or a pasted link (not in the catalog). */
export function projectFromText(q) {
  const s = q.trim();
  if (looksLikeUrl(s)) {
    const domain = domainFromInput(s);
    const base = domain.split('.').slice(-2, -1)[0] || domain;
    return {
      project_name: (base.charAt(0).toUpperCase() + base.slice(1)).slice(0, 60),
      status: 'farming',
      links: [/^https?:\/\//i.test(s) ? s : `https://${s}`],
    };
  }
  return { project_name: s.slice(0, 60), status: 'farming', links: [] };
}
