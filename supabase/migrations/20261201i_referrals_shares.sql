-- EasyDropZone: invite links (referrals) and posts on X.
--
--   x_share    +10  per post on X with the user's invite link, verified (max 2 per account)
--   referral   +50  to the inviter, when the invited friend completes a project card
--   referred   +50  to the invited friend, at the same moment
--
-- Anti-abuse:
--   * a referral only counts for NEW accounts (created less than 3 days before
--     the code is applied), never for yourself, once per account;
--   * it is "verified" only when the friend earns the complete-card bonus
--     (description, link, valid wallet, task), not just by connecting a wallet;
--   * the inviter earns at most 10 referral bonuses per UTC day and 100 in total;
--   * posts on X are checked by the Edge Function verify-share (the post must
--     contain the user's invite code); each post counts once, max 2 per account.
-- Idempotent: safe to run more than once. Run AFTER 20261201h_donation_1000.sql.

-- 1) Invite codes ------------------------------------------------------------
create table if not exists public.referral_codes (
  user_id uuid primary key references auth.users (id) on delete cascade,
  code text not null unique check (code ~ '^[A-Z2-9]{6,12}$'),
  created_at timestamptz not null default now()
);
alter table public.referral_codes enable row level security;
drop policy if exists "ref_codes_select_own" on public.referral_codes;
create policy "ref_codes_select_own" on public.referral_codes for select to authenticated using (user_id = auth.uid());
revoke insert, update, delete on public.referral_codes from anon, authenticated;

-- 2) Referrals ---------------------------------------------------------------
create table if not exists public.referrals (
  referred_id uuid primary key references auth.users (id) on delete cascade,
  referrer_id uuid not null references auth.users (id) on delete cascade,
  code text not null,
  created_at timestamptz not null default now(),
  verified_at timestamptz,
  check (referred_id <> referrer_id)
);
create index if not exists referrals_referrer_idx on public.referrals (referrer_id, verified_at);
alter table public.referrals enable row level security;
drop policy if exists "referrals_select_own" on public.referrals;
create policy "referrals_select_own" on public.referrals for select to authenticated
  using (referrer_id = auth.uid() or referred_id = auth.uid());
revoke insert, update, delete on public.referrals from anon, authenticated;

-- 3) Posts on X ---------------------------------------------------------------
create table if not exists public.x_shares (
  tweet_id text primary key check (tweet_id ~ '^[0-9]{5,25}$'),
  user_id uuid not null references auth.users (id) on delete cascade,
  url text not null,
  author text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists x_shares_user_idx on public.x_shares (user_id);
alter table public.x_shares enable row level security;
drop policy if exists "x_shares_select_own" on public.x_shares;
create policy "x_shares_select_own" on public.x_shares for select to authenticated using (user_id = auth.uid());
revoke insert, update, delete on public.x_shares from anon, authenticated;

-- 4) Invite code of a user (created on first use) ----------------------------
create or replace function public.edz_ref_code(p_user uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text;
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';  -- no 0/O, 1/I
begin
  select code into v_code from public.referral_codes where user_id = p_user;
  if v_code is not null then return v_code; end if;
  loop
    select string_agg(substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::int, 1), '')
      into v_code from generate_series(1, 7);
    begin
      insert into public.referral_codes (user_id, code) values (p_user, v_code);
      return v_code;
    exception when unique_violation then
      -- same user inserted concurrently, or the random code is taken: retry / reuse
      select code into v_code from public.referral_codes where user_id = p_user;
      if v_code is not null then return v_code; end if;
    end;
  end loop;
end;
$$;
revoke execute on function public.edz_ref_code(uuid) from public, anon, authenticated;

-- 5) Verify a referral when the friend completes a project card --------------
create or replace function public.edz_verify_referral(p_user uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.referrals;
  v_today int;
  v_total int;
begin
  select * into r from public.referrals where referred_id = p_user and verified_at is null for update;
  if not found then return false; end if;
  if not exists (select 1 from public.edz_ledger where user_id = p_user and reason = 'project_complete') then
    return false;
  end if;

  update public.referrals set verified_at = now() where referred_id = p_user;
  perform public.edz_award(p_user, 50, 'referred', r.referrer_id::text, '');

  select count(*) filter (where created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'), count(*)
    into v_today, v_total
  from public.edz_ledger where user_id = r.referrer_id and reason = 'referral';
  if v_today < 10 and v_total < 100 then
    perform public.edz_award(r.referrer_id, 50, 'referral', p_user::text, '');
  end if;
  return true;
end;
$$;
revoke execute on function public.edz_verify_referral(uuid) from public, anon, authenticated;

create or replace function public.edz_on_ledger_referral()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.reason = 'project_complete' then
    perform public.edz_verify_referral(new.user_id);
  end if;
  return null;
end;
$$;

drop trigger if exists edz_ledger_referral on public.edz_ledger;
create trigger edz_ledger_referral after insert on public.edz_ledger
  for each row when (new.reason = 'project_complete') execute function public.edz_on_ledger_referral();

-- 6) The invited user applies the code (from the invite link) -----------------
create or replace function public.edz_apply_referral(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_referrer uuid;
  v_created timestamptz;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;

  if exists (select 1 from public.referrals where referred_id = v_uid) then
    return jsonb_build_object('ok', false, 'reason', 'already_referred');
  end if;
  select user_id into v_referrer from public.referral_codes where code = v_code;
  if v_referrer is null then return jsonb_build_object('ok', false, 'reason', 'unknown_code'); end if;
  if v_referrer = v_uid then return jsonb_build_object('ok', false, 'reason', 'own_code'); end if;
  select created_at into v_created from auth.users where id = v_uid;
  if v_created is null or v_created < now() - interval '3 days' then
    return jsonb_build_object('ok', false, 'reason', 'not_new');
  end if;

  insert into public.referrals (referred_id, referrer_id, code) values (v_uid, v_referrer, v_code)
  on conflict (referred_id) do nothing;
  if not found then return jsonb_build_object('ok', false, 'reason', 'already_referred'); end if;

  -- the friend may already have a complete card
  return jsonb_build_object('ok', true, 'verified', public.edz_verify_referral(v_uid));
end;
$$;
revoke execute on function public.edz_apply_referral(text) from public, anon;
grant execute on function public.edz_apply_referral(text) to authenticated;

-- 7) Record a post on X (called by the Edge Function verify-share) -----------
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

-- 8) What the dashboard shows ---------------------------------------------------
create or replace function public.edz_referral_info()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  r public.referrals;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;
  select * into r from public.referrals where referred_id = v_uid;
  return jsonb_build_object(
    'code', public.edz_ref_code(v_uid),
    'invited', (select count(*) from public.referrals where referrer_id = v_uid),
    'verified', (select count(*) from public.referrals where referrer_id = v_uid and verified_at is not null),
    'earned', (select coalesce(sum(amount), 0) from public.edz_ledger where user_id = v_uid and reason in ('referral', 'x_share')),
    'shares', (select count(*) from public.x_shares where user_id = v_uid),
    'shares_max', 2,
    'referred', r.referred_id is not null,
    'referred_verified', r.verified_at is not null,
    'can_apply', r.referred_id is null
      and coalesce((select created_at from auth.users where id = v_uid) >= now() - interval '3 days', false)
  );
end;
$$;
revoke execute on function public.edz_referral_info() from public, anon;
grant execute on function public.edz_referral_info() to authenticated;
