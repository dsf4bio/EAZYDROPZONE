-- EasyDropZone: connect an X account to the dashboard.
--
--   x_linked  +10  for connecting an X account (once per dashboard and once per X account, ever)
--
-- One X account per dashboard: Supabase Auth already refuses to link an X
-- identity that belongs to another user; public.x_accounts keeps the X id
-- unique as well, and a dashboard keeps its first X account.
-- Posts on X (verify-share) must then be written by the connected account.
-- Uses the Supabase "X / Twitter (OAuth 2.0)" provider ('x'); the legacy
-- 'twitter' provider is accepted too.
-- Idempotent: safe to run more than once. Run AFTER 20261201i_referrals_shares.sql.

create table if not exists public.x_accounts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  x_id text not null unique,
  username text not null default '',
  linked_at timestamptz not null default now()
);
alter table public.x_accounts enable row level security;
drop policy if exists "x_accounts_select_own" on public.x_accounts;
create policy "x_accounts_select_own" on public.x_accounts for select to authenticated using (user_id = auth.uid());
revoke insert, update, delete on public.x_accounts from anon, authenticated;

create or replace function public.x_username_of(p_data jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select lower(ltrim(coalesce(
    nullif(p_data->>'user_name', ''),
    nullif(p_data->>'preferred_username', ''),
    nullif(p_data->>'username', ''),
    nullif(p_data->'custom_claims'->>'username', ''),
    ''), '@'));
$$;

-- X identity linked (or its data refreshed at the next login) ------------------
create or replace function public.handle_x_identity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := public.x_username_of(new.identity_data);
begin
  if new.provider not in ('x', 'twitter') then
    return new;
  end if;

  if exists (select 1 from public.x_accounts where user_id = new.user_id and x_id <> new.provider_id) then
    return new;  -- this dashboard keeps its first X account
  end if;

  insert into public.x_accounts (user_id, x_id, username) values (new.user_id, new.provider_id, v_name)
  on conflict (user_id) do update set username = excluded.username
  where public.x_accounts.x_id = excluded.x_id;

  -- +10 once per dashboard, and never twice for the same X account
  if not exists (select 1 from public.edz_ledger where reason = 'x_linked' and (user_id = new.user_id or ref = new.provider_id)) then
    perform public.edz_award(new.user_id, 10, 'x_linked', new.provider_id, '');
  end if;
  return new;
exception when unique_violation then
  return new;  -- X id already used by another dashboard: never block the sign-in
end;
$$;

drop trigger if exists on_x_identity on auth.identities;
create trigger on_x_identity after insert or update of identity_data on auth.identities
  for each row execute function public.handle_x_identity();

create or replace function public.handle_x_identity_removed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.provider in ('x', 'twitter') then
    delete from public.x_accounts where user_id = old.user_id and x_id = old.provider_id;
  end if;
  return old;
end;
$$;

drop trigger if exists on_x_identity_removed on auth.identities;
create trigger on_x_identity_removed after delete on auth.identities
  for each row execute function public.handle_x_identity_removed();

-- backfill: X identities linked before this migration
insert into public.x_accounts (user_id, x_id, username)
select distinct on (i.user_id) i.user_id, i.provider_id, public.x_username_of(i.identity_data)
from auth.identities i
where i.provider in ('x', 'twitter')
order by i.user_id, i.provider_id
on conflict do nothing;

-- Posts on X now need a connected X account ------------------------------------
create or replace function public.edz_record_share(p_user uuid, p_tweet_id text, p_url text, p_author text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_count int;
begin
  perform pg_advisory_xact_lock(hashtext('edz_share:' || p_user::text));
  if not exists (select 1 from public.x_accounts where user_id = p_user) then
    return jsonb_build_object('ok', false, 'reason', 'x_not_linked');
  end if;
  select user_id into v_owner from public.x_shares where tweet_id = p_tweet_id;
  if found then
    return jsonb_build_object('ok', v_owner = p_user, 'awarded', false,
      'reason', case when v_owner = p_user then 'already_recorded' else 'post_already_used' end);
  end if;
  select count(*) into v_count from public.x_shares where user_id = p_user;
  if v_count >= 2 then
    return jsonb_build_object('ok', false, 'reason', 'max_shares');
  end if;
  insert into public.x_shares (tweet_id, user_id, url, author) values (p_tweet_id, p_user, left(p_url, 300), left(coalesce(p_author, ''), 100));
  return jsonb_build_object('ok', true, 'awarded', public.edz_award(p_user, 10, 'x_share', p_tweet_id, ''), 'count', v_count + 1);
end;
$$;
revoke execute on function public.edz_record_share(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.edz_record_share(uuid, text, text, text) to service_role;

-- Dashboard info, now with the X account -------------------------------------------
create or replace function public.edz_referral_info()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  r public.referrals;
  x public.x_accounts;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;
  select * into r from public.referrals where referred_id = v_uid;
  select * into x from public.x_accounts where user_id = v_uid;
  return jsonb_build_object(
    'code', public.edz_ref_code(v_uid),
    'invited', (select count(*) from public.referrals where referrer_id = v_uid),
    'verified', (select count(*) from public.referrals where referrer_id = v_uid and verified_at is not null),
    'earned', (select coalesce(sum(amount), 0) from public.edz_ledger where user_id = v_uid and reason in ('referral', 'x_share', 'x_linked')),
    'shares', (select count(*) from public.x_shares where user_id = v_uid),
    'shares_max', 2,
    'referred', r.referred_id is not null,
    'referred_verified', r.verified_at is not null,
    'can_apply', r.referred_id is null
      and coalesce((select created_at from auth.users where id = v_uid) >= now() - interval '3 days', false),
    'x_linked', x.user_id is not null,
    'x_username', x.username,
    'x_bonus', exists (select 1 from public.edz_ledger where user_id = v_uid and reason = 'x_linked')
  );
end;
$$;
revoke execute on function public.edz_referral_info() from public, anon;
grant execute on function public.edz_referral_info() to authenticated;
