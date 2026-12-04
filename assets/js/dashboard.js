import { supabase } from './supabase.js?v=202612040904';
import { LOGIN_PAGE } from './config.js?v=202612040904';
import {
  el, setChildren, icon, toast, openModal, confirmDialog, shortAddress, safeUrl, hostOf, formatMoney,
  formatDate, relativeTime, toLocalInput, fromLocalInput, copyText, friendlyError,
} from './ui.js?v=202612040904';
import * as db from './data.js?v=202612040904';
import { initEdz, refreshEdz, getEdzSummary, openClaim } from './edz.js?v=202612040904';
import { initInvite } from './invite.js?v=202612040904';
import { renderGuide, openTodayHelp } from './guide.js?v=202612040904';
import { initSupport } from './support.js?v=202612040904';
import {
  isDone, completePatch, undoPatch, currentStreak, isOnTodayList, isOverdue, RECURRENCE_LABEL, TASK_SUGGESTIONS, TASK_PRESETS,
} from './tasks.js?v=202612040904';
import { loginWalletOf, detectChain, isValidAddress, explorerUrl, CHAIN_LABEL, watchAccountChanges } from './wallets.js?v=202612040904';

// ---------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------
const STATUSES = [
  { id: 'research', label: 'Research', color: '#9fb3ff' },
  { id: 'farming', label: 'Farming', color: '#00ffe0' },
  { id: 'waiting', label: 'Waiting TGE', color: '#ffb547' },
  { id: 'claimable', label: 'Claimable', color: '#37d67a' },
  { id: 'claimed', label: 'Claimed', color: '#a68bff' },
  { id: 'ended', label: 'Ended', color: '#6b7590' },
];
const STATUS = Object.fromEntries(STATUSES.map((s) => [s.id, s]));
const ACTIVE = new Set(['research', 'farming', 'waiting', 'claimable']);
const MAX_LINKS = 10;
const MAX_WALLETS = 10;

// ---------------------------------------------------------------------
// State
// ---------------------------------------------------------------------
const state = {
  user: null,
  loginWallet: null,
  projects: [],
  tasks: [],
  wallets: [],
  filter: { status: 'active', chain: '', q: '' },
};

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------
async function boot() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return window.location.replace(LOGIN_PAGE);
  state.user = session.user;
  state.loginWallet = loginWalletOf(session.user);

  supabase.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT' && !switchingAccount) window.location.replace(LOGIN_PAGE);
  });

  setupChrome();

  try {
    await db.ensureAccount(state.user, state.loginWallet);
    Object.assign(state, await db.loadAll(state.user.id));
  } catch (err) {
    console.error(err);
    toast(`Could not load your data: ${friendlyError(err)}`, 'error', 8000);
  }

  $('loading').remove();
  $('layout').hidden = false;
  $('app').setAttribute('aria-busy', 'false');
  renderAll();
  setupSupport();
  document.addEventListener('edz:update', (e) => { renderGuidePanel(); support?.update(e.detail); });
  initEdz($('edz'), state.user.id);
  watchAccountChanges(state.loginWallet, onWalletAccountChanged);
  initInvite($('invite'), { onPointsChanged: () => refreshEdz() });

  // Open a project directly from ?p=<id>
  const pid = new URLSearchParams(window.location.search).get('p');
  if (pid) {
    const p = state.projects.find((x) => String(x.id) === pid);
    if (p) openProject(p);
  }
}

// The wallet switched to another account: each account has its own data, so
// offer to log in with the new one instead of silently showing the old one.
/** Chain badge with the real token logo (ETH for EVM, SOL for Solana). */
const CHAIN_TOKEN = { evm: 'eth', solana: 'sol' };
function chainBadge(chain) {
  return el('span', { class: `badge chain-badge ${chain}` },
    CHAIN_TOKEN[chain] ? el('img', { src: `/assets/img/tokens/${CHAIN_TOKEN[chain]}.svg`, alt: '', width: '13', height: '13' }) : null,
    CHAIN_LABEL[chain] || chain);
}

let accountPrompt = null;
let switchingAccount = false;
async function onWalletAccountChanged(address) {
  if (accountPrompt === address) return;
  accountPrompt = address;
  const ok = await confirmDialog(
    `Your wallet switched to ${shortAddress(address)}, but you are logged in as ${shortAddress(state.loginWallet.address)}. `
    + 'Each account has its own projects and $EDZ. Log in with the new account?',
    { okLabel: 'Switch account' });
  if (!ok) return;
  switchingAccount = true;
  await supabase.auth.signOut({ scope: 'local' });
  window.location.replace(`${LOGIN_PAGE}?connect=${state.loginWallet.chain}`);
}

function setupChrome() {
  $('year').textContent = new Date().getFullYear();
  $('search-icon').appendChild(icon('search', 16));
  $('btn-wallets').append(icon('wallet', 16), el('span', { class: 'btn-label' }, 'Wallets'));
  $('btn-export').append(icon('download', 16), el('span', { class: 'btn-label' }, 'Export'));
  $('btn-support').append(el('span', { 'aria-hidden': 'true' }, '❤'), el('span', { class: 'btn-label' }, 'Support'));
  $('btn-support').addEventListener('click', scrollToSupport);
  $('foot-support').addEventListener('click', scrollToSupport);
  $('today-help').addEventListener('click', openTodayHelp);
  $('btn-new').append(icon('plus', 16), 'New project');
  document.querySelectorAll('[data-icon]').forEach((n) => n.appendChild(icon(n.dataset.icon, 16)));
  $('btn-logout').appendChild(icon('logout'));

  const who = state.loginWallet?.address || state.user.email || 'Account';
  setChildren($('account'),
    avatar(who),
    el('span', { class: 'addr-text mono' }, state.loginWallet ? shortAddress(who) : who),
    state.loginWallet ? chainBadge(state.loginWallet.chain) : null,
  );
  $('account').title = who;

  $('btn-logout').addEventListener('click', async () => {
    if (!(await confirmDialog('Log out of EasyDropZone?', { okLabel: 'Log out' }))) return;
    await supabase.auth.signOut();
    window.location.replace(LOGIN_PAGE);
  });
  $('btn-wallets').addEventListener('click', openWallets);
  $('btn-export').addEventListener('click', openExport);
  $('btn-new').addEventListener('click', () => openProjectForm());
  $('search').addEventListener('input', (e) => { state.filter.q = e.target.value.trim().toLowerCase(); renderProjects(); });
  $('chain-filter').addEventListener('change', (e) => { state.filter.chain = e.target.value; renderProjects(); });
  document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copy)));

  $('task-suggestions').replaceChildren(...TASK_SUGGESTIONS.map((t) => el('option', { value: t })));

  // Keyboard: "/" focuses search, "n" new project
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('.overlay') || /input|textarea|select/i.test(document.activeElement?.tagName)) return;
    if (e.key === '/') { e.preventDefault(); $('search').focus(); }
    if (e.key === 'n') { e.preventDefault(); openProjectForm(); }
  });
}

