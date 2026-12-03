-- EasyDropZone: ALL migrations in order (safe to run more than once).
-- Paste everything in Supabase > SQL Editor and press Run.
-- Generated from supabase/migrations/*.sql: edit those files, not this one.

-- =====================================================================
-- FILE: 20261130_wallet_mvp.sql
-- =====================================================================
-- =====================================================================
-- EasyDropZone — remake "wallet MVP"
-- Safe to run more than once (idempotent) on the existing project.
-- Run it in Supabase → SQL Editor, or with `supabase db push`.
--
-- What it does
--   1. Keeps the existing `users` and `projects` tables and their data.
--   2. Adds new columns to `projects` (status, chain, deadlines, points, ROI…).
--   3. Creates `user_wallets` (wallets linked to an account) and `tasks`.
--   4. Turns on Row Level Security everywhere: every user sees only their rows.
--   5. Creates the `users` row server-side when someone signs up (no more
--      client-side inserts), and auto-links the wallet used to sign in.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. users (profile)
-- ---------------------------------------------------------------------
create table if not exists public.users (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  created_at timestamptz not null default now()
);

-- Wallet accounts have no e-mail: the column must accept NULL.
alter table public.users alter column email drop not null;

alter table public.users add column if not exists display_name text;
alter table public.users add column if not exists plan text not null default 'free';
alter table public.users add column if not exists telegram_chat_id text;
alter table public.users add column if not exists created_at timestamptz not null default now();

-- ---------------------------------------------------------------------
-- 2. projects (existing table, extended)
-- ---------------------------------------------------------------------
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  project_name text not null,
  project_description text,
  links jsonb not null default '[]'::jsonb,
  wallets jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.projects alter column created_at set default now();

alter table public.projects add column if not exists status text not null default 'farming';
alter table public.projects add column if not exists chain text;
alter table public.projects add column if not exists category text;
alter table public.projects add column if not exists tags text[] not null default '{}';
alter table public.projects add column if not exists notes text;
alter table public.projects add column if not exists points numeric;
alter table public.projects add column if not exists season text;
alter table public.projects add column if not exists next_deadline timestamptz;
alter table public.projects add column if not exists deadline_label text;
alter table public.projects add column if not exists cost_usd numeric not null default 0;
alter table public.projects add column if not exists reward_usd numeric not null default 0;
alter table public.projects add column if not exists updated_at timestamptz not null default now();

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'projects_status_check') then
    alter table public.projects
      add constraint projects_status_check
      check (status in ('research', 'farming', 'waiting', 'claimable', 'claimed', 'ended'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'projects_name_length') then
    alter table public.projects
      add constraint projects_name_length check (char_length(project_name) between 1 and 60) not valid;
  end if;
end $$;

create index if not exists projects_user_idx on public.projects (user_id, created_at desc);

-- ---------------------------------------------------------------------
-- 3. user_wallets
--    kind = 'login'  → wallet used to sign in (verified by signature)
--    kind = 'watch'  → address added manually, read-only tracking
-- ---------------------------------------------------------------------
create table if not exists public.user_wallets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  chain text not null check (chain in ('evm', 'solana')),
  address text not null,
  label text,
  kind text not null default 'watch' check (kind in ('login', 'watch')),
  verified boolean not null default false,
  created_at timestamptz not null default now(),
  unique (user_id, chain, address)
);

create index if not exists user_wallets_user_idx on public.user_wallets (user_id);

-- EVM addresses are stored lower-case so the same wallet is never duplicated.
-- `verified` is ALWAYS computed here, never trusted from the browser.
create or replace function public.user_wallets_normalize()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.address := btrim(new.address);
  if new.chain = 'evm' then
    new.address := lower(new.address);
  end if;

  new.verified := exists (
    select 1
    from auth.identities i
    where i.user_id = new.user_id
      and i.provider = 'web3'
      and (
        (new.chain = 'evm' and lower(i.provider_id) = 'web3:ethereum:' || new.address)
        or (new.chain = 'solana' and i.provider_id = 'web3:solana:' || new.address)
      )
  );

  if new.verified then
    new.kind := 'login';
  elsif new.kind = 'login' then
    new.kind := 'watch';
  end if;

  return new;
end;
$$;

drop trigger if exists user_wallets_normalize on public.user_wallets;
create trigger user_wallets_normalize
  before insert or update on public.user_wallets
  for each row execute function public.user_wallets_normalize();

-- ---------------------------------------------------------------------
-- 4. tasks
--    recurrence: once | daily | weekly
--    last_done_at / prev_done_at let the UI tell "done today / this week"
--    and undo a tick without losing the streak.
-- ---------------------------------------------------------------------
do $$
declare
  project_id_type text;
begin
  select format_type(a.atttypid, a.atttypmod)
    into project_id_type
  from pg_attribute a
  where a.attrelid = 'public.projects'::regclass
    and a.attname = 'id';

  execute format($f$
    create table if not exists public.tasks (
      id uuid primary key default gen_random_uuid(),
      project_id %s not null references public.projects (id) on delete cascade,
      user_id uuid not null references auth.users (id) on delete cascade,
      title text not null check (char_length(title) between 1 and 120),
      recurrence text not null default 'once' check (recurrence in ('once', 'daily', 'weekly')),
      due_at timestamptz,
      last_done_at timestamptz,
      prev_done_at timestamptz,
      streak integer not null default 0,
      position integer not null default 0,
      created_at timestamptz not null default now()
    )
  $f$, project_id_type);
end $$;

create index if not exists tasks_user_idx on public.tasks (user_id);
create index if not exists tasks_project_idx on public.tasks (project_id);

-- ---------------------------------------------------------------------
-- 5. updated_at helper
-- ---------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists projects_touch on public.projects;
create trigger projects_touch
  before update on public.projects
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- 6. Row Level Security
-- ---------------------------------------------------------------------
alter table public.users enable row level security;
alter table public.projects enable row level security;
alter table public.user_wallets enable row level security;
alter table public.tasks enable row level security;

-- users
drop policy if exists "users_select_own" on public.users;
drop policy if exists "users_insert_own" on public.users;
drop policy if exists "users_update_own" on public.users;
create policy "users_select_own" on public.users
  for select to authenticated using (id = (select auth.uid()));
create policy "users_insert_own" on public.users
  for insert to authenticated with check (id = (select auth.uid()));
create policy "users_update_own" on public.users
  for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- `plan` must only be changed by the server (Stripe webhook), never by the user:
-- users may only write the columns listed here.
revoke insert, update on public.users from authenticated, anon;
grant insert (id, email, display_name) on public.users to authenticated;
grant update (display_name, telegram_chat_id) on public.users to authenticated;

-- projects
drop policy if exists "projects_select_own" on public.projects;
drop policy if exists "projects_insert_own" on public.projects;
drop policy if exists "projects_update_own" on public.projects;
drop policy if exists "projects_delete_own" on public.projects;
create policy "projects_select_own" on public.projects
  for select to authenticated using (user_id = (select auth.uid()));
create policy "projects_insert_own" on public.projects
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "projects_update_own" on public.projects
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "projects_delete_own" on public.projects
  for delete to authenticated using (user_id = (select auth.uid()));

-- user_wallets
drop policy if exists "wallets_select_own" on public.user_wallets;
drop policy if exists "wallets_insert_own" on public.user_wallets;
drop policy if exists "wallets_update_own" on public.user_wallets;
drop policy if exists "wallets_delete_own" on public.user_wallets;
create policy "wallets_select_own" on public.user_wallets
  for select to authenticated using (user_id = (select auth.uid()));
create policy "wallets_insert_own" on public.user_wallets
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "wallets_update_own" on public.user_wallets
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "wallets_delete_own" on public.user_wallets
  for delete to authenticated using (user_id = (select auth.uid()));

-- tasks: the task AND its project must belong to the user
drop policy if exists "tasks_select_own" on public.tasks;
drop policy if exists "tasks_insert_own" on public.tasks;
drop policy if exists "tasks_update_own" on public.tasks;
drop policy if exists "tasks_delete_own" on public.tasks;
create policy "tasks_select_own" on public.tasks
  for select to authenticated using (user_id = (select auth.uid()));
create policy "tasks_insert_own" on public.tasks
  for insert to authenticated with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.projects p where p.id = project_id and p.user_id = (select auth.uid()))
  );
create policy "tasks_update_own" on public.tasks
  for update to authenticated using (user_id = (select auth.uid())) with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.projects p where p.id = project_id and p.user_id = (select auth.uid()))
  );
create policy "tasks_delete_own" on public.tasks
  for delete to authenticated using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------
-- 7. Server-side signup hooks
-- ---------------------------------------------------------------------

-- 7a. Every new auth user (e-mail OR wallet) gets a row in public.users.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    insert into public.users (id, email)
    values (new.id, new.email)
    on conflict (id) do nothing;
  exception when others then
    -- Never block a signup because of the profile row.
    raise warning 'handle_new_user failed for %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 7b. When a wallet identity is created (Sign in with Web3), link that wallet
--     to the account as a verified "login" wallet.
--     provider_id format (Supabase Auth): web3:<ethereum|solana>:<address>
create or replace function public.handle_new_web3_identity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  parts text[];
begin
  if new.provider <> 'web3' then
    return new;
  end if;

  begin
    parts := string_to_array(new.provider_id, ':');
    if array_length(parts, 1) = 3 then
      insert into public.user_wallets (user_id, chain, address, kind, label)
      values (
        new.user_id,
        case parts[2] when 'ethereum' then 'evm' else 'solana' end,
        parts[3],
        'login',
        'Login wallet'
      )
      on conflict (user_id, chain, address) do update set kind = 'login';
    end if;
  exception when others then
    raise warning 'handle_new_web3_identity failed for %: %', new.user_id, sqlerrm;
  end;

  return new;
end;
$$;

drop trigger if exists on_auth_identity_created on auth.identities;
create trigger on_auth_identity_created
  after insert on auth.identities
  for each row execute function public.handle_new_web3_identity();

-- 7c. Backfill: profile rows for users that already exist.
insert into public.users (id, email)
select u.id, u.email from auth.users u
on conflict (id) do nothing;

-- =====================================================================
-- FILE: 20261130b_auto_fill.sql
-- =====================================================================
-- EasyDropZone — columns used by the automatic project fill (catalog).
-- Safe to run more than once. Run AFTER 20261130_wallet_mvp.sql.
alter table public.projects add column if not exists logo_url text;
alter table public.projects add column if not exists source text;
alter table public.projects add column if not exists source_slug text;
alter table public.projects add column if not exists token_symbol text;

create index if not exists projects_user_source_idx on public.projects (user_id, source_slug);

-- =====================================================================
-- FILE: 20261130c_edz_points.sql
-- =====================================================================
-- =====================================================================
-- EasyDropZone — $EDZ points
-- Safe to run more than once. Run AFTER the previous migrations.
--
-- $EDZ are activity points. They are awarded ONLY by the database (triggers
-- and security-definer functions), never written by the browser, so users
-- cannot give themselves points. Every movement is a row in edz_ledger.
--
-- Rules
--   welcome            +25   once per account
--   daily_checkin      +2    once per UTC day (edz_checkin())
--   project_complete   +10   once per project, when it has a description,
--                            at least one link, one wallet and one task
--   project_removed    -10   if a completed project is deleted (no farming
--                            by create/delete)
--   task_done          +1    per task per period (day / ISO week / once),
--                            max 30 per UTC day; un-ticking removes it
--   wallet_added       +3    once per address, max 10 addresses
--
-- $EDZ have no monetary value and do not guarantee any future token.
-- =====================================================================

create table if not exists public.edz_ledger (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  amount numeric(12, 2) not null,
  reason text not null,
  ref text not null default '',
  period text not null default '',
  created_at timestamptz not null default now(),
  unique (user_id, reason, ref, period)
);
create index if not exists edz_ledger_user_idx on public.edz_ledger (user_id, created_at desc);

alter table public.edz_ledger enable row level security;
drop policy if exists "edz_select_own" on public.edz_ledger;
create policy "edz_select_own" on public.edz_ledger
  for select to authenticated using (user_id = (select auth.uid()));
-- read only for users: no insert / update / delete policies, no grants
revoke insert, update, delete on public.edz_ledger from anon, authenticated;
grant select on public.edz_ledger to authenticated;

-- ---------------------------------------------------------------------
-- Core helper (not callable by users)
-- ---------------------------------------------------------------------
create or replace function public.edz_award(p_user uuid, p_amount numeric, p_reason text, p_ref text default '', p_period text default '')
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Old profile rows can point to accounts deleted from auth.users: skip them.
  if p_user is null or not exists (select 1 from auth.users au where au.id = p_user) then
    return false;
  end if;
  insert into public.edz_ledger (user_id, amount, reason, ref, period)
  values (p_user, p_amount, p_reason, coalesce(p_ref, ''), coalesce(p_period, ''))
  on conflict (user_id, reason, ref, period) do nothing;
  return found;
end;
$$;

create or replace function public.edz_len(j jsonb)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case when jsonb_typeof(j) = 'array' then jsonb_array_length(j) else 0 end
$$;

create or replace function public.edz_eval_project(p_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  p record;
begin
  select pr.user_id, pr.project_description, to_jsonb(pr.links) as links, to_jsonb(pr.wallets) as wallets
    into p
  from public.projects pr
  where pr.id::text = p_id;
  if not found then
    return;
  end if;

  if coalesce(btrim(p.project_description), '') <> ''
     and public.edz_len(p.links) > 0
     and public.edz_len(p.wallets) > 0
     and exists (select 1 from public.tasks t where t.project_id::text = p_id) then
    perform public.edz_award(p.user_id, 10, 'project_complete', p_id, '');
  end if;
end;
$$;

revoke execute on function public.edz_award(uuid, numeric, text, text, text) from public, anon, authenticated;
revoke execute on function public.edz_eval_project(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------

-- projects: completeness on insert/update, claw-back on delete
create or replace function public.edz_on_project()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.edz_ledger l
               where l.user_id = old.user_id and l.reason = 'project_complete' and l.ref = old.id::text) then
      perform public.edz_award(old.user_id, -10, 'project_removed', old.id::text, '');
    end if;
    return old;
  end if;
  perform public.edz_eval_project(new.id::text);
  return new;
end;
$$;

drop trigger if exists edz_project on public.projects;
create trigger edz_project
  after insert or update or delete on public.projects
  for each row execute function public.edz_on_project();

-- tasks: a new task can complete a project; ticking a task earns +1
create or replace function public.edz_on_task()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_period text;
  v_today numeric;
begin
  if tg_op = 'INSERT' then
    perform public.edz_eval_project(new.project_id::text);
    return new;
  end if;

  if new.last_done_at is not distinct from old.last_done_at then
    return new;
  end if;

  -- The period is based on the SERVER clock, never on the timestamp sent by
  -- the browser, so moving last_done_at around cannot mint extra points.
  v_period := case new.recurrence
    when 'daily' then to_char(now() at time zone 'utc', 'YYYY-MM-DD')
    when 'weekly' then to_char(now() at time zone 'utc', 'IYYY-"W"IW')
    else 'once'
  end;

  if new.last_done_at is not null
     and (old.last_done_at is null or new.last_done_at > old.last_done_at)
     and abs(extract(epoch from (new.last_done_at - now()))) < 86400 then
    select coalesce(sum(amount), 0) into v_today
    from public.edz_ledger
    where user_id = new.user_id and reason = 'task_done'
      and created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';
    if v_today < 30 then
      perform public.edz_award(new.user_id, 1, 'task_done', new.id::text, v_period);
    end if;
  elsif new.last_done_at is null or new.last_done_at < old.last_done_at then
    -- un-ticked: remove the point of the current period
    delete from public.edz_ledger
    where user_id = new.user_id and reason = 'task_done' and ref = new.id::text and period = v_period;
  end if;
  return new;
end;
$$;

drop trigger if exists edz_task on public.tasks;
create trigger edz_task
  after insert or update on public.tasks
  for each row execute function public.edz_on_task();

-- wallets: +3 per address, max 10 rewarded addresses
create or replace function public.edz_on_wallet()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.edz_ledger where user_id = new.user_id and reason = 'wallet_added') < 10 then
    perform public.edz_award(new.user_id, 3, 'wallet_added', new.chain || ':' || new.address, '');
  end if;
  return new;
end;
$$;

drop trigger if exists edz_wallet on public.user_wallets;
create trigger edz_wallet
  after insert on public.user_wallets
  for each row execute function public.edz_on_wallet();

-- welcome bonus on profile creation
create or replace function public.edz_on_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.edz_award(new.id, 25, 'welcome', '', '');
  return new;
end;
$$;

drop trigger if exists edz_user on public.users;
create trigger edz_user
  after insert on public.users
  for each row execute function public.edz_on_user();

-- ---------------------------------------------------------------------
-- Functions the app calls (RPC)
-- ---------------------------------------------------------------------

-- Summary for the dashboard counter.
create or replace function public.edz_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_balance numeric;
  v_today numeric;
  v_higher bigint;
  v_holders bigint;
  v_series jsonb;
  v_recent jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  select coalesce(sum(amount), 0) into v_balance from public.edz_ledger where user_id = v_uid;
  select coalesce(sum(amount), 0) into v_today from public.edz_ledger
  where user_id = v_uid and created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';

  with totals as (select user_id, sum(amount) as total from public.edz_ledger group by user_id)
  select count(*) filter (where total > v_balance), count(*) into v_higher, v_holders from totals;

  select coalesce(jsonb_agg(coalesce(s.total, 0) order by d.day), '[]'::jsonb) into v_series
  from generate_series((now() at time zone 'utc')::date - 13, (now() at time zone 'utc')::date, interval '1 day') as d(day)
  left join (
    select (created_at at time zone 'utc')::date as day, sum(amount) as total
    from public.edz_ledger where user_id = v_uid
    group by 1
  ) s on s.day = d.day::date;

  select coalesce(jsonb_agg(r), '[]'::jsonb) into v_recent from (
    select amount, reason, created_at from public.edz_ledger
    where user_id = v_uid order by created_at desc, id desc limit 12
  ) r;

  return jsonb_build_object(
    'balance', v_balance,
    'today', v_today,
    'rank', v_higher + 1,
    'holders', v_holders,
    'top_pct', case when v_holders > 0 then greatest(1, ceil(100.0 * (v_higher + 1) / v_holders)) else 100 end,
    'series', v_series,
    'recent', v_recent
  );
end;
$$;

-- Daily check-in (+2, once per UTC day). Returns the summary.
create or replace function public.edz_checkin()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  perform public.edz_award(v_uid, 2, 'daily_checkin', '', to_char(now() at time zone 'utc', 'YYYY-MM-DD'));
  return public.edz_summary();
end;
$$;

revoke execute on function public.edz_summary() from public, anon;
revoke execute on function public.edz_checkin() from public, anon;
grant execute on function public.edz_summary() to authenticated;
grant execute on function public.edz_checkin() to authenticated;

-- ---------------------------------------------------------------------
-- Backfill: existing users, projects and wallets
-- ---------------------------------------------------------------------
do $$
declare
  w record;
begin
  perform public.edz_award(u.id, 25, 'welcome', '', '') from public.users u;
  perform public.edz_eval_project(p.id::text) from public.projects p;
  for w in select * from public.user_wallets order by created_at loop
    if (select count(*) from public.edz_ledger where user_id = w.user_id and reason = 'wallet_added') < 10 then
      perform public.edz_award(w.user_id, 3, 'wallet_added', w.chain || ':' || w.address, '');
    end if;
  end loop;
end $$;

-- =====================================================================
-- FILE: 20261130d_edz_project_created.sql
-- =====================================================================
-- =====================================================================
-- EasyDropZone — $EDZ: points also for CREATING a project
-- Safe to run more than once. Run AFTER 20261130c_edz_points.sql.
--
--   project_created   +2   every new project (max 10 rewarded per UTC day)
--   project_complete  +10  unchanged: description, link, wallet and a task
--   deleting a project gives back what it earned (-2 and, if complete, -10)
-- =====================================================================

create or replace function public.edz_on_project()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today integer;
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.edz_ledger l
               where l.user_id = old.user_id and l.reason = 'project_complete' and l.ref = old.id::text) then
      perform public.edz_award(old.user_id, -10, 'project_removed', old.id::text, '');
    end if;
    if exists (select 1 from public.edz_ledger l
               where l.user_id = old.user_id and l.reason = 'project_created' and l.ref = old.id::text) then
      perform public.edz_award(old.user_id, -2, 'project_created_removed', old.id::text, '');
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    select count(*) into v_today from public.edz_ledger
    where user_id = new.user_id and reason = 'project_created'
      and created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';
    if v_today < 10 then
      perform public.edz_award(new.user_id, 2, 'project_created', new.id::text, '');
    end if;
  end if;

  perform public.edz_eval_project(new.id::text);
  return new;
end;
$$;

-- the trigger already exists (20261130c); recreate it in case that file was not run completely
drop trigger if exists edz_project on public.projects;
create trigger edz_project
  after insert or update or delete on public.projects
  for each row execute function public.edz_on_project();

-- Backfill: +2 for projects that already exist, and re-check completeness
do $$
begin
  perform public.edz_award(p.user_id, 2, 'project_created', p.id::text, '') from public.projects p;
  perform public.edz_eval_project(p.id::text) from public.projects p;
end $$;

-- =====================================================================
-- FILE: 20261130e_donations_streak.sql
-- =====================================================================
-- =====================================================================
-- EasyDropZone — donations (+100 $EDZ once per account) and check-in streak
-- Safe to run more than once. Run AFTER 20261130d_edz_project_created.sql.
--
--   donation   +100  once per account, for a donation VERIFIED on-chain by the
--                    Edge Function supabase/functions/verify-donation
--                    (each transaction can be used only once)
--   streak_7   +5    every 7 consecutive days of daily check-in
-- =====================================================================

create table if not exists public.donations (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  chain text not null,
  tx_hash text not null unique,
  amount text not null,
  created_at timestamptz not null default now()
);
create index if not exists donations_user_idx on public.donations (user_id);

alter table public.donations enable row level security;
drop policy if exists "donations_select_own" on public.donations;
create policy "donations_select_own" on public.donations
  for select to authenticated using (user_id = (select auth.uid()));
revoke insert, update, delete on public.donations from anon, authenticated;
grant select on public.donations to authenticated;

-- Called ONLY by the Edge Function (service role) after verifying the transaction.
create or replace function public.edz_record_donation(p_user uuid, p_chain text, p_tx text, p_amount text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tx text := lower(btrim(p_tx));
  v_owner uuid;
  v_awarded boolean;
begin
  select user_id into v_owner from public.donations where tx_hash = v_tx;
  if found then
    if v_owner = p_user then
      return jsonb_build_object('ok', true, 'awarded', false, 'reason', 'already_recorded');
    end if;
    return jsonb_build_object('ok', false, 'reason', 'tx_already_used');
  end if;

  insert into public.donations (user_id, chain, tx_hash, amount) values (p_user, p_chain, v_tx, p_amount);
  v_awarded := public.edz_award(p_user, 100, 'donation', '', '');
  return jsonb_build_object('ok', true, 'awarded', v_awarded);
end;
$$;

revoke execute on function public.edz_record_donation(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.edz_record_donation(uuid, text, text, text) to service_role;

-- ---------------------------------------------------------------------
-- Check-in streak
-- ---------------------------------------------------------------------
create or replace function public.edz_streak(p_user uuid)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  d date := (now() at time zone 'utc')::date;
  n integer := 0;
begin
  -- today may not be checked in yet: start from yesterday in that case
  if not exists (select 1 from public.edz_ledger where user_id = p_user and reason = 'daily_checkin' and period = to_char(d, 'YYYY-MM-DD')) then
    d := d - 1;
  end if;
  while exists (select 1 from public.edz_ledger where user_id = p_user and reason = 'daily_checkin' and period = to_char(d, 'YYYY-MM-DD')) loop
    n := n + 1;
    d := d - 1;
  end loop;
  return n;
end;
$$;
revoke execute on function public.edz_streak(uuid) from public, anon, authenticated;

-- Summary: same as before + streak and donated flag
create or replace function public.edz_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_balance numeric;
  v_today numeric;
  v_higher bigint;
  v_holders bigint;
  v_series jsonb;
  v_recent jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  select coalesce(sum(amount), 0) into v_balance from public.edz_ledger where user_id = v_uid;
  select coalesce(sum(amount), 0) into v_today from public.edz_ledger
  where user_id = v_uid and created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';

  with totals as (select user_id, sum(amount) as total from public.edz_ledger group by user_id)
  select count(*) filter (where total > v_balance), count(*) into v_higher, v_holders from totals;

  select coalesce(jsonb_agg(coalesce(s.total, 0) order by d.day), '[]'::jsonb) into v_series
  from generate_series((now() at time zone 'utc')::date - 13, (now() at time zone 'utc')::date, interval '1 day') as d(day)
  left join (
    select (created_at at time zone 'utc')::date as day, sum(amount) as total
    from public.edz_ledger where user_id = v_uid
    group by 1
  ) s on s.day = d.day::date;

  select coalesce(jsonb_agg(r), '[]'::jsonb) into v_recent from (
    select amount, reason, created_at from public.edz_ledger
    where user_id = v_uid order by created_at desc, id desc limit 12
  ) r;

  return jsonb_build_object(
    'balance', v_balance,
    'today', v_today,
    'rank', v_higher + 1,
    'holders', v_holders,
    'top_pct', case when v_holders > 0 then greatest(1, ceil(100.0 * (v_higher + 1) / v_holders)) else 100 end,
    'series', v_series,
    'recent', v_recent,
    'streak', public.edz_streak(v_uid),
    'donated', exists (select 1 from public.edz_ledger where user_id = v_uid and reason = 'donation')
  );
end;
$$;

-- Check-in: +2 a day, +5 every 7 consecutive days
create or replace function public.edz_checkin()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_streak integer;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  if public.edz_award(v_uid, 2, 'daily_checkin', '', to_char(now() at time zone 'utc', 'YYYY-MM-DD')) then
    v_streak := public.edz_streak(v_uid);
    if v_streak > 0 and v_streak % 7 = 0 then
      perform public.edz_award(v_uid, 5, 'streak_7', '', to_char(now() at time zone 'utc', 'YYYY-MM-DD'));
    end if;
  end if;
  return public.edz_summary();
end;
$$;

revoke execute on function public.edz_summary() from public, anon;
revoke execute on function public.edz_checkin() from public, anon;
grant execute on function public.edz_summary() to authenticated;
grant execute on function public.edz_checkin() to authenticated;

-- =====================================================================
-- FILE: 20261130f_anti_abuse.sql
-- =====================================================================
-- =====================================================================
-- EasyDropZone — anti-abuse limits
-- Safe to run more than once. Run AFTER 20261130e_donations_streak.sql.
--
-- Hard limits (enforced by the database, also against scripts):
--   100 projects per user, 20 new projects per hour
--   50 tasks per project, 10 links and 10 wallets per project
--   description up to 1000 characters, notes up to 5000
--
-- $EDZ completion bonus (+10) now requires REAL content:
--   description of at least 10 characters, at least one http(s) link,
--   at least one valid EVM or Solana address, at least one task
-- and is limited to 5 per UTC day and to the first 50 projects of an account.
-- Projects completed after the daily cap get the bonus on a later day
-- (re-checked at the daily check-in).
-- =====================================================================

-- ---------------------------------------------------------------------
-- Limits on projects
-- ---------------------------------------------------------------------
create or replace function public.edz_limits_project()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- the creation time is decided by the server, never by the client
    new.created_at := now();
    if (select count(*) from public.projects where user_id = new.user_id) >= 100 then
      raise exception 'limit_projects: you can have at most 100 projects' using errcode = 'P0001';
    end if;
    if (select count(*) from public.projects where user_id = new.user_id and created_at > now() - interval '1 hour') >= 20 then
      raise exception 'limit_projects_hour: at most 20 new projects per hour' using errcode = 'P0001';
    end if;
  end if;
  if public.edz_len(to_jsonb(new.links)) > 10 then
    raise exception 'limit_links: at most 10 links per project' using errcode = 'P0001';
  end if;
  if public.edz_len(to_jsonb(new.wallets)) > 10 then
    raise exception 'limit_wallets: at most 10 wallets per project' using errcode = 'P0001';
  end if;
  if char_length(coalesce(new.project_description, '')) > 1000 then
    raise exception 'limit_text: description too long (max 1000 characters)' using errcode = 'P0001';
  end if;
  if char_length(coalesce(new.notes, '')) > 5000 then
    raise exception 'limit_text: notes too long (max 5000 characters)' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists edz_limits_project on public.projects;
create trigger edz_limits_project
  before insert or update on public.projects
  for each row execute function public.edz_limits_project();

-- ---------------------------------------------------------------------
-- Limits on tasks
-- ---------------------------------------------------------------------
create or replace function public.edz_limits_task()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.tasks where project_id = new.project_id) >= 50 then
    raise exception 'limit_tasks: at most 50 tasks per project' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists edz_limits_task on public.tasks;
create trigger edz_limits_task
  before insert on public.tasks
  for each row execute function public.edz_limits_task();

-- ---------------------------------------------------------------------
-- Completion bonus: real content + caps
-- ---------------------------------------------------------------------
create or replace function public.edz_eval_project(p_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  p record;
begin
  select pr.user_id, pr.project_description, to_jsonb(pr.links) as links, to_jsonb(pr.wallets) as wallets
    into p
  from public.projects pr
  where pr.id::text = p_id;
  if not found then
    return;
  end if;

  -- already paid for this project
  if exists (select 1 from public.edz_ledger where user_id = p.user_id and reason = 'project_complete' and ref = p_id) then
    return;
  end if;

  -- real content
  if char_length(btrim(coalesce(p.project_description, ''))) < 10 then return; end if;
  if jsonb_typeof(p.links) <> 'array' or not exists (
    select 1 from jsonb_array_elements_text(p.links) l(v) where l.v ~* '^https?://[^\s/]+\.[^\s/]+'
  ) then return; end if;
  if jsonb_typeof(p.wallets) <> 'array' or not exists (
    select 1 from jsonb_array_elements_text(p.wallets) w(v)
    where w.v ~ '^0x[0-9a-fA-F]{40}$' or w.v ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'
  ) then return; end if;
  if not exists (select 1 from public.tasks t where t.project_id::text = p_id) then return; end if;

  -- caps: 5 per UTC day, first 50 completed projects of the account
  if (select count(*) from public.edz_ledger
      where user_id = p.user_id and reason = 'project_complete'
        and created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc') >= 5 then
    return;
  end if;
  if (select count(*) from public.edz_ledger where user_id = p.user_id and reason = 'project_complete') >= 50 then
    return;
  end if;

  perform public.edz_award(p.user_id, 10, 'project_complete', p_id, '');
end;
$$;
revoke execute on function public.edz_eval_project(text) from public, anon, authenticated;

-- Daily check-in also pays completion bonuses held back by the daily cap.
create or replace function public.edz_checkin()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_streak integer;
  pr record;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  if public.edz_award(v_uid, 2, 'daily_checkin', '', to_char(now() at time zone 'utc', 'YYYY-MM-DD')) then
    v_streak := public.edz_streak(v_uid);
    if v_streak > 0 and v_streak % 7 = 0 then
      perform public.edz_award(v_uid, 5, 'streak_7', '', to_char(now() at time zone 'utc', 'YYYY-MM-DD'));
    end if;
    for pr in
      select p.id::text as id from public.projects p
      where p.user_id = v_uid
        and not exists (select 1 from public.edz_ledger l where l.user_id = v_uid and l.reason = 'project_complete' and l.ref = p.id::text)
      order by p.created_at
      limit 20
    loop
      perform public.edz_eval_project(pr.id);
    end loop;
  end if;
  return public.edz_summary();
end;
$$;
revoke execute on function public.edz_checkin() from public, anon;
grant execute on function public.edz_checkin() to authenticated;

-- =====================================================================
-- FILE: 20261201g_manual_claims.sql
-- =====================================================================
-- EasyDropZone: manual claims for the welcome and support bonuses.
--
--   welcome  +25   claimable once per account (no longer automatic)
--   support  +100  claimable once per account after a donation verified on-chain
--
-- The user presses "Claim" in the dashboard, which calls public.edz_claim(kind).
-- Everything is checked server-side: the points can only be claimed once and
-- the support bonus only if public.donations holds a verified tx of that user.
-- Idempotent: safe to run more than once.

-- 1) No automatic welcome bonus on profile creation any more ----------------
create or replace function public.edz_on_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  return new;  -- welcome bonus is now claimed manually (public.edz_claim)
end;
$$;

-- 2) A verified donation is recorded; the +100 is claimed afterwards --------
create or replace function public.edz_record_donation(p_user uuid, p_chain text, p_tx text, p_amount text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tx text := lower(btrim(p_tx));
  v_owner uuid;
begin
  select user_id into v_owner from public.donations where tx_hash = v_tx;
  if found then
    if v_owner = p_user then
      return jsonb_build_object('ok', true, 'awarded', false, 'claimable', not exists (
        select 1 from public.edz_ledger where user_id = p_user and reason = 'donation'), 'reason', 'already_recorded');
    end if;
    return jsonb_build_object('ok', false, 'reason', 'tx_already_used');
  end if;

  insert into public.donations (user_id, chain, tx_hash, amount) values (p_user, p_chain, v_tx, p_amount);
  return jsonb_build_object('ok', true, 'awarded', false, 'claimable', not exists (
    select 1 from public.edz_ledger where user_id = p_user and reason = 'donation'));
end;
$$;

revoke execute on function public.edz_record_donation(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.edz_record_donation(uuid, text, text, text) to service_role;

-- 3) What the current user can claim -----------------------------------------
create or replace function public.edz_claimable(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(c order by c->>'kind' desc), '[]'::jsonb) from (
    select jsonb_build_object('kind', 'welcome', 'amount', 25) as c
    where exists (select 1 from public.users where id = p_user)
      and not exists (select 1 from public.edz_ledger where user_id = p_user and reason = 'welcome')
    union all
    select jsonb_build_object('kind', 'support', 'amount', 100)
    where exists (select 1 from public.donations where user_id = p_user)
      and not exists (select 1 from public.edz_ledger where user_id = p_user and reason = 'donation')
  ) x;
$$;

revoke execute on function public.edz_claimable(uuid) from public, anon, authenticated;

-- 4) Claim ------------------------------------------------------------------
create or replace function public.edz_claim(p_kind text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ok boolean := false;
  v_amount int := 0;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  -- serialise concurrent claims of the same user
  perform pg_advisory_xact_lock(hashtext('edz_claim:' || v_uid::text));

  if p_kind = 'welcome' then
    if not exists (select 1 from public.users where id = v_uid) then
      raise exception 'claim_not_available: no profile yet';
    end if;
    v_amount := 25;
    v_ok := public.edz_award(v_uid, v_amount, 'welcome', '', '');
  elsif p_kind = 'support' then
    if not exists (select 1 from public.donations where user_id = v_uid) then
      raise exception 'claim_not_available: no verified donation';
    end if;
    v_amount := 100;
    v_ok := public.edz_award(v_uid, v_amount, 'donation', '', '');
  else
    raise exception 'claim_not_available: unknown bonus';
  end if;

  return jsonb_build_object('ok', true, 'claimed', v_ok, 'amount', case when v_ok then v_amount else 0 end,
                            'summary', public.edz_summary());
end;
$$;

revoke execute on function public.edz_claim(text) from public, anon;
grant execute on function public.edz_claim(text) to authenticated;

-- 5) Summary now lists the claimable bonuses ---------------------------------
create or replace function public.edz_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_balance numeric;
  v_today numeric;
  v_higher bigint;
  v_holders bigint;
  v_series jsonb;
  v_recent jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  select coalesce(sum(amount), 0) into v_balance from public.edz_ledger where user_id = v_uid;
  select coalesce(sum(amount), 0) into v_today from public.edz_ledger
  where user_id = v_uid and created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';

  with totals as (select user_id, sum(amount) as total from public.edz_ledger group by user_id)
  select count(*) filter (where total > v_balance), count(*) into v_higher, v_holders from totals;

  select coalesce(jsonb_agg(coalesce(s.total, 0) order by d.day), '[]'::jsonb) into v_series
  from generate_series((now() at time zone 'utc')::date - 13, (now() at time zone 'utc')::date, interval '1 day') as d(day)
  left join (
    select (created_at at time zone 'utc')::date as day, sum(amount) as total
    from public.edz_ledger where user_id = v_uid
    group by 1
  ) s on s.day = d.day::date;

  select coalesce(jsonb_agg(r), '[]'::jsonb) into v_recent from (
    select amount, reason, created_at from public.edz_ledger
    where user_id = v_uid order by created_at desc, id desc limit 12
  ) r;

  return jsonb_build_object(
    'balance', v_balance,
    'today', v_today,
    'rank', v_higher + 1,
    'holders', v_holders,
    'top_pct', case when v_holders > 0 then greatest(1, ceil(100.0 * (v_higher + 1) / v_holders)) else 100 end,
    'series', v_series,
    'recent', v_recent,
    'streak', public.edz_streak(v_uid),
    'donated', exists (select 1 from public.donations where user_id = v_uid),
    'support_claimed', exists (select 1 from public.edz_ledger where user_id = v_uid and reason = 'donation'),
    'claimable', public.edz_claimable(v_uid)
  );
end;
$$;

revoke execute on function public.edz_summary() from public, anon;
grant execute on function public.edz_summary() to authenticated;

-- =====================================================================
-- FILE: 20261201h_donation_1000.sql
-- =====================================================================
-- EasyDropZone: support bonus raised from +100 to +1000 $EDZ (once per account).
-- Accounts that already claimed the old +100 can claim the remaining +900
-- (ledger reason 'donation_topup'). Idempotent: safe to run more than once.
-- Run AFTER 20261201g_manual_claims.sql.

create or replace function public.edz_support_due(p_user uuid)
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when not exists (select 1 from public.donations where user_id = p_user) then 0
    else greatest(0, 1000 - coalesce((
      select sum(amount) from public.edz_ledger
      where user_id = p_user and reason in ('donation', 'donation_topup')), 0))::int
  end;
$$;

revoke execute on function public.edz_support_due(uuid) from public, anon, authenticated;

create or replace function public.edz_claimable(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(c order by c->>'kind' desc), '[]'::jsonb) from (
    select jsonb_build_object('kind', 'welcome', 'amount', 25) as c
    where exists (select 1 from public.users where id = p_user)
      and not exists (select 1 from public.edz_ledger where user_id = p_user and reason = 'welcome')
    union all
    select jsonb_build_object('kind', 'support', 'amount', public.edz_support_due(p_user))
    where public.edz_support_due(p_user) > 0
  ) x;
$$;

revoke execute on function public.edz_claimable(uuid) from public, anon, authenticated;

create or replace function public.edz_claim(p_kind text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ok boolean := false;
  v_amount int := 0;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  -- serialise concurrent claims of the same user
  perform pg_advisory_xact_lock(hashtext('edz_claim:' || v_uid::text));

  if p_kind = 'welcome' then
    if not exists (select 1 from public.users where id = v_uid) then
      raise exception 'claim_not_available: no profile yet';
    end if;
    v_amount := 25;
    v_ok := public.edz_award(v_uid, v_amount, 'welcome', '', '');
  elsif p_kind = 'support' then
    if not exists (select 1 from public.donations where user_id = v_uid) then
      raise exception 'claim_not_available: no verified donation';
    end if;
    v_amount := public.edz_support_due(v_uid);
    if v_amount > 0 then
      if exists (select 1 from public.edz_ledger where user_id = v_uid and reason = 'donation') then
        v_ok := public.edz_award(v_uid, v_amount, 'donation_topup', '', '');  -- old +100 -> +900 more
      else
        v_ok := public.edz_award(v_uid, v_amount, 'donation', '', '');
      end if;
    end if;
  else
    raise exception 'claim_not_available: unknown bonus';
  end if;

  return jsonb_build_object('ok', true, 'claimed', v_ok, 'amount', case when v_ok then v_amount else 0 end,
                            'summary', public.edz_summary());
end;
$$;

revoke execute on function public.edz_claim(text) from public, anon;
grant execute on function public.edz_claim(text) to authenticated;

-- =====================================================================
-- FILE: 20261201i_referrals_shares.sql
-- =====================================================================
-- EasyDropZone: invite links (referrals) and posts on X.
--
--   x_share    +10  per post on X with the user's invite link, verified (max 2 per account)
--   referral   +50  to the inviter, when the invited friend completes a project card
--   referred   +50  to the invited friend, at the same moment
--
-- Anti-abuse:
--   * a referral only counts for NEW accounts (created less than 3 days before
--     the code is applied), never for yourself, once per account;
--   * it is "verified" only when the friend earns the complete-card bonus
--     (description, link, valid wallet, task), not just by connecting a wallet;
--   * the inviter earns at most 10 referral bonuses per UTC day and 100 in total;
--   * posts on X are checked by the Edge Function verify-share (the post must
--     contain the user's invite code); each post counts once, max 2 per account.
-- Idempotent: safe to run more than once. Run AFTER 20261201h_donation_1000.sql.

-- 1) Invite codes ------------------------------------------------------------
create table if not exists public.referral_codes (
  user_id uuid primary key references auth.users (id) on delete cascade,
  code text not null unique check (code ~ '^[A-Z2-9]{6,12}$'),
  created_at timestamptz not null default now()
);
alter table public.referral_codes enable row level security;
drop policy if exists "ref_codes_select_own" on public.referral_codes;
create policy "ref_codes_select_own" on public.referral_codes for select to authenticated using (user_id = auth.uid());
revoke insert, update, delete on public.referral_codes from anon, authenticated;

-- 2) Referrals ---------------------------------------------------------------
create table if not exists public.referrals (
  referred_id uuid primary key references auth.users (id) on delete cascade,
  referrer_id uuid not null references auth.users (id) on delete cascade,
  code text not null,
  created_at timestamptz not null default now(),
  verified_at timestamptz,
  check (referred_id <> referrer_id)
);
create index if not exists referrals_referrer_idx on public.referrals (referrer_id, verified_at);
alter table public.referrals enable row level security;
drop policy if exists "referrals_select_own" on public.referrals;
create policy "referrals_select_own" on public.referrals for select to authenticated
  using (referrer_id = auth.uid() or referred_id = auth.uid());
revoke insert, update, delete on public.referrals from anon, authenticated;

-- 3) Posts on X ---------------------------------------------------------------
create table if not exists public.x_shares (
  tweet_id text primary key check (tweet_id ~ '^[0-9]{5,25}$'),
  user_id uuid not null references auth.users (id) on delete cascade,
  url text not null,
  author text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists x_shares_user_idx on public.x_shares (user_id);
alter table public.x_shares enable row level security;
drop policy if exists "x_shares_select_own" on public.x_shares;
create policy "x_shares_select_own" on public.x_shares for select to authenticated using (user_id = auth.uid());
revoke insert, update, delete on public.x_shares from anon, authenticated;

-- 4) Invite code of a user (created on first use) ----------------------------
create or replace function public.edz_ref_code(p_user uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text;
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';  -- no 0/O, 1/I
begin
  select code into v_code from public.referral_codes where user_id = p_user;
  if v_code is not null then return v_code; end if;
  loop
    select string_agg(substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::int, 1), '')
      into v_code from generate_series(1, 7);
    begin
      insert into public.referral_codes (user_id, code) values (p_user, v_code);
      return v_code;
    exception when unique_violation then
      -- same user inserted concurrently, or the random code is taken: retry / reuse
      select code into v_code from public.referral_codes where user_id = p_user;
      if v_code is not null then return v_code; end if;
    end;
  end loop;
end;
$$;
revoke execute on function public.edz_ref_code(uuid) from public, anon, authenticated;

-- 5) Verify a referral when the friend completes a project card --------------
create or replace function public.edz_verify_referral(p_user uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.referrals;
  v_today int;
  v_total int;
begin
  select * into r from public.referrals where referred_id = p_user and verified_at is null for update;
  if not found then return false; end if;
  if not exists (select 1 from public.edz_ledger where user_id = p_user and reason = 'project_complete') then
    return false;
  end if;

  update public.referrals set verified_at = now() where referred_id = p_user;
  perform public.edz_award(p_user, 50, 'referred', r.referrer_id::text, '');

  select count(*) filter (where created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'), count(*)
    into v_today, v_total
  from public.edz_ledger where user_id = r.referrer_id and reason = 'referral';
  if v_today < 10 and v_total < 100 then
    perform public.edz_award(r.referrer_id, 50, 'referral', p_user::text, '');
  end if;
  return true;
end;
$$;
revoke execute on function public.edz_verify_referral(uuid) from public, anon, authenticated;

create or replace function public.edz_on_ledger_referral()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.reason = 'project_complete' then
    perform public.edz_verify_referral(new.user_id);
  end if;
  return null;
end;
$$;

drop trigger if exists edz_ledger_referral on public.edz_ledger;
create trigger edz_ledger_referral after insert on public.edz_ledger
  for each row when (new.reason = 'project_complete') execute function public.edz_on_ledger_referral();

-- 6) The invited user applies the code (from the invite link) -----------------
create or replace function public.edz_apply_referral(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_referrer uuid;
  v_created timestamptz;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;

  if exists (select 1 from public.referrals where referred_id = v_uid) then
    return jsonb_build_object('ok', false, 'reason', 'already_referred');
  end if;
  select user_id into v_referrer from public.referral_codes where code = v_code;
  if v_referrer is null then return jsonb_build_object('ok', false, 'reason', 'unknown_code'); end if;
  if v_referrer = v_uid then return jsonb_build_object('ok', false, 'reason', 'own_code'); end if;
  select created_at into v_created from auth.users where id = v_uid;
  if v_created is null or v_created < now() - interval '3 days' then
    return jsonb_build_object('ok', false, 'reason', 'not_new');
  end if;

  insert into public.referrals (referred_id, referrer_id, code) values (v_uid, v_referrer, v_code)
  on conflict (referred_id) do nothing;
  if not found then return jsonb_build_object('ok', false, 'reason', 'already_referred'); end if;

  -- the friend may already have a complete card
  return jsonb_build_object('ok', true, 'verified', public.edz_verify_referral(v_uid));
end;
$$;
revoke execute on function public.edz_apply_referral(text) from public, anon;
grant execute on function public.edz_apply_referral(text) to authenticated;

-- 7) Record a post on X (called by the Edge Function verify-share) -----------
create or replace function public.edz_record_share(p_user uuid, p_tweet_id text, p_url text, p_author text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_count int;
begin
  perform pg_advisory_xact_lock(hashtext('edz_share:' || p_user::text));
  select user_id into v_owner from public.x_shares where tweet_id = p_tweet_id;
  if found then
    return jsonb_build_object('ok', v_owner = p_user, 'awarded', false,
      'reason', case when v_owner = p_user then 'already_recorded' else 'post_already_used' end);
  end if;
  select count(*) into v_count from public.x_shares where user_id = p_user;
  if v_count >= 2 then
    return jsonb_build_object('ok', false, 'reason', 'max_shares');
  end if;
  insert into public.x_shares (tweet_id, user_id, url, author) values (p_tweet_id, p_user, left(p_url, 300), left(coalesce(p_author, ''), 100));
  return jsonb_build_object('ok', true, 'awarded', public.edz_award(p_user, 10, 'x_share', p_tweet_id, ''), 'count', v_count + 1);
end;
$$;
revoke execute on function public.edz_record_share(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.edz_record_share(uuid, text, text, text) to service_role;

-- 8) What the dashboard shows ---------------------------------------------------
create or replace function public.edz_referral_info()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  r public.referrals;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;
  select * into r from public.referrals where referred_id = v_uid;
  return jsonb_build_object(
    'code', public.edz_ref_code(v_uid),
    'invited', (select count(*) from public.referrals where referrer_id = v_uid),
    'verified', (select count(*) from public.referrals where referrer_id = v_uid and verified_at is not null),
    'earned', (select coalesce(sum(amount), 0) from public.edz_ledger where user_id = v_uid and reason in ('referral', 'x_share')),
    'shares', (select count(*) from public.x_shares where user_id = v_uid),
    'shares_max', 2,
    'referred', r.referred_id is not null,
    'referred_verified', r.verified_at is not null,
    'can_apply', r.referred_id is null
      and coalesce((select created_at from auth.users where id = v_uid) >= now() - interval '3 days', false)
  );
end;
$$;
revoke execute on function public.edz_referral_info() from public, anon;
grant execute on function public.edz_referral_info() to authenticated;

-- =====================================================================
-- FILE: 20261201j_x_account.sql
-- =====================================================================
-- EasyDropZone: connect an X account to the dashboard.
--
--   x_linked  +10  for connecting an X account (once per dashboard and once per X account, ever)
--
-- One X account per dashboard: Supabase Auth already refuses to link an X
-- identity that belongs to another user; public.x_accounts keeps the X id
-- unique as well, and a dashboard keeps its first X account.
-- Posts on X (verify-share) must then be written by the connected account.
-- Uses the Supabase "X / Twitter (OAuth 2.0)" provider ('x'); the legacy
-- 'twitter' provider is accepted too.
-- Idempotent: safe to run more than once. Run AFTER 20261201i_referrals_shares.sql.

create table if not exists public.x_accounts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  x_id text not null unique,
  username text not null default '',
  linked_at timestamptz not null default now()
);
alter table public.x_accounts enable row level security;
drop policy if exists "x_accounts_select_own" on public.x_accounts;
create policy "x_accounts_select_own" on public.x_accounts for select to authenticated using (user_id = auth.uid());
revoke insert, update, delete on public.x_accounts from anon, authenticated;

create or replace function public.x_username_of(p_data jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select lower(ltrim(coalesce(
    nullif(p_data->>'user_name', ''),
    nullif(p_data->>'preferred_username', ''),
    nullif(p_data->>'username', ''),
    nullif(p_data->'custom_claims'->>'username', ''),
    ''), '@'));
$$;

-- X identity linked (or its data refreshed at the next login) ------------------
create or replace function public.handle_x_identity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := public.x_username_of(new.identity_data);
begin
  if new.provider not in ('x', 'twitter') then
    return new;
  end if;

  if exists (select 1 from public.x_accounts where user_id = new.user_id and x_id <> new.provider_id) then
    return new;  -- this dashboard keeps its first X account
  end if;

  insert into public.x_accounts (user_id, x_id, username) values (new.user_id, new.provider_id, v_name)
  on conflict (user_id) do update set username = excluded.username
  where public.x_accounts.x_id = excluded.x_id;

  -- +10 once per dashboard, and never twice for the same X account
  if not exists (select 1 from public.edz_ledger where reason = 'x_linked' and (user_id = new.user_id or ref = new.provider_id)) then
    perform public.edz_award(new.user_id, 10, 'x_linked', new.provider_id, '');
  end if;
  return new;
exception when unique_violation then
  return new;  -- X id already used by another dashboard: never block the sign-in
end;
$$;

drop trigger if exists on_x_identity on auth.identities;
create trigger on_x_identity after insert or update of identity_data on auth.identities
  for each row execute function public.handle_x_identity();

create or replace function public.handle_x_identity_removed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.provider in ('x', 'twitter') then
    delete from public.x_accounts where user_id = old.user_id and x_id = old.provider_id;
  end if;
  return old;
end;
$$;

drop trigger if exists on_x_identity_removed on auth.identities;
create trigger on_x_identity_removed after delete on auth.identities
  for each row execute function public.handle_x_identity_removed();

-- backfill: X identities linked before this migration
insert into public.x_accounts (user_id, x_id, username)
select distinct on (i.user_id) i.user_id, i.provider_id, public.x_username_of(i.identity_data)
from auth.identities i
where i.provider in ('x', 'twitter')
order by i.user_id, i.provider_id
on conflict do nothing;

-- Posts on X now need a connected X account ------------------------------------
create or replace function public.edz_record_share(p_user uuid, p_tweet_id text, p_url text, p_author text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_count int;
begin
  perform pg_advisory_xact_lock(hashtext('edz_share:' || p_user::text));
  if not exists (select 1 from public.x_accounts where user_id = p_user) then
    return jsonb_build_object('ok', false, 'reason', 'x_not_linked');
  end if;
  select user_id into v_owner from public.x_shares where tweet_id = p_tweet_id;
  if found then
    return jsonb_build_object('ok', v_owner = p_user, 'awarded', false,
      'reason', case when v_owner = p_user then 'already_recorded' else 'post_already_used' end);
  end if;
  select count(*) into v_count from public.x_shares where user_id = p_user;
  if v_count >= 2 then
    return jsonb_build_object('ok', false, 'reason', 'max_shares');
  end if;
  insert into public.x_shares (tweet_id, user_id, url, author) values (p_tweet_id, p_user, left(p_url, 300), left(coalesce(p_author, ''), 100));
  return jsonb_build_object('ok', true, 'awarded', public.edz_award(p_user, 10, 'x_share', p_tweet_id, ''), 'count', v_count + 1);
end;
$$;
revoke execute on function public.edz_record_share(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.edz_record_share(uuid, text, text, text) to service_role;

-- Dashboard info, now with the X account -------------------------------------------
create or replace function public.edz_referral_info()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  r public.referrals;
  x public.x_accounts;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;
  select * into r from public.referrals where referred_id = v_uid;
  select * into x from public.x_accounts where user_id = v_uid;
  return jsonb_build_object(
    'code', public.edz_ref_code(v_uid),
    'invited', (select count(*) from public.referrals where referrer_id = v_uid),
    'verified', (select count(*) from public.referrals where referrer_id = v_uid and verified_at is not null),
    'earned', (select coalesce(sum(amount), 0) from public.edz_ledger where user_id = v_uid and reason in ('referral', 'x_share', 'x_linked')),
    'shares', (select count(*) from public.x_shares where user_id = v_uid),
    'shares_max', 2,
    'referred', r.referred_id is not null,
    'referred_verified', r.verified_at is not null,
    'can_apply', r.referred_id is null
      and coalesce((select created_at from auth.users where id = v_uid) >= now() - interval '3 days', false),
    'x_linked', x.user_id is not null,
    'x_username', x.username,
    'x_bonus', exists (select 1 from public.edz_ledger where user_id = v_uid and reason = 'x_linked')
  );
end;
$$;
revoke execute on function public.edz_referral_info() from public, anon;
grant execute on function public.edz_referral_info() to authenticated;

-- =====================================================================
-- FILE: 20261201k_x_optional.sql
-- =====================================================================
-- EasyDropZone: connecting an X account becomes OPTIONAL.
-- Posts on X are verified through the invite code in the post (Edge Function
-- verify-share); if the user did connect an X account, the post must also be
-- written by that account. Without an X Developer app everything still works.
-- Self-contained: works whether or not 20261201j_x_account.sql was run.
-- Idempotent: safe to run more than once. Run AFTER 20261201i_referrals_shares.sql.

create table if not exists public.x_accounts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  x_id text not null unique,
  username text not null default '',
  linked_at timestamptz not null default now()
);
alter table public.x_accounts enable row level security;
drop policy if exists "x_accounts_select_own" on public.x_accounts;
create policy "x_accounts_select_own" on public.x_accounts for select to authenticated using (user_id = auth.uid());
revoke insert, update, delete on public.x_accounts from anon, authenticated;

create or replace function public.edz_record_share(p_user uuid, p_tweet_id text, p_url text, p_author text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_count int;
begin
  perform pg_advisory_xact_lock(hashtext('edz_share:' || p_user::text));
  select user_id into v_owner from public.x_shares where tweet_id = p_tweet_id;
  if found then
    return jsonb_build_object('ok', v_owner = p_user, 'awarded', false,
      'reason', case when v_owner = p_user then 'already_recorded' else 'post_already_used' end);
  end if;
  select count(*) into v_count from public.x_shares where user_id = p_user;
  if v_count >= 2 then
    return jsonb_build_object('ok', false, 'reason', 'max_shares');
  end if;
  insert into public.x_shares (tweet_id, user_id, url, author) values (p_tweet_id, p_user, left(p_url, 300), left(coalesce(p_author, ''), 100));
  return jsonb_build_object('ok', true, 'awarded', public.edz_award(p_user, 10, 'x_share', p_tweet_id, ''), 'count', v_count + 1);
end;
$$;
revoke execute on function public.edz_record_share(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.edz_record_share(uuid, text, text, text) to service_role;

create or replace function public.edz_referral_info()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  r public.referrals;
  x public.x_accounts;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;
  select * into r from public.referrals where referred_id = v_uid;
  select * into x from public.x_accounts where user_id = v_uid;
  return jsonb_build_object(
    'code', public.edz_ref_code(v_uid),
    'invited', (select count(*) from public.referrals where referrer_id = v_uid),
    'verified', (select count(*) from public.referrals where referrer_id = v_uid and verified_at is not null),
    'earned', (select coalesce(sum(amount), 0) from public.edz_ledger where user_id = v_uid and reason in ('referral', 'x_share', 'x_linked')),
    'shares', (select count(*) from public.x_shares where user_id = v_uid),
    'shares_max', 2,
    'referred', r.referred_id is not null,
    'referred_verified', r.verified_at is not null,
    'can_apply', r.referred_id is null
      and coalesce((select created_at from auth.users where id = v_uid) >= now() - interval '3 days', false),
    'x_linked', x.user_id is not null,
    'x_username', x.username,
    'x_bonus', exists (select 1 from public.edz_ledger where user_id = v_uid and reason = 'x_linked')
  );
end;
$$;
revoke execute on function public.edz_referral_info() from public, anon;
grant execute on function public.edz_referral_info() to authenticated;

-- =====================================================================
-- FILE: 20261201l_referral_on_create.sql
-- =====================================================================
-- EasyDropZone: the referral bonus (+50 friend, +50 inviter) is credited as soon
-- as the invited friend CREATES their first project card, complete or not.
-- Same limits as before: new accounts only (< 3 days), once per account, never
-- your own code, inviter max 10 a day and 100 in total.
-- Idempotent: safe to run more than once. Run AFTER 20261201i_referrals_shares.sql.

create or replace function public.edz_verify_referral(p_user uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.referrals;
  v_today int;
  v_total int;
begin
  select * into r from public.referrals where referred_id = p_user and verified_at is null for update;
  if not found then return false; end if;
  -- the friend has created at least one project card
  if not exists (select 1 from public.projects where user_id = p_user)
     and not exists (select 1 from public.edz_ledger where user_id = p_user and reason in ('project_created', 'project_complete')) then
    return false;
  end if;

  update public.referrals set verified_at = now() where referred_id = p_user;
  perform public.edz_award(p_user, 50, 'referred', r.referrer_id::text, '');

  select count(*) filter (where created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'), count(*)
    into v_today, v_total
  from public.edz_ledger where user_id = r.referrer_id and reason = 'referral';
  if v_today < 10 and v_total < 100 then
    perform public.edz_award(r.referrer_id, 50, 'referral', p_user::text, '');
  end if;
  return true;
end;
$$;
revoke execute on function public.edz_verify_referral(uuid) from public, anon, authenticated;

-- check on every new project card (also beyond the daily +2 limit)
create or replace function public.edz_on_project_referral()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.edz_verify_referral(new.user_id);
  return null;
end;
$$;

drop trigger if exists edz_projects_referral on public.projects;
create trigger edz_projects_referral after insert on public.projects
  for each row execute function public.edz_on_project_referral();

-- pending referrals of friends who already created a card: credit them now
do $$
declare v uuid;
begin
  for v in select referred_id from public.referrals where verified_at is null loop
    perform public.edz_verify_referral(v);
  end loop;
end $$;

-- =====================================================================
-- FILE: 20261202m_donation_intents.sql
-- =====================================================================
-- EasyDropZone: unique donation amounts (anti "copy someone else's tx hash").
--
-- Problem: a transaction hash is public. Without a proof, anyone could paste
-- the hash of somebody else's donation (BTC has no sender check, and an EVM
-- sender could be added as an unverified "watch" wallet) and take the bonus.
--
-- Fix: before sending, the dashboard asks for a donation intent. The server
-- returns the exact amount to send, with random final digits that identify
-- the user (valid 48 hours). A donation counts only if:
--   * it was sent from a VERIFIED wallet of the user (the login wallet), or
--   * its amount matches one of the user's open intents exactly AND it was
--     mined after the intent was created.
-- The check runs in the Edge Function verify-donation; this migration adds the
-- intents and records which intent a donation used.
-- Idempotent: safe to run more than once. Run AFTER 20261201h_donation_1000.sql.

create table if not exists public.donation_intents (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  chain text not null check (chain in ('evm', 'btc')),
  amount numeric(78, 0) not null check (amount > 0),   -- wei (evm) or sats (btc)
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '48 hours',
  used_tx text
);
create index if not exists donation_intents_user_idx on public.donation_intents (user_id, chain, created_at desc);
create index if not exists donation_intents_amount_idx on public.donation_intents (chain, amount);
alter table public.donation_intents enable row level security;
drop policy if exists "donation_intents_select_own" on public.donation_intents;
create policy "donation_intents_select_own" on public.donation_intents for select to authenticated using (user_id = auth.uid());
revoke insert, update, delete on public.donation_intents from anon, authenticated;
grant select on public.donation_intents to service_role;  -- read by the Edge Function verify-donation
grant select on public.donations to service_role;

alter table public.donations add column if not exists intent_id bigint;

-- Create an intent: the user's chosen amount + random identifying digits ---------
--   evm: rounded UP to 0.00001 ETH, then + tag * 1 gwei (tag 1..9999)
--        e.g. 0.002334 ETH -> 0.00234xxxx ETH (9 decimals, at most +0.00002 ETH)
--   btc: rounded UP to 1,000 sats, then + tag sats (tag 1..999)
--        e.g. 7,000 sats -> 7,xxx sats (at most +1,999 sats)
create or replace function public.edz_donation_intent(p_chain text, p_amount numeric)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_step numeric;
  v_unit numeric;
  v_tags int;
  v_base numeric;
  v_amount numeric;
  v_try int := 0;
  v_row public.donation_intents;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;
  if p_chain not in ('evm', 'btc') then raise exception 'intent_bad_chain'; end if;
  if p_amount is null or p_amount <= 0 or p_amount > 1e30 then raise exception 'intent_bad_amount'; end if;

  perform pg_advisory_xact_lock(hashtext('edz_intent:' || v_uid::text));
  if (select count(*) from public.donation_intents
      where user_id = v_uid and created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc') >= 10 then
    raise exception 'limit_intents: max 10 donation amounts per day';
  end if;

  if p_chain = 'evm' then
    v_step := 10000000000000; v_unit := 1000000000; v_tags := 9999;
  else
    v_step := 1000; v_unit := 1; v_tags := 999;
  end if;
  v_base := ceil(floor(p_amount) / v_step) * v_step;

  -- close the previous open intents of this user on this chain
  update public.donation_intents set expires_at = now()
  where user_id = v_uid and chain = p_chain and used_tx is null and expires_at > now();

  -- random tag, not used by any other open intent with the same amount
  perform pg_advisory_xact_lock(hashtext('edz_intent_amount:' || p_chain));
  loop
    v_try := v_try + 1;
    v_amount := v_base + (1 + floor(random() * v_tags)) * v_unit;
    exit when not exists (
      select 1 from public.donation_intents
      where chain = p_chain and amount = v_amount and used_tx is null and expires_at > now());
    if v_try > 50 then raise exception 'intent_busy: try again'; end if;
  end loop;

  insert into public.donation_intents (user_id, chain, amount) values (v_uid, p_chain, v_amount)
  returning * into v_row;
  return jsonb_build_object('id', v_row.id, 'chain', v_row.chain, 'amount', v_row.amount::text,
                            'created_at', v_row.created_at, 'expires_at', v_row.expires_at);
end;
$$;
revoke execute on function public.edz_donation_intent(text, numeric) from public, anon;
grant execute on function public.edz_donation_intent(text, numeric) to authenticated;

-- Record a verified donation (Edge Function only), marking the intent used -------
drop function if exists public.edz_record_donation(uuid, text, text, text);
create or replace function public.edz_record_donation(p_user uuid, p_chain text, p_tx text, p_amount text, p_intent bigint default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tx text := lower(btrim(p_tx));
  v_owner uuid;
begin
  select user_id into v_owner from public.donations where tx_hash = v_tx;
  if found then
    if v_owner = p_user then
      return jsonb_build_object('ok', true, 'awarded', false, 'claimable', not exists (
        select 1 from public.edz_ledger where user_id = p_user and reason = 'donation'), 'reason', 'already_recorded');
    end if;
    return jsonb_build_object('ok', false, 'reason', 'tx_already_used');
  end if;

  if p_intent is not null then
    update public.donation_intents set used_tx = v_tx
    where id = p_intent and user_id = p_user and used_tx is null;
    if not found then return jsonb_build_object('ok', false, 'reason', 'intent_used'); end if;
  end if;

  insert into public.donations (user_id, chain, tx_hash, amount, intent_id) values (p_user, p_chain, v_tx, p_amount, p_intent);
  return jsonb_build_object('ok', true, 'awarded', false, 'claimable', not exists (
    select 1 from public.edz_ledger where user_id = p_user and reason = 'donation'));
end;
$$;
revoke execute on function public.edz_record_donation(uuid, text, text, text, bigint) from public, anon, authenticated;
grant execute on function public.edz_record_donation(uuid, text, text, text, bigint) to service_role;

-- =====================================================================
-- FILE: 20261202n_delete_rules.sql
-- =====================================================================
-- Project cards: at most 300 per dashboard, and the 60-day delete rule.
-- Deleting a card within 60 days of its creation removes the points it earned
-- (-2 created, -10 completed). From day 61 on it can be deleted and the points are kept.
-- created_at is set by the server on insert and can no longer be changed on update.

create or replace function public.edz_limits_project()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- the creation time is decided by the server, never by the client
    new.created_at := now();
    if (select count(*) from public.projects where user_id = new.user_id) >= 300 then
      raise exception 'limit_projects: you can have at most 300 projects' using errcode = 'P0001';
    end if;
    if (select count(*) from public.projects where user_id = new.user_id and created_at > now() - interval '1 hour') >= 20 then
      raise exception 'limit_projects_hour: at most 20 new projects per hour' using errcode = 'P0001';
    end if;
  else
    -- the creation time can never be changed (it decides the 60-day rule)
    new.created_at := old.created_at;
  end if;
  if public.edz_len(to_jsonb(new.links)) > 10 then
    raise exception 'limit_links: at most 10 links per project' using errcode = 'P0001';
  end if;
  if public.edz_len(to_jsonb(new.wallets)) > 10 then
    raise exception 'limit_wallets: at most 10 wallets per project' using errcode = 'P0001';
  end if;
  if char_length(coalesce(new.project_description, '')) > 1000 then
    raise exception 'limit_text: description too long (max 1000 characters)' using errcode = 'P0001';
  end if;
  if char_length(coalesce(new.notes, '')) > 5000 then
    raise exception 'limit_text: notes too long (max 5000 characters)' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create or replace function public.edz_on_project()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today integer;
begin
  if tg_op = 'DELETE' then
    -- from day 61 on a card can be deleted and its points are kept
    if old.created_at <= now() - interval '60 days' then
      return old;
    end if;
    if exists (select 1 from public.edz_ledger l
               where l.user_id = old.user_id and l.reason = 'project_complete' and l.ref = old.id::text) then
      perform public.edz_award(old.user_id, -10, 'project_removed', old.id::text, '');
    end if;
    if exists (select 1 from public.edz_ledger l
               where l.user_id = old.user_id and l.reason = 'project_created' and l.ref = old.id::text) then
      perform public.edz_award(old.user_id, -2, 'project_created_removed', old.id::text, '');
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    select count(*) into v_today from public.edz_ledger
    where user_id = new.user_id and reason = 'project_created'
      and created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';
    if v_today < 10 then
      perform public.edz_award(new.user_id, 2, 'project_created', new.id::text, '');
    end if;
  end if;

  perform public.edz_eval_project(new.id::text);
  return new;
end;
$$;

-- =====================================================================
-- FILE: 20261203o_telegram.sql
-- =====================================================================
-- =====================================================================
-- Telegram notifications for the site owner.
--   * a message when a new user signs in for the first time with a wallet
--   * a message when a donation is verified, and when its +1000 $EDZ are claimed
--   * a summary every morning at 09:00 (Europe/Rome): users and project cards
--
-- Messages are sent by the database itself (pg_net, asynchronous: a slow or
-- failing Telegram never blocks a sign-in or a donation). The bot token and
-- the chat id live in private.telegram_settings, a schema that the API does
-- not expose. Nothing is sent until that row exists.
--
-- Setup (once, after running this file):
--   insert into private.telegram_settings (bot_token, chat_id)
--   values ('123456:ABC...', '123456789')
--   on conflict (id) do update set bot_token = excluded.bot_token, chat_id = excluded.chat_id;
--   select private.tg_send('✅ EasyDropZone bot connected');
--
-- Idempotent: safe to run more than once.
-- =====================================================================

do $$
begin
  create extension if not exists pg_net with schema extensions;
exception when others then
  raise notice 'pg_net not available here: %', sqlerrm;
end $$;

do $$
begin
  create extension if not exists pg_cron with schema pg_catalog;
exception when others then
  raise notice 'pg_cron not available here: %', sqlerrm;
end $$;

create schema if not exists private;
revoke all on schema private from public;
do $$
begin
  revoke all on schema private from anon, authenticated;
exception when undefined_object then null;
end $$;

create table if not exists private.telegram_settings (
  id boolean primary key default true check (id),   -- a single row
  bot_token text not null,
  chat_id text not null,
  enabled boolean not null default true,
  notify_new_users boolean not null default true,
  notify_donations boolean not null default true,
  daily_summary boolean not null default true,
  last_summary_on date
);
revoke all on private.telegram_settings from public;

-- HTML-safe text for Telegram's parse_mode=HTML
create or replace function private.tg_esc(t text)
returns text
language sql
immutable
set search_path = ''
as $$
  select replace(replace(replace(coalesce(t, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;');
$$;

create or replace function private.tg_short(addr text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when char_length(coalesce(addr, '')) > 14
    then left(addr, 6) || '…' || right(addr, 4) else coalesce(addr, '') end;
$$;

-- Queues one Telegram message. Never raises: a notification must not break
-- the action that triggered it.
create or replace function private.tg_send(p_text text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  s private.telegram_settings;
begin
  select * into s from private.telegram_settings where id;
  if not found or not s.enabled then
    return false;
  end if;
  perform net.http_post(
    url := 'https://api.telegram.org/bot' || s.bot_token || '/sendMessage',
    body := jsonb_build_object('chat_id', s.chat_id, 'text', p_text, 'parse_mode', 'HTML',
                               'disable_web_page_preview', true),
    headers := '{"Content-Type": "application/json"}'::jsonb
  );
  return true;
exception when others then
  raise warning 'telegram send failed: %', sqlerrm;
  return false;
end;
$$;
revoke execute on function private.tg_send(text) from public;

create or replace function private.tg_enabled(p_what text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select enabled and case p_what
      when 'users' then notify_new_users
      when 'donations' then notify_donations
      when 'summary' then daily_summary
      else false end
    from private.telegram_settings where id), false);
$$;

-- ---------------------------------------------------------------------
-- New user: the login wallet is added once, when the account is created
-- ---------------------------------------------------------------------
create or replace function private.tg_on_login_wallet()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total integer;
  v_today integer;
begin
  if new.kind <> 'login' or not private.tg_enabled('users') then
    return new;
  end if;
  begin
    select count(*) into v_total from public.users;
    select count(*) into v_today from public.users
    where created_at >= (date_trunc('day', now() at time zone 'Europe/Rome') at time zone 'Europe/Rome');
    perform private.tg_send(
      '🆕 <b>New user</b>' || chr(10)
      || case new.chain when 'evm' then 'EVM' else 'Solana' end || ' · <code>' || private.tg_esc(private.tg_short(new.address)) || '</code>' || chr(10)
      || 'Today: ' || v_today || ' · Total users: ' || v_total);
  exception when others then
    raise warning 'tg_on_login_wallet: %', sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists tg_new_user on public.user_wallets;
create trigger tg_new_user
  after insert on public.user_wallets
  for each row execute function private.tg_on_login_wallet();

-- ---------------------------------------------------------------------
-- Donation verified on-chain
-- ---------------------------------------------------------------------
create or replace function private.tg_on_donation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link text;
  v_wallet text;
begin
  if not private.tg_enabled('donations') then
    return new;
  end if;
  begin
    v_link := case lower(new.chain)
      when 'ethereum' then 'https://etherscan.io/tx/'
      when 'base' then 'https://basescan.org/tx/'
      when 'arbitrum' then 'https://arbiscan.io/tx/'
      when 'optimism' then 'https://optimistic.etherscan.io/tx/'
      when 'bitcoin' then 'https://mempool.space/tx/'
      else null end;
    select address into v_wallet from public.user_wallets
    where user_id = new.user_id and kind = 'login' order by created_at limit 1;
    perform private.tg_send(
      '💰 <b>Donation verified</b>' || chr(10)
      || private.tg_esc(new.amount) || ' on ' || private.tg_esc(initcap(new.chain)) || chr(10)
      || 'From account <code>' || private.tg_esc(private.tg_short(v_wallet)) || '</code>' || chr(10)
      || case when v_link is null then 'Tx: <code>' || private.tg_esc(new.tx_hash) || '</code>'
              else '<a href="' || v_link || private.tg_esc(new.tx_hash) || '">View transaction</a>' end);
  exception when others then
    raise warning 'tg_on_donation: %', sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists tg_donation on public.donations;
create trigger tg_donation
  after insert on public.donations
  for each row execute function private.tg_on_donation();

-- ---------------------------------------------------------------------
-- Support bonus claimed (+1000 $EDZ)
-- ---------------------------------------------------------------------
create or replace function private.tg_on_support_claim()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_wallet text;
begin
  if new.reason not in ('donation', 'donation_topup') or not private.tg_enabled('donations') then
    return new;
  end if;
  begin
    select address into v_wallet from public.user_wallets
    where user_id = new.user_id and kind = 'login' order by created_at limit 1;
    perform private.tg_send(
      '🎁 <b>Support bonus claimed</b>' || chr(10)
      || '+' || trim(to_char(new.amount, 'FM999G999G990')) || ' $EDZ · <code>' || private.tg_esc(private.tg_short(v_wallet)) || '</code>');
  exception when others then
    raise warning 'tg_on_support_claim: %', sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists tg_support_claim on public.edz_ledger;
create trigger tg_support_claim
  after insert on public.edz_ledger
  for each row execute function private.tg_on_support_claim();

-- ---------------------------------------------------------------------
-- Morning summary. The cron job runs at 07:00 and 08:00 UTC; the function
-- sends only when it is 09:xx in Rome (summer and winter time) and only
-- once a day.
-- ---------------------------------------------------------------------
create or replace function private.tg_daily_summary(p_force boolean default false)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_local timestamp := now() at time zone 'Europe/Rome';
  v_users integer; v_users_new integer; v_active integer;
  v_cards integer; v_cards_new integer; v_tasks integer;
  v_don integer; v_don_new integer;
begin
  if not private.tg_enabled('summary') then
    return false;
  end if;
  if not p_force then
    if extract(hour from v_local) <> 9 then
      return false;
    end if;
    if exists (select 1 from private.telegram_settings where id and last_summary_on = v_local::date) then
      return false;
    end if;
  end if;

  select count(*), count(*) filter (where created_at > now() - interval '24 hours') into v_users, v_users_new from public.users;
  select count(*), count(*) filter (where created_at > now() - interval '24 hours') into v_cards, v_cards_new from public.projects;
  select count(*) into v_tasks from public.tasks;
  select count(distinct user_id) into v_active from public.edz_ledger
  where reason = 'daily_checkin' and created_at > now() - interval '24 hours';
  select count(*), count(*) filter (where created_at > now() - interval '24 hours') into v_don, v_don_new from public.donations;

  perform private.tg_send(
    '☀️ <b>EasyDropZone · ' || to_char(v_local, 'DD/MM/YYYY') || '</b>' || chr(10) || chr(10)
    || '👥 Users: <b>' || v_users || '</b> (+' || v_users_new || ' in 24h)' || chr(10)
    || '🔥 Active in 24h: ' || v_active || chr(10)
    || '🃏 Project cards: <b>' || v_cards || '</b> (+' || v_cards_new || ' in 24h)' || chr(10)
    || '✅ Tasks: ' || v_tasks || chr(10)
    || '💰 Donations: ' || v_don || ' (+' || v_don_new || ' in 24h)');

  if not p_force then
    update private.telegram_settings set last_summary_on = v_local::date where id;
  end if;
  return true;
end;
$$;
revoke execute on function private.tg_daily_summary(boolean) from public;

do $$
begin
  perform cron.schedule('edz-telegram-summary', '0 7,8 * * *', 'select private.tg_daily_summary()');
exception when others then
  raise notice 'cron job not scheduled here: %', sqlerrm;
end $$;

-- =====================================================================
-- FILE: 20261203p_telegram_auth_counts.sql
-- =====================================================================
-- Telegram counts: users are the accounts in Supabase Auth (auth.users), not
-- rows of public.users (which can contain old test rows). Project cards, tasks,
-- active users and donations are counted only for those accounts.
-- Idempotent: safe to run more than once.

create or replace function private.tg_on_login_wallet()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total integer;
  v_today integer;
begin
  if new.kind <> 'login' or not private.tg_enabled('users') then
    return new;
  end if;
  begin
    select count(*) into v_total from auth.users;
    select count(*) into v_today from auth.users
    where created_at >= (date_trunc('day', now() at time zone 'Europe/Rome') at time zone 'Europe/Rome');
    perform private.tg_send(
      '🆕 <b>New user</b>' || chr(10)
      || case new.chain when 'evm' then 'EVM' else 'Solana' end || ' · <code>' || private.tg_esc(private.tg_short(new.address)) || '</code>' || chr(10)
      || 'Today: ' || v_today || ' · Total users: ' || v_total);
  exception when others then
    raise warning 'tg_on_login_wallet: %', sqlerrm;
  end;
  return new;
end;
$$;

create or replace function private.tg_daily_summary(p_force boolean default false)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_local timestamp := now() at time zone 'Europe/Rome';
  v_users integer; v_users_new integer; v_active integer;
  v_cards integer; v_cards_new integer; v_tasks integer;
  v_don integer; v_don_new integer;
begin
  if not private.tg_enabled('summary') then
    return false;
  end if;
  if not p_force then
    if extract(hour from v_local) <> 9 then
      return false;
    end if;
    if exists (select 1 from private.telegram_settings where id and last_summary_on = v_local::date) then
      return false;
    end if;
  end if;

  -- only real accounts: the users in Supabase Auth (and what belongs to them)
  select count(*), count(*) filter (where u.created_at > now() - interval '24 hours') into v_users, v_users_new from auth.users u;
  select count(*), count(*) filter (where p.created_at > now() - interval '24 hours') into v_cards, v_cards_new
  from public.projects p where exists (select 1 from auth.users u where u.id = p.user_id);
  select count(*) into v_tasks from public.tasks t where exists (select 1 from auth.users u where u.id = t.user_id);
  select count(distinct l.user_id) into v_active from public.edz_ledger l
  where l.reason = 'daily_checkin' and l.created_at > now() - interval '24 hours'
    and exists (select 1 from auth.users u where u.id = l.user_id);
  select count(*), count(*) filter (where d.created_at > now() - interval '24 hours') into v_don, v_don_new
  from public.donations d where exists (select 1 from auth.users u where u.id = d.user_id);

  perform private.tg_send(
    '☀️ <b>EasyDropZone · ' || to_char(v_local, 'DD/MM/YYYY') || '</b>' || chr(10) || chr(10)
    || '👥 Users: <b>' || v_users || '</b> (+' || v_users_new || ' in 24h)' || chr(10)
    || '🔥 Active in 24h: ' || v_active || chr(10)
    || '🃏 Project cards: <b>' || v_cards || '</b> (+' || v_cards_new || ' in 24h)' || chr(10)
    || '✅ Tasks: ' || v_tasks || chr(10)
    || '💰 Donations: ' || v_don || ' (+' || v_don_new || ' in 24h)');

  if not p_force then
    update private.telegram_settings set last_summary_on = v_local::date where id;
  end if;
  return true;
end;
$$;
