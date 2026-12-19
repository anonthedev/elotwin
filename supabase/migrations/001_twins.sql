-- EloTwin persistent twin cache schema + Storage bucket (Feature 06)
-- Run once in the Supabase SQL Editor.

create table if not exists public.twins (
  twin_key text primary key,
  chesscom_username text,
  lichess_username text,
  display_name text not null,
  target_elo integer not null,
  platform_elos jsonb not null,
  game_count integer not null,
  style_profile jsonb not null,
  clock_profile jsonb not null,
  blunder_profile jsonb not null,
  opening_tree_path text not null,
  is_featured boolean not null default false,
  featured_rank integer,
  featured_title text,
  featured_tagline text,
  featured_piece_glyph text,
  play_count integer not null default 0,
  last_game_at timestamptz not null,
  synced_at timestamptz not null,
  last_accessed_at timestamptz not null,
  sync_locked_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists twins_featured_idx
  on public.twins (is_featured, featured_rank asc nulls last, play_count desc)
  where is_featured = true;

create index if not exists twins_inactive_cleanup_idx
  on public.twins (last_accessed_at asc)
  where is_featured = false;

-- Lock down direct browser access; server Route Handlers use SUPABASE_SECRET_KEY / SUPABASE_SERVICE_ROLE_KEY.
alter table public.twins enable row level security;

-- Create the private Storage bucket for gzipped OpeningTree JSON blobs (~60-180 KB each).
insert into storage.buckets (id, name, public)
values ('opening-trees', 'opening-trees', false)
on conflict (id) do nothing;
