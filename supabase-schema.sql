-- QUASONYM / QSN - Supabase schema
-- Run this in Supabase -> SQL Editor (one time), then paste the project URL + anon key into config.js.
-- Replace admin@your-domain.com below with the same address you put in ADMIN_EMAIL.

create extension if not exists pgcrypto;

-- ------------------------------------------------------------------ profiles
create table if not exists public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  avatar_url   text,
  created_at   timestamptz not null default now()
);

-- ------------------------------------------------------------------ articles
create table if not exists public.articles (
  id         uuid primary key default gen_random_uuid(),
  slug       text not null unique,
  title      text not null,
  summary    text not null default '',
  category   text not null default 'Ideas & Essays',
  author     text not null default 'QUASONYM Desk',
  cover_url  text,
  content    text not null default '',
  published  boolean not null default false,
  author_id  uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists articles_created_idx on public.articles (created_at desc);

-- ------------------------------------------------------------------ reactions (1 love per user per article)
create table if not exists public.reactions (
  id         uuid primary key default gen_random_uuid(),
  article_id uuid not null references public.articles (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (article_id, user_id)
);

-- ------------------------------------------------------------------ comments
create table if not exists public.comments (
  id         uuid primary key default gen_random_uuid(),
  article_id uuid not null references public.articles (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  body       text not null check (char_length(body) between 2 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists comments_article_idx on public.comments (article_id, created_at desc);

-- ------------------------------------------------------------------ saved articles (reading list)
create table if not exists public.saved_articles (
  id         uuid primary key default gen_random_uuid(),
  article_id uuid not null references public.articles (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (article_id, user_id)
);

-- ------------------------------------------------------------------ notifications
create table if not exists public.notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid references auth.users (id) on delete cascade, -- null = broadcast to everyone
  title      text not null,
  body       text not null default '',
  url        text,
  read       boolean not null default false,
  created_at timestamptz not null default now()
);

-- ------------------------------------------------------------------ admin helper
create or replace function public.is_admin()
returns boolean language sql stable as $$
  select coalesce(auth.jwt() ->> 'email', '') = 'admin@your-domain.com';
$$;

-- ------------------------------------------------------------------ Row Level Security
alter table public.profiles      enable row level security;
alter table public.articles      enable row level security;
alter table public.reactions     enable row level security;
alter table public.comments      enable row level security;
alter table public.notifications enable row level security;
alter table public.saved_articles enable row level security;

-- profiles
create policy "profiles are readable" on public.profiles for select using (true);
create policy "profiles insert own"   on public.profiles for insert with check (auth.uid() = id);
create policy "profiles update own"   on public.profiles for update using (auth.uid() = id);

-- articles: public reads published, admin writes everything
create policy "published articles are public" on public.articles for select using (published = true or public.is_admin());
create policy "admin inserts articles"        on public.articles for insert with check (public.is_admin());
create policy "admin updates articles"        on public.articles for update using (public.is_admin());
create policy "admin deletes articles"        on public.articles for delete using (public.is_admin());

-- reactions
create policy "reactions are public" on public.reactions for select using (true);
create policy "users add own reaction" on public.reactions for insert with check (auth.uid() = user_id);
create policy "users remove own reaction" on public.reactions for delete using (auth.uid() = user_id);

-- comments
create policy "comments are public" on public.comments for select using (true);
create policy "users comment as themselves" on public.comments for insert with check (auth.uid() = user_id);
create policy "users delete own comments" on public.comments for delete using (auth.uid() = user_id);
create policy "admin moderates comments" on public.comments for delete using (public.is_admin());

-- saved articles: private to each reader
create policy "read own saved articles" on public.saved_articles for select using (auth.uid() = user_id);
create policy "save for yourself" on public.saved_articles for insert with check (auth.uid() = user_id);
create policy "remove your own saves" on public.saved_articles for delete using (auth.uid() = user_id);

-- notifications: broadcasts or your own rows
create policy "read own notifications" on public.notifications for select
  using (user_id is null or auth.uid() = user_id);
create policy "mark own notifications read" on public.notifications for update
  using (user_id is null or auth.uid() = user_id) with check (user_id is null or auth.uid() = user_id);
create policy "admin creates notifications" on public.notifications for insert with check (public.is_admin());

-- ------------------------------------------------------------------ auto profile on signup
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'display_name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ------------------------------------------------------------------ storage bucket for covers
insert into storage.buckets (id, name, public)
values ('article-covers', 'article-covers', true)
on conflict (id) do nothing;

create policy "cover images are public" on storage.objects for select
  using (bucket_id = 'article-covers');
create policy "admin uploads covers" on storage.objects for insert
  with check (bucket_id = 'article-covers' and public.is_admin());
create policy "admin updates covers" on storage.objects for update
  using (bucket_id = 'article-covers' and public.is_admin());
create policy "admin deletes covers" on storage.objects for delete
  using (bucket_id = 'article-covers' and public.is_admin());
