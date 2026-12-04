// Data access. Every query is also scoped by RLS on the server.
import { supabase } from './supabase.js?v=202612040904';

function check({ data, error }) {
  if (error) throw error;
  return data;
}

export const PROJECT_FIELDS = [
  'project_name', 'project_description', 'status', 'chain', 'category', 'tags', 'notes',
  'points', 'season', 'next_deadline', 'deadline_label', 'cost_usd', 'reward_usd', 'links', 'wallets',
  'logo_url', 'source', 'source_slug', 'token_symbol',
];

// The API returns at most 1000 rows per request: 300 cards with their tasks can
// be more than that, so read every table page by page.
const PAGE = 1000;
async function selectAll(build) {
  const out = [];
  for (let from = 0; ; from += PAGE) {
    const rows = check(await build().range(from, from + PAGE - 1)) || [];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

export async function loadAll(userId) {
  const [projects, tasks, wallets] = await Promise.all([
    selectAll(() => supabase.from('projects').select('*').eq('user_id', userId).order('created_at', { ascending: false }).order('id')),
    selectAll(() => supabase.from('tasks').select('*').eq('user_id', userId).order('position', { ascending: true }).order('created_at', { ascending: true }).order('id')),
    supabase.from('user_wallets').select('*').eq('user_id', userId).order('created_at', { ascending: true }).then(check),
  ]);
  return {
    projects: (projects || []).map(normalizeProject),
    tasks: tasks || [],
    wallets: wallets || [],
  };
}

/** Rows written by the old site may have nulls / missing columns. */
export function normalizeProject(p) {
  return {
    ...p,
    status: p.status || 'farming',
    tags: Array.isArray(p.tags) ? p.tags : [],
    links: Array.isArray(p.links) ? p.links : [],
    wallets: Array.isArray(p.wallets) ? p.wallets : [],
    cost_usd: Number(p.cost_usd) || 0,
    reward_usd: Number(p.reward_usd) || 0,
  };
}

// Columns added by the second migration: if it has not been run yet, save without them.
const OPTIONAL_FIELDS = ['logo_url', 'source', 'source_slug', 'token_symbol'];

export async function saveProject(userId, values, id) {
  const payload = {};
  for (const key of PROJECT_FIELDS) if (key in values) payload[key] = values[key];
  const run = (body) => (id
    ? supabase.from('projects').update(body).eq('id', id).select().single()
    : supabase.from('projects').insert({ ...body, user_id: userId }).select().single());
  let res = await run(payload);
  if (res.error && /column|schema cache/i.test(res.error.message || '') && OPTIONAL_FIELDS.some((k) => k in payload)) {
    const reduced = { ...payload };
    OPTIONAL_FIELDS.forEach((k) => delete reduced[k]);
    res = await run(reduced);
  }
  return normalizeProject(check(res));
}

export async function deleteProject(id) {
  check(await supabase.from('projects').delete().eq('id', id));
}

export async function addTask(userId, projectId, { title, recurrence = 'once', due_at = null }, position = 0) {
  return check(await supabase.from('tasks')
    .insert({ user_id: userId, project_id: projectId, title, recurrence, due_at, position })
    .select().single());
}

export async function updateTask(id, patch) {
  return check(await supabase.from('tasks').update(patch).eq('id', id).select().single());
}

export async function deleteTask(id) {
  check(await supabase.from('tasks').delete().eq('id', id));
}

export async function addWallet(userId, { chain, address, label }) {
  return check(await supabase.from('user_wallets')
    .insert({ user_id: userId, chain, address: address.trim(), label: label || null, kind: 'watch' })
    .select().single());
}

export async function updateWallet(id, patch) {
  return check(await supabase.from('user_wallets').update(patch).eq('id', id).select().single());
}

export async function deleteWallet(id) {
  check(await supabase.from('user_wallets').delete().eq('id', id));
}

/**
 * Safety net if the signup trigger was not installed yet: make sure the
 * profile row and the login wallet exist. Errors are ignored on purpose.
 */
export async function ensureAccount(user, loginWallet) {
  try {
    await supabase.from('users').upsert({ id: user.id, email: user.email ?? null }, { onConflict: 'id', ignoreDuplicates: true });
  } catch { /* trigger handles it */ }
  if (loginWallet) {
    try {
      await supabase.from('user_wallets').upsert(
        { user_id: user.id, chain: loginWallet.chain, address: loginWallet.chain === 'evm' ? loginWallet.address.toLowerCase() : loginWallet.address, kind: 'login', label: 'Login wallet' },
        { onConflict: 'user_id,chain,address', ignoreDuplicates: true },
      );
    } catch { /* trigger handles it */ }
  }
}
