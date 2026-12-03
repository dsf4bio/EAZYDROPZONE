-- Telegram counts: users are the accounts in Supabase Auth (auth.users), not
-- rows of public.users (which can contain old test rows). Project cards, tasks,
-- active users and donations are counted only for those accounts.
-- Idempotent: safe to run more than once.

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
    select count(*) into v_total from auth.users;
    select count(*) into v_today from auth.users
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

  -- only real accounts: the users in Supabase Auth (and what belongs to them)
  select count(*), count(*) filter (where u.created_at > now() - interval '24 hours') into v_users, v_users_new from auth.users u;
  select count(*), count(*) filter (where p.created_at > now() - interval '24 hours') into v_cards, v_cards_new
  from public.projects p where exists (select 1 from auth.users u where u.id = p.user_id);
  select count(*) into v_tasks from public.tasks t where exists (select 1 from auth.users u where u.id = t.user_id);
  select count(distinct l.user_id) into v_active from public.edz_ledger l
  where l.reason = 'daily_checkin' and l.created_at > now() - interval '24 hours'
    and exists (select 1 from auth.users u where u.id = l.user_id);
  select count(*), count(*) filter (where d.created_at > now() - interval '24 hours') into v_don, v_don_new
  from public.donations d where exists (select 1 from auth.users u where u.id = d.user_id);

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
