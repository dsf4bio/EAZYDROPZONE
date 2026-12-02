\set ON_ERROR_STOP on
-- Donation intents (migration m): unique amounts with identifying digits
insert into auth.users (id) values ('dddddddd-0000-0000-0000-000000000001'), ('dddddddd-0000-0000-0000-000000000002');

set role authenticated;
select set_config('request.jwt.claim.sub', 'dddddddd-0000-0000-0000-000000000001', false);
create temp table if not exists t_int (id bigint, chain text, amount numeric);
grant all on t_int to authenticated, service_role;
do $$
declare r jsonb; a numeric;
begin
  -- evm: 0.002334 ETH -> rounded up to 0.00234 ETH + tag gwei (1..9999)
  r := public.edz_donation_intent('evm', 2334000000000000);
  a := (r->>'amount')::numeric;
  assert a > 2340000000000000 and a < 2350000000000000, 'evm amount: ' || r::text;
  assert mod(a, 1000000000) = 0, 'evm amount is whole gwei (9 decimals): ' || a;
  assert (r->>'expires_at')::timestamptz > now() + interval '47 hours', '48h validity';
  insert into t_int values ((r->>'id')::bigint, 'evm', a);
  -- btc: 7,000 sats -> 7,000 + tag (1..999)
  r := public.edz_donation_intent('btc', 7000);
  a := (r->>'amount')::numeric;
  assert a > 7000 and a < 8000, 'btc amount: ' || r::text;
  insert into t_int values ((r->>'id')::bigint, 'btc', a);
  -- a new evm intent closes the previous open one
  r := public.edz_donation_intent('evm', 5000000000000000);
  assert (select count(*) from public.donation_intents where user_id = auth.uid() and chain = 'evm' and expires_at > now()) = 1, 'one open evm intent';
  insert into t_int values ((r->>'id')::bigint, 'evm', (r->>'amount')::numeric);
  -- users cannot write intents directly, or record donations
  begin
    insert into public.donation_intents (user_id, chain, amount) values (auth.uid(), 'btc', 7001);
    raise exception 'user wrote donation_intents';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.edz_record_donation(auth.uid(), 'bitcoin', 'x', '1', 1);
    raise exception 'user recorded a donation';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.edz_donation_intent('sol', 1);
    raise exception 'bad chain accepted';
  exception when raise_exception then
    if sqlerrm not like 'intent_bad_chain%' then raise; end if;
  end;
end $$;
-- daily limit: 10 per user
do $$
declare i int;
begin
  for i in 1..7 loop perform public.edz_donation_intent('btc', 7000 + i); end loop;  -- 10 created so far
  begin
    perform public.edz_donation_intent('btc', 9000);
    raise exception '11th intent accepted';
  exception when raise_exception then
    if sqlerrm not like 'limit_intents%' then raise; end if;
  end;
end $$;
reset role;

-- open amounts are unique across users: user 2 holds almost every btc tag 7001..7999
do $$
begin
  insert into public.donation_intents (user_id, chain, amount)
  select 'dddddddd-0000-0000-0000-000000000002', 'btc', 7000 + g from generate_series(1, 999) g
  where 7000 + g <> 7500 and not exists (select 1 from public.donation_intents d where d.chain = 'btc' and d.amount = 7000 + g and d.used_tx is null and d.expires_at > now());
end $$;
-- (those direct inserts must not count for user 2's daily limit)
update public.donation_intents set created_at = now() - interval '2 days' where user_id = 'dddddddd-0000-0000-0000-000000000002';
-- (their expires_at stays in the future: still open, still blocking those amounts)
set role authenticated;
select set_config('request.jwt.claim.sub', 'dddddddd-0000-0000-0000-000000000002', false);
do $$ declare r jsonb; begin
  -- user 2 asks again for 7,000 sats: their own previous open btc intents are closed first, so many tags free up;
  -- the amount must not collide with any OTHER user's open intent
  r := public.edz_donation_intent('btc', 7000);
  assert not exists (select 1 from public.donation_intents d where d.chain = 'btc' and d.amount = (r->>'amount')::numeric
                     and d.user_id <> auth.uid() and d.used_tx is null and d.expires_at > now()), 'unique open amount: ' || r::text;
end $$;
reset role;

-- recording a donation marks the intent used (service role only)
set role service_role;
do $$
declare r jsonb; v_id bigint;
begin
  select id into v_id from t_int where chain = 'btc' limit 1;
  r := public.edz_record_donation('dddddddd-0000-0000-0000-000000000001', 'bitcoin', 'ABCD1', '0.00007 BTC', v_id);
  assert (r->>'ok')::boolean, 'recorded: ' || r::text;
  assert (select used_tx from public.donation_intents where id = v_id) = 'abcd1', 'intent marked used';
  assert (select intent_id from public.donations where tx_hash = 'abcd1') = v_id, 'donation keeps the intent';
  r := public.edz_record_donation('dddddddd-0000-0000-0000-000000000001', 'bitcoin', 'ABCD2', '0.00007 BTC', v_id);
  assert r->>'reason' = 'intent_used', 'an intent works once: ' || r::text;
  -- intent of another user cannot be used
  r := public.edz_record_donation('dddddddd-0000-0000-0000-000000000002', 'bitcoin', 'ABCD3', '0.00007 BTC', (select id from t_int where chain = 'evm' limit 1));
  assert r->>'reason' = 'intent_used', 'intent of another user refused: ' || r::text;
  -- without an intent (verified login wallet) still fine
  r := public.edz_record_donation('dddddddd-0000-0000-0000-000000000002', 'base', '0xABCD4', '0.003 ETH');
  assert (r->>'ok')::boolean, 'no intent: ' || r::text;
end $$;
reset role;

select 'INTENT CHECKS PASSED' as result;
