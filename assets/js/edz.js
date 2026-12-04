// $EDZ points: the counter at the top of the dashboard.
// Points are computed by the database (see supabase/migrations/*edz_points.sql);
// this module only reads the summary and animates it.
import { supabase } from './supabase.js?v=202612040904';
import { el, icon, openModal, formatDate } from './ui.js?v=202612040904';
import { X_CONNECT_ENABLED } from './config.js?v=202612040904';

const LEVELS = [
  [0, 'Rookie'], [100, 'Scout'], [250, 'Farmer'], [500, 'Hunter'],
  [1000, 'Pro'], [2500, 'Whale'], [5000, 'Legend'], [10000, 'Mythic'],
];

export const RULES = [
  ['welcome', 25, 'Welcome bonus (press Claim)', 'once'],
  ['daily_checkin', 2, 'Open the dashboard', 'once a day'],
  ['project_created', 2, 'Create a project', 'max 10 a day'],
  ['project_complete', 10, 'Complete project card: real description, web link, valid wallet and a task', 'max 5 a day, first 50 projects'],
  ['task_done', 1, 'Tick a task as done', 'max 30 a day'],
  ['wallet_added', 3, 'Link a wallet', 'up to 10 wallets'],
  ['streak_7', 5, '7-day check-in streak', 'every 7 days in a row'],
  ['referral', 50, 'Invite a friend: as soon as the friend creates a project card', 'max 10 a day, 100 total'],
  ['referred', 50, 'Join with an invite link or code and create a project card', 'once, new accounts'],
  ...(X_CONNECT_ENABLED ? [['x_linked', 10, 'Connect your X account', 'once, one X account per dashboard']] : []),
  ['x_share', 10, 'Post on X with your invite link, verified', 'max 2 posts'],
  ['donation', 1000, 'Support the project (BTC or ETH, verified on-chain, then Claim)', 'once per account'],
  ['project_removed', -10, 'Delete a completed card within 60 days', 'from day 61: kept'],
  ['project_created_removed', -2, 'Delete a card within 60 days', 'from day 61: kept'],
];
const REASON = Object.fromEntries(RULES.map(([id, , label]) => [id, label]));
REASON.project_complete = 'Project completed';
REASON.task_done = 'Task done';
REASON.wallet_added = 'Wallet linked';
REASON.daily_checkin = 'Daily check-in';
REASON.project_removed = 'Completed project deleted';
REASON.project_created = 'Project created';
REASON.streak_7 = '7-day streak bonus';
REASON.donation = 'Support bonus claimed, thank you!';
REASON.welcome = 'Welcome bonus claimed';
REASON.referral = 'Friend joined with your invite';
REASON.referred = 'Invite bonus';
REASON.x_share = 'Post on X verified';
REASON.x_linked = 'X account connected'; // label for old ledger rows even if Connect X is off
REASON.donation_topup = 'Support bonus raised to 1000, thank you!';

const CLAIMS = {
  welcome: { title: 'Welcome bonus', text: 'Your first $EDZ are waiting. Claim them to start your stack.' },
  support: { title: 'Support bonus', text: 'Your donation was verified on-chain. Thank you! Claim your reward.' },
};
REASON.project_created_removed = 'Project deleted';

const fmt = (n, d = 2) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });

function levelOf(balance) {
  let i = 0;
  while (i + 1 < LEVELS.length && balance >= LEVELS[i + 1][0]) i++;
  const [from, name] = LEVELS[i];
  const next = LEVELS[i + 1];
  const progress = next ? (balance - from) / (next[0] - from) : 1;
  return { index: i + 1, name, next: next ? next[0] : null, progress: Math.max(0, Math.min(1, progress)) };
}

function sparkPath(series, w = 220, h = 54) {
  const values = series.map(Number);
  const max = Math.max(1, ...values);
  const step = w / Math.max(1, values.length - 1);
  const pts = values.map((v, i) => [i * step, h - 4 - (v / max) * (h - 10)]);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  return { line, area: `${line} L${w} ${h} L0 ${h} Z`, last: pts[pts.length - 1] };
}

let state = { summary: null, shown: 0, available: true };
let root;
let nodes = {};