function avatar(seed) {
  let h = 0;
  for (const c of String(seed)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const a = h % 360;
  const b = (a + 80 + (h % 120)) % 360;
  return el('span', { class: 'avatar', style: { background: `linear-gradient(135deg, hsl(${a} 85% 60%), hsl(${b} 80% 45%))` } });
}

// ---------------------------------------------------------------------
// Getting started + support
// ---------------------------------------------------------------------
let support = null;

function scrollToSupport() {
  $('support').scrollIntoView({ behavior: 'smooth', block: 'center' });
  $('support').classList.remove('flash');
  void $('support').offsetWidth;
  $('support').classList.add('flash');
}

function setupSupport() {
  support = initSupport($('support'), {
    onDonated: () => refreshEdz(),
    getState: () => state,
    addWallet: async (w) => {
      const saved = await db.addWallet(state.user.id, w);
      state.wallets.push(saved);
    },
  });
}

function renderGuidePanel() {
  renderGuide($('guide'), {
    state,
    summary: getEdzSummary(),
    actions: {
      claimWelcome: () => openClaim('welcome'),
      newProject: () => openProjectForm(),
      firstProject: () => (state.projects[0] ? openProject(state.projects[0]) : openProjectForm()),
      scrollToToday: () => $('today-row').scrollIntoView({ behavior: 'smooth', block: 'center' }),
      openWallets: () => openWallets(),
      openSupport: scrollToSupport,
    },
  });
}

// ---------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------
const tasksOf = (projectId) => state.tasks.filter((t) => String(t.project_id) === String(projectId));
const projectById = (id) => state.projects.find((p) => String(p.id) === String(id));


function todayTasks() {
  return state.tasks
    .filter((t) => {
      const p = projectById(t.project_id);
      return p && ACTIVE.has(p.status) && isOnTodayList(t);
    })
    .sort((a, b) => {
      const due = (t) => (t.due_at ? new Date(t.due_at).getTime() : Number.MAX_SAFE_INTEGER);
      return Number(isDone(a)) - Number(isDone(b)) || due(a) - due(b);
    });
}

function projectProgress(p) {
  const list = tasksOf(p.id).filter((t) => t.recurrence !== 'once' || !t.last_done_at || isDone(t));
  const total = list.length;
  const done = list.filter((t) => isDone(t)).length;
  return { total, done };
}

// ---------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------
function renderAll() {
  renderGuidePanel();
  renderStats();
  renderToday();
  renderFilters();
  renderProjects();
}

function stat(label, value, sub, extra = {}) {
  return el('div', { class: 'stat' },
    el('span', { class: 'label' }, label),
    el('span', { class: `value ${extra.valueClass || ''}`, title: String(value) }, value),
    sub ? el('span', { class: 'sub', title: typeof sub === 'string' ? sub : null }, sub) : null,
    extra.progress != null ? el('div', { class: 'progress' }, el('span', { style: { width: `${Math.round(extra.progress * 100)}%` } })) : null,
  );
}

function renderStats() {
  const active = state.projects.filter((p) => ACTIVE.has(p.status));
  const claimable = state.projects.filter((p) => p.status === 'claimable').length;
  const all = todayTasks();
  const today = all.filter((t) => t.recurrence !== 'weekly');
  const weekly = all.filter((t) => t.recurrence === 'weekly');
  const done = today.filter((t) => isDone(t)).length;
  const weekDone = weekly.filter((t) => isDone(t)).length;
  const cost = state.projects.reduce((s, p) => s + p.cost_usd, 0);
  const reward = state.projects.reduce((s, p) => s + p.reward_usd, 0);
  const net = reward - cost;

  setChildren($('stats'),
    stat('Active projects', active.length, claimable ? `${claimable} ready to claim` : `${state.projects.length} total`, { valueClass: 'accent' }),
    stat("Today's tasks", `${done}/${today.length}`,
      [today.length ? (done === today.length ? 'All done, nice!' : `${today.length - done} left`) : 'Nothing due today',
        weekly.length ? `${weekDone}/${weekly.length} this week` : null].filter(Boolean).join(' · '),
      { progress: today.length ? done / today.length : 0 }),
    stat('Tasks', state.tasks.length, `${state.tasks.filter((t) => t.recurrence === 'daily').length} daily · ${state.tasks.filter((t) => t.recurrence === 'weekly').length} weekly`),
    stat('Net result', formatMoney(net), `${formatMoney(reward)} rewards − ${formatMoney(cost)} costs`, { valueClass: net > 0 ? 'pos' : net < 0 ? 'neg' : '' }),
  );
}

function taskRow(task, { showProject = false, onChange } = {}) {
  const p = projectById(task.project_id);
  const done = isDone(task);
  const streak = currentStreak(task);
  const checkbox = el('input', { type: 'checkbox', class: 'check', 'aria-label': `Mark "${task.title}" as done` });
  checkbox.checked = done;
  checkbox.addEventListener('change', () => toggleTask(task, onChange));

  const meta = el('span', { class: 't-meta' },
    showProject && p ? el('button', { class: 't-project', type: 'button', onclick: () => openProject(p) }, p.project_name) : null,
    el('span', {}, RECURRENCE_LABEL[task.recurrence]),
    task.due_at ? el('span', { class: isOverdue(task) ? 'overdue' : '' }, `due ${relativeTime(task.due_at)}`) : null,
    streak > 1 ? el('span', { class: 'streak', title: `${streak} in a row` }, icon('flame', 13), streak) : null,
  );
  return el('div', { class: `task-row${done ? ' done' : ''}`, dataset: { task: task.id } },
    checkbox,
    el('div', { class: 't-main' }, el('span', { class: 't-title', title: task.title }, task.title), meta),
  );
}

let weekOpen = null; // remembers if the user opened/closed "This week"

function renderToday() {
  const all = todayTasks();
  const list = all.filter((t) => t.recurrence !== 'weekly');
  const weekly = all.filter((t) => t.recurrence === 'weekly');
  const done = list.filter((t) => isDone(t)).length;
  const weekDone = weekly.filter((t) => isDone(t)).length;
  $('today-sub').textContent = list.length ? `${done} of ${list.length} done` : '';
  const box = $('today-list');
  if (!all.length) {
    setChildren(box, el('div', { class: 'empty' },
      state.projects.length
        ? 'No tasks yet. Open a project and add daily or weekly tasks.'
        : 'Create your first project to start tracking tasks.'));
    return;
  }
  const week = weekly.length ? el('details', { class: 'week', open: (weekOpen ?? weekly.length <= 3) || null },
    el('summary', {}, `This week · ${weekDone}/${weekly.length} done`),
    el('div', { class: 'task-list' }, weekly.map((t) => taskRow(t, { showProject: true })))) : null;
  week?.querySelector('summary').addEventListener('click', () => { weekOpen = !week.open; });
  setChildren(box,
    list.length ? list.map((t) => taskRow(t, { showProject: true }))
      : el('p', { class: 'muted', style: { margin: '0.2rem 0.6rem', fontSize: '0.88rem' } }, 'Nothing due today 🎉'),
    week);
}


function renderFilters() {
  const counts = { active: 0, all: state.projects.length };
  for (const p of state.projects) {
    counts[p.status] = (counts[p.status] || 0) + 1;
    if (ACTIVE.has(p.status)) counts.active += 1;
  }
  const chips = [{ id: 'active', label: 'Active' }, { id: 'all', label: 'All' }, ...STATUSES];
  $('status-chips').replaceChildren(...chips
    .filter((c) => c.id === 'active' || c.id === 'all' || counts[c.id])
    .map((c) => el('button', {
      class: 'chip', type: 'button', role: 'tab', 'aria-selected': String(state.filter.status === c.id),
      onclick: () => { state.filter.status = c.id; renderFilters(); renderProjects(); },
    }, `${c.label} ${counts[c.id] || 0}`)));

  const chains = [...new Set(state.projects.map((p) => p.chain).filter(Boolean))].sort();
  if (state.filter.chain && !chains.includes(state.filter.chain)) state.filter.chain = '';
  $('chain-filter').replaceChildren(
    el('option', { value: '' }, 'All chains'),
    ...chains.map((c) => el('option', { value: c, selected: state.filter.chain === c }, c)),
  );
  $('chain-filter').hidden = chains.length < 2;
}

function filteredProjects() {
  const { status, chain, q } = state.filter;
  return state.projects.filter((p) => {
    if (status === 'active' && !ACTIVE.has(p.status)) return false;
    if (status !== 'active' && status !== 'all' && p.status !== status) return false;
    if (chain && p.chain !== chain) return false;
    if (q) {
      const hay = [p.project_name, p.chain, p.category, p.project_description, ...(p.tags || [])].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderProjects() {
  const list = filteredProjects();
  $('project-count').textContent = `(${list.length})`;
  const grid = $('project-grid');
  if (!state.projects.length) {
    setChildren(grid, el('div', { class: 'empty', style: { gridColumn: '1 / -1' } },
      el('p', { style: { margin: '0 0 0.8rem' } }, 'No projects yet. Create your first project card.'),
      el('button', { class: 'btn btn-primary', type: 'button', onclick: () => openProjectForm() }, icon('plus', 16), 'Add your first project')));
    return;
  }
  if (!list.length) {
    setChildren(grid, el('div', { class: 'empty', style: { gridColumn: '1 / -1' } }, 'No projects match these filters.'));
    return;
  }
  // up to 300 cards: draw them in pages so the dashboard stays fast
  const sig = JSON.stringify(state.filter);
  if (sig !== shownFor) { shown = CARDS_PAGE; shownFor = sig; }
  const left = list.length - shown;
  setChildren(grid, ...list.slice(0, shown).map(projectCard),
    left > 0 ? el('div', { class: 'more-cards' },
      el('button', { class: 'btn', type: 'button', onclick: () => { shown += CARDS_PAGE; renderProjects(); } },
        `Show ${Math.min(CARDS_PAGE, left)} more`, el('span', { class: 'muted' }, ` · ${left} left`))) : null);
}
const CARDS_PAGE = 48;
let shown = CARDS_PAGE;
let shownFor = '';


// Project card: a collectible "NFT" card with 3D tilt, holographic foil and a
// rarity that grows as the card gets complete.
const RARITIES = [
  { id: 'common', label: 'Common' },
  { id: 'rare', label: 'Rare' },
  { id: 'epic', label: 'Epic' },
  { id: 'legendary', label: 'Legendary' },
];

function rarityOf(p) {
  const tasks = tasksOf(p.id);
  const c = completeness({ description: p.project_description, tasks: tasks.length, links: validLinks(p.links), wallets: validWallets(p.wallets) });
  const score = c.items.filter(([, ok]) => ok).length;
  const { total, done } = projectProgress(p);
  if (c.done && (p.status === 'claimed' || (total > 0 && done === total))) return RARITIES[3];
  if (c.done) return RARITIES[2];
  if (score >= 2) return RARITIES[1];
  return RARITIES[0];
}

const METALS = ['silver', 'gold', 'rose', 'copper', 'titanium', 'emerald', 'amethyst', 'graphite', 'champagne', 'cobalt'];

function hueOf(text) {
  let h = 0;
  for (const ch of String(text || '')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h % 360;
}

function serialOf(p) {
  const sorted = [...state.projects].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const i = sorted.findIndex((x) => x.id === p.id);
  return `#${String(i + 1).padStart(3, '0')}`;
}

function projectCard(p) {
  const st = STATUS[p.status] || STATUS.farming;
  const { total, done } = projectProgress(p);
  const rarity = rarityOf(p);
  const card = el('button', {
    class: `p-card nft r-${rarity.id}`, type: 'button', dataset: { project: p.id },
    'aria-label': `${p.project_name}, ${st.label}, ${rarity.label}`,
    onclick: () => openProject(p),
  },
  el('span', { class: 'nft-inner' },
    el('span', { class: 'nft-art', 'aria-hidden': 'true' },
      el('span', { class: 'nft-orb' }),
      el('span', { class: 'nft-grid' }),
      el('span', { class: 'nft-logo' }, logo(p, 64)),
      el('span', { class: 'nft-serial' }, serialOf(p)),
      el('span', { class: 'nft-rarity' }, rarity.label),
      p.chain ? el('span', { class: 'nft-chain' }, p.chain) : null),
    el('span', { class: 'nft-body' },
      el('span', { class: 'p-top' },
        el('h3', { class: 'p-name', title: p.project_name }, p.project_name),
        el('span', { class: `badge status-${p.status}` }, st.label)),
      el('span', { class: 'p-meta' },
        p.category ? el('span', {}, p.category) : null,
        p.points != null && p.points !== '' ? el('span', { class: 'badge' }, `${Number(p.points).toLocaleString()} pts`) : null,
        !p.category && (p.points == null || p.points === '') ? el('span', {}, `Minted ${formatDate(p.created_at)}`) : null),
      // always present, so every card has the same size
      el('span', { class: `p-progress${total ? '' : ' empty'}` },
        el('span', { class: 'progress' }, el('span', { style: { width: total ? `${(done / total) * 100}%` : '0%' } })),
        el('span', {}, total ? `${done}/${total} tasks` : 'No tasks')),
      el('span', { class: 'p-foot' },
        el('span', {}, p.season ? `Season: ${p.season}` : ''),
        p.reward_usd || p.cost_usd ? el('span', {}, formatMoney(p.reward_usd - p.cost_usd)) : null)),
    el('span', { class: 'nft-foil', 'aria-hidden': 'true' }),
    el('span', { class: 'nft-glare', 'aria-hidden': 'true' }),
    el('span', { class: 'nft-open', 'aria-hidden': 'true', title: 'Open' }, icon('expand', 13))),
  );
  // CSS custom properties must be set explicitly
  card.style.setProperty('--card-accent', st.color);
  card.style.setProperty('--hue', String(hueOf(p.project_name)));
  // a metal finish per project, picked from its name (always the same for that project)
  card.classList.add(`metal-${METALS[hueOf(`${p.project_name}|${p.id}`) % METALS.length]}`);
  tilt(card);
  return card;
}

/** After saving, the form closes: show where the card is instead of opening it. */
function highlightCard(id) {
  const card = document.querySelector(`.p-card[data-project="${CSS.escape(String(id))}"]`);
  if (!card) return;
  card.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
  card.classList.remove('just-saved');
  void card.offsetWidth;
  card.classList.add('just-saved');
  setTimeout(() => card.classList.remove('just-saved'), 2600);
}

const canTilt = () => window.matchMedia('(hover: hover) and (pointer: fine)').matches
  && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function tilt(card) {
  if (!canTilt()) return;
  let raf = 0;
  card.addEventListener('pointermove', (e) => {
    const r = card.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      card.classList.add('tilting');
      card.style.setProperty('--rx', `${((0.5 - y) * 16).toFixed(2)}deg`);
      card.style.setProperty('--ry', `${((x - 0.5) * 20).toFixed(2)}deg`);
      card.style.setProperty('--mx', `${(x * 100).toFixed(1)}%`);
      card.style.setProperty('--my', `${(y * 100).toFixed(1)}%`);
    });
  });
  card.addEventListener('pointerleave', () => {
    cancelAnimationFrame(raf);
    card.classList.remove('tilting');
    card.style.setProperty('--rx', '0deg');
    card.style.setProperty('--ry', '0deg');
  });
}

// ---------------------------------------------------------------------
// Task actions
// ---------------------------------------------------------------------
async function toggleTask(task, after) {
  const patch = isDone(task) ? undoPatch(task) : completePatch(task);
  const before = { ...task };
  Object.assign(task, patch); // optimistic
  rerenderTaskViews(after);
  try {
    const saved = await db.updateTask(task.id, patch);
    Object.assign(task, saved);
    refreshEdz();
    if (!isDone(before) && isDone(task) && currentStreak(task) > 1 && currentStreak(task) % 7 === 0) {
      toast(`🔥 ${currentStreak(task)}-${task.recurrence === 'daily' ? 'day' : 'week'} streak on "${task.title}"`, 'success');
    }
  } catch (err) {
    Object.assign(task, before);
    toast(friendlyError(err), 'error');
  }
  rerenderTaskViews(after);
}

function rerenderTaskViews(after) {
  renderStats();
  renderToday();
  renderProjects();
  after?.();
}

// ---------------------------------------------------------------------
// Logo (initial letter, or the stored logo if any)
// ---------------------------------------------------------------------
function logo(p, size = 28) {
  const src = safeUrl(p.logo_url);
  const letter = (p.project_name || '?').trim().charAt(0).toUpperCase();
  const box = el('span', { class: 'logo', style: { width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.45)}px` }, 'aria-hidden': 'true' }, letter);
  if (src) {
    const img = el('img', { src, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
    img.addEventListener('error', () => img.remove());
    box.appendChild(img);
  }
  return box;
}

function prettyUrl(url) {
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/\/$/, '');
    return `${u.hostname.replace(/^www\./, '')}${path}`;
  } catch { return url; }
}

function section(title, aside, ...content) {
  return el('section', { class: 'view-sec' },
    el('div', { class: 'sub-title' }, el('span', {}, title), aside ? el('span', {}, aside) : null),
    ...content);
}

// ---------------------------------------------------------------------
// $EDZ completion bonus: same rule as the database (edz_eval_project)
// ---------------------------------------------------------------------
function completeness({ description, tasks, links, wallets }) {
  const items = [
    ['Description (10+ characters)', (description || '').trim().length >= 10],
    ['At least one task', tasks > 0],
    ['A web link (https://…)', links > 0],
    ['A valid EVM or Solana wallet', wallets > 0],
  ];
  return { items, done: items.every(([, ok]) => ok) };
}
const validWallets = (list) => (list || []).filter((w) => detectChain(w)).length;
const validLinks = (list) => (list || []).filter((l) => /^https?:\/\/[^\s/]+\.[^\s/]+/i.test(l)).length;

function bonusBox(c, { compact = false } = {}) {
  return el('div', { class: `edz-bonus ${c.done ? 'done' : ''} ${compact ? 'compact' : ''}` },
    el('span', { class: 'edz-bonus-coin', 'aria-hidden': 'true' }, 'E'),
    el('div', { class: 'edz-bonus-body' },
      el('strong', {}, c.done ? (compact ? 'Complete card · +10 $EDZ' : 'Complete card · +10 $EDZ on save') : 'Complete the card for +10 $EDZ'),
      c.done && !compact ? el('span', { class: 'edz-bonus-note' }, 'Up to 5 bonuses a day: extra ones are paid the next day.') : null,
      el('ul', {}, c.items.map(([label, ok]) => el('li', { class: ok ? 'ok' : '' }, ok ? '✓ ' : '○ ', label)))));
}

// ---------------------------------------------------------------------
// Project card expanded: read-only. Changes only through "Edit".
// (Ticking a task as done is allowed: it's daily use, not editing.)
// ---------------------------------------------------------------------
function openProject(project) {
  let close;
  const body = el('div', { class: 'view' });

  const draw = () => {
    const p = projectById(project.id);
    if (!p) { close?.(); return; }
    const st = STATUS[p.status] || STATUS.farming;
    const tasks = tasksOf(p.id);
    const done = tasks.filter((t) => isDone(t)).length;
    const links = (p.links || []).map((l) => safeUrl(l)).filter(Boolean);
    const facts = [
      p.chain ? ['Chain', p.chain] : null,
      p.category ? ['Category', p.category] : null,
      p.points != null && p.points !== '' ? ['Points', Number(p.points).toLocaleString()] : null,
      p.season ? ['Season', p.season] : null,
      p.cost_usd || p.reward_usd ? ['Result', `${formatMoney(p.reward_usd - p.cost_usd)}  (${formatMoney(p.reward_usd)} rewards − ${formatMoney(p.cost_usd)} costs)`] : null,
      p.tags?.length ? ['Tags', p.tags.map((t) => `#${t}`).join('  ')] : null,
      ['Created', formatDate(p.created_at)],
    ].filter(Boolean);

    setChildren(body,
      el('div', { class: 'view-head' },
        logo(p, 52),
        el('div', { class: 'view-title' },
          el('h3', {}, p.project_name),
          el('div', { class: 'view-badges' },
            el('span', { class: `badge status-${p.status}` }, st.label),
            p.chain ? el('span', { class: 'badge' }, p.chain) : null))),
      p.project_description ? el('p', { class: 'view-desc' }, p.project_description) : null,
      bonusBox(completeness({ description: p.project_description, tasks: tasks.length, links: validLinks(p.links), wallets: validWallets(p.wallets) }), { compact: true }),
      section('Tasks', tasks.length ? `${done}/${tasks.length} done` : null,
        tasks.length
          ? el('div', { class: 'task-list' }, tasks.map((t) => taskRow(t, { onChange: draw })))
          : el('p', { class: 'muted empty-line' }, 'No tasks yet.')),
      links.length ? section('Links', null,
        el('ul', { class: 'link-list' }, links.map((url) => el('li', {},
          icon('link', 14),
          el('a', { href: url, target: '_blank', rel: 'noopener noreferrer nofollow', title: url }, prettyUrl(url)))))) : null,
      p.wallets?.length ? section('Wallets', null, el('ul', { class: 'addr-list' }, p.wallets.map(addressItem))) : null,
      p.notes ? section('Notes', null, el('p', { class: 'view-desc' }, p.notes)) : null,
      section('Details', null, el('dl', { class: 'facts' }, facts.map(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]))),
    );
  };

  draw();
  close = openModal({
    title: 'Project',
    size: 'lg',
    body,
    footer: el('div', { class: 'right' },
      el('button', {
        class: 'btn btn-primary', type: 'button',
        onclick: () => { close(); openProjectForm(projectById(project.id)); },
      }, icon('edit', 16), 'Edit')),
  });
}

function addressItem(address) {
  const chain = detectChain(address);
  const known = state.wallets.find((w) => w.address.toLowerCase() === String(address).toLowerCase());
  return el('li', {},
    chain ? chainBadge(chain) : el('span', { class: 'badge' }, 'Other'),
    el('span', { class: 'grow mono', title: address }, known?.label ? `${known.label} · ${shortAddress(address)}` : address),
    el('button', { class: 'icon-btn', type: 'button', title: 'Copy', 'aria-label': 'Copy address', onclick: () => copyText(address) }, icon('copy', 15)),
    chain ? el('a', { class: 'icon-btn', href: explorerUrl(chain, address), target: '_blank', rel: 'noopener noreferrer', title: 'Open in explorer', 'aria-label': 'Open in explorer' }, icon('ext', 15)) : null,
  );
}

// ---------------------------------------------------------------------
// Project form: the same form creates and edits a project.
// Order: name, description, tasks, links, wallets, (more details), Save.
// ---------------------------------------------------------------------
function dynamicList({ values, max, placeholder, type, datalistId, addLabel = 'Add' }) {
  const rows = el('div', { class: 'dyn' });
  const addBtn = el('button', { class: 'btn btn-sm', type: 'button' }, icon('plus', 14), addLabel);
  const sync = () => { addBtn.hidden = rows.children.length >= max; };
  const add = (value = '') => {
    if (rows.children.length >= max) return null;
    const input = el('input', { type, class: 'input', placeholder, maxlength: '200', value, list: datalistId || null });
    const row = el('div', { class: 'dyn-row' }, input,
      el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Remove', title: 'Remove', onclick: () => { row.remove(); sync(); } }, icon('x', 16)));
    rows.appendChild(row);
    sync();
    return input;
  };
  addBtn.addEventListener('click', () => add()?.focus());
  values.forEach((v) => add(v));
  sync();
  const values_ = () => [...rows.querySelectorAll('input')].map((i) => i.value.trim()).filter(Boolean);
  return { node: el('div', { class: 'dyn' }, rows, el('div', {}, addBtn)), values: values_, add };
}

function taskEditor(existing) {
  // Added tasks are shown as compact lines (title + repeat). New tasks are typed
  // in one "new task" field at the bottom: Enter or Add puts them in the list and
  // empties the field for the next one.
  const list = el('div', { class: 'task-edit-list' });
  const chips = el('div', { class: 'preset-chips' });
  const MAX = 50;

  const titles = () => [...list.querySelectorAll('.task-edit')].map((r) => r.dataset.title.toLowerCase());
  const refresh = () => {
    const have = new Set(titles());
    chips.querySelectorAll('button').forEach((b) => { b.hidden = have.has(b.dataset.title.toLowerCase()); });
    const full = list.children.length >= MAX;
    composer.hidden = full;
  };
  const recSelect = (value, label) => el('select', { class: 'input', 'aria-label': label },
    ['daily', 'weekly', 'once'].map((r) => el('option', { value: r, selected: (value || 'daily') === r }, RECURRENCE_LABEL[r])));

  const addRow = (t = {}) => {
    const clean = String(t.title || '').trim();
    if (!clean || list.children.length >= MAX) return null;
    const dup = [...list.children].find((r) => r.dataset.title.toLowerCase() === clean.toLowerCase());
    if (dup) { dup.classList.remove('flash'); void dup.offsetWidth; dup.classList.add('flash'); return null; }
    const text = el('button', { class: 't-text', type: 'button', title: 'Rename' }, clean);
    const rec = recSelect(t.recurrence, 'Repeat');
    const row = el('div', { class: 'task-edit', dataset: { id: t.id || '', title: clean } });
    const rename = () => {
      const input = el('input', { type: 'text', class: 'input', maxlength: '120', value: row.dataset.title, 'aria-label': 'Task name' });
      let finished = false;
      const done = (keep) => {
        if (finished) return;
        finished = true;
        const v = input.value.trim();
        if (keep && v) { row.dataset.title = v; text.textContent = v; }
        input.replaceWith(text);
        refresh();
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); done(true); }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
      });
      input.addEventListener('blur', () => done(true));
      text.replaceWith(input);
      input.focus();
      input.select();
    };
    text.addEventListener('click', rename);
    row.append(
      el('span', { class: 't-dot', 'aria-hidden': 'true' }),
      text, rec,
      el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Rename task', title: 'Rename', onclick: rename }, icon('edit', 15)),
      el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Remove task', title: 'Remove', onclick: () => { row.remove(); refresh(); } }, icon('x', 16)));
    list.appendChild(row);
    refresh();
    return row;
  };

  // "new task" field
  const newTitle = el('input', { type: 'text', class: 'input', maxlength: '120', placeholder: 'New task, e.g. Bridge to Base', list: 'task-suggestions', 'aria-label': 'New task' });
  const newRec = recSelect('daily', 'Repeat for the new task');
  const commit = () => {
    if (!newTitle.value.trim()) { newTitle.focus(); return; }
    addRow({ title: newTitle.value, recurrence: newRec.value });
    newTitle.value = '';
    newRec.value = 'daily';
    newTitle.focus();
  };
  newTitle.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } });
  const composer = el('div', { class: 'task-new' }, newTitle, newRec,
    el('button', { class: 'btn btn-sm', type: 'button', onclick: commit }, icon('plus', 14), 'Add'));

  TASK_PRESETS.forEach(([title, recurrence]) => chips.appendChild(el('button', {
    class: 'chip', type: 'button', dataset: { title },
    onclick: () => addRow({ title, recurrence }),
  }, icon('plus', 12), title)));

  existing.forEach(addRow);
  refresh();

  const node = el('div', { class: 'task-editor' },
    list,
    composer,
    el('div', { class: 'preset-label' }, 'Quick add'),
    chips);

  // whatever is still typed in the "new task" field is saved too
  const rows = () => {
    const out = [...list.children].map((r, i) => ({
      id: r.dataset.id || null,
      title: r.dataset.title.trim(),
      recurrence: r.querySelector('select').value,
      position: i,
    })).filter((t) => t.title);
    const pending = newTitle.value.trim();
    if (pending && !out.some((t) => t.title.toLowerCase() === pending.toLowerCase()) && out.length < MAX) {
      out.push({ id: null, title: pending, recurrence: newRec.value, position: out.length });
    }
    return out;
  };

  return { node, rows };
}

