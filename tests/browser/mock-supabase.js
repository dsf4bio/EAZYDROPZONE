// In-browser stand-in for supabase-js, used only by tests/browser/e2e.cjs.
// Persists to localStorage so page navigations keep the "database".
const KEY = '__mock_supabase__';
const load = () => JSON.parse(localStorage.getItem(KEY) || 'null') || { session: null, users: [], tables: { users: [], projects: [], tasks: [], user_wallets: [], edz_ledger: [] } };
const save = (s) => localStorage.setItem(KEY, JSON.stringify(s));
const uuid = () => crypto.randomUUID();
const now = () => new Date().toISOString();

const DEFAULTS = {
  projects: () => ({ status: 'farming', tags: [], links: [], wallets: [], cost_usd: 0, reward_usd: 0, created_at: now(), updated_at: now() }),
  tasks: () => ({ recurrence: 'once', streak: 0, position: 0, last_done_at: null, prev_done_at: null, due_at: null, created_at: now() }),
  user_wallets: () => ({ kind: 'watch', verified: false, created_at: now() }),
  users: () => ({ plan: 'free', created_at: now() }),
};

// ---- $EDZ rules (same as supabase/migrations/*_edz_points.sql) ----
function award(s, user_id, amount, reason, ref = '', period = '') {
  const L = s.tables.edz_ledger;
  if (L.some((x) => x.user_id === user_id && x.reason === reason && x.ref === ref && x.period === period)) return false;
  L.push({ id: L.length + 1, user_id, amount, reason, ref, period, created_at: now() });
  if (reason === 'project_created' || reason === 'project_complete') verifyReferral(s, user_id);
  return true;
}
// ---- referrals and posts on X (same as *_referrals_shares.sql) ----
function refCode(s, uid) {
  s.tables.referral_codes = s.tables.referral_codes || [];
  let row = s.tables.referral_codes.find((r) => r.user_id === uid);
  if (!row) {
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    row = { user_id: uid, code: Array.from({ length: 7 }, () => A[Math.floor(Math.random() * A.length)]).join('') };
    s.tables.referral_codes.push(row);
  }
  return row.code;
}
function verifyReferral(s, uid) {
  const r = (s.tables.referrals || []).find((x) => x.referred_id === uid && !x.verified_at);
  if (!r || !(s.tables.projects.some((p) => p.user_id === uid) || s.tables.edz_ledger.some((x) => x.user_id === uid && ['project_created', 'project_complete'].includes(x.reason)))) return false;
  r.verified_at = now();
  award(s, uid, 50, 'referred', r.referrer_id);
  award(s, r.referrer_id, 50, 'referral', uid);
  return true;
}
function referralInfo(s, uid) {
  const refs = s.tables.referrals || [];
  const me = refs.find((r) => r.referred_id === uid);
  return {
    code: refCode(s, uid),
    invited: refs.filter((r) => r.referrer_id === uid).length,
    verified: refs.filter((r) => r.referrer_id === uid && r.verified_at).length,
    earned: s.tables.edz_ledger.filter((x) => x.user_id === uid && ['referral', 'x_share', 'x_linked'].includes(x.reason)).reduce((a, x) => a + x.amount, 0),
    shares: (s.tables.x_shares || []).filter((x) => x.user_id === uid).length,
    shares_max: 2,
    referred: !!me,
    referred_verified: !!me?.verified_at,
    can_apply: !me && !window.__oldAccount,
    x_linked: (s.tables.x_accounts || []).some((x) => x.user_id === uid),
    x_username: (s.tables.x_accounts || []).find((x) => x.user_id === uid)?.username ?? null,
    x_bonus: s.tables.edz_ledger.some((x) => x.user_id === uid && x.reason === 'x_linked'),
  };
}
function evalProject(s, id) {
  const p = s.tables.projects.find((x) => x.id === id);
  if (!p) return;
  if ((p.project_description || '').trim() && (p.links || []).length && (p.wallets || []).length
      && s.tables.tasks.some((t) => t.project_id === id)) award(s, p.user_id, 10, 'project_complete', id);
}
const day = () => new Date().toISOString().slice(0, 10);
function summary(s, uid) {
  const mine = s.tables.edz_ledger.filter((x) => x.user_id === uid);
  const balance = mine.reduce((a, x) => a + x.amount, 0);
  const today = mine.filter((x) => x.created_at.slice(0, 10) === day()).reduce((a, x) => a + x.amount, 0);
  const totals = {};
  s.tables.edz_ledger.forEach((x) => { totals[x.user_id] = (totals[x.user_id] || 0) + x.amount; });
  const holders = Object.keys(totals).length;
  const higher = Object.values(totals).filter((v) => v > balance).length;
  const series = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(Date.now() - (13 - i) * 86400000).toISOString().slice(0, 10);
    return mine.filter((x) => x.created_at.slice(0, 10) === d).reduce((a, x) => a + x.amount, 0);
  });
  return { balance, today, rank: higher + 1, holders, top_pct: holders ? Math.max(1, Math.ceil(100 * (higher + 1) / holders)) : 100, series,
    recent: [...mine].reverse().slice(0, 12).map(({ amount, reason, created_at }) => ({ amount, reason, created_at })),
    streak: mine.some((x) => x.reason === 'daily_checkin') ? 1 : 0,
    donated: (s.tables.donations || []).some((d) => d.user_id === uid),
    support_claimed: mine.some((x) => x.reason === 'donation'),
    claimable: [
      ...(mine.some((x) => x.reason === 'welcome') ? [] : [{ kind: 'welcome', amount: 25 }]),
      ...((s.tables.donations || []).some((d) => d.user_id === uid) && !mine.some((x) => x.reason === 'donation') ? [{ kind: 'support', amount: 1000 }] : []),
    ] };
}

