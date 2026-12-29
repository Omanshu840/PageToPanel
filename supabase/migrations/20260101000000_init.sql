-- 1. Books metadata + Story Bible (panels_per_page removed)
create table if not exists public.books (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade not null,
  file_hash text not null,
  title text not null,
  total_pages int not null,
  current_page int not null default 1,
  art_style text not null default 'Graphic Novel',
  quality_mode text not null default 'economy',
  story_bible text not null default '',
  created_at timestamptz not null default now(),
  last_read_at timestamptz not null default now(),
  unique (user_id, file_hash)
);

-- 2. Full comic pages (1 page = 1 full-page WebP image in Storage)
create table if not exists public.comic_pages (
  id uuid primary key default gen_random_uuid(),
  book_id uuid references public.books(id) on delete cascade not null,
  user_id uuid references auth.users(id) on delete cascade not null,
  page_number int not null,
  status text not null check (status in ('idle', 'queued', 'scripting', 'imaging', 'ready', 'error')),
  is_blank boolean not null default false,
  page_prompt text,
  transcript_json jsonb,
  storage_path text, -- e.g. "{user_id}/{book_id}/p0001.webp"
  size_bytes int not null default 0,
  width int not null default 768,
  height int not null default 1024,
  neurons_used int not null default 0,
  generated_at timestamptz,
  unique (book_id, page_number)
);

-- 3. Daily quota ledger
create table if not exists public.usage_logs (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users(id) on delete cascade not null,
  usage_date date not null default current_date,
  neurons_used int not null default 0,
  pages_generated int not null default 0,
  unique (user_id, usage_date)
);

-- Enable Row-Level Security
alter table public.books enable row level security;
alter table public.comic_pages enable row level security;
alter table public.usage_logs enable row level security;

-- RLS Policies
drop policy if exists "books_owner_all" on public.books;
create policy "books_owner_all" on public.books
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "comic_pages_owner_all" on public.comic_pages;
create policy "comic_pages_owner_all" on public.comic_pages
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "usage_logs_owner_all" on public.usage_logs;
create policy "usage_logs_owner_all" on public.usage_logs
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Atomic neuron usage increment RPC
create or replace function public.increment_usage(
  p_neurons int,
  p_pages int default 1
)
returns void
language plpgsql
security invoker
as $$ begin insert into public.usage_logs (user_id, usage_date, neurons_used, pages_generated) values (auth.uid(), (now() at time zone 'utc')::date, greatest(p_neurons, 0), greatest(p_pages, 0)) on conflict (user_id, usage_date) do update set neurons_used = public.usage_logs.neurons_used + excluded.neurons_used, pages_generated = public.usage_logs.pages_generated + excluded.pages_generated; end; $$;

-- Database size + Storage quota helper RPC
create or replace function public.get_quota_stats()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$ declare v_db_bytes bigint; v_storage_bytes bigint; v_today_neurons int; begin if auth.uid() is null then return jsonb_build_object('db_bytes', 0, 'storage_bytes', 0, 'today_neurons', 0); end if;    select pg_database_size(current_database()) into v_db_bytes;    select coalesce(sum(size_bytes), 0) into v_storage_bytes from public.comic_pages where user_id = auth.uid() and storage_path is not null;    select coalesce(neurons_used, 0) into v_today_neurons from public.usage_logs where user_id = auth.uid() and usage_date = (now() at time zone 'utc')::date;    return jsonb_build_object( 'db_bytes', coalesce(v_db_bytes, 0), 'storage_bytes', coalesce(v_storage_bytes, 0), 'today_neurons', coalesce(v_today_neurons, 0) ); end; $$;

-- Private Storage bucket for full comic page WebP images
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('comic-pages', 'comic-pages', false, 5242880, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do nothing;

drop policy if exists "comic_pages_storage_select" on storage.objects;
create policy "comic_pages_storage_select" on storage.objects
  for select to authenticated
  using (bucket_id = 'comic-pages' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "comic_pages_storage_insert" on storage.objects;
create policy "comic_pages_storage_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'comic-pages' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "comic_pages_storage_update" on storage.objects;
create policy "comic_pages_storage_update" on storage.objects
  for update to authenticated
  using (bucket_id = 'comic-pages' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "comic_pages_storage_delete" on storage.objects;
create policy "comic_pages_storage_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'comic-pages' and (storage.foldername(name))[1] = auth.uid()::text);