// Getting started checklist, "how the to-do list works" help and calendar export.
import { el, icon, openModal, setChildren } from './ui.js?v=202612030951';
import { isDone } from './tasks.js?v=202612030951';

// Hide / Show only lasts until the page is reloaded: every time the dashboard
// opens the guide is expanded again.
let collapsed = false;

/**
 * steps: computed from the dashboard state and the $EDZ summary.
 * actions: { claimWelcome, newProject, openWallets, scrollToToday, openSupport }
 */
export function renderGuide(container, { state, summary, actions }) {
  const complete = (p) => (p.project_description || '').trim() && (p.links || []).length && (p.wallets || []).length
    && state.tasks.some((t) => String(t.project_id) === String(p.id));
  const welcomeOpen = (summary?.claimable || []).some((c) => c.kind === 'welcome');
  const steps = [
    { done: !!summary && !welcomeOpen, title: 'Claim your welcome bonus', text: 'Free $EDZ to start your stack.', edz: '+25', action: actions.claimWelcome, cta: 'Claim' },
    { done: state.projects.length > 0, title: 'Add your first project', text: 'One card per airdrop you farm.', edz: '+2', action: actions.newProject, cta: 'New project' },
    { done: state.projects.some(complete), title: 'Complete a project card', text: 'Description, a task, a link and a wallet.', edz: '+10', action: actions.firstProject, cta: 'Open' },
    { done: state.tasks.some((t) => t.last_done_at), title: 'Tick your first task', text: 'Do it on the protocol, then tick it in "To do today".', edz: '+1', action: actions.scrollToToday, cta: 'Go' },
    { done: state.wallets.length >= 2, title: 'Link another wallet', text: 'Track all the addresses you farm with (read only).', edz: '+3', action: actions.openWallets, cta: 'Wallets' },
    { done: (summary?.streak || 0) >= 2, title: 'Come back tomorrow', text: 'Daily check-in, and +5 every 7 days in a row.', edz: '+2/day', action: null, cta: null },
    { done: !!summary?.support_claimed, title: 'Support the project', text: 'A small BTC or ETH donation, verified on-chain, then Claim.', edz: '+1000', action: actions.openSupport, cta: 'Support' },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  if (doneCount === steps.length) {
    container.hidden = true;
    return;
  }
  container.hidden = false;
  container.classList.toggle('is-collapsed', collapsed);
  const toggle = el('button', {
    class: 'btn btn-sm btn-ghost guide-toggle', type: 'button', 'aria-expanded': String(!collapsed),
    onclick: () => { collapsed = !collapsed; renderGuide(container, { state, summary, actions }); },
  }, collapsed ? 'Show' : 'Hide');
  setChildren(container,
    el('header', { class: 'sec-head' },
      el('span', { class: 'sec-icon' }, icon('flame', 16)),
      el('h2', {}, 'Getting started'),
      el('span', { class: 'sec-sub guide-sub' }, `${doneCount} of ${steps.length} done · each step earns $EDZ`),
      toggle),
    el('div', { class: 'progress guide-progress' }, el('span', { style: { width: `${(doneCount / steps.length) * 100}%` } })),
    collapsed ? null : el('ol', { class: 'guide-steps' }, steps.map((s, i) => el('li', { class: s.done ? 'done' : '' },
      el('span', { class: 'g-n' }, s.done ? '✓' : String(i + 1)),
      el('div', { class: 'g-body' }, el('strong', {}, s.title), el('span', {}, s.text)),
      el('span', { class: 'g-edz' }, `${s.edz} $EDZ`),
      !s.done && s.action ? el('button', { class: 'btn btn-sm', type: 'button', onclick: s.action }, s.cta) : null))),
  );
}

export function openTodayHelp() {
  const row = (badge, title, text) => el('li', {}, el('span', { class: `badge ${badge}` }, title), el('span', {}, text));
  openModal({
    title: 'How the to-do list works',
    body: [
      el('p', { style: { margin: 0 } }, 'Every project has its own tasks: the things you must do on that protocol to stay eligible (trade, bridge, quests…). "To do today" collects them from all your active projects, so each day you open one list and work through it.'),
      el('ul', { class: 'help-list' },
        row('ok', 'Daily', 'appear every day and reset at midnight. Tick them when done: your streak grows.'),
        row('', 'Weekly', 'are grouped under "This week" and reset every Monday.'),
        row('warn', 'One-off', 'with a due date show up 3 days before the deadline, then disappear once ticked.')),
      el('p', { class: 'muted', style: { margin: 0, fontSize: '0.88rem' } }, 'Add or change tasks from a project: open it, press Edit, use "Add a task" or the quick-add list. Projects that are Claimed or Ended are not shown here. Every tick earns +1 $EDZ.'),
    ],
  });
}

// ---------------------------------------------------------------------
// Calendar (.ics): deadlines and dated tasks, importable in Google
// Calendar, Apple Calendar and Outlook
// ---------------------------------------------------------------------
const icsDate = (d) => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsText = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, (m) => `\\${m}`);

export function buildIcs(state) {
  const events = [];
  for (const p of state.projects) {
    if (p.next_deadline) events.push({ uid: `p-${p.id}`, when: p.next_deadline, title: `${p.deadline_label || 'Deadline'} · ${p.project_name}`, desc: p.project_description });
  }
  for (const t of state.tasks) {
    if (t.recurrence === 'once' && t.due_at && !isDone(t)) {
      const p = state.projects.find((x) => String(x.id) === String(t.project_id));
      if (p) events.push({ uid: `t-${t.id}`, when: t.due_at, title: `${t.title} · ${p.project_name}`, desc: '' });
    }
  }
  const now = icsDate(Date.now());
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//EasyDropZone//Airdrop deadlines//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:EasyDropZone deadlines'];
  for (const e of events) {
    const start = new Date(e.when);
    const end = new Date(start.getTime() + 30 * 60000);
    lines.push('BEGIN:VEVENT', `UID:${e.uid}@easydropzone.com`, `DTSTAMP:${now}`, `DTSTART:${icsDate(start)}`, `DTEND:${icsDate(end)}`,
      `SUMMARY:${icsText(e.title)}`, e.desc ? `DESCRIPTION:${icsText(e.desc)}` : null,
      'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(e.title)}`, 'TRIGGER:-PT24H', 'END:VALARM', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return { ics: lines.filter(Boolean).join('\r\n'), count: events.length };
}

export function calendarButton(state, onEmpty) {
  return el('button', {
    class: 'btn btn-sm btn-ghost', type: 'button', title: 'Download all deadlines for Google Calendar, Apple Calendar or Outlook',
    onclick: () => {
      const { ics, count } = buildIcs(state);
      if (!count) return onEmpty();
      const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
      const a = el('a', { href: url, download: 'easydropzone-deadlines.ics' });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  }, icon('clock', 14), 'Add to calendar');
}
