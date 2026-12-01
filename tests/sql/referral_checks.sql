\set ON_ERROR_STOP on
-- Referrals and posts on X (migration i)
insert into auth.users (id) values ('aaaaaaaa-0000-0000-0000-000000000001'), ('aaaaaaaa-0000-0000-0000-000000000002'),
  ('aaaaaaaa-0000-0000-0000-000000000004');
insert into auth.users (id, created_at) values ('aaaaaaaa-0000-0000-0000-000000000003', now() - interval '10 days');

-- inviter gets a code
set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000001', false);
create temp table if not exists t_code (code text);
grant all on t_code to authenticated;
do $$
declare i jsonb;
begin
  i := public.edz_referral_info();
  assert i->>'code' ~ '^[A-Z2-9]{7}$', 'code format: ' || i::text;
  assert public.edz_referral_info()->>'code' = i->>'code', 'code is stable';
  assert (i->>'invited')::int = 0 and (i->>'shares')::int = 0 and (i->>'shares_max')::int = 2, 'empty stats';
  insert into t_code values (i->>'code');
  assert (public.edz_apply_referral(i->>'code'))->>'reason' = 'own_code', 'own code refused';
  assert (public.edz_apply_referral('NOPE234'))->>'reason' = 'unknown_code', 'unknown code refused';
  begin
    insert into public.referrals (referred_id, referrer_id, code) values (auth.uid(), 'aaaaaaaa-0000-0000-0000-000000000002', 'X');
    raise exception 'user wrote referrals directly';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.edz_record_share(auth.uid(), '123456789', 'https://x.com/a/status/123456789', 'a');
    raise exception 'user could record a share';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- an old account cannot use an invite code
set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000003', false);
do $$ begin
  assert (public.edz_apply_referral((select code from t_code)))->>'reason' = 'not_new', 'old account refused';
  assert not (public.edz_referral_info()->>'can_apply')::boolean, 'old account cannot apply';
end $$;
reset role;

-- the friend (new account) applies the code: pending until a complete card
set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000002', false);
do $$
declare r jsonb;
begin
  r := public.edz_apply_referral(lower((select code from t_code)));  -- case-insensitive
  assert (r->>'ok')::boolean and not (r->>'verified')::boolean, 'applied, pending: ' || r::text;
  assert (public.edz_apply_referral((select code from t_code)))->>'reason' = 'already_referred', 'only once';
  assert (public.edz_referral_info()->>'referred')::boolean and not (public.edz_referral_info()->>'referred_verified')::boolean, 'friend sees pending';
  assert not exists (select 1 from public.edz_ledger where reason in ('referral', 'referred')), 'no bonus before a complete card';
end $$;
insert into public.projects (user_id, project_name, project_description, links, wallets)
values (auth.uid(), 'Friend card', 'Perp DEX on Ethereum', '["https://a.xyz"]', '["0x4444444444444444444444444444444444444444"]');
insert into public.tasks (project_id, user_id, title, recurrence)
select id, auth.uid(), 'Trade', 'daily' from public.projects where project_name = 'Friend card';
do $$ begin
  assert (public.edz_referral_info()->>'referred_verified')::boolean, 'verified after the complete card';
end $$;
reset role;
do $$ begin
  assert (select amount from public.edz_ledger where user_id = 'aaaaaaaa-0000-0000-0000-000000000002' and reason = 'referred') = 50, 'friend +50';
  assert (select amount from public.edz_ledger where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and reason = 'referral') = 50, 'inviter +50';
end $$;
-- a second complete card does not pay the referral again
set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000002', false);
insert into public.projects (user_id, project_name, project_description, links, wallets)
values (auth.uid(), 'Friend card 2', 'Another protocol', '["https://b.xyz"]', '["0x4444444444444444444444444444444444444444"]');
insert into public.tasks (project_id, user_id, title, recurrence)
select id, auth.uid(), 'Bridge', 'once' from public.projects where project_name = 'Friend card 2';
reset role;
do $$ begin
  assert (select count(*) from public.edz_ledger where reason in ('referral', 'referred')) = 2, 'referral paid once';
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000001', false);
do $$
declare i jsonb := public.edz_referral_info();
begin
  assert (i->>'invited')::int = 1 and (i->>'verified')::int = 1 and (i->>'earned')::numeric = 50, 'inviter stats: ' || i::text;
end $$;
reset role;

-- daily cap: 10 referral bonuses per day for the inviter
do $$
declare
  i int;
  v_friend uuid;
begin
  for i in 1..11 loop
    v_friend := gen_random_uuid();
    insert into auth.users (id) values (v_friend);
    insert into public.referrals (referred_id, referrer_id, code) values (v_friend, 'aaaaaaaa-0000-0000-0000-000000000004', 'CAP');
    perform public.edz_award(v_friend, 10, 'project_complete', 'p' || i, '');
  end loop;
  assert (select count(*) from public.edz_ledger where user_id = 'aaaaaaaa-0000-0000-0000-000000000004' and reason = 'referral') = 10, 'max 10 per day';
  assert (select count(*) from public.edz_ledger where reason = 'referred' and ref = 'aaaaaaaa-0000-0000-0000-000000000004') = 11, 'friends always get their +50';
