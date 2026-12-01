-- EasyDropZone: connecting an X account becomes OPTIONAL.
-- Posts on X are verified through the invite code in the post (Edge Function
-- verify-share); if the user did connect an X account, the post must also be
-- written by that account. Without an X Developer app everything still works.
-- Self-contained: works whether or not 20261201j_x_account.sql was run.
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
