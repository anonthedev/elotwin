# Validation

Tick a proof only after you have seen it. Then tick feature 06 on `specs/roadmap.md`.

Precondition: Features `01`, `02`, `03`, and `05` already work, `pnpm install` has completed, and the app builds cleanly with `pnpm build`.

## Automated

Run `pnpm test`.

- [x] Builds canonical case-insensitive twin keys and safe Storage object paths for Chess.com-only, Lichess-only, and dual-account twins.
- [x] Evaluates the 24-hour SWR staleness window, 5-minute sync lock, and 20-day non-featured inactive cleanup rule (never flagging featured twins for cleanup).
- [x] Round-trips an `OpeningTree` through gzip compression and decompression without data loss.
- [x] Decays existing `OpeningTree` weights by elapsed time and merges new delta games accurately while preserving transpositions and updating position counts.
- [x] Filters featured twins by search query, platform (`All`, `Chess.com`, `Lichess`), and rating tier (`All`, `2200+`, `1600–2199`, `<1600`), and verifies all 50 curated seed entries have valid non-empty usernames.
- [x] Rejects `/api/cron/cleanup` requests with missing or invalid `CRON_SECRET` (`401`) and returns `skipped: true` when Supabase env vars are unset.
- [x] Rejects `POST /api/twins` with `405`, rejects invalid usernames and oversized ingestion bodies, and returns `429` once the per-IP ingestion limit is exceeded.
- [x] Rejects out-of-range calibration payloads and recomputes guardrail fields from the submitted blunder rate and target Elo.
- [x] Accepts every curated featured username and does not reference a browser publishable Supabase key under `src/`.

## On Desktop Chrome

Fill these in when you run it.

- Browser:
- OS:
- Date:

- [ ] With `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` unset locally, `/` falls back cleanly to the 4 built-in featured twins and `/play` streams games live with zero errors.
- [ ] After applying `supabase/migrations/001_twins.sql`, creating the `opening-trees` bucket, and running `pnpm seed:featured --limit 10`, `/` loads the seeded featured twins, shows 8 cards with **Show all**, and filters accurately by search, **Platform**, and **Rating tier**.
- [ ] Clicking a seeded featured twin opens `/play` and loads from Supabase cache in under 1 second, showing `<N> games cached` and `Twin calibrated` checked.
- [ ] Loading a brand-new uncached username streams games live, persists the twin to Supabase Postgres + `opening-trees` Storage once complete, and reloading `/play` serves the cached twin immediately.
- [ ] Setting a cached twin's `synced_at` older than 24 hours serves the cached twin immediately on `/play` and updates `synced_at` via background SWR delta sync.
- [ ] Calling `GET /api/cron/cleanup` without `CRON_SECRET` returns `401`; calling it with `Authorization: Bearer <CRON_SECRET>` deletes non-featured twins with `last_accessed_at` older than 20 days while keeping featured twins intact.
- [ ] After running `supabase/migrations/002_lock_down_access.sql` in the Supabase SQL Editor, a publishable key still cannot read or write `public.twins`, and `GET /rest/v1/api_rate_limits` succeeds only with the secret key.

## Record

Write which proofs failed, and any browser/Supabase details, if any box above stays open.
