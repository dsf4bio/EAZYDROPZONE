-- $EDZ points: behaviour and anti-abuse checks. Every block raises on failure.
\set ON_ERROR_STOP on

-- new wallet user
insert into auth.users (id) values ('44444444-4444-4444-4444-444444444444');
insert into auth.identities (user_id, provider, provider_id)
values ('44444444-4444-4444-4444-444444444444', 'web3', 'web3:ethereum:0x4444444444444444444444444444444444444444');

do $$ begin
  -- login wallet 3 (the welcome bonus is claimed manually)
  assert (select sum(amount) from public.edz_ledger where user_id = '44444444-4444-4444-4444-444444444444') = 3, 'login wallet should be 3';
  -- backfill gave the legacy user the welcome bonus
  assert (select count(*) from public.edz_ledger where user_id = '11111111-1111-1111-1111-111111111111' and reason = 'welcome') = 1, 'backfill welcome missing';
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', false);

-- manual welcome claim: listed, +25 once, then gone
do $$
declare r jsonb;
begin
  assert (public.edz_summary()->'claimable') @> '[{"kind":"welcome","amount":25}]', 'welcome should be claimable';
  r := public.edz_claim('welcome');
  assert (r->>'claimed')::boolean and (r->>'amount')::int = 25, 'welcome claim: ' || r::text;
  assert (r->'summary'->>'balance')::numeric = 28, 'balance after claim: ' || (r->'summary'->>'balance');
  assert jsonb_array_length(r->'summary'->'claimable') = 0, 'nothing left to claim';
  r := public.edz_claim('welcome');
  assert not (r->>'claimed')::boolean, 'welcome claimed twice';
  begin
    perform public.edz_claim('support');
    raise exception 'support claimed without a donation';
  exception when raise_exception then
    if sqlerrm not like 'claim_not_available%' then raise; end if;
  end;
  begin
    perform public.edz_claimable(auth.uid());
    raise exception 'edz_claimable callable by users';
  exception when insufficient_privilege then null;
  end;
end $$;

-- users cannot write points
do $$ begin
  begin
    insert into public.edz_ledger (user_id, amount, reason) values (auth.uid(), 1000000, 'cheat');
    raise exception 'user could insert points';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.edz_award(auth.uid(), 1000000, 'cheat', '', '');
    raise exception 'user could call edz_award';
  exception when insufficient_privilege then null;
  end;
end $$;

-- incomplete project: +2 for creating it, no completion bonus
insert into public.projects (user_id, project_name) values (auth.uid(), 'Bare');
do $$ begin
  assert (select count(*) from public.edz_ledger where reason = 'project_complete') = 0, 'incomplete project got the +10';
  assert (select count(*) from public.edz_ledger where reason = 'project_created') = 1, 'creating a project should give +2';
end $$;

-- complete project: description + link + wallet, then the first task completes it
insert into public.projects (user_id, project_name, project_description, links, wallets)
values (auth.uid(), 'Full', 'Perp DEX on Ethereum', '["https://a.xyz"]', '["0x4444444444444444444444444444444444444444"]');
do $$ begin
  assert (select count(*) from public.edz_ledger where reason = 'project_complete') = 0, 'awarded before having a task';
end $$;
insert into public.tasks (project_id, user_id, title, recurrence)
select id, auth.uid(), 'Trade', 'daily' from public.projects where project_name = 'Full';
-- editing it again must not pay twice
update public.projects set project_description = 'Perp DEX on Ethereum' where project_name = 'Full';
do $$ begin
  assert (select count(*) from public.edz_ledger where reason = 'project_complete') = 1, 'complete project should pay exactly once';
end $$;

-- tick task: +1; tick again with a forged far-future timestamp: nothing more
update public.tasks set last_done_at = now() where title = 'Trade';
update public.tasks set last_done_at = now() + interval '30 days' where title = 'Trade';
do $$ begin
  assert (select count(*) from public.edz_ledger where reason = 'task_done') = 1, 'task points wrong (forged date?)';
end $$;
-- un-tick removes it, re-tick gives it back (still one)
update public.tasks set last_done_at = null where title = 'Trade';
do $$ begin
  assert (select count(*) from public.edz_ledger where reason = 'task_done') = 0, 'un-tick should remove the point';
end $$;
update public.tasks set last_done_at = now() where title = 'Trade';

-- watch wallet +3, same address again (after delete) does not pay twice
insert into public.user_wallets (user_id, chain, address) values (auth.uid(), 'solana', '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU');
delete from public.user_wallets where address = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
insert into public.user_wallets (user_id, chain, address) values (auth.uid(), 'solana', '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU');

-- daily check-in only once a day
select public.edz_checkin();
select public.edz_checkin();

do $$
declare s jsonb := public.edz_summary();
begin
  -- 25 welcome + 3 login wallet + 2+2 created + 10 complete + 1 task + 3 wallet + 2 check-in = 48
  assert (s->>'balance')::numeric = 48, 'balance should be 48, got ' || (s->>'balance');
  assert jsonb_array_length(s->'series') = 14, 'series should have 14 days';
  assert (s->>'rank')::int = 1, 'should be rank 1, got ' || (s->>'rank');
end $$;

-- delete the completed project: -10 and -2 claw-back
delete from public.projects where project_name = 'Full';
do $$ begin
  assert (select (public.edz_summary()->>'balance')::numeric) = 36, 'claw-back missing, got ' || (public.edz_summary()->>'balance');
end $$;

-- cannot see others' points
reset role;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
do $$ begin
  assert (select count(*) from public.edz_ledger where user_id <> auth.uid()) = 0, 'RLS leak on ledger';
end $$;
reset role;

select 'EDZ CHECKS PASSED' as result;
