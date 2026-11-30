import { supabase } from './supabase.js';
import { LOGIN_PAGE } from './config.js';
import {
  el, setChildren, icon, toast, openModal, confirmDialog, shortAddress, safeUrl, hostOf, formatMoney,
  formatDate, relativeTime, toLocalInput, fromLocalInput, copyText, friendlyError,
} from './ui.js';
import * as db from './data.js';
import {
  isDone, completePatch, undoPatch, currentStreak, isOnTodayList, isOverdue, RECURRENCE_LABEL, TASK_SUGGESTIONS, suggestedTasks,
} from './tasks.js';
import {
  loadCatalog, searchCatalog, tokenlessByTvl, projectFromCatalog, projectFromText, compactUsd, chainLabel,
} from './catalog.js';
import { loginWalletOf, detectChain, isValidAddress, explorerUrl, CHAIN_LABEL } from './wallets.js';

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
    if (event === 'SIGNED_OUT') window.location.replace(LOGIN_PAGE);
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
  ['stats', 'today-row', 'projects-section'].forEach((id) => { $(id).hidden = false; });
  $('app').setAttribute('aria-busy', 'false');
  renderAll();

  // Open a project directly from ?p=<id>
  const pid = new URLSearchParams(window.location.search).get('p');
  if (pid) {
    const p = state.projects.find((x) => String(x.id) === pid);
    if (p) openProject(p);
  }
}

function setupChrome() {
  $('year').textContent = new Date().getFullYear();
  $('search-icon').appendChild(icon('search', 16));
  $('btn-wallets').append(icon('wallet', 16), el('span', { class: 'btn-label' }, 'Wallets'));
  $('btn-export').append(icon('download', 16), el('span', { class: 'btn-label' }, 'Export'));
  $('btn-new').append(icon('plus', 16), 'New project');
  $('btn-logout').appendChild(icon('logout'));

  const who = state.loginWallet?.address || state.user.email || 'Account';
  setChildren($('account'),
    avatar(who),
    el('span', { class: 'addr-text mono' }, state.loginWallet ? shortAddress(who) : who),
    state.loginWallet ? el('span', { class: `badge ${state.loginWallet.chain}` }, CHAIN_LABEL[state.loginWallet.chain]) : null,
  );
  $('account').title = who;

  $('btn-logout').addEventListener('click', async () => {
    if (!(await confirmDialog('Log out of EasyDropZone?', { okLabel: 'Log out' }))) return;
    await supabase.auth.signOut();
    window.location.replace(LOGIN_PAGE);
  });
  $('btn-wallets').addEventListener('click', openWallets);
  $('btn-export').addEventListener('click', openExport);
  $('btn-new').addEventListener('click', () => openQuickAdd());
  $('search').addEventListener('input', (e) => { state.filter.q = e.target.value.trim().toLowerCase(); renderProjects(); });
  $('chain-filter').addEventListener('change', (e) => { state.filter.chain = e.target.value; renderProjects(); });
  document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copy)));

  $('task-suggestions').replaceChildren(...TASK_SUGGESTIONS.map((t) => el('option', { value: t })));

  // Keyboard: "/" focuses search, "n" new project
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('.overlay') || /input|textarea|select/i.test(document.activeElement?.tagName)) return;
    if (e.key === '/') { e.preventDefault(); $('search').focus(); }
    if (e.key === 'n') { e.preventDefault(); openQuickAdd(); }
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
// Helpers
// ---------------------------------------------------------------------
const tasksOf = (projectId) => state.tasks.filter((t) => String(t.project_id) === String(projectId));
const projectById = (id) => state.projects.find((p) => String(p.id) === String(id));

