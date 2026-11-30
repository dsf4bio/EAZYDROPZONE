-- =====================================================================
-- EasyDropZone — remake "wallet MVP"
-- Safe to run more than once (idempotent) on the existing project.
-- Run it in Supabase → SQL Editor, or with `supabase db push`.
--
-- What it does
--   1. Keeps the existing `users` and `projects` tables and their data.
--   2. Adds new columns to `projects` (status, chain, deadlines, points, ROI…).
--   3. Creates `user_wallets` (wallets linked to an account) and `tasks`.
--   4. Turns on Row Level Security everywhere: every user sees only their rows.
--   5. Creates the `users` row server-side when someone signs up (no more
--      client-side inserts), and auto-links the wallet used to sign in.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. users (profile)
-- ---------------------------------------------------------------------
create table if not exists public.users (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  created_at timestamptz not null default now()
);

-- Wallet accounts have no e-mail: the column must accept NULL.
alter table public.users alter column email drop not null;

alter table public.users add column if not exists display_name text;
alter table public.users add column if not exists plan text not null default 'free';
alter table public.users add column if not exists telegram_chat_id text;
alter table public.users add column if not exists created_at timestamptz not null default now();

-- ---------------------------------------------------------------------
-- 2. projects (existing table, extended)
-- ---------------------------------------------------------------------
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  project_name text not null,
  project_description text,
  links jsonb not null default '[]'::jsonb,
  wallets jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.projects alter column created_at set default now();

alter table public.projects add column if not exists status text not null default 'farming';
alter table public.projects add column if not exists chain text;
alter table public.projects add column if not exists category text;
alter table public.projects add column if not exists tags text[] not null default '{}';
alter table public.projects add column if not exists notes text;
alter table public.projects add column if not exists points numeric;
alter table public.projects add column if not exists season text;
alter table public.projects add column if not exists next_deadline timestamptz;
alter table public.projects add column if not exists deadline_label text;
alter table public.projects add column if not exists cost_usd numeric not null default 0;
alter table public.projects add column if not exists reward_usd numeric not null default 0;
alter table public.projects add column if not exists updated_at timestamptz not null default now();

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'projects_status_check') then
    alter table public.projects
      add constraint projects_status_check
      check (status in ('research', 'farming', 'waiting', 'claimable', 'claimed', 'ended'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'projects_name_length') then
    alter table public.projects
      add constraint projects_name_length check (char_length(project_name) between 1 and 60) not valid;
  end if;
end $$;

create index if not exists projects_user_idx on public.projects (user_id, created_at desc);

-- ---------------------------------------------------------------------
-- 3. user_wallets
--    kind = 'login'  → wallet used to sign in (verified by signature)
--    kind = 'watch'  → address added manually, read-only tracking
-- ---------------------------------------------------------------------
create table if not exists public.user_wallets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  chain text not null check (chain in ('evm', 'solana')),
  address text not null,
  label text,
  kind text not null default 'watch' check (kind in ('login', 'watch')),
  verified boolean not null default false,
  created_at timestamptz not null default now(),
  unique (user_id, chain, address)
);

create index if not exists user_wallets_user_idx on public.user_wallets (user_id);

-- EVM addresses are stored lower-case so the same wallet is never duplicated.
-- `verified` is ALWAYS computed here, never trusted from the browser.
create or replace function public.user_wallets_normalize()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.address := btrim(new.address);
  if new.chain = 'evm' then
    new.address := lower(new.address);
  end if;

  new.verified := exists (
    select 1
    from auth.identities i
    where i.user_id = new.user_id
      and i.provider = 'web3'
      and (
        (new.chain = 'evm' and lower(i.provider_id) = 'web3:ethereum:' || new.address)
        or (new.chain = 'solana' and i.provider_id = 'web3:solana:' || new.address)
      )
  );

  if new.verified then
    new.kind := 'login';
  elsif new.kind = 'login' then
    new.kind := 'watch';
  end if;

  return new;
end;
$$;

drop trigger if exists user_wallets_normalize on public.user_wallets;
create trigger user_wallets_normalize
  before insert or update on public.user_wallets
  for each row execute function public.user_wallets_normalize();

-- ---------------------------------------------------------------------
-- 4. tasks
--    recurrence: once | daily | weekly
--    last_done_at / prev_done_at let the UI tell "done today / this week"
--    and undo a tick without losing the streak.
-- ---------------------------------------------------------------------
do $$
declare
  project_id_type text;
begin
  select format_type(a.atttypid, a.atttypmod)
    into project_id_type
  from pg_attribute a
  where a.attrelid = 'public.projects'::regclass
    and a.attname = 'id';

  execute format($f$
    create table if not exists public.tasks (
      id uuid primary key default gen_random_uuid(),
      project_id %s not null references public.projects (id) on delete cascade,
      user_id uuid not null references auth.users (id) on delete cascade,
      title text not null check (char_length(title) between 1 and 120),
      recurrence text not null default 'once' check (recurrence in ('once', 'daily', 'weekly')),
      due_at timestamptz,
      last_done_at timestamptz,
      prev_done_at timestamptz,
      streak integer not null default 0,
      position integer not null default 0,
      created_at timestamptz not null default now()
    )
  $f$, project_id_type);