class Query {
  constructor(table) { this.table = table; this.filters = []; this.orders = []; this.op = 'select'; this.returning = false; this.one = false; }
  select() { if (this.op !== 'select') this.returning = true; return this; }
  eq(col, val) { this.filters.push([col, val]); return this; }
  order(col, { ascending = true } = {}) { this.orders.push([col, ascending]); return this; }
  range(from, to) { this.rangeFrom = from; this.rangeTo = to; return this; }
  insert(rows) { this.op = 'insert'; this.rows = [].concat(rows); return this; }
  upsert(rows, opts = {}) { this.op = 'upsert'; this.rows = [].concat(rows); this.opts = opts; return this; }
  update(patch) { this.op = 'update'; this.patch = patch; return this; }
  delete() { this.op = 'delete'; return this; }
  single() { this.one = true; return this; }
  then(resolve, reject) { return Promise.resolve().then(() => this.run()).then(resolve, reject); }

  run() {
    const s = load();
    const uid = s.session?.user?.id;
    if (!uid) return { data: null, error: { message: 'not authenticated' } };
    const rows = s.tables[this.table];
    const owner = this.table === 'users' ? 'id' : 'user_id';
    const match = (r) => r[owner] === uid && this.filters.every(([c, v]) => String(r[c]) === String(v));
    let data = null;

    if (this.op === 'select') {
      data = rows.filter(match);
      for (const [col, asc] of [...this.orders].reverse()) {
        data.sort((a, b) => (a[col] > b[col] ? 1 : a[col] < b[col] ? -1 : 0) * (asc ? 1 : -1));
      }
      if (this.rangeFrom !== undefined) {
        // like PostgREST: a page, and never more than MAX_ROWS rows per request
        data = data.slice(this.rangeFrom, this.rangeTo + 1);
      }
      data = data.slice(0, (globalThis.__MOCK_MAX_ROWS || 1000));
    } else if (this.op === 'insert' || this.op === 'upsert') {
      data = [];
      for (const r of this.rows) {
        if (r[owner] !== uid) return { data: null, error: { message: 'new row violates row-level security policy' } };
        if (this.op === 'upsert') {
          const keys = (this.opts.onConflict || 'id').split(',');
          const existing = rows.find((x) => keys.every((k) => String(x[k]) === String(r[k])));
          if (existing) { if (!this.opts.ignoreDuplicates) Object.assign(existing, r); continue; }
        }
        const row = { id: uuid(), ...DEFAULTS[this.table](), ...r };
        if (this.table === 'user_wallets') {
          if (row.chain === 'evm') row.address = row.address.toLowerCase();
          if (rows.some((x) => x.user_id === uid && x.chain === row.chain && x.address === row.address)) {
            return { data: null, error: { message: 'duplicate key value violates unique constraint' } };
          }
          row.verified = false; row.kind = 'watch';
        }
        rows.push(row);
        data.push(row);
        if (this.table === 'projects') {
          const today = s.tables.edz_ledger.filter((x) => x.user_id === uid && x.reason === 'project_created' && x.created_at.slice(0, 10) === day()).length;
          if (today < 10) award(s, uid, 2, 'project_created', row.id);
          evalProject(s, row.id);
        }
        if (this.table === 'tasks') evalProject(s, row.project_id);
        if (this.table === 'user_wallets' && s.tables.edz_ledger.filter((x) => x.user_id === uid && x.reason === 'wallet_added').length < 10) {
          award(s, uid, 3, 'wallet_added', `${row.chain}:${row.address}`);
        }
      }
    } else if (this.op === 'update') {
      data = rows.filter(match);
      data.forEach((r) => {
        const before = r.last_done_at;
        Object.assign(r, this.patch, this.table === 'projects' ? { updated_at: now() } : {});
        if (this.table === 'projects') evalProject(s, r.id);
        if (this.table === 'tasks' && 'last_done_at' in this.patch && before !== r.last_done_at) {
          const period = r.recurrence === 'daily' ? day() : r.recurrence === 'weekly' ? 'week' : 'once';
          if (r.last_done_at && (!before || r.last_done_at > before)) award(s, uid, 1, 'task_done', r.id, period);
          else s.tables.edz_ledger = s.tables.edz_ledger.filter((x) => !(x.reason === 'task_done' && x.ref === r.id && x.period === period));
        }
      });
    } else if (this.op === 'delete') {
      const del = rows.filter(match);
      s.tables[this.table] = rows.filter((r) => !del.includes(r));
      if (this.table === 'projects') {
        del.forEach((p) => {
          if (s.tables.edz_ledger.some((x) => x.reason === 'project_complete' && x.ref === p.id)) award(s, uid, -10, 'project_removed', p.id);
          if (s.tables.edz_ledger.some((x) => x.reason === 'project_created' && x.ref === p.id)) award(s, uid, -2, 'project_created_removed', p.id);
        });
        const ids = new Set(del.map((p) => p.id));
        s.tables.tasks = s.tables.tasks.filter((t) => !ids.has(t.project_id));
      }
    }
    save(s);
    if (this.op !== 'select' && !this.returning) return { data: null, error: null };
    if (this.one) return data && data.length ? { data: JSON.parse(JSON.stringify(data[0])), error: null } : { data: null, error: { message: 'no rows' } };
    return { data: JSON.parse(JSON.stringify(data)), error: null };
  }
}