function openProjectForm(project = null) {
  const p = project || {};
  const v = (x) => (x === null || x === undefined ? '' : x);
  const existingTasks = project ? tasksOf(project.id) : [];

  const name = el('input', { type: 'text', class: 'input', required: true, maxlength: '60', value: v(p.project_name), placeholder: 'e.g. Lighter' });
  const description = el('textarea', { class: 'input', maxlength: '250', rows: '3', placeholder: 'What is it and how does the airdrop work? (optional)' }, v(p.project_description));
  const tasks = taskEditor(existingTasks);
  const links = dynamicList({ values: p.links || [], max: MAX_LINKS, placeholder: 'https://…', type: 'url', addLabel: 'Add a link' });
  const wallets = dynamicList({ values: p.wallets || [], max: MAX_WALLETS, placeholder: '0x… or Solana address', type: 'text', addLabel: 'Add a wallet' });
  const myWallets = state.wallets.length ? el('div', { class: 'preset-chips' },
    state.wallets.map((w) => el('button', {
      class: 'chip', type: 'button', title: w.address,
      onclick: () => {
        if (!wallets.values().some((x) => x.toLowerCase() === w.address.toLowerCase())) wallets.add(w.address);
      },
    }, icon('plus', 12), w.label || shortAddress(w.address)))) : null;

  const more = {
    status: el('select', { class: 'input' }, STATUSES.map((s) => el('option', { value: s.id, selected: (p.status || 'farming') === s.id }, s.label))),
    chain: el('input', { type: 'text', class: 'input', maxlength: '40', list: 'chain-options', value: v(p.chain), placeholder: 'Ethereum, Solana, Base…' }),
    category: el('input', { type: 'text', class: 'input', maxlength: '40', list: 'category-options', value: v(p.category), placeholder: 'Perp DEX, L2, Lending…' }),
    points: el('input', { type: 'number', class: 'input', min: '0', step: 'any', value: v(p.points), placeholder: '0' }),
    season: el('input', { type: 'text', class: 'input', maxlength: '40', value: v(p.season), placeholder: 'Season 2' }),
    cost: el('input', { type: 'number', class: 'input', min: '0', step: 'any', value: p.cost_usd ? p.cost_usd : '', placeholder: '0' }),
    reward: el('input', { type: 'number', class: 'input', min: '0', step: 'any', value: p.reward_usd ? p.reward_usd : '', placeholder: '0' }),
    tags: el('input', { type: 'text', class: 'input', maxlength: '120', value: (p.tags || []).join(', '), placeholder: 'tier-1, testnet' }),
    notes: el('textarea', { class: 'input', maxlength: '2000', rows: '3', placeholder: 'Strategy, referral codes, reminders…' }, v(p.notes)),
  };

  const field = (label, input) => el('div', { class: 'field' }, el('label', {}, label), input);
  const block = (title, ...content) => el('section', { class: 'form-sec' }, el('h4', {}, title), ...content);

  const form = el('form', { class: 'project-form', novalidate: true },
    field('Project name *', name),
    field('Short description', description),
    block('Tasks', tasks.node),
    block('Links', links.node),
    block('Wallets', myWallets ? el('div', { class: 'preset-label' }, 'Your wallets') : null, myWallets, wallets.node),
    el('details', { class: 'more' },
      el('summary', {}, 'More details', el('span', { class: 'muted' }, ' · status, chain, points, costs, notes')),
      el('div', { class: 'more-body' },
        el('div', { class: 'grid-3' }, field('Status', more.status), field('Chain', more.chain), field('Category', more.category)),
        el('div', { class: 'grid-2' }, field('Points', more.points), field('Season', more.season)),
        el('div', { class: 'grid-2' }, field('Costs (USD)', more.cost), field('Rewards (USD)', more.reward)),
        field('Tags', more.tags),
        field('Notes', more.notes))),
  );
  const bonusSlot = el('div', { class: 'bonus-slot' });
  const updateBonus = () => setChildren(bonusSlot, bonusBox(completeness({
    description: description.value,
    tasks: tasks.rows().length,
    links: validLinks(links.values().map((l) => safeUrl(l)).filter(Boolean)),
    wallets: validWallets(wallets.values()),
  })));
  form.insertBefore(bonusSlot, form.querySelector('details.more'));
  updateBonus();
  form.addEventListener('input', updateBonus);
  form.addEventListener('click', () => setTimeout(updateBonus, 0));

  const save = el('button', { class: 'btn btn-primary', type: 'button' }, icon('check', 16), project ? 'Save changes' : 'Save project');
  const del = project ? el('button', { class: 'btn btn-danger', type: 'button' }, icon('trash', 16), 'Delete project') : null;

  const close = openModal({
    title: project ? 'Edit project' : 'New project',
    size: 'lg',
    body: form,
    footer: [del, el('div', { class: 'right' },
      el('button', { class: 'btn btn-ghost', type: 'button', onclick: () => { close(); if (project) openProject(project); } }, 'Cancel'),
      save)],
  });
  form.addEventListener('submit', (e) => e.preventDefault());

  del?.addEventListener('click', async () => {
    const age = Math.floor((Date.now() - new Date(project.created_at).getTime()) / 86400000);
    const keep = Number.isFinite(age) && age >= 60;
    const pointsLine = keep
      ? ' Its $EDZ points are kept (card older than 60 days).'
      : ` Cards younger than 60 days lose the $EDZ they earned${Number.isFinite(age) ? ` (this one is ${age} day${age === 1 ? '' : 's'} old; from day 61 points are kept)` : ''}.`;
    if (!(await confirmDialog(`Delete "${project.project_name}" and all its tasks? This cannot be undone.${pointsLine}`, { okLabel: 'Delete', danger: true }))) return;
    try {
      await db.deleteProject(project.id);
      state.projects = state.projects.filter((x) => x.id !== project.id);
      state.tasks = state.tasks.filter((t) => String(t.project_id) !== String(project.id));
      close();
      renderAll();
      refreshEdz();
      toast('Project deleted', 'success');
    } catch (err) { toast(friendlyError(err), 'error'); }
  });

  save.addEventListener('click', async () => {
    const projectName = name.value.trim();
    if (!projectName) { name.focus(); return toast('Give the project a name.', 'error'); }

    const linkValues = links.values();
    const bad = linkValues.find((l) => !safeUrl(l));
    if (bad) return toast(`Not a valid web link: ${bad}`, 'error');

    const walletValues = wallets.values().map((w) => (detectChain(w) === 'evm' ? w.toLowerCase() : w));
    const badWallet = walletValues.find((w) => !detectChain(w) && !/^[\w.-]+\.(eth|sol)$/i.test(w));
    if (badWallet) return toast(`Not a valid EVM/Solana address or ENS/SNS name: ${badWallet}`, 'error');

    const num = (input) => (input.value === '' ? null : Math.max(0, Number(input.value)));
    const values = {
      project_name: projectName,
      project_description: description.value.trim() || null,
      links: linkValues.map((l) => safeUrl(l)),
      wallets: [...new Set(walletValues)],
      status: more.status.value,
      chain: more.chain.value.trim() || null,
      category: more.category.value.trim() || null,
      points: num(more.points),
      season: more.season.value.trim() || null,
      cost_usd: num(more.cost) || 0,
      reward_usd: num(more.reward) || 0,
      tags: [...new Set(more.tags.value.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean))].slice(0, 10),
      notes: more.notes.value.trim() || null,
    };

    save.disabled = true;
    try {
      const saved = await db.saveProject(state.user.id, values, project?.id);
      if (project) state.projects = state.projects.map((x) => (x.id === saved.id ? saved : x));
      else state.projects.unshift(saved);
      await syncTasks(saved.id, existingTasks, tasks.rows());
      close();
      renderAll();
      refreshEdz();
      toast(project ? 'Changes saved' : 'Project created', 'success');
      highlightCard(saved.id);
    } catch (err) {
      toast(`Save failed: ${friendlyError(err)}`, 'error', 7000);
      save.disabled = false;
    }
  });
}