function upcomingItems(days = 30) {
  const now = Date.now();
  const limit = now + days * 86400000;
  const items = [];
  for (const p of state.projects) {
    if (p.next_deadline && ACTIVE.has(p.status)) {
      const t = new Date(p.next_deadline).getTime();
      if (t >= now - 86400000 && t <= limit) {
        items.push({ when: p.next_deadline, title: p.deadline_label || 'Deadline', project: p });
      }
    }
  }
  for (const t of state.tasks) {
    if (t.recurrence === 'once' && t.due_at && !t.last_done_at) {
      const time = new Date(t.due_at).getTime();
      const p = projectById(t.project_id);
      if (p && time <= limit) items.push({ when: t.due_at, title: t.title, project: p, task: t });
    }
  }
  return items.sort((a, b) => new Date(a.when) - new Date(b.when));
}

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
  renderStats();
  renderToday();
  renderUpcoming();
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
  const next = upcomingItems(365).find((i) => new Date(i.when) >= new Date());
  const cost = state.projects.reduce((s, p) => s + p.cost_usd, 0);
  const reward = state.projects.reduce((s, p) => s + p.reward_usd, 0);
  const net = reward - cost;

  setChildren($('stats'),
    stat('Active projects', active.length, claimable ? `${claimable} ready to claim` : `${state.projects.length} total`, { valueClass: 'accent' }),
    stat("Today's tasks", `${done}/${today.length}`,
      [today.length ? (done === today.length ? 'All done — nice!' : `${today.length - done} left`) : 'Nothing due today',
        weekly.length ? `${weekDone}/${weekly.length} this week` : null].filter(Boolean).join(' · '),
      { progress: today.length ? done / today.length : 0 }),
    stat('Next deadline', next ? relativeTime(next.when) : '—', next ? `${next.title} · ${next.project.project_name}` : 'Nothing scheduled'),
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
        : 'Add your first project: suggested tasks are created for you.'));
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

function renderUpcoming() {
  const items = upcomingItems(30);
  const box = $('upcoming-list');
  if (!items.length) {
    setChildren(box, el('div', { class: 'empty' }, 'No snapshots, TGEs or claim windows in the next 30 days.'));
    return;
  }
  const soon = Date.now() + 3 * 86400000;
  setChildren(box, ...items.slice(0, 8).map((i) => el('button', {
    class: 'up-row', type: 'button', onclick: () => openProject(i.project),
  },
  el('span', { class: `up-when${new Date(i.when).getTime() < soon ? ' soon' : ''}` }, relativeTime(i.when)),
  el('span', { class: 'up-main' },
    el('span', { class: 't1' }, i.title),
    el('span', { class: 't2' }, `${i.project.project_name} · ${formatDate(i.when, true)}`)),
  )));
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
      el('p', { style: { margin: '0 0 0.8rem' } }, 'No projects yet. Search a protocol or paste its website: name, logo, chain, category and tasks are filled in for you.'),
      el('button', { class: 'btn btn-primary', type: 'button', onclick: () => openQuickAdd() }, icon('plus', 16), 'Add your first project')));
    return;
  }
  if (!list.length) {
    setChildren(grid, el('div', { class: 'empty', style: { gridColumn: '1 / -1' } }, 'No projects match these filters.'));
    return;
  }
  setChildren(grid, ...list.map(projectCard));
}

function deadlineInfo(p) {
  if (!p.next_deadline) return null;
  const t = new Date(p.next_deadline).getTime();
  const now = Date.now();
  const cls = t < now ? 'past' : t < now + 3 * 86400000 ? 'soon' : '';
  return el('span', { class: `p-deadline ${cls}`, title: formatDate(p.next_deadline, true) },
    icon('clock', 13), `${p.deadline_label || 'Deadline'} ${relativeTime(p.next_deadline)}`);
}

function projectCard(p) {
  const st = STATUS[p.status] || STATUS.farming;
  const { total, done } = projectProgress(p);
  const card = el('button', {
    class: 'p-card', type: 'button', style: { '--card-accent': st.color }, dataset: { project: p.id },
    onclick: () => openProject(p),
  },
  el('div', { class: 'p-top' },
    el('div', { class: 'p-title' }, logo(p, 26), el('h3', { class: 'p-name', title: p.project_name }, p.project_name)),
    el('span', { class: `badge status-${p.status}` }, st.label)),
  el('div', { class: 'p-meta' },
    p.chain ? el('span', {}, p.chain) : null,
    p.chain && p.category ? el('span', { class: 'sep' }, '•') : null,
    p.category ? el('span', {}, p.category) : null,
    p.points != null && p.points !== '' ? el('span', { class: 'badge' }, `${Number(p.points).toLocaleString()} pts`) : null,
    !p.chain && !p.category && p.points == null ? el('span', {}, `Added ${formatDate(p.created_at)}`) : null),
  total ? el('div', { class: 'p-progress' },
    el('div', { class: 'progress' }, el('span', { style: { width: `${(done / total) * 100}%` } })),
    el('span', {}, `${done}/${total} tasks`)) : null,
  el('div', { class: 'p-foot' },
    deadlineInfo(p) || el('span', {}, p.season ? `Season: ${p.season}` : ''),
    p.reward_usd || p.cost_usd ? el('span', {}, formatMoney(p.reward_usd - p.cost_usd)) : null),
  );
  // the CSS custom property must be set explicitly
  card.style.setProperty('--card-accent', st.color);
  return card;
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
  renderUpcoming();
  renderProjects();
  after?.();
}

