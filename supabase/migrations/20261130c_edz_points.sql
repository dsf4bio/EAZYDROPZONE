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
