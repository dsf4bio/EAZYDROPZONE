-- EasyDropZone: the referral bonus (+50 friend, +50 inviter) is credited as soon
-- as the invited friend CREATES their first project card, complete or not.
-- Same limits as before: new accounts only (< 3 days), once per account, never
-- your own code, inviter max 10 a day and 100 in total.
-- Idempotent: safe to run more than once. Run AFTER 20261201i_referrals_shares.sql.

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
  -- the friend has created at least one project card
  if not exists (select 1 from public.projects where user_id = p_user)
     and not exists (select 1 from public.edz_ledger where user_id = p_user and reason in ('project_created', 'project_complete')) then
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

-- check on every new project card (also beyond the daily +2 limit)
create or replace function public.edz_on_project_referral()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.edz_verify_referral(new.user_id);
  return null;
end;
$$;

drop trigger if exists edz_projects_referral on public.projects;
create trigger edz_projects_referral after insert on public.projects
  for each row execute function public.edz_on_project_referral();

-- pending referrals of friends who already created a card: credit them now
do $$
declare v uuid;
begin
  for v in select referred_id from public.referrals where verified_at is null loop
    perform public.edz_verify_referral(v);
  end loop;
end $$;