// ---------------------------------------------------------------------
// Logo + quick status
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

function statusSelect(p, after) {
  const select = el('select', { class: `status-select status-${p.status}`, 'aria-label': 'Status', title: 'Change status' },
    STATUSES.map((s) => el('option', { value: s.id, selected: p.status === s.id }, s.label)));
  select.addEventListener('change', async () => {
    const previous = p.status;
    try {
      const saved = await db.saveProject(state.user.id, { status: select.value }, p.id);
      state.projects = state.projects.map((x) => (x.id === saved.id ? saved : x));
      renderAll();
      after?.();
      toast(`Status: ${STATUS[saved.status].label}`, 'success', 1800);
    } catch (err) {
      select.value = previous;
      toast(friendlyError(err), 'error');
    }
  });
  return select;
}

// ---------------------------------------------------------------------
// Quick add: search the catalog or paste a link → everything filled in
// ---------------------------------------------------------------------
function openQuickAdd() {
  const input = el('input', {
    type: 'search', class: 'input qa-input', autocomplete: 'off', spellcheck: 'false', maxlength: '120',
    placeholder: 'Search a protocol (e.g. Lighter) or paste its website', 'aria-label': 'Search protocol or paste link',
  });
  const withTasks = el('input', { type: 'checkbox', checked: true });
  const results = el('div', { class: 'qa-results', 'aria-live': 'polite' });
  let catalog = null;
  let creating = false;

  const existing = (entry) => state.projects.find((x) => (entry.slug && x.source_slug === entry.slug)
    || x.project_name.toLowerCase() === entry.name.toLowerCase());

  const row = (entry) => {
    const already = existing(entry);
    return el('button', {
      class: 'qa-row', type: 'button', dataset: { slug: entry.slug || '' },
      onclick: () => (already ? (close(), openProject(already)) : create(projectFromCatalog(entry))),
    },
    logo({ logo_url: entry.logo, project_name: entry.name }, 32),
    el('span', { class: 'qa-main' },
      el('span', { class: 'qa-name' }, entry.name),
      el('span', { class: 'qa-meta' }, [entry.category, chainLabel(entry.chains), entry.tvl ? `TVL ${compactUsd(entry.tvl)}` : null].filter(Boolean).join(' · '))),
    already ? el('span', { class: 'badge' }, 'Added')
      : entry.token ? el('span', { class: 'badge', title: 'Token already launched' }, `$${entry.token}`)
        : el('span', { class: 'badge ok', title: 'No token yet' }, 'No token'));
  };

  const manualRow = (q) => el('button', { class: 'qa-row qa-manual', type: 'button', onclick: () => create(projectFromText(q)) },
    el('span', { class: 'logo', style: { width: '32px', height: '32px' } }, icon('plus', 16)),
    el('span', { class: 'qa-main' },
      el('span', { class: 'qa-name' }, `Add “${q.trim().slice(0, 60)}”`),
      el('span', { class: 'qa-meta' }, 'Not in the list? Create it with just the name — add details later.')));

  const draw = () => {
    const q = input.value.trim();
    if (catalog === null) {
      setChildren(results, el('p', { class: 'muted qa-note' }, el('span', { class: 'spinner' }), ' Loading protocol catalog…'), q ? manualRow(q) : null);
      return;
    }
    if (!q) {
      const picks = tokenlessByTvl(catalog, 6, new Set(state.projects.map((p) => p.source_slug).filter(Boolean)));
      setChildren(results,
        picks.length ? el('div', { class: 'qa-label' }, 'No token yet, highest TVL — possible airdrop candidates (not a guarantee)') : null,
        picks.map(row),
        !catalog.length ? el('p', { class: 'muted qa-note' }, 'Catalog unavailable right now: type a name to add it manually.') : null);
      return;
    }
    const found = searchCatalog(catalog, q);
    setChildren(results, found.map(row), manualRow(q));
  };

  let t;
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(draw, 120); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); results.querySelector('.qa-row')?.click(); }
  });

  async function create(values) {
    if (creating) return;
    creating = true;
    results.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      if (state.loginWallet && !values.wallets) {
        const { address, chain } = state.loginWallet;
        values.wallets = [chain === 'evm' ? address.toLowerCase() : address];
      }
      const project = await db.saveProject(state.user.id, values);
      state.projects.unshift(project);
      if (withTasks.checked) {
        const list = suggestedTasks(project);
        for (let i = 0; i < list.length; i++) {
          try { state.tasks.push(await db.addTask(state.user.id, project.id, list[i], i)); } catch (err) { console.warn(err); }
        }
      }
      close();
      renderAll();
      toast(`${project.project_name} added`, 'success');
      openProject(project);
    } catch (err) {
      toast(`Could not add: ${friendlyError(err)}`, 'error', 7000);
      creating = false;
      draw();
    }
  }

  const close = openModal({
    title: 'Add project',
    body: [
      input,
      el('label', { class: 'qa-opt' }, withTasks, 'Add suggested tasks for this type of project'),
      results,
    ],
  });
  draw();
  loadCatalog().then((list) => { catalog = list; draw(); });
}

