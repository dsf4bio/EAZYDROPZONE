-- The schema the current (pre-remake) site writes to, as inferred from its code.
create table public.users (id uuid primary key, email text not null);
create table public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  project_name text, project_description text,
  wallets jsonb, links jsonb,
  created_at timestamptz
);
grant all on public.users, public.projects to anon, authenticated;
insert into auth.users (id, email) values ('11111111-1111-1111-1111-111111111111', 'old@example.com');
insert into public.users values ('11111111-1111-1111-1111-111111111111', 'old@example.com');
insert into public.projects (user_id, project_name, project_description, wallets, links, created_at)
values ('11111111-1111-1111-1111-111111111111', 'Old project', 'from v1', '["0xabc"]', '["https://a.xyz"]', now());
-- orphan profile: a user deleted from auth.users but still in public.users
-- (seen on the real database), with a project and a wallet
insert into public.users values ('99999999-9999-9999-9999-999999999999', 'gone@example.com');
insert into public.projects (user_id, project_name, project_description, wallets, links, created_at)
values ('99999999-9999-9999-9999-999999999999', 'Orphan', 'x', '["0xabc"]', '["https://a.xyz"]', now());
