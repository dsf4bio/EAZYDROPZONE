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