end $$;

create index if not exists tasks_user_idx on public.tasks (user_id);
create index if not exists tasks_project_idx on public.tasks (project_id);

-- ---------------------------------------------------------------------
-- 5. updated_at helper
-- ---------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists projects_touch on public.projects;
create trigger projects_touch
  before update on public.projects
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- 6. Row Level Security
-- ---------------------------------------------------------------------
alter table public.users enable row level security;
alter table public.projects enable row level security;
alter table public.user_wallets enable row level security;
alter table public.tasks enable row level security;

-- users
drop policy if exists "users_select_own" on public.users;
drop policy if exists "users_insert_own" on public.users;
drop policy if exists "users_update_own" on public.users;
create policy "users_select_own" on public.users
  for select to authenticated using (id = (select auth.uid()));
create policy "users_insert_own" on public.users
  for insert to authenticated with check (id = (select auth.uid()));
create policy "users_update_own" on public.users
  for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- `plan` must only be changed by the server (Stripe webhook), never by the user:
-- users may only write the columns listed here.
revoke insert, update on public.users from authenticated, anon;
grant insert (id, email, display_name) on public.users to authenticated;
grant update (display_name, telegram_chat_id) on public.users to authenticated;

-- projects
drop policy if exists "projects_select_own" on public.projects;
drop policy if exists "projects_insert_own" on public.projects;
drop policy if exists "projects_update_own" on public.projects;
drop policy if exists "projects_delete_own" on public.projects;
create policy "projects_select_own" on public.projects
  for select to authenticated using (user_id = (select auth.uid()));
create policy "projects_insert_own" on public.projects
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "projects_update_own" on public.projects
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "projects_delete_own" on public.projects
  for delete to authenticated using (user_id = (select auth.uid()));

-- user_wallets
drop policy if exists "wallets_select_own" on public.user_wallets;
drop policy if exists "wallets_insert_own" on public.user_wallets;
drop policy if exists "wallets_update_own" on public.user_wallets;
drop policy if exists "wallets_delete_own" on public.user_wallets;
create policy "wallets_select_own" on public.user_wallets
  for select to authenticated using (user_id = (select auth.uid()));
create policy "wallets_insert_own" on public.user_wallets
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "wallets_update_own" on public.user_wallets
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "wallets_delete_own" on public.user_wallets
  for delete to authenticated using (user_id = (select auth.uid()));

-- tasks: the task AND its project must belong to the user
drop policy if exists "tasks_select_own" on public.tasks;
drop policy if exists "tasks_insert_own" on public.tasks;
drop policy if exists "tasks_update_own" on public.tasks;
drop policy if exists "tasks_delete_own" on public.tasks;
create policy "tasks_select_own" on public.tasks
  for select to authenticated using (user_id = (select auth.uid()));
create policy "tasks_insert_own" on public.tasks
  for insert to authenticated with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.projects p where p.id = project_id and p.user_id = (select auth.uid()))
  );
create policy "tasks_update_own" on public.tasks
  for update to authenticated using (user_id = (select auth.uid())) with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.projects p where p.id = project_id and p.user_id = (select auth.uid()))
  );
create policy "tasks_delete_own" on public.tasks
  for delete to authenticated using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------
-- 7. Server-side signup hooks
-- ---------------------------------------------------------------------

-- 7a. Every new auth user (e-mail OR wallet) gets a row in public.users.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    insert into public.users (id, email)
    values (new.id, new.email)
    on conflict (id) do nothing;
  exception when others then
    -- Never block a signup because of the profile row.
    raise warning 'handle_new_user failed for %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 7b. When a wallet identity is created (Sign in with Web3), link that wallet
--     to the account as a verified "login" wallet.
--     provider_id format (Supabase Auth): web3:<ethereum|solana>:<address>
create or replace function public.handle_new_web3_identity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  parts text[];
begin
  if new.provider <> 'web3' then
    return new;
  end if;

  begin
    parts := string_to_array(new.provider_id, ':');
    if array_length(parts, 1) = 3 then
      insert into public.user_wallets (user_id, chain, address, kind, label)
      values (
        new.user_id,
        case parts[2] when 'ethereum' then 'evm' else 'solana' end,
        parts[3],
        'login',
        'Login wallet'
      )
      on conflict (user_id, chain, address) do update set kind = 'login';
    end if;
  exception when others then
    raise warning 'handle_new_web3_identity failed for %: %', new.user_id, sqlerrm;
  end;

  return new;
end;
$$;

drop trigger if exists on_auth_identity_created on auth.identities;
create trigger on_auth_identity_created
  after insert on auth.identities
  for each row execute function public.handle_new_web3_identity();

-- 7c. Backfill: profile rows for users that already exist.
insert into public.users (id, email)
select u.id, u.email from auth.users u
on conflict (id) do nothing;