/** Builds the widget into #edz and loads the first summary (with daily check-in). */
let userId = '';
export async function initEdz(container, uid = '') {
  root = container;
  userId = uid;
  build();
  try {
    const { data, error } = await supabase.rpc('edz_checkin');
    if (error) throw error;
    state.summary = data;
    root.hidden = false;
    render(true);
    maybeOfferWelcome();
  } catch (err) {
    // Points migration not installed yet: keep the dashboard working without it.
    console.warn('$EDZ unavailable:', err?.message || err);
    state.available = false;
    root.hidden = true;
  }
}

/** Re-reads the summary after an action and celebrates what was earned. */
export async function refreshEdz() {
  if (!state.available || !root) return;
  try {
    const { data, error } = await supabase.rpc('edz_summary');
    if (error) throw error;
    const before = Number(state.summary?.balance || 0);
    state.summary = data;
    render(false);
    const diff = Number(data.balance) - before;
    if (diff) celebrate(diff);
  } catch (err) {
    console.warn('$EDZ refresh failed:', err?.message || err);
  }
}

function build() {
  nodes.counter = el('span', { class: 'edz-amount', 'aria-live': 'polite' }, '0.00');
  nodes.today = el('span', { class: 'edz-today' });
  nodes.level = el('span', { class: 'edz-level' });
  nodes.streak = el('span', { class: 'edz-streak', title: 'Days in a row you opened the dashboard' });
  nodes.bar = el('span', { class: 'edz-bar-fill' });
  nodes.next = el('span', { class: 'edz-next' });
  nodes.rank = el('b', {});
  nodes.spark = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  nodes.spark.setAttribute('viewBox', '0 0 220 54');
  nodes.spark.setAttribute('class', 'edz-spark');
  nodes.spark.setAttribute('aria-hidden', 'true');
  nodes.fx = el('div', { class: 'edz-fx', 'aria-hidden': 'true' });

  const coin = el('div', { class: 'edz-coin', 'aria-hidden': 'true' },
    el('div', { class: 'edz-coin-inner' },
      el('span', { class: 'face front' }, 'E'),
      el('span', { class: 'face back' }, 'E'),
      ...Array.from({ length: 24 }, (_, i) => {
        const e = el('span', { class: 'edge' });
        e.style.setProperty('--a', `${(i * 360) / 24}deg`);
        return e;
      })));

  nodes.claims = el('div', { class: 'edz-claims', hidden: true });

  root.replaceChildren(
    el('div', { class: 'edz-glow', 'aria-hidden': 'true' }),
    el('div', { class: 'edz-main' },
      coin,
      el('div', { class: 'edz-text' },
        el('span', { class: 'edz-label' }, '$EDZ points'),
        el('div', { class: 'edz-row' }, nodes.counter, el('span', { class: 'edz-sym' }, '$EDZ')),
        el('div', { class: 'edz-row small' }, nodes.today, nodes.streak, nodes.level))),
    el('div', { class: 'edz-side' },
      el('div', { class: 'edz-progress' },
        el('div', { class: 'edz-bar' }, nodes.bar),
        nodes.next),
      el('div', { class: 'edz-chart' },
        nodes.spark,
        el('div', { class: 'edz-meta' },
          el('span', { class: 'edz-rank' }, 'Rank ', nodes.rank),
          el('button', { class: 'btn btn-sm edz-how', type: 'button', onclick: openRules }, icon('flame', 14), 'How to earn')))),
    nodes.claims,
    nodes.fx,
  );
}

function render(first) {
  const s = state.summary;
  const balance = Number(s.balance || 0);
  animateCounter(first ? 0 : state.shown, balance, first ? 1400 : 900);

  const today = Number(s.today || 0);
  nodes.today.textContent = `${today >= 0 ? '+' : ''}${fmt(today, 0)} today`;
  nodes.today.classList.toggle('zero', today === 0);

  const streak = Number(s.streak || 0);
  nodes.streak.textContent = streak ? `🔥 ${streak}-day streak` : '';
  nodes.streak.hidden = !streak;

  const lvl = levelOf(balance);
  nodes.level.textContent = `Level ${lvl.index} · ${lvl.name}`;
  nodes.bar.style.width = `${Math.round(lvl.progress * 100)}%`;
  nodes.next.textContent = lvl.next ? `${fmt(lvl.next - balance, 0)} to level ${lvl.index + 1}` : 'Max level';

  nodes.rank.textContent = s.holders > 1 ? `#${Number(s.rank).toLocaleString('en-US')} · top ${s.top_pct}%` : `#${s.rank || 1}`;

  const { line, area, last } = sparkPath(s.series || []);
  nodes.spark.innerHTML = `<defs><linearGradient id="edzg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#ffd76a" stop-opacity=".45"/><stop offset="1" stop-color="#ffd76a" stop-opacity="0"/></linearGradient></defs>
    <path d="${area}" fill="url(#edzg)"/><path class="edz-line" d="${line}" fill="none" stroke="#ffd76a" stroke-width="2.2" stroke-linejoin="round"/>
    <circle cx="${last[0]}" cy="${last[1]}" r="3.5" fill="#ffd76a" class="edz-dot"/>`;
  renderClaims(s.claimable || []);
  document.dispatchEvent(new CustomEvent('edz:update', { detail: s }));
}