function signInUser(s, { email = null, chain = null, address = null }) {
  let user = s.users.find((u) => (email && u.email === email) || (address && u.identities?.[0]?.provider_id === `web3:${chain}:${address}`));
  if (!user) {
    user = { id: uuid(), email, identities: [], user_metadata: {} };
    if (address) {
      const sub = `web3:${chain}:${address}`;
      user.identities.push({ provider: 'web3', provider_id: sub, identity_data: { sub, custom_claims: { address, chain } } });
      user.user_metadata = { sub, custom_claims: { address, chain } };
      // what the DB trigger does
      const lw = { id: uuid(), user_id: user.id, chain: chain === 'ethereum' ? 'evm' : 'solana', address: chain === 'ethereum' ? address.toLowerCase() : address, kind: 'login', verified: true, label: 'Login wallet', created_at: now() };
      s.tables.user_wallets.push(lw);
      award(s, user.id, 3, 'wallet_added', `${lw.chain}:${lw.address}`);
    }
    s.users.push(user);
    s.tables.users.push({ id: user.id, email, plan: 'free', created_at: now() });
  }
  s.session = { access_token: 'mock', user };
  save(s);
  return { data: { session: s.session, user }, error: null };
}

export function createClient() {
  const listeners = new Set();
  return {
    auth: {
      async getSession() { return { data: { session: load().session }, error: null }; },
      onAuthStateChange(fn) { listeners.add(fn); return { data: { subscription: { unsubscribe: () => listeners.delete(fn) } } }; },
      async signInWithWeb3({ chain, wallet, statement }) {
        window.__lastStatement = statement;
        if (chain === 'ethereum') {
          const [address] = await wallet.request({ method: 'eth_requestAccounts' });
          await wallet.request({ method: 'eth_chainId' });
          await wallet.request({ method: 'personal_sign', params: ['0x00', address] });
          return signInUser(load(), { chain, address });
        }
        // Solana: the app signs its own SIWS message and passes { message, signature }.
        // Checks like Supabase Auth (internal/utilities/siws/parser.go).
        if (wallet) throw new Error('test: the app should pass a signed message, not the wallet');
        const { message, signature } = arguments[0];
        if (!(signature instanceof Uint8Array) || signature.length !== 64) throw new Error('signature must be 64 bytes');
        const lines = String(message).split('\n');
        const field = (k) => (lines.find((l) => l.startsWith(`${k}: `)) || '').slice(k.length + 2);
        const domain = lines[0].replace(' wants you to sign in with your Solana account:', '');
        if (!lines[0].endsWith(' wants you to sign in with your Solana account:') || lines[2] !== '') throw new Error('siws: invalid header');
        if (field('Version') !== '1' || !field('Issued At') || new URL(field('URI')).host !== domain) throw new Error('siws: invalid message');
        if (field('Chain ID') && !/^solana:(main|dev|test|local)net$/.test(field('Chain ID'))) throw new Error('siws: Chain ID is not valid');
        window.__lastStatement = lines[3];
        return signInUser(load(), { chain, address: lines[1] });
      },
      async signInWithPassword({ email }) { return signInUser(load(), { email }); },
      async signUp() { return { data: {}, error: null }; },
      async resetPasswordForEmail() { return { data: {}, error: null }; },
      async updateUser() { return { data: {}, error: null }; },
      async linkIdentity({ provider, options }) {
        window.__linkCalls = (window.__linkCalls || []).concat(provider);
        if (window.__xLinkDisabled) return { data: null, error: { message: 'Manual linking is disabled' } };
        if (window.__xTaken) {
          window.location.assign('/dashboard?error=server_error&error_code=identity_already_exists&error_description=Identity+is+already+linked+to+another+user');
          return { data: {}, error: null };
        }
        const s = load();
        const user = s.users.find((u) => u.id === s.session.user.id);
        const xId = String(9000000 + s.users.indexOf(user));
        user.identities.push({ provider, provider_id: xId, identity_data: { user_name: 'hunter_x' } });
        s.tables.x_accounts = (s.tables.x_accounts || []).concat({ user_id: user.id, x_id: xId, username: 'hunter_x' });
        award(s, user.id, 10, 'x_linked', xId);
        s.session = { ...s.session, user };
        save(s);
        window.location.assign(options.redirectTo);
        return { data: { provider, url: 'https://x.com/i/oauth2/authorize' }, error: null };
      },
      async signOut() { const s = load(); s.session = null; save(s); listeners.forEach((fn) => fn('SIGNED_OUT', null)); return { error: null }; },
    },
    from(table) { return new Query(table); },
    functions: {
      async invoke(name, { body }) {
        const s = load();
        const uid = s.session?.user?.id;
        if (name === 'verify-share' && uid && !window.__mockShareMissing) {
          const fail = (reason, status = 422) => ({ data: null, error: { message: 'Edge Function returned a non-2xx status code', context: { status, json: async () => ({ status: 'invalid', reason }) } } });
          const m = /^https:\/\/(x|twitter)\.com\/(\w+)\/status\/(\d+)/.exec(body.url || '');
          if (!m) return fail('bad_url');
          // X account optional: if connected, the post must be written by it
          if ((s.tables.x_accounts || []).some((x) => x.user_id === uid) && m[2] === 'someoneelse') return fail('wrong_author');
          if (m[2] === 'nocode') return fail('code_missing');
          s.tables.x_shares = s.tables.x_shares || [];
          const other = s.tables.x_shares.find((x) => x.tweet_id === m[3]);
          if (other && other.user_id !== uid) return fail('post_already_used', 409);
          if (other) return { data: { status: 'ok', awarded: false }, error: null };
          if (s.tables.x_shares.filter((x) => x.user_id === uid).length >= 2) return fail('max_shares', 409);
          s.tables.x_shares.push({ tweet_id: m[3], user_id: uid });
          const awarded = award(s, uid, 10, 'x_share', m[3]);
          save(s);
          return { data: { status: 'ok', awarded }, error: null };
        }
        if (window.__mockFunctionMissing || name !== 'verify-donation') {
          return { data: null, error: { message: 'Edge Function returned a non-2xx status code', context: { status: 404, json: async () => ({ code: 'NOT_FOUND', message: 'Requested function was not found' }) } } };
        }
        if (!uid) return { data: null, error: { message: 'Failed to send a request to the Edge Function' } };
        window.__verifyCalls = (window.__verifyCalls || 0) + 1;
        if (!/^0x[0-9a-fA-F]{64}$/.test(body.tx || '')) {
          return { data: null, error: { message: 'Edge Function returned a non-2xx status code', context: { json: async () => ({ status: 'invalid', reason: 'bad_tx_hash' }) } } };
        }
        s.tables.donations = s.tables.donations || [];
        if (!s.tables.donations.some((d) => d.tx_hash === body.tx.toLowerCase())) s.tables.donations.push({ user_id: uid, tx_hash: body.tx.toLowerCase() });
        save(s);
        return { data: { status: 'ok', amount: '0.005 ETH', awarded: false }, error: null };
      },
    },
    async rpc(name, args = {}) {
      const s = load();
      const uid = s.session?.user?.id;
      if (!uid) return { data: null, error: { message: 'not authenticated' } };
      if (name === 'edz_claim') {
        let ok = false;
        let amount = 0;
        if (args.p_kind === 'welcome') { amount = 25; ok = award(s, uid, 25, 'welcome'); }
        else if (args.p_kind === 'support' && (s.tables.donations || []).some((d) => d.user_id === uid)) { amount = 1000; ok = award(s, uid, 1000, 'donation'); }
        else return { data: null, error: { message: 'claim_not_available' } };
        save(s);
        return { data: { ok: true, claimed: ok, amount: ok ? amount : 0, summary: summary(s, uid) }, error: null };
      }
      if (name === 'edz_donation_intent') {
        // same rounding as public.edz_donation_intent, with a fixed tag for the tests
        const evm = args.p_chain === 'evm';
        const step = evm ? 10n ** 13n : 1000n;
        const units = BigInt(String(args.p_amount));
        const base = ((units + step - 1n) / step) * step;
        const amount = base + (evm ? 1234n * 10n ** 9n : 417n);
        s.tables.donation_intents = (s.tables.donation_intents || []).concat({ user_id: uid, chain: args.p_chain, amount: amount.toString() });
        save(s);
        return { data: { id: s.tables.donation_intents.length, chain: args.p_chain, amount: amount.toString(), expires_at: new Date(Date.now() + 48 * 3600e3).toISOString() }, error: null };
      }
      if (name === 'edz_referral_info') { const d = referralInfo(s, uid); save(s); return { data: d, error: null }; }
      if (name === 'edz_apply_referral') {
        s.tables.referrals = s.tables.referrals || [];
        const code = String(args.p_code || '').toUpperCase();
        const owner = (s.tables.referral_codes || []).find((r) => r.code === code)?.user_id;
        let out;
        if (s.tables.referrals.some((r) => r.referred_id === uid)) out = { ok: false, reason: 'already_referred' };
        else if (!owner) out = { ok: false, reason: 'unknown_code' };
        else if (owner === uid) out = { ok: false, reason: 'own_code' };
        else if (window.__oldAccount) out = { ok: false, reason: 'not_new' };
        else {
          s.tables.referrals.push({ referred_id: uid, referrer_id: owner, code, created_at: now(), verified_at: null });
          out = { ok: true, verified: verifyReferral(s, uid) };
        }
        save(s);
        return { data: out, error: null };
      }
      if (name === 'edz_checkin') award(s, uid, 2, 'daily_checkin', '', day());
      else if (name !== 'edz_summary') return { data: null, error: { message: `unknown rpc ${name}` } };
      save(s);
      return { data: summary(s, uid), error: null };
    },
  };
}
