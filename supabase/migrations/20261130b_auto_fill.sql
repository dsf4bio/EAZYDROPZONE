-- EasyDropZone — columns used by the automatic project fill (catalog).
-- Safe to run more than once. Run AFTER 20261130_wallet_mvp.sql.
alter table public.projects add column if not exists logo_url text;
alter table public.projects add column if not exists source text;
alter table public.projects add column if not exists source_slug text;
alter table public.projects add column if not exists token_symbol text;

create index if not exists projects_user_source_idx on public.projects (user_id, source_slug);