/** Creates, updates and deletes tasks so the project matches the form. */
async function syncTasks(projectId, before, rows) {
  const keep = new Set(rows.filter((r) => r.id).map((r) => String(r.id)));
  for (const t of before) {
    if (!keep.has(String(t.id))) {
      await db.deleteTask(t.id);
      state.tasks = state.tasks.filter((x) => x.id !== t.id);
    }
  }
  for (const r of rows) {
    if (!r.id) {
      state.tasks.push(await db.addTask(state.user.id, projectId, r, r.position));
      continue;
    }
    const old = before.find((t) => String(t.id) === String(r.id));
    if (old && (old.title !== r.title || old.recurrence !== r.recurrence || old.position !== r.position)) {
      const patch = { title: r.title, recurrence: r.recurrence, position: r.position };
      const updated = await db.updateTask(r.id, patch);
      state.tasks = state.tasks.map((x) => (x.id === updated.id ? updated : x));
    }
  }
  state.tasks.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
}

// ---------------------------------------------------------------------
// Wallets
// ---------------------------------------------------------------------
function openWallets() {
  const list = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '0.5rem' } });

  const draw = () => {
    if (!state.wallets.length) {
      setChildren(list, el('div', { class: 'empty' }, 'No wallets yet. Add the addresses you farm with (read-only).'));
      return;
    }
    setChildren(list, ...state.wallets.map((w) => el('div', { class: 'wallet-row' },
      avatar(w.address),
      el('div', { class: 'grow' },
        el('span', { class: 'lbl' }, w.label || (w.kind === 'login' ? 'Login wallet' : 'Wallet')),
        el('span', { class: 'addr', title: w.address }, w.address)),
      chainBadge(w.chain),
      w.verified
        ? el('span', { class: 'badge ok', title: 'Ownership proven by signature' }, icon('shield', 12), 'Verified')
        : el('span', { class: 'badge', title: 'Added manually, tracked read-only' }, icon('eye', 12), 'Watch'),
      el('button', { class: 'icon-btn', type: 'button', title: 'Copy', 'aria-label': 'Copy address', onclick: () => copyText(w.address) }, icon('copy', 15)),
      el('a', { class: 'icon-btn', href: explorerUrl(w.chain, w.address), target: '_blank', rel: 'noopener noreferrer', title: 'Open portfolio', 'aria-label': 'Open portfolio' }, icon('ext', 15)),
      w.kind === 'login' ? null : el('button', {
        class: 'icon-btn', type: 'button', title: 'Remove', 'aria-label': `Remove ${w.address}`,
        onclick: async () => {
          if (!(await confirmDialog(`Remove ${shortAddress(w.address)} from your wallets?`, { okLabel: 'Remove', danger: true }))) return;
          try {
            await db.deleteWallet(w.id);
            state.wallets = state.wallets.filter((x) => x.id !== w.id);
            draw();
          } catch (err) { toast(friendlyError(err), 'error'); }
        },
      }, icon('trash', 15)),
    )));
  };

  const chainIn = el('select', { class: 'input', 'aria-label': 'Chain' }, el('option', { value: 'evm' }, 'EVM'), el('option', { value: 'solana' }, 'Solana'));
  const addrIn = el('input', { type: 'text', class: 'input mono', name: 'address', placeholder: '0x… / Solana address', 'aria-label': 'Address', autocomplete: 'off', spellcheck: 'false' });
  const labelIn = el('input', { type: 'text', class: 'input', placeholder: 'Label (optional)', maxlength: '30', 'aria-label': 'Label' });
  const addBtn = el('button', { class: 'btn btn-primary', type: 'submit' }, icon('plus', 16), 'Add');
  addrIn.addEventListener('input', () => {
    const c = detectChain(addrIn.value);
    if (c) chainIn.value = c;
  });
  const form = el('form', { class: 'add-wallet' }, chainIn, addrIn, labelIn, addBtn);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const address = addrIn.value.trim();
    if (!isValidAddress(chainIn.value, address)) return toast(`That is not a valid ${CHAIN_LABEL[chainIn.value]} address.`, 'error');
    const norm = chainIn.value === 'evm' ? address.toLowerCase() : address;
    if (state.wallets.some((w) => w.chain === chainIn.value && w.address === norm)) return toast('This wallet is already in your list.', 'error');
    addBtn.disabled = true;
    try {
      const w = await db.addWallet(state.user.id, { chain: chainIn.value, address, label: labelIn.value.trim() });
      state.wallets.push(w);
      refreshEdz();
      addrIn.value = ''; labelIn.value = '';
      draw();
      toast('Wallet added', 'success');
    } catch (err) {
      toast(friendlyError(err), 'error');
    } finally {
      addBtn.disabled = false;
    }
  });

  draw();
  openModal({
    title: 'My wallets',
    size: 'lg',
    body: [
      el('p', { class: 'muted', style: { margin: 0, fontSize: '0.86rem' } },
        'The wallet you sign in with is verified automatically. Other addresses are added read-only: we never ask for keys or signatures to track them.'),
      list,
      el('div', { class: 'sub-title' }, 'Add a wallet (read-only)'),
      form,
    ],
  });
}

