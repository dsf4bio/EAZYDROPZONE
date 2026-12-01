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
