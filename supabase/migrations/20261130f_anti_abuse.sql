-- =====================================================================
-- EasyDropZone — anti-abuse limits
-- Safe to run more than once. Run AFTER 20261130e_donations_streak.sql.
--
-- Hard limits (enforced by the database, also against scripts):
--   100 projects per user, 20 new projects per hour
--   50 tasks per project, 10 links and 10 wallets per project
--   description up to 1000 characters, notes up to 5000
--
-- $EDZ completion bonus (+10) now requires REAL content:
--   description of at least 10 characters, at least one http(s) link,
--   at least one valid EVM or Solana address, at least one task
-- and is limited to 5 per UTC day and to the first 50 projects of an account.
-- Projects completed after the daily cap get the bonus on a later day
-- (re-checked at the daily check-in).
-- =====================================================================

-- ---------------------------------------------------------------------
-- Limits on projects
-- ---------------------------------------------------------------------
create or replace function public.edz_limits_project()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- the creation time is decided by the server, never by the client
    new.created_at := now();
    if (select count(*) from public.projects where user_id = new.user_id) >= 100 then
      raise exception 'limit_projects: you can have at most 100 projects' using errcode = 'P0001';
    end if;
    if (select count(*) from public.projects where user_id = new.user_id and created_at > now() - interval '1 hour') >= 20 then
      raise exception 'limit_projects_hour: at most 20 new projects per hour' using errcode = 'P0001';
    end if;
  end if;
  if public.edz_len(to_jsonb(new.links)) > 10 then
    raise exception 'limit_links: at most 10 links per project' using errcode = 'P0001';
  end if;
  if public.edz_len(to_jsonb(new.wallets)) > 10 then
    raise exception 'limit_wallets: at most 10 wallets per project' using errcode = 'P0001';
  end if;
  if char_length(coalesce(new.project_description, '')) > 1000 then
    raise exception 'limit_text: description too long (max 1000 characters)' using errcode = 'P0001';
  end if;
  if char_length(coalesce(new.notes, '')) > 5000 then
    raise exception 'limit_text: notes too long (max 5000 characters)' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists edz_limits_project on public.projects;
create trigger edz_limits_project
  before insert or update on public.projects
  for each row execute function public.edz_limits_project();

-- ---------------------------------------------------------------------
-- Limits on tasks
-- ---------------------------------------------------------------------
create or replace function public.edz_limits_task()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.tasks where project_id = new.project_id) >= 50 then
    raise exception 'limit_tasks: at most 50 tasks per project' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists edz_limits_task on public.tasks;
create trigger edz_limits_task
  before insert on public.tasks
  for each row execute function public.edz_limits_task();

-- ---------------------------------------------------------------------
-- Completion bonus: real content + caps
-- ---------------------------------------------------------------------
create or replace function public.edz_eval_project(p_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  p record;
begin
  select pr.user_id, pr.project_description, to_jsonb(pr.links) as links, to_jsonb(pr.wallets) as wallets
    into p
  from public.projects pr
  where pr.id::text = p_id;
  if not found then
    return;
  end if;

  -- already paid for this project
  if exists (select 1 from public.edz_ledger where user_id = p.user_id and reason = 'project_complete' and ref = p_id) then
    return;
  end if;

  -- real content
  if char_length(btrim(coalesce(p.project_description, ''))) < 10 then return; end if;
  if jsonb_typeof(p.links) <> 'array' or not exists (
    select 1 from jsonb_array_elements_text(p.links) l(v) where l.v ~* '^https?://[^\s/]+\.[^\s/]+'
  ) then return; end if;
  if jsonb_typeof(p.wallets) <> 'array' or not exists (
    select 1 from jsonb_array_elements_text(p.wallets) w(v)
    where w.v ~ '^0x[0-9a-fA-F]{40}$' or w.v ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'
  ) then return; end if;
  if not exists (select 1 from public.tasks t where t.project_id::text = p_id) then return; end if;

  -- caps: 5 per UTC day, first 50 completed projects of the account
  if (select count(*) from public.edz_ledger
      where user_id = p.user_id and reason = 'project_complete'
        and created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc') >= 5 then
    return;
  end if;
  if (select count(*) from public.edz_ledger where user_id = p.user_id and reason = 'project_complete') >= 50 then
    return;
  end if;

  perform public.edz_award(p.user_id, 10, 'project_complete', p_id, '');
end;
$$;
revoke execute on function public.edz_eval_project(text) from public, anon, authenticated;

-- Daily check-in also pays completion bonuses held back by the daily cap.
create or replace function public.edz_checkin()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_streak integer;
  pr record;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  if public.edz_award(v_uid, 2, 'daily_checkin', '', to_char(now() at time zone 'utc', 'YYYY-MM-DD')) then
    v_streak := public.edz_streak(v_uid);
    if v_streak > 0 and v_streak % 7 = 0 then
      perform public.edz_award(v_uid, 5, 'streak_7', '', to_char(now() at time zone 'utc', 'YYYY-MM-DD'));
    end if;
    for pr in
      select p.id::text as id from public.projects p
      where p.user_id = v_uid
        and not exists (select 1 from public.edz_ledger l where l.user_id = v_uid and l.reason = 'project_complete' and l.ref = p.id::text)
      order by p.created_at
      limit 20
    loop
      perform public.edz_eval_project(pr.id);
    end loop;
  end if;
  return public.edz_summary();
end;
$$;
revoke execute on function public.edz_checkin() from public, anon;
grant execute on function public.edz_checkin() to authenticated;
