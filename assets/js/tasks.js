// Recurring-task logic (pure functions, no DOM).

export function startOfDay(d = new Date()) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

/** Monday 00:00 of the week containing d */
export function startOfWeek(d = new Date()) {
  const x = startOfDay(d);
  const day = (x.getDay() + 6) % 7; // 0 = Monday
  x.setDate(x.getDate() - day);
  return x;
}

/** Is the task done for its current period (today / this week / ever)? */
export function isDone(task, now = new Date()) {
  if (!task.last_done_at) return false;
  const done = new Date(task.last_done_at);
  if (task.recurrence === 'daily') return done >= startOfDay(now);
  if (task.recurrence === 'weekly') return done >= startOfWeek(now);
  return true;
}

/** Patch to send when the user ticks the task. Keeps a streak for recurring tasks. */
export function completePatch(task, now = new Date()) {
  let streak = 1;
  if (task.last_done_at && task.recurrence !== 'once') {
    const last = new Date(task.last_done_at);
    const prevPeriodStart = task.recurrence === 'daily'
      ? new Date(startOfDay(now).getTime() - 86400000)
      : new Date(startOfWeek(now).getTime() - 7 * 86400000);
    if (last >= prevPeriodStart) streak = (task.streak || 0) + 1;
  }
  return {
    prev_done_at: task.last_done_at || null,
    last_done_at: now.toISOString(),
    streak: task.recurrence === 'once' ? 0 : streak,
  };
}

/** Patch to send when the user un-ticks it (restores the previous state). */
export function undoPatch(task) {
  return {
    last_done_at: task.prev_done_at || null,
    prev_done_at: null,
    streak: Math.max(0, (task.streak || 0) - 1),
  };
}

/** Effective streak shown in the UI (0 if the chain was broken). */
export function currentStreak(task, now = new Date()) {
  if (task.recurrence === 'once' || !task.last_done_at) return 0;
  const last = new Date(task.last_done_at);
  const prevPeriodStart = task.recurrence === 'daily'
    ? new Date(startOfDay(now).getTime() - 86400000)
    : new Date(startOfWeek(now).getTime() - 7 * 86400000);
  return last >= prevPeriodStart ? task.streak || 0 : 0;
}

/**
 * Tasks that belong on today's checklist:
 * all daily + weekly tasks, and one-off tasks due within `horizonDays` (or overdue).
 */
export function isOnTodayList(task, now = new Date(), horizonDays = 3) {
  if (task.recurrence === 'daily' || task.recurrence === 'weekly') return true;
  if (!task.due_at) return false;
  if (task.last_done_at) return startOfDay(new Date(task.last_done_at)) >= startOfDay(now); // keep visible the day it's ticked
  return new Date(task.due_at).getTime() <= now.getTime() + horizonDays * 86400000;
}

export function isOverdue(task, now = new Date()) {
  return task.recurrence === 'once' && !task.last_done_at && task.due_at && new Date(task.due_at) < now;
}

export const RECURRENCE_LABEL = { once: 'One-off', daily: 'Daily', weekly: 'Weekly' };

/**
 * Default tasks created with a new project, picked from its category
 * (DeFiLlama names or the ones typed by the user).
 */
const TEMPLATES = [
  [/deriv|perp|basis|option/i, (n) => [['daily', `Trade on ${n}`], ['weekly', 'Check points & leaderboard']]],
  [/dex|swap|aggregator/i, (n) => [['daily', `Swap on ${n}`], ['weekly', 'Provide / check liquidity']]],
  [/lend|cdp|borrow|money market/i, (n) => [['weekly', `Supply or borrow on ${n}`], ['weekly', 'Check health factor']]],
  [/restak|staking|liquid/i, (n) => [['weekly', `Check ${n} points`], ['weekly', 'Review restaked position']]],
  [/bridge|cross chain/i, (n) => [['weekly', `Bridge with ${n}`]]],
  [/chain|l1|l2|rollup/i, (n) => [['weekly', `Bridge to ${n}`], ['weekly', `Use 2–3 dApps on ${n}`]]],
  [/prediction/i, (n) => [['weekly', `Place a prediction on ${n}`]]],
  [/testnet|node|depin/i, (n) => [['daily', `Check ${n} node / faucet`], ['weekly', 'Report feedback / bugs']]],
  [/nft|gaming|social/i, (n) => [['daily', `Daily check-in on ${n}`]]],
];

export function suggestedTasks(project) {
  const name = project.project_name;
  const match = TEMPLATES.find(([re]) => re.test(project.category || ''));
  const recurring = match ? match[1](name) : [['weekly', `Use ${name}`]];
  return [
    ...recurring.map(([recurrence, title]) => ({ title, recurrence })),
    { title: 'Follow official X & check announcements', recurrence: 'weekly' },
  ];
}

export const TASK_SUGGESTIONS = [
  'Daily trade / swap',
  'Check-in on app',
  'Bridge funds',
  'Provide liquidity',
  'Stake / restake',
  'Complete Galxe / Layer3 quest',
  'Post or engage on X',
  'Check Discord announcements',
  'Run testnet node',
  'Claim points / rewards',
  'Verify official claim link',
];
