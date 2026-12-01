-- Donations and streak checks.
\set ON_ERROR_STOP on

-- users cannot record donations or call the function
set role authenticated;
select set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', false);
do $$ begin
  begin
    perform public.edz_record_donation(auth.uid(), 'ethereum', '0xabc', '1');
    raise exception 'user could record a donation';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.donations (user_id, chain, tx_hash, amount) values (auth.uid(), 'ethereum', '0xabc', '1');
    raise exception 'user could insert a donation';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- the Edge Function (service role) records a verified donation
set role service_role;
do $$
declare r jsonb;
begin
  r := public.edz_record_donation('44444444-4444-4444-4444-444444444444', 'ethereum', '0xAAAA', '0.01');
  assert (r->>'ok')::boolean and not (r->>'awarded')::boolean and (r->>'claimable')::boolean, 'first donation should be claimable: ' || r::text;
  -- same tx again by the same user: no double award
  r := public.edz_record_donation('44444444-4444-4444-4444-444444444444', 'ethereum', '0xaaaa', '0.01');
  assert not (r->>'awarded')::boolean and (r->>'ok')::boolean, 'same tx should not award twice: ' || r::text;
  -- same tx claimed by another user: refused
  r := public.edz_record_donation('22222222-2222-2222-2222-222222222222', 'ethereum', '0xAAAA', '0.01');
  assert not (r->>'ok')::boolean, 'tx reused by another user: ' || r::text;
end $$;
reset role;

-- the user claims the support bonus manually, once
set role authenticated;
select set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', false);
do $$
declare r jsonb;
begin
  assert (public.edz_summary()->>'donated')::boolean and not (public.edz_summary()->>'support_claimed')::boolean, 'donated, not claimed yet';
  assert (public.edz_summary()->'claimable') @> '[{"kind":"support","amount":1000}]', 'support should be claimable';
  r := public.edz_claim('support');
  assert (r->>'claimed')::boolean and (r->>'amount')::int = 1000, 'support claim: ' || r::text;
  r := public.edz_claim('support');
  assert not (r->>'claimed')::boolean, 'support claimed twice';
  assert (public.edz_summary()->>'support_claimed')::boolean, 'support_claimed flag';
end $$;
reset role;

-- second donation by the same user: recorded, not claimable again
set role service_role;
do $$
declare r jsonb;
begin
  r := public.edz_record_donation('44444444-4444-4444-4444-444444444444', 'bitcoin', 'BBBB', '0.0001');
  assert (r->>'ok')::boolean and not (r->>'claimable')::boolean, '+100 should be once per account: ' || r::text;
end $$;
reset role;

do $$ begin
  assert (select count(*) from public.edz_ledger where user_id = '44444444-4444-4444-4444-444444444444' and reason = 'donation') = 1, 'donation points';
end $$;

-- streak: 6 previous days of check-in, today makes 7 -> +5
insert into public.edz_ledger (user_id, amount, reason, ref, period, created_at)
select '22222222-2222-2222-2222-222222222222', 2, 'daily_checkin', '', to_char((now() at time zone 'utc')::date - g, 'YYYY-MM-DD'), now() - (g || ' days')::interval
from generate_series(1, 6) g;
set role authenticated;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
do $$
declare s jsonb := public.edz_checkin();
begin
  assert (s->>'streak')::int = 7, 'streak should be 7, got ' || (s->>'streak');
  assert (select count(*) from public.edz_ledger where reason = 'streak_7') = 1, '7-day streak bonus missing';
  assert (s ? 'donated') and not (s->>'donated')::boolean, 'donated flag';
end $$;
reset role;

-- old +100 claim (before the bonus became +1000): the remaining +900 is claimable once
insert into public.donations (user_id, chain, tx_hash, amount) values ('22222222-2222-2222-2222-222222222222', 'base', '0xold', '0.003');
insert into public.edz_ledger (user_id, amount, reason) values ('22222222-2222-2222-2222-222222222222', 100, 'donation');
set role authenticated;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
do $$
declare r jsonb;
begin
  assert (public.edz_summary()->'claimable') @> '[{"kind":"support","amount":900}]', 'top-up 900 should be claimable: ' || (public.edz_summary()->'claimable')::text;
  r := public.edz_claim('support');
  assert (r->>'claimed')::boolean and (r->>'amount')::int = 900, 'top-up claim: ' || r::text;
  assert not (public.edz_summary()->'claimable') @> '[{"kind":"support"}]', 'nothing left after top-up';
  r := public.edz_claim('support');
  assert not (r->>'claimed')::boolean, 'top-up claimed twice';
  assert (select sum(amount) from public.edz_ledger where user_id = auth.uid() and reason in ('donation', 'donation_topup')) = 1000, 'support total 1000';
end $$;
reset role;

select 'DONATION CHECKS PASSED' as result;