// ---------------------------------------------------------------------
// Manual claims (welcome bonus, support bonus). The server decides what is
// claimable (edz_summary.claimable) and awards it once (edz_claim).
// ---------------------------------------------------------------------
export const claimableOf = (kind) => (state.summary?.claimable || []).find((c) => c.kind === kind) || null;

function renderClaims(list) {
  nodes.claims.hidden = !list.length;
  nodes.claims.replaceChildren(...list.map((c) => el('button', {
    class: `edz-claim claim-${c.kind}`, type: 'button', dataset: { claim: c.kind },
    onclick: () => openClaim(c.kind),
  },
  el('span', { class: 'edz-claim-ico' }, icon('gift', 16)),
  el('span', { class: 'edz-claim-txt' }, CLAIMS[c.kind]?.title || 'Bonus'),
  el('b', {}, `Claim +${c.amount} $EDZ`))));
}

let claiming = false;
/** Claims a bonus on the server and plays the reward animation. Returns the amount claimed. */
export async function claimBonus(kind) {
  if (claiming) return 0;
  claiming = true;
  try {
    const { data, error } = await supabase.rpc('edz_claim', { p_kind: kind });
    if (error) throw error;
    const before = Number(state.summary?.balance || 0);
    state.summary = data.summary;
    render(false);
    const diff = Number(data.summary.balance) - before;
    if (diff) celebrate(diff, true);
    return Number(data.amount || 0);
  } finally {
    claiming = false;
  }
}

function maybeOfferWelcome() {
  if (!claimableOf('welcome')) return;
  const key = `edz:welcome-offered:${userId}`; // per account
  try { if (sessionStorage.getItem(key)) return; sessionStorage.setItem(key, '1'); } catch { /* private mode */ }
  openClaim('welcome');
}

/** Big "reward chest" dialog with a 3D coin and a Claim button. */
export function openClaim(kind) {
  const c = claimableOf(kind);
  if (!c) return;
  const info = CLAIMS[kind] || { title: 'Bonus', text: '' };
  const fx = el('div', { class: 'claim-fx', 'aria-hidden': 'true' });
  const before = Number(state.summary?.balance || 0);
  const status = el('p', { class: 'claim-status', role: 'status' }, `Current balance: ${fmt(before)} $EDZ`);
  const btn = el('button', { class: 'btn btn-primary claim-btn', type: 'button' }, icon('gift', 18), `Claim ${c.amount} $EDZ`);
  const stage = el('div', { class: 'claim-stage' },
    el('div', { class: 'claim-rays', 'aria-hidden': 'true' }),
    bigCoin(),
    fx);
  const close = openModal({
    title: info.title,
    size: 'sm',
    body: el('div', { class: 'claim-box' },
      stage,
      el('div', { class: 'claim-amount' }, `+${c.amount}`, el('span', {}, ' $EDZ')),
      el('p', { class: 'claim-text' }, info.text),
      btn,
      status),
  });
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    status.textContent = 'Claiming…';
    try {
      const got = await claimBonus(kind);
      stage.classList.add('claimed');
      shower(fx, 26);
      const after = Number(state.summary?.balance || 0);
      status.textContent = got ? `+${got} $EDZ · balance ${fmt(before)} → ${fmt(after)} $EDZ` : 'Already claimed';
      btn.replaceChildren(icon('check', 18), 'Claimed');
      setTimeout(close, 2600);
    } catch (err) {
      btn.disabled = false;
      status.textContent = /claim_not_available/.test(err?.message || '') ? 'This bonus is not available for your account.' : `Claim failed: ${err?.message || err}`;
    }
  });
}

