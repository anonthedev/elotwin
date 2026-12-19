# Plan

Implements public Lichess and Chess.com game ingestion behind a Next.js Route Handler that streams NDJSON batches to a barebones client form on `/`. Reuses `src/app/layout.tsx`, `src/app/globals.css`, and `next.config.ts`. Leaves `cacheComponents` and `partialPrefetching` in `next.config.ts` unchanged and installs `chessops` plus `vitest` (`"test": "vitest run"` in `package.json` and `vitest.config.mts`).

## Domain types, normalization, and filtering

- `src/lib/ingestion/types.ts` — Defines `Platform` (`"lichess" | "chesscom"`), `TimeClass` (`"bullet" | "blitz" | "rapid" | "classical"`), `GameResult` (`"win" | "loss" | "draw"`), `NormalizedGame`, `PlatformErrorCode` (`"not_found" | "rate_limited" | "upstream_error"`), `PlatformWarning`, `IngestionStreamEvent` (`"initial" | "batch" | "warning" | "notice" | "error" | "done"`), and `IngestionRequest`.
- `src/lib/ingestion/messages.ts` — Pure copy builders for the exact strings in `requirements.md`: empty-input error, platform 404/429/upstream errors, partial dual-account warning, all-time lookback notice, `< 100` games error, and `Loaded <N> games` / `Loaded <N> games (syncing more...)` status lines.
- `src/lib/ingestion/normalize.ts` — Pure functions using `chessops` (`parsePgn`, `makeUci`, `startingPosition`) to parse Lichess NDJSON records and Chess.com monthly archive game objects into `NormalizedGame`:
  - Extracts `movesUci` from standard-chess games and rejects variants or unparseable PGNs.
  - Parses `[%clk H:MM:SS(.d)]` comments into `clocksSeconds` (in seconds) or `null` when absent.
  - Discards raw PGN strings from output objects.
  - Maps target player color (case-insensitive username match), `playerElo`, `opponentElo`, `result`, `timeControl`, and `timeClass` (mapping Chess.com `daily` and Lichess `correspondence` / `ultrabullet` to excluded classes).
- `src/lib/ingestion/filter.ts` — Pure decision functions and constants:
  - Constants: `INITIAL_BATCH_CAP = 200`, `TOTAL_GAME_CAP = 2500`, `MIN_REQUIRED_GAMES = 100`, `MIN_PLIES = 10`, `LOOKBACK_MONTHS = 24`.
  - `isWithinLookback(playedAt, nowMs)` enforcing the 24-month cutoff (bypassed when the all-time lookback fallback activates).
  - `selectGamesByTier(games, nowMs, { ignoreLookback })` evaluating Tier 1 (rated `blitz`/`rapid`/`classical`), expanding to Tier 2 (adding casual `blitz`/`rapid`/`classical`) when Tier 1 `< 200`, and expanding to Tier 3 (adding rated `bullet` then casual `bullet`) when Tiers 1 + 2 `< 200`.
  - `dedupeAndOrderGames(games, cap)` deduplicating by `${platform}:${id}`, sorting newest-first by `playedAt`, and capping at `cap`.
  - `buildInitialBatch(chesscomGames, lichessGames)` taking up to `200` qualifying games from Chess.com first and filling any remaining slots up to `200` from Lichess.

## Upstream adapters and server proxy

