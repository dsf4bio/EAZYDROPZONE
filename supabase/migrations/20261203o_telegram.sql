-- =====================================================================
-- Telegram notifications for the site owner.
--   * a message when a new user signs in for the first time with a wallet
--   * a message when a donation is verified, and when its +1000 $EDZ are claimed
--   * a summary every morning at 09:00 (Europe/Rome): users and project cards
--
-- Messages are sent by the database itself (pg_net, asynchronous: a slow or
-- failing Telegram never blocks a sign-in or a donation). The bot token and
-- the chat id live in private.telegram_settings, a schema that the API does
-- not expose. Nothing is sent until that row exists.
--
-- Setup (once, after running this file):
--   insert into private.telegram_settings (bot_token, chat_id)
--   values ('123456:ABC...', '123456789')
--   on conflict (id) do update set bot_token = excluded.bot_token, chat_id = excluded.chat_id;
--   select private.tg_send('✅ EasyDropZone bot connected');
--
-- Idempotent: safe to run more than once.
-- =====================================================================

do $$
begin
  create extension if not exists pg_net with schema extensions;
exception when others then
  raise notice 'pg_net not available here: %', sqlerrm;
end $$;

do $$
begin
  create extension if not exists pg_cron with schema pg_catalog;
exception when others then
  raise notice 'pg_cron not available here: %', sqlerrm;
end $$;

create schema if not exists private;
revoke all on schema private from public;
do $$
begin
  revoke all on schema private from anon, authenticated;
exception when undefined_object then null;
end $$;

create table if not exists private.telegram_settings (
  id boolean primary key default true check (id),   -- a single row
  bot_token text not null,
  chat_id text not null,
  enabled boolean not null default true,
  notify_new_users boolean not null default true,
  notify_donations boolean not null default true,
  daily_summary boolean not null default true,
  last_summary_on date
);
revoke all on private.telegram_settings from public;

