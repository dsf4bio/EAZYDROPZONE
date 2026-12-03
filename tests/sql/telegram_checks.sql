-- Telegram notifications. net.http_post is stubbed: messages are captured in a table.
\set ON_ERROR_STOP on

create schema if not exists net;
create table if not exists net.sent (id serial, url text, body jsonb);
create or replace function net.http_post(url text, body jsonb, headers jsonb default '{}'::jsonb)
returns bigint language sql as $$ insert into net.sent (url, body) values (url, body) returning id::bigint $$;
grant usage on schema net to public;

-- without settings nothing is sent and nothing breaks
insert into auth.users (id) values ('88888888-8888-8888-8888-888888888888');
insert into public.users (id) values ('88888888-8888-8888-8888-888888888888') on conflict do nothing;
insert into auth.identities (user_id, provider, provider_id) values ('88888888-8888-8888-8888-888888888888', 'web3', 'web3:ethereum:0x8888888888888888888888888888888888888888');
do $$ begin assert (select count(*) from net.sent) = 0, 'sent without settings'; end $$;

insert into private.telegram_settings (bot_token, chat_id) values ('TOKEN', '42');

-- the API roles cannot read the token
do $$ begin
  assert not has_schema_privilege('authenticated', 'private', 'usage'), 'authenticated can use schema private';
  assert not has_schema_privilege('anon', 'private', 'usage'), 'anon can use schema private';
end $$;

-- new user
insert into auth.users (id) values ('99999999-9999-9999-9999-999999999999');
insert into public.users (id) values ('99999999-9999-9999-9999-999999999999') on conflict do nothing;
insert into auth.identities (user_id, provider, provider_id) values ('99999999-9999-9999-9999-999999999999', 'web3', 'web3:solana:9xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU');
do $$
declare m jsonb;
begin
  select body into m from net.sent order by id desc limit 1;
  assert (select count(*) from net.sent) = 1, 'new user not notified';
  assert (select url from net.sent order by id desc limit 1) = 'https://api.telegram.org/botTOKEN/sendMessage', 'bad url';
  assert m->>'chat_id' = '42' and m->>'text' like '%New user%Solana%9xKXtg…gAsU%Total users:%', m->>'text';
end $$;

-- a watch wallet added from the dashboard: no message, and the insert works as a normal user
set role authenticated;
select set_config('request.jwt.claim.sub', '99999999-9999-9999-9999-999999999999', false);
insert into public.user_wallets (user_id, chain, address) values (auth.uid(), 'evm', '0x9999999999999999999999999999999999999999');
reset role;
do $$ begin assert (select count(*) from net.sent) = 1, 'watch wallet notified'; end $$;

-- donation verified + bonus claimed
select public.edz_record_donation('99999999-9999-9999-9999-999999999999', 'base', '0xabc<def>', '0.0042 ETH (~$12.30)');
do $$ begin
  assert (select body->>'text' from net.sent order by id desc limit 1) like '%Donation verified%0.0042 ETH (~$12.30) on Base%basescan.org/tx/0xabc&lt;def&gt;%',
    (select body->>'text' from net.sent order by id desc limit 1);
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub', '99999999-9999-9999-9999-999999999999', false);
select public.edz_claim('support');
reset role;
do $$ begin
  assert (select body->>'text' from net.sent order by id desc limit 1) like '%Support bonus claimed%+1,000 $EDZ%', (select body->>'text' from net.sent order by id desc limit 1);
end $$;

-- morning summary: forced, then the time guard (once a day, only at 9 in Rome)
do $$
declare n int := (select count(*) from net.sent);
begin
  assert private.tg_daily_summary(true), 'forced summary not sent';
  assert (select body->>'text' from net.sent order by id desc limit 1) ~ 'Users: <b>\d+</b>.*Project cards: <b>\d+</b>', 'summary text';
  update private.telegram_settings set last_summary_on = (now() at time zone 'Europe/Rome')::date;
  assert not private.tg_daily_summary(), 'summary sent twice in a day';
  assert (select count(*) from net.sent) = n + 1, 'unexpected messages';
end $$;

-- counts come from Supabase Auth: an old row left only in public.users is not a user
do $$
declare n_auth int := (select count(*) from auth.users);
begin
  begin
    insert into public.users (id) values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
  exception when foreign_key_violation then null;  -- schema with the FK: nothing to test
  end;
  perform private.tg_daily_summary(true);
  assert (select body->>'text' from net.sent order by id desc limit 1) like '%Users: <b>' || n_auth || '</b>%',
    (select body->>'text' from net.sent order by id desc limit 1);
end $$;

-- a failing sender never breaks the action
create or replace function net.http_post(url text, body jsonb, headers jsonb default '{}'::jsonb)
returns bigint language plpgsql as $$ begin raise exception 'network down'; end $$;
insert into auth.users (id) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
insert into auth.identities (user_id, provider, provider_id) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'web3', 'web3:ethereum:0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
do $$ begin assert exists (select 1 from public.user_wallets where user_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), 'insert failed'; end $$;

select 'TELEGRAM CHECKS PASSED' as result;