- `src/lib/ingestion/lichess.ts` — Server-side Lichess NDJSON client calling `https://lichess.org/api/games/user/{username}` with `Accept: application/x-ndjson`, `pgnInJson=true`, `clocks=true`, `perfType=blitz,rapid,classical,bullet`, and `since=<24moMs>` (or `until=<24moMs>` during the all-time lookback fallback). Attaches `Authorization: Bearer ${process.env.LICHESS_TOKEN}` when `LICHESS_TOKEN` is set and omits it when unset. Maps HTTP 404 to `not_found`, HTTP 429 to `rate_limited`, and HTTP 5xx/timeouts/parse failures to `upstream_error`.
- `src/lib/ingestion/chesscom.ts` — Server-side Chess.com client calling `https://api.chess.com/pub/player/{username}/games/archives` and iterating monthly archive URLs newest-first within the 24-month window (or older archives when the all-time lookback fallback activates). Sends `User-Agent: ${process.env.CHESSCOM_USER_AGENT || "EloTwin/0.1"}`. Maps HTTP 404, 429, and 5xx/timeouts/parse failures to `PlatformErrorCode`.
- `src/app/api/ingestion/route.ts` — `POST` Route Handler accepting `{ lichessUsername?: string, chesscomUsername?: string }`:
  - Validates trimmed inputs and returns HTTP 400 with the empty-input message when both are blank.
  - Fetches initial candidate games within the 24-month window (prioritizing Chess.com first for the initial `200` when both usernames are provided, filling shortfalls from Lichess), applies Tier 1 → Tier 2 → Tier 3 selection, expands to all-time games if the 24-month window yields `< 100` qualifying games, emits any partial-failure `warning` event when one of two platforms fails, emits an `error` event and closes if both platforms fail or final all-time combined count `< 100`.
  - Streams NDJSON `initial`, `batch`, `warning`, `error`, and `done` events over a `ReadableStream` until `2500` combined qualifying games are delivered or upstream archives are exhausted.

## Barebones UI

- `src/app/page.tsx` — Replaces the starter page with a Server Component that computes `const showDebugOutput = process.env.NODE_ENV !== "production"` and renders `<IngestionForm showDebugOutput={showDebugOutput} />`.
- `src/components/IngestionForm.tsx` — Client Component rendering **Lichess username**, **Chess.com username**, **Load games** (disabled and labeled **Loading...** during initial batch), error display, partial-failure warning display, progress line (`Loaded <N> games (syncing more...)` and `Loaded <N> games`), and the normalized game JSON preview only when `showDebugOutput` is `true`. Uses `AbortController` to cancel any in-flight stream when a new lookup is submitted.

## Tests

Unit tests live under `src/lib/ingestion/__tests__/` and run via `pnpm test` (`vitest run`):

- Normalizes a valid Lichess NDJSON game into `NormalizedGame` with `movesUci`, `clocksSeconds`, player perspective fields, and no raw PGN.
- Normalizes a valid Chess.com archive game into `NormalizedGame` with `movesUci`, `clocksSeconds`, player perspective fields, and no raw PGN.
- Sets `clocksSeconds` to `null` when `[%clk]` annotations are absent.
- Excludes variants (non-standard rules), `ultrabullet`, `correspondence`/`daily`, games older than 24 months, and games with fewer than 10 plies.
- Selects only Tier 1 (rated `blitz`/`rapid`/`classical`) when at least 200 Tier 1 games qualify.
- Expands to Tier 2 (adds casual `blitz`/`rapid`/`classical`) when Tier 1 has fewer than 200 games.
- Expands to Tier 3 (adds rated `bullet` before casual `bullet`) when Tiers 1 and 2 have fewer than 200 games.
- Prioritizes Chess.com for the initial 200 games and fills the remaining slots up to 200 from Lichess when both accounts are provided.
- Deduplicates games by `(platform, id)`, sorts newest-first, and enforces the 2,500 combined cap.
- Expands from the 24-month window to all-time games with the all-time lookback notice when fewer than 100 qualifying games exist in the last 24 months, and rejects with the exact `< 100` error copy only if all-time combined games remain under 100.
- Attaches `Authorization: Bearer` to Lichess requests when `LICHESS_TOKEN` is set and omits it when unset.
- Sends `User-Agent` from `CHESSCOM_USER_AGENT` (or `EloTwin/0.1` when unset) on Chess.com requests.
- Maps HTTP 404, 429, and 5xx responses from Lichess and Chess.com to exact user-facing error messages and partial dual-account warnings.
- Continues streaming from the surviving platform with a warning when one of two accounts fails, and errors if the surviving platform finishes under 100 games.
- Returns the empty-input error when both usernames are blank or whitespace.

Desktop Chrome proofs (not unit tests) cover live Lichess and Chess.com network streaming on `/`, button disabled/**Loading...** state transitions, progressive `Loaded <N> games (syncing more...)` to `Loaded <N> games` updates, visible error/warning banners, stream cancellation on re-submit, and showing vs. hiding the normalized output preview in development vs. production builds.