end $$;

-- posts on X do NOT need a connected X account (migration k): the invite code is checked by verify-share
set role service_role;
do $$
declare r jsonb := public.edz_record_share('aaaaaaaa-0000-0000-0000-000000000004', '4444444444', 'https://x.com/d/status/4444444444', 'd');
begin
  assert (r->>'ok')::boolean and (r->>'awarded')::boolean, 'share without X account: ' || r::text;
end $$;
reset role;
insert into auth.identities (user_id, provider, provider_id, identity_data) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'x', '9000001', '{"user_name":"Hunter_A"}'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'x', '9000002', '{"preferred_username":"@friend_b"}');

-- posts on X: +10 each, max 2, a post counts once
set role service_role;
do $$
declare r jsonb;
begin
  r := public.edz_record_share('aaaaaaaa-0000-0000-0000-000000000001', '1111111111', 'https://x.com/a/status/1111111111', 'a');
  assert (r->>'ok')::boolean and (r->>'awarded')::boolean, 'share 1: ' || r::text;
  r := public.edz_record_share('aaaaaaaa-0000-0000-0000-000000000001', '1111111111', 'https://x.com/a/status/1111111111', 'a');
  assert (r->>'ok')::boolean and not (r->>'awarded')::boolean, 'same post again: ' || r::text;
  r := public.edz_record_share('aaaaaaaa-0000-0000-0000-000000000002', '1111111111', 'https://x.com/a/status/1111111111', 'a');
  assert r->>'reason' = 'post_already_used', 'post of someone else: ' || r::text;
  r := public.edz_record_share('aaaaaaaa-0000-0000-0000-000000000001', '2222222222', 'https://x.com/a/status/2222222222', 'a');
  assert (r->>'awarded')::boolean, 'share 2';
  r := public.edz_record_share('aaaaaaaa-0000-0000-0000-000000000001', '3333333333', 'https://x.com/a/status/3333333333', 'a');
  assert r->>'reason' = 'max_shares', 'max 2 shares: ' || r::text;
end $$;
reset role;
do $$ begin
  assert (select sum(amount) from public.edz_ledger where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and reason = 'x_share') = 20, 'shares +20';
end $$;

-- X account: +10 once, one per dashboard, never twice for the same X account
do $$ begin
  assert (select username from public.x_accounts where user_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 'hunter_a', 'username stored lower-case';
  assert (select username from public.x_accounts where user_id = 'aaaaaaaa-0000-0000-0000-000000000002') = 'friend_b', 'preferred_username without @';
  assert (select count(*) from public.edz_ledger where reason = 'x_linked') = 2, 'x_linked +10 for both';
  assert (select amount from public.edz_ledger where reason = 'x_linked' and user_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 10, 'x_linked is +10';
end $$;
-- a second X account on the same dashboard: kept the first, no new bonus
insert into auth.identities (user_id, provider, provider_id, identity_data) values ('aaaaaaaa-0000-0000-0000-000000000001', 'x', '9000099', '{"user_name":"other"}');
do $$ begin
  assert (select x_id from public.x_accounts where user_id = 'aaaaaaaa-0000-0000-0000-000000000001') = '9000001', 'first X account kept';
  assert (select count(*) from public.edz_ledger where reason = 'x_linked' and user_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 1, 'no second bonus';
end $$;
-- username refreshed when the identity data changes
update auth.identities set identity_data = '{"user_name":"Hunter_New"}' where provider_id = '9000001';
do $$ begin
  assert (select username from public.x_accounts where user_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 'hunter_new', 'username refreshed';
end $$;
-- unlink from one dashboard and link to another: no second bonus for that X account
delete from auth.identities where provider_id = '9000002';
insert into auth.identities (user_id, provider, provider_id, identity_data) values ('aaaaaaaa-0000-0000-0000-000000000004', 'x', '9000002', '{"user_name":"friend_b"}');
do $$ begin
  assert (select user_id from public.x_accounts where x_id = '9000002') = 'aaaaaaaa-0000-0000-0000-000000000004', 'moved to the new dashboard';
  assert not exists (select 1 from public.edz_ledger where reason = 'x_linked' and user_id = 'aaaaaaaa-0000-0000-0000-000000000004'), 'same X account rewarded only once ever';
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000001', false);
do $$
declare i jsonb := public.edz_referral_info();
begin
  assert (i->>'x_linked')::boolean and i->>'x_username' = 'hunter_new' and (i->>'x_bonus')::boolean, 'info shows the X account: ' || i::text;
  begin
    insert into public.x_accounts (user_id, x_id) values (auth.uid(), '1');
    raise exception 'user wrote x_accounts';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

select 'REFERRAL CHECKS PASSED' as result;
