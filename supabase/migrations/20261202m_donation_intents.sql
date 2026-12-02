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