// ---------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------
function download(filename, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = el('a', { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvCell(v) {
  const s = Array.isArray(v) ? v.join(' | ') : v == null ? '' : String(v);
  // neutralise spreadsheet formulas
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function openExport() {
  const stamp = new Date().toISOString().slice(0, 10);
  const close = openModal({
    title: 'Export your data',
    size: 'sm',
    body: [
      el('p', { class: 'muted', style: { margin: 0, fontSize: '0.88rem' } }, 'Download everything you have in EasyDropZone. Your data is yours.'),
      el('button', {
        class: 'btn', type: 'button',
        onclick: () => {
          const cols = ['project_name', 'status', 'chain', 'category', 'points', 'season', 'cost_usd', 'reward_usd', 'tags', 'links', 'wallets', 'project_description', 'notes', 'created_at'];
          const rows = [cols.join(','), ...state.projects.map((p) => cols.map((c) => csvCell(p[c])).join(','))];
          download(`easydropzone-projects-${stamp}.csv`, rows.join('\n'), 'text/csv');
          close();
        },
      }, icon('download', 16), 'Projects (CSV, for spreadsheets)'),
      el('button', {
        class: 'btn', type: 'button',
        onclick: () => {
          const data = { exported_at: new Date().toISOString(), projects: state.projects, tasks: state.tasks, wallets: state.wallets };
          download(`easydropzone-backup-${stamp}.json`, JSON.stringify(data, null, 2), 'application/json');
          close();
        },
      }, icon('download', 16), 'Full backup (JSON)'),
    ],
  });
}

boot().catch((err) => {
  console.error(err);
  toast(friendlyError(err), 'error', 8000);
});
