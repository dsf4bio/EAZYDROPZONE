-- Anti-abuse limits. Every block raises on failure.
\set ON_ERROR_STOP on

insert into auth.users (id) values ('55555555-5555-5555-5555-555555555555');
insert into public.users (id) values ('55555555-5555-5555-5555-555555555555') on conflict do nothing;
set role authenticated;
select set_config('request.jwt.claim.sub', '55555555-5555-5555-5555-555555555555', false);

-- fake content does not earn the +10
insert into public.projects (user_id, project_name, project_description, links, wallets)
values (auth.uid(), 'Fake', 'x', '["nope"]', '["abc"]');
insert into public.tasks (project_id, user_id, title) select id, auth.uid(), 't' from public.projects where project_name = 'Fake';
do $$ begin
  assert (select count(*) from public.edz_ledger where reason = 'project_complete') = 0, 'fake content earned the bonus';
end $$;

-- a forged old created_at is ignored (hourly limit cannot be bypassed)
insert into public.projects (user_id, project_name, created_at) values (auth.uid(), 'Old', now() - interval '3 days');
do $$ begin
  assert (select created_at > now() - interval '1 minute' from public.projects where project_name = 'Old'), 'client could set created_at';
end $$;

-- 6 real complete projects in one day: only 5 bonuses
do $$
declare i int;
begin
  for i in 1..6 loop
    insert into public.projects (user_id, project_name, project_description, links, wallets)
    values (auth.uid(), 'Real ' || i, 'A real perp DEX to farm', '["https://real.xyz"]', '["0x5555555555555555555555555555555555555555"]');
    insert into public.tasks (project_id, user_id, title)
    select id, auth.uid(), 'Trade' from public.projects where project_name = 'Real ' || i;
  end loop;
  assert (select count(*) from public.edz_ledger where reason = 'project_complete') = 5, 'daily cap of 5 bonuses not applied';
end $$;

-- hourly limit: 20 new projects per hour (8 created above)
do $$
declare i int;
begin
  for i in 1..12 loop
    insert into public.projects (user_id, project_name) values (auth.uid(), 'H ' || i);
  end loop;
  begin
    insert into public.projects (user_id, project_name) values (auth.uid(), 'H 13');
    raise exception 'hourly limit not applied';
  exception when raise_exception then
    if sqlerrm not like 'limit_projects_hour%' then raise; end if;
  end;
end $$;

-- 50 tasks per project
do $$
declare pid text; i int;
begin
  select id::text into pid from public.projects where project_name = 'Old';
  for i in 1..50 loop
    insert into public.tasks (project_id, user_id, title) select id, auth.uid(), 'T' || i from public.projects where id::text = pid;
  end loop;
  begin
    insert into public.tasks (project_id, user_id, title) select id, auth.uid(), 'T51' from public.projects where id::text = pid;
    raise exception 'task limit not applied';
  exception when raise_exception then
    if sqlerrm not like 'limit_tasks%' then raise; end if;
  end;
end $$;

-- 10 links max
do $$ begin
  begin
    update public.projects set links = '["https://1.xyz","https://2.xyz","https://3.xyz","https://4.xyz","https://5.xyz","https://6.xyz","https://7.xyz","https://8.xyz","https://9.xyz","https://10.xyz","https://11.xyz"]'
    where project_name = 'Old';
    raise exception 'link limit not applied';
  exception when raise_exception then
    if sqlerrm not like 'limit_links%' then raise; end if;
  end;
end $$;

-- 300 projects max (age the existing ones so the hourly limit does not trigger first;
-- created_at is locked by a trigger, so the test ages rows with triggers off)
reset role;
set session_replication_role = replica;
update public.projects set created_at = now() - interval '2 hours' where user_id = '55555555-5555-5555-5555-555555555555';
set session_replication_role = origin;
do $$
declare i int; n int;
begin
  for i in 1..20 loop
    select count(*) into n from public.projects where user_id = '55555555-5555-5555-5555-555555555555';
    exit when n >= 300;
    perform set_config('request.jwt.claim.sub', '55555555-5555-5555-5555-555555555555', true);
    insert into public.projects (user_id, project_name)
    select '55555555-5555-5555-5555-555555555555', 'Bulk ' || i || '-' || g from generate_series(1, least(20, 300 - n)) g;
    perform set_config('session_replication_role', 'replica', true);
    update public.projects set created_at = now() - interval '2 hours' where user_id = '55555555-5555-5555-5555-555555555555';
    perform set_config('session_replication_role', 'origin', true);
  end loop;
  assert (select count(*) from public.projects where user_id = '55555555-5555-5555-5555-555555555555') = 300, 'setup';
  begin
    insert into public.projects (user_id, project_name) values ('55555555-5555-5555-5555-555555555555', 'Over');
    raise exception 'project limit not applied';
  exception when raise_exception then
    if sqlerrm not like 'limit_projects:%' then raise; end if;
  end;
end $$;

-- the held-back 6th bonus is paid at the next daily check-in (next day);
-- the check-in re-checks the oldest 20 open cards, so keep the real ones oldest
set session_replication_role = replica;
update public.projects set created_at = now() - interval '3 hours' where project_name like 'Real %';
set session_replication_role = origin;
update public.edz_ledger set created_at = created_at - interval '1 day', period = case when reason = 'daily_checkin' then to_char((now() at time zone 'utc')::date - 1, 'YYYY-MM-DD') else period end
where user_id = '55555555-5555-5555-5555-555555555555';
set role authenticated;
select set_config('request.jwt.claim.sub', '55555555-5555-5555-5555-555555555555', false);
select public.edz_checkin() is not null;
do $$ begin
  assert (select count(*) from public.edz_ledger where user_id = auth.uid() and reason = 'project_complete') = 6, 'held-back bonus not paid on the next day';
end $$;
reset role;

select 'ABUSE CHECKS PASSED' as result;
