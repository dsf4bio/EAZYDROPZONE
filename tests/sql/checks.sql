-- Behaviour checks for the migration. Every block raises an exception on failure.
\set ON_ERROR_STOP on

-- A wallet user signs in with Ethereum (mixed-case address, as wallets return it)
insert into auth.users (id, email) values ('22222222-2222-2222-2222-222222222222', null);
insert into auth.identities (user_id, provider, provider_id)
values ('22222222-2222-2222-2222-222222222222', 'web3', 'web3:ethereum:0xAbCdEf0123456789aBcDeF0123456789AbCdEf01');

-- A Solana user
insert into auth.users (id) values ('33333333-3333-3333-3333-333333333333');
insert into auth.identities (user_id, provider, provider_id)
values ('33333333-3333-3333-3333-333333333333', 'web3', 'web3:solana:7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU');

do $$ begin
  assert (select count(*) from public.users where id = '22222222-2222-2222-2222-222222222222') = 1, 'profile row not created for wallet user';
  assert (select verified and kind = 'login' and address = '0xabcdef0123456789abcdef0123456789abcdef01'
          from public.user_wallets where user_id = '22222222-2222-2222-2222-222222222222'), 'evm login wallet not linked/verified';
  assert (select verified and address = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
          from public.user_wallets where user_id = '33333333-3333-3333-3333-333333333333'), 'solana login wallet not linked/verified';
  assert (select status = 'farming' from public.projects where project_name = 'Old project'), 'legacy project lost or not defaulted';
end $$;

-- ---- act as the wallet user (RLS) ----
set role authenticated;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);

do $$ begin
  assert (select count(*) from public.projects) = 0, 'RLS leak: wallet user sees other projects';
end $$;

insert into public.projects (user_id, project_name, status, chain, logo_url, source, source_slug, token_symbol) values (auth.uid(), 'Lighter', 'farming', 'Ethereum', 'https://icons.llamao.fi/icons/protocols/lighter', 'defillama', 'lighter', null);
insert into public.tasks (project_id, user_id, title, recurrence)
select id, auth.uid(), 'Trade once', 'daily' from public.projects where project_name = 'Lighter';

-- trying to claim a random address as "verified" must not work
insert into public.user_wallets (user_id, chain, address, kind, verified)
values (auth.uid(), 'evm', '0x9999999999999999999999999999999999999999', 'login', true);
do $$ begin
  assert (select not verified and kind = 'watch' from public.user_wallets
          where address = '0x9999999999999999999999999999999999999999'), 'client could fake a verified wallet';
end $$;

-- cannot attach a task to someone else's project
do $$ begin
  begin
    insert into public.tasks (project_id, user_id, title)
    select id, auth.uid(), 'hijack' from public.projects where false;  -- RLS hides it anyway
    insert into public.tasks (project_id, user_id, title)
    values ((select id from public.projects limit 1), '11111111-1111-1111-1111-111111111111', 'x');
    raise exception 'task inserted for another user';
  exception when insufficient_privilege or others then
    if sqlerrm = 'task inserted for another user' then raise; end if;
  end;
end $$;

-- cannot upgrade own plan
do $$ begin
  begin
    update public.users set plan = 'pro' where id = auth.uid();
    raise exception 'plan update allowed';
  exception when insufficient_privilege then null;
  end;
end $$;

-- can update own display name
update public.users set display_name = 'hunter' where id = auth.uid();

-- cannot delete someone else's project (silently 0 rows under RLS)
delete from public.projects where project_name = 'Old project';
reset role;
do $$ begin
  assert (select count(*) from public.projects where project_name = 'Old project') = 1, 'RLS leak: deleted another user''s project';
  assert (select display_name from public.users where id = '22222222-2222-2222-2222-222222222222') = 'hunter', 'display name not updated';
end $$;

-- deleting a project cascades to its tasks
delete from public.projects where project_name = 'Lighter';
do $$ begin
  assert (select count(*) from public.tasks) = 0, 'tasks not cascaded';
end $$;

select 'ALL CHECKS PASSED' as result;
