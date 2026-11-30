-- =====================================================================
-- EasyDropZone — $EDZ: points also for CREATING a project
-- Safe to run more than once. Run AFTER 20261130c_edz_points.sql.
--
--   project_created   +2   every new project (max 10 rewarded per UTC day)
--   project_complete  +10  unchanged: description, link, wallet and a task
--   deleting a project gives back what it earned (-2 and, if complete, -10)
-- =====================================================================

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

-- the trigger already exists (20261130c); recreate it in case that file was not run completely
drop trigger if exists edz_project on public.projects;
create trigger edz_project
  after insert or update or delete on public.projects
  for each row execute function public.edz_on_project();

-- Backfill: +2 for projects that already exist, and re-check completeness
do $$
begin
  perform public.edz_award(p.user_id, 2, 'project_created', p.id::text, '') from public.projects p;
  perform public.edz_eval_project(p.id::text) from public.projects p;
end $$;
