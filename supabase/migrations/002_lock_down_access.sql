-- Lock down EloTwin's Data API surface and add shared rate-limit buckets.
-- Run once in the Supabase SQL Editor after 001_twins.sql.
-- The Next.js server uses the secret key (service_role), which bypasses RLS.
-- anon / authenticated keep no grants and no policies, so a publishable key
-- cannot read or write these tables even if one is embedded in a browser.

alter table public.twins enable row level security;
alter table public.twins force row level security;

do $$
declare
  pol record;
begin
  for pol in
    select policyname
    from pg_policies
    where schemaname = 'public'
      and tablename = 'twins'
  loop
    execute format('drop policy %I on public.twins', pol.policyname);
  end loop;
end
$$;

revoke all on table public.twins from public;
revoke all on table public.twins from anon;
revoke all on table public.twins from authenticated;
grant select, insert, update, delete on table public.twins to service_role;

create table if not exists public.api_rate_limits (
  bucket text primary key,
  window_start timestamptz not null,
  hits integer not null check (hits >= 0),
  updated_at timestamptz not null default now()
);

create index if not exists api_rate_limits_updated_at_idx
  on public.api_rate_limits (updated_at);

alter table public.api_rate_limits enable row level security;
alter table public.api_rate_limits force row level security;

do $$
declare
  pol record;
begin
  for pol in
    select policyname
    from pg_policies
    where schemaname = 'public'
      and tablename = 'api_rate_limits'
  loop
    execute format('drop policy %I on public.api_rate_limits', pol.policyname);
  end loop;
end
$$;

revoke all on table public.api_rate_limits from public;
revoke all on table public.api_rate_limits from anon;
revoke all on table public.api_rate_limits from authenticated;
grant select, insert, update, delete on table public.api_rate_limits to service_role;

create or replace function public.bump_rate_limit(
  p_bucket text,
  p_window_start timestamptz
)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  next_hits integer;
begin
  if p_bucket is null or char_length(p_bucket) < 1 or char_length(p_bucket) > 200 then
    raise exception 'invalid rate limit bucket';
  end if;

  insert into public.api_rate_limits as rl (bucket, window_start, hits)
  values (p_bucket, p_window_start, 1)
  on conflict (bucket) do update
  set
    hits = case
      when rl.window_start = excluded.window_start then rl.hits + 1
      else 1
    end,
    window_start = excluded.window_start,
    updated_at = now()
  returning hits into next_hits;

  if random() < 0.02 then
    delete from public.api_rate_limits
    where updated_at < now() - interval '2 hours';
  end if;

  return next_hits;
end;
$$;

revoke all on function public.bump_rate_limit(text, timestamptz) from public;
revoke all on function public.bump_rate_limit(text, timestamptz) from anon;
revoke all on function public.bump_rate_limit(text, timestamptz) from authenticated;
grant execute on function public.bump_rate_limit(text, timestamptz) to service_role;

insert into storage.buckets (id, name, public)
values ('opening-trees', 'opening-trees', false)
on conflict (id) do update set public = false;

do $$
declare
  pol record;
begin
  for pol in
    select policyname
    from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and (
        coalesce(qual, '') ilike '%opening-trees%'
        or coalesce(with_check, '') ilike '%opening-trees%'
      )
  loop
    execute format('drop policy %I on storage.objects', pol.policyname);
  end loop;
end
$$;
