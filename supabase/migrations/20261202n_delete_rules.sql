-- Project cards: at most 300 per dashboard, and the 60-day delete rule.
-- Deleting a card within 60 days of its creation removes the points it earned
-- (-2 created, -10 completed). From day 61 on it can be deleted and the points are kept.
-- created_at is set by the server on insert and can no longer be changed on update.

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
    if (select count(*) from public.projects where user_id = new.user_id) >= 300 then
      raise exception 'limit_projects: you can have at most 300 projects' using errcode = 'P0001';
    end if;
    if (select count(*) from public.projects where user_id = new.user_id and created_at > now() - interval '1 hour') >= 20 then
      raise exception 'limit_projects_hour: at most 20 new projects per hour' using errcode = 'P0001';
    end if;
  else
    -- the creation time can never be changed (it decides the 60-day rule)
    new.created_at := old.created_at;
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

create or replace function public.edz_on_project()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today integer;
begin
  if tg_op = 'DELETE' then
    -- from day 61 on a card can be deleted and its points are kept
    if old.created_at <= now() - interval '60 days' then
      return old;
    end if;
    if exists (select 1 from public.edz_ledger l
               where l.user_id = old.user_id and l.reason = 'project_complete' and l.ref = old.id::text) then
      perform public.edz_award(old.user_id, -10, 'project_removed', old.id::text, '');
    end if;
    if exists (select 1 from public.edz_ledger l
               where l.user_id = old.user_id and l.reason = 'project_created' and l.ref = old.id::text) then
      perform public.edz_award(old.user_id, -2, 'project_created_removed', old.id::text, '');
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    select count(*) into v_today from public.edz_ledger
    where user_id = new.user_id and reason = 'project_created'
      and created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';
    if v_today < 10 then
      perform public.edz_award(new.user_id, 2, 'project_created', new.id::text, '');
    end if;
  end if;

  perform public.edz_eval_project(new.id::text);
  return new;
end;
$$;
