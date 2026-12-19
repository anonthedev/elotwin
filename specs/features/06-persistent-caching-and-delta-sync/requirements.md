# 06 Persistent caching and delta sync

Adds persistent twin caching on Supabase Postgres and Supabase Storage with serve-first instant loads, stale-while-revalidate background delta sync after a 24-hour cooldown, daily cleanup of non-featured twins inactive for more than 20 days, and a pre-seeded 50-player Featured twins directory with search and filters on `/`. Reuses feature `01` ingestion rules and error messages, feature `02` persona profile and opening tree math, feature `03` `/play` game flow, and feature `05` Editorial UI and live status checklist. Leaves feature `04` CLI benchmark, chess rules, clocks, and anonymous access without user login unchanged. Depends on features `01`, `02`, `03`, and `05`.

## Cached twin lookup and persistence

| | |
| --- | --- |
| SWR delta-sync cooldown | `24` hours (`syncedAt` older than `24` hours triggers background delta sync) |
| Sync lock duration | `5` minutes (prevents duplicate concurrent upstream fetches for the same twin) |
| Inactive cleanup threshold | `20` days (`lastAccessedAt` older than `20` days for non-featured twins) |

| Condition | Result |
| --- | --- |
| Requested twin exists in persistent cache (fresh or stale) | Serves the stored twin profile and opening tree immediately without waiting on Lichess or Chess.com, updates `lastAccessedAt`, increments `playCount` at most once per 30 minutes per IP for that twin, and unlocks **Start game** as soon as Maia-3 is ready. |
| Cached twin is served and `syncedAt` is older than `24` hours and not sync-locked | Schedules a background delta sync after the response is sent that fetches only qualifying games newer than `lastGameAt`, applies elapsed recency decay to the existing opening tree, merges the new games into the opening tree and metadata, and updates Postgres and Storage. |
| Requested twin is not in persistent cache | Runs feature `01`'s live progressive stream (initial 200 games fast, remaining games up to 2,500 in the background). When the stream finishes with at least 100 games, the server builds the twin profile from those games and saves metadata to Postgres and the gzipped opening tree to Storage. Clients cannot submit a profile. |
| Client finishes Stockfish blunder-rate calibration for a non-featured twin whose cached blunder profile is unmeasured | Persists a validated measured blunder profile. `blunderRate` must be inside `0..1`, `acpl` and `sampleMoves` must be inside the calibration bounds, and tolerance / penalty / retention are recomputed on the server from the stored target Elo. Featured twins ignore client calibration writes. |
| Cached twin is loaded on `/play` | Live checklist displays `<N> games cached` (checked) and `Twin calibrated` (checked) when a measured blunder profile is already stored (or runs Stockfish calibration only if unmeasured). |

## Featured twins directory on `/`

| | |
| --- | --- |
| Seed roster size | `50` curated famous chess players and streamers across `Chess.com` and `Lichess` |
| Initial visible cards | `8` (ordered by featured rank / play count) |
| Expand button label | **Show all** (toggles to **Show fewer**) |
| Search placeholder | `Search featured players...` |
| Platform filter options | `All` (default), `Chess.com`, `Lichess` |
| Rating tier filter options | `All` (default), `2200+`, `1600–2199`, `<1600` |

| Condition | Result |
| --- | --- |
| Persistent cache is configured and contains featured twins | Loads featured twins from Supabase and displays up to `8` matching cards with search, **Platform** filter, **Rating tier** filter, and a **Show all** button whenever more than `8` twins match. |
| Filters or search match `0` featured twins | Displays `No featured twins match your filters.` with a **Reset filters** button. |
| Supabase credentials are not configured or featured query fails | Falls back cleanly to feature `05`'s built-in 4 featured presets (`Hikaru`, `GothamChess`, `EricRosen`, `thibault`) without error. |

## Daily cleanup cron

| Condition | Result |
| --- | --- |
| Request arrives at the cleanup cron endpoint with a valid `CRON_SECRET` Bearer token | Deletes all non-featured twins (`isFeatured = false`) whose `lastAccessedAt` is older than `20` days along with their opening-tree objects in Storage, and returns the deleted count. |
| Request arrives without a valid `CRON_SECRET` Bearer token (or `CRON_SECRET` is unset) | Rejects with HTTP `401`. |
| Cleanup runs when Supabase credentials are not configured | Returns HTTP `200` with `0` deletions and `skipped: true`. |

## Offline, accounts, and access

| State | Result |
| --- | --- |
| Signed-out visitor | Full access to cached twins, featured directory, and live fallback lookups with no login required. |
| Supabase env vars unset (local dev or CI) | Gracefully falls back to feature `01` live streaming and feature `05`'s 4 built-in featured presets with no errors. |
| Offline browser | Out of this feature; deferred to client-side IndexedDB / offline support. |

## Abuse limits

| Route | Limit |
| --- | --- |
| `POST /api/ingestion` | `8` requests / minute / IP, and `8` / 10 minutes for the same username pair |
| `GET /api/twins` | `30` requests / minute / IP. `play_count` increments at most once / 30 minutes / IP / twin |
| `PATCH /api/twins/calibration` | `10` requests / minute / IP, and `4` / hour / IP / twin |
| `GET /api/twins/featured` | `120` requests / minute / IP |
| `GET /api/cron/cleanup` | `30` requests / minute / IP, then `CRON_SECRET` |
| `POST /api/twins` | Closed (`405`). Profiles are saved only by the ingestion route, delta sync, and the seed script |

Limits are enforced in the Route Handler. When `public.bump_rate_limit` exists, counts are shared across instances. Otherwise each instance keeps its own window. `public.twins` and `public.api_rate_limits` have row level security forced on, no policies, and no grants for `anon` or `authenticated`.

## Out of this feature

- User accounts, OAuth login, or per-user private saved games.
- Upstash Redis hot cache.
- Client-side IndexedDB caching and offline gameplay.
- Modal LoRA fine-tuned adapter storage and inference.
