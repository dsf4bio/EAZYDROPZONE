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