// ---------------------------------------------------------------------
// Project detail
// ---------------------------------------------------------------------
function openProject(project) {
  let close;
  const body = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '1rem' } });

  const draw = () => {
    const p = projectById(project.id);
    if (!p) { close?.(); return; }
    const tasks = tasksOf(p.id);
    const links = (p.links || []).map((l) => ({ raw: l, url: safeUrl(l) }));
    const net = p.reward_usd - p.cost_usd;

    const taskList = el('div', { class: 'task-list' },
      tasks.length ? tasks.map((t) => {
        const row = taskRow(t, { onChange: draw });
        row.appendChild(el('button', {
          class: 'icon-btn', type: 'button', 'aria-label': `Delete task ${t.title}`, title: 'Delete task',
          onclick: async () => {
            if (!(await confirmDialog(`Delete task "${t.title}"?`, { okLabel: 'Delete', danger: true }))) return;
            try {
              await db.deleteTask(t.id);
              state.tasks = state.tasks.filter((x) => x.id !== t.id);
              rerenderTaskViews(draw);
            } catch (err) { toast(friendlyError(err), 'error'); }
          },
        }, icon('trash', 16)));
        return row;
      }) : el('p', { class: 'muted', style: { margin: 0, fontSize: '0.88rem' } }, 'No tasks yet. Add what you need to do daily, weekly or once.'),
    );

    const titleIn = el('input', { type: 'text', class: 'input', placeholder: 'New task, e.g. Daily trade', maxlength: '120', list: 'task-suggestions', 'aria-label': 'Task title' });
    const recIn = el('select', { class: 'input', 'aria-label': 'Repeat' },
      el('option', { value: 'daily' }, 'Daily'), el('option', { value: 'weekly' }, 'Weekly'), el('option', { value: 'once' }, 'One-off'));
    const dueIn = el('input', { type: 'datetime-local', class: 'input', 'aria-label': 'Due date (optional)', title: 'Due date (optional)' });
    const addBtn = el('button', { class: 'btn btn-primary', type: 'submit' }, icon('plus', 16), 'Add');
    const addForm = el('form', { class: 'add-task' }, titleIn, recIn, dueIn, addBtn);
    addForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = titleIn.value.trim();
      if (!title) return titleIn.focus();
      addBtn.disabled = true;
      try {
        const task = await db.addTask(state.user.id, p.id, {
          title, recurrence: recIn.value, due_at: fromLocalInput(dueIn.value),
        }, tasks.length);
        state.tasks.push(task);
        rerenderTaskViews(draw);
        setTimeout(() => body.querySelector('.add-task input[type="text"]')?.focus(), 0);
      } catch (err) {
        toast(friendlyError(err), 'error');
        addBtn.disabled = false;
      }
    });

    setChildren(body,
      el('div', { class: 'detail-head' },
        logo(p, 40),
        el('div', { class: 'detail-badges' },
          statusSelect(p, draw),
          p.token_symbol ? el('span', { class: 'badge', title: 'Token already launched' }, `$${p.token_symbol}`)
            : p.source ? el('span', { class: 'badge ok', title: 'No token yet: a possible airdrop candidate (not a guarantee)' }, 'No token yet') : null,
        p.chain ? el('span', { class: 'badge' }, p.chain) : null,
        p.category ? el('span', { class: 'badge' }, p.category) : null,
        ...(p.tags || []).map((t) => el('span', { class: 'badge' }, `#${t}`)))),
      p.project_description ? el('p', { class: 'detail-desc' }, p.project_description) : null,
      (() => {
        const items = [
          p.points != null && p.points !== '' ? kpi('Points', Number(p.points).toLocaleString()) : null,
          p.season ? kpi('Season', p.season) : null,
          p.next_deadline ? kpi(p.deadline_label || 'Next deadline', relativeTime(p.next_deadline), formatDate(p.next_deadline, true)) : null,
          p.reward_usd || p.cost_usd ? kpi('Net result', formatMoney(net), `${formatMoney(p.reward_usd)} − ${formatMoney(p.cost_usd)}`) : null,
        ].filter(Boolean);
        return items.length ? el('div', { class: 'kpis' }, items) : null;
      })(),
      el('div', {},
        el('div', { class: 'sub-title' }, el('span', {}, 'Tasks'), el('span', {}, tasks.length ? `${tasks.filter((t) => isDone(t)).length}/${tasks.length} done` : '')),
        taskList,
        addForm),
      links.length ? el('div', {},
        el('div', { class: 'sub-title' }, 'Links'),
        el('ul', { class: 'link-list' }, links.map(({ raw, url }) => el('li', {},
          icon('link', 14),
          url ? el('a', { href: url, target: '_blank', rel: 'noopener noreferrer nofollow', title: url }, hostOf(url) + (new URL(url).pathname.length > 1 ? new URL(url).pathname : ''))
            : el('span', { class: 'muted', title: 'Not a valid web link' }, raw))))) : null,
      p.wallets?.length ? el('div', {},
        el('div', { class: 'sub-title' }, 'Wallets used'),
        el('ul', { class: 'addr-list' }, p.wallets.map((w) => addressItem(w)))) : null,
      p.notes ? el('div', {}, el('div', { class: 'sub-title' }, 'Notes'), el('p', { class: 'detail-desc' }, p.notes)) : null,
      el('p', { class: 'muted', style: { margin: 0, fontSize: '0.75rem' } }, `Added ${formatDate(p.created_at)}`),
    );
  };

  draw();
  close = openModal({
    title: project.project_name,
    size: 'lg',
    body,
    footer: [
      el('button', {
        class: 'btn btn-danger', type: 'button',
        onclick: async () => {
          const p = projectById(project.id);
          if (!(await confirmDialog(`Delete "${p.project_name}" and all its tasks? This cannot be undone.`, { okLabel: 'Delete', danger: true }))) return;
          try {
            await db.deleteProject(p.id);
            state.projects = state.projects.filter((x) => x.id !== p.id);
            state.tasks = state.tasks.filter((t) => String(t.project_id) !== String(p.id));
            close();
            renderAll();
            toast('Project deleted', 'success');
          } catch (err) { toast(friendlyError(err), 'error'); }
        },
      }, icon('trash', 16), 'Delete'),
      el('div', { class: 'right' },
        el('button', {
          class: 'btn btn-primary', type: 'button',
          onclick: () => { close(); openProjectForm(projectById(project.id)); },
        }, icon('edit', 16), 'Edit')),
    ],
  });
}

