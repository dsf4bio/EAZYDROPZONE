-- 60-day delete rule and locked created_at. Every block raises on failure.
\set ON_ERROR_STOP on

insert into auth.users (id) values ('77777777-7777-7777-7777-777777777777');
insert into public.users (id) values ('77777777-7777-7777-7777-777777777777') on conflict do nothing;
set role authenticated;
select set_config('request.jwt.claim.sub', '77777777-7777-7777-7777-777777777777', false);

-- two complete cards (+2 created, +10 complete each)
insert into public.projects (user_id, project_name, project_description, links, wallets) values
  (auth.uid(), 'Young', 'A real perp DEX to farm', '["https://young.xyz"]', '["0x7777777777777777777777777777777777777777"]'),
  (auth.uid(), 'Aged',  'A real lending market',   '["https://aged.xyz"]',  '["0x7777777777777777777777777777777777777778"]');
insert into public.tasks (project_id, user_id, title) select id, auth.uid(), 'Trade' from public.projects where user_id = auth.uid();
do $$ begin
  assert (select coalesce(sum(amount), 0) from public.edz_ledger where user_id = auth.uid()
          and reason in ('project_created', 'project_complete')) = 24, 'setup: expected 2 x (2 + 10)';
end $$;

-- the client cannot backdate a card to dodge the claw-back
update public.projects set created_at = now() - interval '90 days' where project_name = 'Young';
do $$ begin
  assert (select created_at > now() - interval '1 minute' from public.projects where project_name = 'Young'), 'client changed created_at';
end $$;

-- deleted on day 1: its 12 points are removed
delete from public.projects where project_name = 'Young';
do $$ begin
  assert (select coalesce(sum(amount), 0) from public.edz_ledger where user_id = auth.uid()
          and reason in ('project_removed', 'project_created_removed')) = -12, 'early delete did not claw back';
end $$;

-- day 59: still clawed back
reset role;
insert into public.projects (user_id, project_name) values ('77777777-7777-7777-7777-777777777777', 'Day59');
set session_replication_role = replica;
update public.projects set created_at = now() - interval '59 days' where project_name = 'Day59';
-- day 61: the "Aged" card
update public.projects set created_at = now() - interval '61 days' where project_name = 'Aged';
set session_replication_role = origin;
set role authenticated;
select set_config('request.jwt.claim.sub', '77777777-7777-7777-7777-777777777777', false);

delete from public.projects where project_name = 'Day59';
do $$ begin
  assert (select coalesce(sum(amount), 0) from public.edz_ledger where user_id = auth.uid()
          and reason in ('project_removed', 'project_created_removed')) = -14, 'day-59 delete did not claw back';
end $$;

-- deleted on day 61: points are kept
delete from public.projects where project_name = 'Aged';
do $$ begin
  assert not exists (select 1 from public.projects where project_name = 'Aged'), 'not deleted';
  assert (select coalesce(sum(amount), 0) from public.edz_ledger where user_id = auth.uid()
          and reason in ('project_removed', 'project_created_removed')) = -14, 'day-61 delete removed points';
  -- Young +12-12, Day59 +2-2, Aged +12 kept
  assert (select coalesce(sum(amount), 0) from public.edz_ledger where user_id = auth.uid()
          and reason in ('project_created', 'project_complete', 'project_removed', 'project_created_removed')) = 12, 'aged card lost its points';
end $$;
reset role;

select 'DELETE CHECKS PASSED' as result;