function bigCoin() {
  return el('div', { class: 'edz-coin big', 'aria-hidden': 'true' },
    el('div', { class: 'edz-coin-inner' },
      el('span', { class: 'face front' }, 'E'),
      el('span', { class: 'face back' }, 'E'),
      ...Array.from({ length: 36 }, (_, i) => {
        const e = el('span', { class: 'edge' });
        e.style.setProperty('--a', `${(i * 360) / 36}deg`);
        return e;
      })));
}

function shower(target, n) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (let i = 0; i < n; i++) {
    const c = el('span', { class: 'edz-burst' }, 'E');
    const ang = Math.random() * Math.PI * 2;
    const dist = 90 + Math.random() * 120;
    c.style.setProperty('--dx', `${Math.cos(ang) * dist}px`);
    c.style.setProperty('--dy', `${Math.sin(ang) * dist - 40}px`);
    c.style.setProperty('--r', `${(Math.random() - 0.5) * 720}deg`);
    c.style.animationDelay = `${Math.random() * 0.2}s`;
    c.addEventListener('animationend', () => c.remove());
    target.appendChild(c);
  }
}

export const getEdzSummary = () => state.summary;

let raf = 0;
function animateCounter(from, to, ms) {
  cancelAnimationFrame(raf);
  const start = performance.now();
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const step = (t) => {
    const k = reduced ? 1 : Math.min(1, (t - start) / ms);
    const v = from + (to - from) * (1 - Math.pow(1 - k, 3));
    nodes.counter.textContent = fmt(v);
    state.shown = v;
    if (k < 1) raf = requestAnimationFrame(step);
    else { state.shown = to; nodes.counter.textContent = fmt(to); }
  };
  raf = requestAnimationFrame(step);
}

function celebrate(diff, big = false) {
  const chip = el('span', { class: `edz-chip ${diff < 0 ? 'neg' : ''}` }, `${diff > 0 ? '+' : ''}${fmt(diff, 0)} $EDZ`);
  nodes.fx.appendChild(chip);
  chip.addEventListener('animationend', () => chip.remove());
  root.classList.remove('pulse');
  void root.offsetWidth;
  root.classList.add('pulse');
  if (diff <= 0 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const n = big ? 24 : Math.min(14, 4 + Math.round(diff));
  for (let i = 0; i < n; i++) {
    const c = el('span', { class: 'edz-burst' }, 'E');
    const ang = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.2;
    const dist = 60 + Math.random() * 90;
    c.style.setProperty('--dx', `${Math.cos(ang) * dist}px`);
    c.style.setProperty('--dy', `${Math.sin(ang) * dist}px`);
    c.style.setProperty('--r', `${(Math.random() - 0.5) * 540}deg`);
    c.style.animationDelay = `${Math.random() * 0.15}s`;
    c.addEventListener('animationend', () => c.remove());
    nodes.fx.appendChild(c);
  }
}

function openRules() {
  const recent = (state.summary?.recent || []).map((r) => el('li', {},
    el('span', { class: `amt ${Number(r.amount) < 0 ? 'neg' : ''}` }, `${Number(r.amount) > 0 ? '+' : ''}${fmt(r.amount, 0)}`),
    el('span', { class: 'what' }, REASON[r.reason] || r.reason),
    el('span', { class: 'when muted' }, formatDate(r.created_at, true))));
  openModal({
    title: 'How to earn $EDZ',
    body: [
      el('ul', { class: 'edz-rules' }, RULES.map(([, pts, label, note]) => el('li', {},
        el('span', { class: `amt ${pts < 0 ? 'neg' : ''}` }, `${pts > 0 ? '+' : ''}${pts}`),
        el('span', { class: 'what' }, label),
        el('span', { class: 'when muted' }, note)))),
      el('p', { class: 'edz-note muted' }, 'Up to 300 project cards per dashboard. A card deleted within 60 days of its creation takes back the points it earned; from day 61 you can delete it and keep them.'),
      recent.length ? el('div', { class: 'sub-title' }, 'Latest activity') : null,
      recent.length ? el('ul', { class: 'edz-rules recent' }, recent) : null,
      el('p', { class: 'edz-disclaimer' },
        '$EDZ are activity points inside EasyDropZone. They have no monetary value, cannot be transferred or sold, and do not guarantee any future token or airdrop. Rules may change; abuse (for example many accounts) can lead to points being removed.'),
    ],
  });
}