function kpi(label, value, title) {
  return el('div', { class: 'kpi', title }, el('div', { class: 'label' }, label), el('div', { class: 'v' }, value));
}

function addressItem(address) {
  const chain = detectChain(address);
  const known = state.wallets.find((w) => w.address.toLowerCase() === String(address).toLowerCase());
  return el('li', {},
    chain ? el('span', { class: `badge ${chain}` }, CHAIN_LABEL[chain]) : el('span', { class: 'badge' }, 'Other'),
    el('span', { class: 'grow mono', title: address }, known?.label ? `${known.label} · ${shortAddress(address)}` : address),
    el('button', { class: 'icon-btn', type: 'button', title: 'Copy', 'aria-label': 'Copy address', onclick: () => copyText(address) }, icon('copy', 15)),
    chain ? el('a', { class: 'icon-btn', href: explorerUrl(chain, address), target: '_blank', rel: 'noopener noreferrer', title: 'Open in explorer', 'aria-label': 'Open in explorer' }, icon('ext', 15)) : null,
  );
}

// ---------------------------------------------------------------------
// Project form (create / edit)
// ---------------------------------------------------------------------
function dynamicList({ values, max, placeholder, type, datalistId }) {
  const wrap = el('div', { class: 'dyn' });
  const rows = el('div', { class: 'dyn' });
  const addBtn = el('button', { class: 'btn btn-sm', type: 'button' }, icon('plus', 14), 'Add');
  const addRow = (value = '') => {
    if (rows.children.length >= max) return;
    const input = el('input', { type, class: 'input', placeholder, maxlength: '200', value, list: datalistId || null });
    const row = el('div', { class: 'dyn-row' }, input,
      el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Remove', onclick: () => { row.remove(); sync(); } }, icon('x', 16)));
    rows.appendChild(row);
    sync();
    return input;
  };
  const sync = () => { addBtn.hidden = rows.children.length >= max; };
  addBtn.addEventListener('click', () => addRow()?.focus());
  values.forEach((v) => addRow(v));
  wrap.append(rows, el('div', {}, addBtn));
  return { node: wrap, values: () => [...rows.querySelectorAll('input')].map((i) => i.value.trim()).filter(Boolean) };
}

function openProjectForm(project = null) {
  const p = project || {};
  const v = (x) => (x === null || x === undefined ? '' : x);
  const f = {
    name: el('input', { type: 'text', required: true, maxlength: '60', value: v(p.project_name), placeholder: 'e.g. Lighter' }),
    status: el('select', {}, STATUSES.map((s) => el('option', { value: s.id, selected: (p.status || 'farming') === s.id }, s.label))),
    chain: el('input', { type: 'text', maxlength: '40', list: 'chain-options', value: v(p.chain), placeholder: 'Ethereum, Solana, Base…' }),
    category: el('input', { type: 'text', maxlength: '40', list: 'category-options', value: v(p.category), placeholder: 'Perp DEX, L2, Lending…' }),
    description: el('textarea', { maxlength: '500', placeholder: 'What is it, how does the program work?' }, v(p.project_description)),
    points: el('input', { type: 'number', min: '0', step: 'any', value: v(p.points), placeholder: '0' }),
    season: el('input', { type: 'text', maxlength: '40', value: v(p.season), placeholder: 'Season 2' }),
    deadline: el('input', { type: 'datetime-local', value: toLocalInput(p.next_deadline) }),
    deadlineLabel: el('input', { type: 'text', maxlength: '40', list: 'deadline-labels', value: v(p.deadline_label), placeholder: 'Snapshot, TGE, Claim ends…' }),
    cost: el('input', { type: 'number', min: '0', step: 'any', value: p.cost_usd ? p.cost_usd : '', placeholder: '0' }),
    reward: el('input', { type: 'number', min: '0', step: 'any', value: p.reward_usd ? p.reward_usd : '', placeholder: '0' }),
    tags: el('input', { type: 'text', maxlength: '120', value: (p.tags || []).join(', '), placeholder: 'tier-1, testnet, needs-volume' }),
    notes: el('textarea', { maxlength: '2000', placeholder: 'Strategy, referral codes, reminders…' }, v(p.notes)),
  };
  const links = dynamicList({ values: p.links || [], max: MAX_LINKS, placeholder: 'https://…', type: 'url' });
  const wallets = dynamicList({ values: p.wallets || [], max: MAX_WALLETS, placeholder: '0x… or Solana address', type: 'text', datalistId: 'my-wallets' });
  const myWallets = el('datalist', { id: 'my-wallets' }, state.wallets.map((w) => el('option', { value: w.address }, w.label || CHAIN_LABEL[w.chain])));
  const deadlineLabels = el('datalist', { id: 'deadline-labels' },
    ['Snapshot', 'TGE', 'Claim opens', 'Claim ends', 'Season ends', 'Testnet ends', 'Registration closes'].map((x) => el('option', { value: x })));

  const field = (label, input, hint) => el('div', { class: 'field' }, el('label', {}, label), input, hint ? el('span', { class: 'hint' }, hint) : null);

  const form = el('form', { style: { display: 'flex', flexDirection: 'column', gap: '1rem' }, novalidate: true },
    myWallets, deadlineLabels,
    field('Project name *', f.name),
    el('div', { class: 'grid-3' }, field('Status', f.status), field('Next deadline', f.deadline), field('Deadline type', f.deadlineLabel)),
    el('details', { class: 'more', open: !project || null },
      el('summary', {}, 'More details', el('span', { class: 'muted' }, ' — chain, points, costs, links, wallets, notes')),
      el('div', { class: 'more-body' },
        el('div', { class: 'grid-2' }, field('Chain', f.chain), field('Category', f.category)),
        field('Description', f.description),
        el('div', { class: 'grid-2' }, field('Points', f.points, 'Your current points, if the program has them'), field('Season', f.season)),
        el('div', { class: 'grid-2' }, field('Costs (USD)', f.cost, 'Gas, bridges, fees spent so far'), field('Rewards (USD)', f.reward, 'Value received / claimed')),
        field('Tags', f.tags, 'Comma separated'),
        field(`Links (max ${MAX_LINKS})`, links.node),
        field(`Wallets used (max ${MAX_WALLETS})`, wallets.node),
        field('Notes', f.notes))),
  );

  const save = el('button', { class: 'btn btn-primary', type: 'button' }, project ? 'Save changes' : 'Create project');
  const close = openModal({
    title: project ? 'Edit project' : 'New project',
    size: 'lg',
    body: form,
    footer: el('div', { class: 'right' },
      el('button', { class: 'btn btn-ghost', type: 'button', onclick: () => close() }, 'Cancel'),
      save),
  });
  form.addEventListener('submit', (e) => { e.preventDefault(); save.click(); });

  save.addEventListener('click', async () => {
    const name = f.name.value.trim();
    if (!name) { f.name.focus(); return toast('Project name is required.', 'error'); }

    const linkValues = links.values();
    const bad = linkValues.find((l) => !safeUrl(l));
    if (bad) return toast(`Not a valid web link: ${bad}`, 'error');

    const walletValues = wallets.values();
    const badWallet = walletValues.find((w) => !detectChain(w) && !/^[\w.-]+\.(eth|sol)$/i.test(w));
    if (badWallet) return toast(`Not a valid EVM/Solana address or ENS/SNS name: ${badWallet}`, 'error');

    const num = (input) => (input.value === '' ? null : Math.max(0, Number(input.value)));
    const values = {
      project_name: name,
      status: f.status.value,
      chain: f.chain.value.trim() || null,
      category: f.category.value.trim() || null,
      project_description: f.description.value.trim() || null,
      points: num(f.points),
      season: f.season.value.trim() || null,
      next_deadline: fromLocalInput(f.deadline.value),
      deadline_label: f.deadlineLabel.value.trim() || null,
      cost_usd: num(f.cost) || 0,
      reward_usd: num(f.reward) || 0,
      tags: [...new Set(f.tags.value.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean))].slice(0, 10),
      links: linkValues.map((l) => safeUrl(l)),
      wallets: walletValues,
      notes: f.notes.value.trim() || null,
    };

    save.disabled = true;
    try {
      const saved = await db.saveProject(state.user.id, values, project?.id);
      if (project) state.projects = state.projects.map((x) => (x.id === saved.id ? saved : x));
      else state.projects.unshift(saved);
      close();
      renderAll();
      toast(project ? 'Project updated' : 'Project created', 'success');
      openProject(saved);
    } catch (err) {
      toast(`Save failed: ${friendlyError(err)}`, 'error', 7000);
      save.disabled = false;
    }
  });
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
      el('span', { class: `badge ${w.chain}` }, CHAIN_LABEL[w.chain]),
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
          const cols = ['project_name', 'status', 'chain', 'category', 'points', 'season', 'deadline_label', 'next_deadline', 'cost_usd', 'reward_usd', 'tags', 'links', 'wallets', 'project_description', 'notes', 'created_at'];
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