-- HTML-safe text for Telegram's parse_mode=HTML
create or replace function private.tg_esc(t text)
returns text
language sql
immutable
set search_path = ''
as $$
  select replace(replace(replace(coalesce(t, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;');
$$;

create or replace function private.tg_short(addr text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when char_length(coalesce(addr, '')) > 14
    then left(addr, 6) || '…' || right(addr, 4) else coalesce(addr, '') end;
$$;

-- Queues one Telegram message. Never raises: a notification must not break
-- the action that triggered it.
create or replace function private.tg_send(p_text text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  s private.telegram_settings;
begin
  select * into s from private.telegram_settings where id;
  if not found or not s.enabled then
    return false;
  end if;
  perform net.http_post(
    url := 'https://api.telegram.org/bot' || s.bot_token || '/sendMessage',
    body := jsonb_build_object('chat_id', s.chat_id, 'text', p_text, 'parse_mode', 'HTML',
                               'disable_web_page_preview', true),
    headers := '{"Content-Type": "application/json"}'::jsonb
  );
  return true;
exception when others then
  raise warning 'telegram send failed: %', sqlerrm;
  return false;
end;
$$;
revoke execute on function private.tg_send(text) from public;

create or replace function private.tg_enabled(p_what text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select enabled and case p_what
      when 'users' then notify_new_users
      when 'donations' then notify_donations
      when 'summary' then daily_summary
      else false end
    from private.telegram_settings where id), false);
$$;

-- ---------------------------------------------------------------------
-- New user: the login wallet is added once, when the account is created
-- ---------------------------------------------------------------------
create or replace function private.tg_on_login_wallet()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total integer;
  v_today integer;
begin
  if new.kind <> 'login' or not private.tg_enabled('users') then
    return new;
  end if;
  begin
    select count(*) into v_total from public.users;
    select count(*) into v_today from public.users
    where created_at >= (date_trunc('day', now() at time zone 'Europe/Rome') at time zone 'Europe/Rome');
    perform private.tg_send(
      '🆕 <b>New user</b>' || chr(10)
      || case new.chain when 'evm' then 'EVM' else 'Solana' end || ' · <code>' || private.tg_esc(private.tg_short(new.address)) || '</code>' || chr(10)
      || 'Today: ' || v_today || ' · Total users: ' || v_total);
  exception when others then
    raise warning 'tg_on_login_wallet: %', sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists tg_new_user on public.user_wallets;
create trigger tg_new_user
  after insert on public.user_wallets
  for each row execute function private.tg_on_login_wallet();

-- ---------------------------------------------------------------------
-- Donation verified on-chain
-- ---------------------------------------------------------------------
create or replace function private.tg_on_donation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link text;
  v_wallet text;
begin
  if not private.tg_enabled('donations') then
    return new;
  end if;
  begin
    v_link := case lower(new.chain)
      when 'ethereum' then 'https://etherscan.io/tx/'
      when 'base' then 'https://basescan.org/tx/'
      when 'arbitrum' then 'https://arbiscan.io/tx/'
      when 'optimism' then 'https://optimistic.etherscan.io/tx/'
      when 'bitcoin' then 'https://mempool.space/tx/'
      else null end;
    select address into v_wallet from public.user_wallets
    where user_id = new.user_id and kind = 'login' order by created_at limit 1;
    perform private.tg_send(
      '💰 <b>Donation verified</b>' || chr(10)
      || private.tg_esc(new.amount) || ' on ' || private.tg_esc(initcap(new.chain)) || chr(10)
      || 'From account <code>' || private.tg_esc(private.tg_short(v_wallet)) || '</code>' || chr(10)
      || case when v_link is null then 'Tx: <code>' || private.tg_esc(new.tx_hash) || '</code>'
              else '<a href="' || v_link || private.tg_esc(new.tx_hash) || '">View transaction</a>' end);
  exception when others then
    raise warning 'tg_on_donation: %', sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists tg_donation on public.donations;
create trigger tg_donation
  after insert on public.donations
  for each row execute function private.tg_on_donation();

-- ---------------------------------------------------------------------
-- Support bonus claimed (+1000 $EDZ)
-- ---------------------------------------------------------------------
create or replace function private.tg_on_support_claim()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_wallet text;
begin
  if new.reason not in ('donation', 'donation_topup') or not private.tg_enabled('donations') then
    return new;
  end if;
  begin
    select address into v_wallet from public.user_wallets
    where user_id = new.user_id and kind = 'login' order by created_at limit 1;
    perform private.tg_send(
      '🎁 <b>Support bonus claimed</b>' || chr(10)
      || '+' || trim(to_char(new.amount, 'FM999G999G990')) || ' $EDZ · <code>' || private.tg_esc(private.tg_short(v_wallet)) || '</code>');
  exception when others then
    raise warning 'tg_on_support_claim: %', sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists tg_support_claim on public.edz_ledger;
create trigger tg_support_claim
  after insert on public.edz_ledger
  for each row execute function private.tg_on_support_claim();

-- ---------------------------------------------------------------------
-- Morning summary. The cron job runs at 07:00 and 08:00 UTC; the function
-- sends only when it is 09:xx in Rome (summer and winter time) and only
-- once a day.
-- ---------------------------------------------------------------------
create or replace function private.tg_daily_summary(p_force boolean default false)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_local timestamp := now() at time zone 'Europe/Rome';
  v_users integer; v_users_new integer; v_active integer;
  v_cards integer; v_cards_new integer; v_tasks integer;
  v_don integer; v_don_new integer;
begin
  if not private.tg_enabled('summary') then
    return false;
  end if;
  if not p_force then
    if extract(hour from v_local) <> 9 then
      return false;
    end if;
    if exists (select 1 from private.telegram_settings where id and last_summary_on = v_local::date) then
      return false;
    end if;
  end if;

  select count(*), count(*) filter (where created_at > now() - interval '24 hours') into v_users, v_users_new from public.users;
  select count(*), count(*) filter (where created_at > now() - interval '24 hours') into v_cards, v_cards_new from public.projects;
  select count(*) into v_tasks from public.tasks;
  select count(distinct user_id) into v_active from public.edz_ledger
  where reason = 'daily_checkin' and created_at > now() - interval '24 hours';
  select count(*), count(*) filter (where created_at > now() - interval '24 hours') into v_don, v_don_new from public.donations;

  perform private.tg_send(
    '☀️ <b>EasyDropZone · ' || to_char(v_local, 'DD/MM/YYYY') || '</b>' || chr(10) || chr(10)
    || '👥 Users: <b>' || v_users || '</b> (+' || v_users_new || ' in 24h)' || chr(10)
    || '🔥 Active in 24h: ' || v_active || chr(10)
    || '🃏 Project cards: <b>' || v_cards || '</b> (+' || v_cards_new || ' in 24h)' || chr(10)
    || '✅ Tasks: ' || v_tasks || chr(10)
    || '💰 Donations: ' || v_don || ' (+' || v_don_new || ' in 24h)');

  if not p_force then
    update private.telegram_settings set last_summary_on = v_local::date where id;
  end if;
  return true;
end;
$$;
revoke execute on function private.tg_daily_summary(boolean) from public;

do $$
begin
  perform cron.schedule('edz-telegram-summary', '0 7,8 * * *', 'select private.tg_daily_summary()');
exception when others then
  raise notice 'cron job not scheduled here: %', sqlerrm;
end $$;
