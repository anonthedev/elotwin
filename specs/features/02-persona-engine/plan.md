# Plan

Adds the in-browser Persona Engine under `src/lib/persona/` and `src/workers/`, wired into a barebones move-testing harness below feature `01`'s lookup form on `/`. Reuses `NormalizedGame` from `src/lib/ingestion/types.ts` and `chessops`. Leaves feature `01`'s API route (`src/app/api/ingestion/route.ts`), ingestion filters, and `next.config.ts` flags unchanged. Installs `maia3-js`, `onnxruntime-web`, and `stockfish` (lite single-threaded WASM).

## Pure persona domain logic

- `src/lib/persona/types.ts` — Defines `MaiaModelVariant` (`"5m" | "23m"`), `MoveSource` (`"Opening + Maia" | "Maia + Guardrail" | "Endgame Stockfish"`), `OpeningTree`, `OpeningNode`, `StyleProfile`, `BlunderProfile`, `ClockProfile`, `PersonaProfile`, `CandidateScore`, `MoveDecision`, and `EngineAvailability`.
- `src/lib/persona/messages.ts` — Exact user-facing copy builders matching `requirements.md`: Maia load error, Stockfish load warning, invalid position input error, `Estimating...`, and `<X>%`.
- `src/lib/persona/elo.ts` — Piecewise Chess.com-to-Lichess rating conversion table and `computeTargetElo(games, nowMs)` computing the `180`-day recency-weighted median of converted `playerElo` values clamped to `[600, 2600]`.
- `src/lib/persona/position.ts` — Pure `chessops` parser `parsePositionInput(input)` accepting either a FEN string or a space-separated UCI move sequence from the starting position, returning normalized 4-field FEN (`board turn castling ep`), full FEN, ply count, total piece count (including kings), active turn, and legal UCI moves.
- `src/lib/persona/opening-tree.ts` — Pure opening-tree builder and Bayesian blender:
  - Constants: `MAX_OPENING_PLY = 30`, `RECENCY_HALF_LIFE_DAYS = 180`, `OPENING_WEIGHT_FLOOR = 0.25`, `BAYESIAN_ALPHA = 3`, `BAYESIAN_ALPHA_LOW_ELO = 4.5`, `BAYESIAN_ALPHA_HIGH_ELO = 2.0`, `MIN_TREE_WEIGHT = 0.25`, `SESSION_REPEAT_DECAY = 0.35`.
  - `buildOpeningTree(games, nowMs)` builds separate `white` and `black` maps keyed by 4-field FEN up to ply `30` using mean-normalized floored recency weights (`0.25 + 0.75 * 0.5^(ageDays / 180)` scaled to mean `1.0`).
  - `applySessionAntiRepeat(nodeCounts, sessionPlays)` multiplies move weights by `0.35^timesPlayed`.
  - `computeBayesianAlpha(targetElo)` interpolates `alpha` from `4.5` (`<= 800`) down to `2.0` (`>= 2200`) with default `3`, and `blendOpeningWithMaia(nodeCounts, maiaProbs, ply, targetElo)` applies `(count + alpha * P_maia) / (N + alpha)` when `ply <= 30` and `N >= 0.25`, returning raw `maiaProbs` otherwise.
- `src/lib/persona/style.ts` — Pure `chessops` style extractor and candidate nudger:
  - Constant: `STYLE_NUDGE_LIMIT = 0.08` (multiplicative clamp `[0.92, 1.08]`).
  - `extractStyleProfile(games)` computes sharp aggression (checks, captures, pawn advances into the opponent's half), queen-trade rate, castling side shares (`O-O`, `O-O-O`, uncastled), and castling timing shares (early `<= ply 16` vs late `> ply 16`).
  - `applyStyleNudge(position, candidates, style)` multiplies each candidate weight by a calibrated factor relative to empirical baselines clamped to `[0.92, 1.08]` and renormalizes, skipped on opening-tree hits in `engine-client.ts`.
- `src/lib/persona/guardrail.ts` — Pure Stockfish guardrail math and sampling:
  - Constants: `LIVE_EVAL_DEPTH = 10`, `LIVE_TOP_CANDIDATES = 8`, `CALIBRATION_GAMES = 20`, `CALIBRATION_DEPTH = 8`, `CALIBRATION_MIN_PLY = 17`, `CALIBRATION_MAX_PLY = 60`, `BLUNDER_CP_THRESHOLD = 200`, `ENDGAME_MAX_PIECES = 7`, `FORCED_MATE_MAX_MOVES = 3`, `FORCED_MATE_MIN_ELO = 1200`.
  - `cpToWinProb(cp)` (`1 / (1 + 10^(-cp / 400))`), `estimateInitialBlunderProfile(targetElo)`, and `summarizeBlunderCalibration(evals)`.
  - `applySoftFilter(candidates, evals, bestScoreCp, blunderProfile)` down-weights moves whose `wpLoss > wpTolerance` by `max(minRetention, exp(-(wpLoss - wpTolerance) / wpPenaltyScale))` and re-weights relative to the smallest-`wpLoss` Maia candidate when all candidates exceed `wpTolerance`.
  - `shouldUseEndgameTakeover(pieceCount, forcedMateIn)` and `eloToSkillLevel(targetElo)` (`clamp(round((targetElo - 600) / 100), 1, 20)`).
  - `sampleWithTemperature(candidates, temperature, rng)` applies `P_i^(1 / T)` weighted sampling.
- `src/lib/persona/clock.ts` — Pure clock profile extractor and delay sampler:
  - Constants: `MIN_THINK_MS = 1000`, `MAX_THINK_MS = 4000`, `JITTER_RATIO = 0.2`, opening `1`–`16`, middlegame `17`–`60`, endgame `61+`, null-clock fallbacks (`[1000, 1500]`, `[1500, 2800]`, `[1200, 2200]`).
  - `extractClockProfile(games)` parses time-control increments and `max(0, prevPlayerClock - currPlayerClock + incrementSeconds)` per phase.
  - `sampleThinkDelayMs(clockProfile, ply, rng)` maps the phase median into `[1000, 4000]` ms with `±20%` jitter, clamped to `[1000, 4000]`.
- `src/lib/persona/assets.ts` — Asset URL resolution (`process.env.NEXT_PUBLIC_ASSETS_BASE_URL` for Cloudflare R2, falling back to local `/models` and `/engines`), Cache API helpers (`CACHE_NAME = "elotwin-models-v1"`), and `localStorage` persistence for `elotwin:maia-model` (`"5m"` default) and `elotwin:temperature` (`0.85` default, clamped `[0.2, 1.5]`).

## Browser Web Workers and engine coordinator

- `src/workers/maia.worker.ts` — Loads `maia3-js` and `onnxruntime-web` with the selected `5m` or `23m` ONNX model fetched through Cache API (`elotwin-models-v1`), prefers WebGPU when available (verified with a 1-position warmup probe) with automatic fallback to WASM SIMD, and returns legal candidate move probabilities for `(fen, targetElo)`.
- `src/workers/stockfish.worker.ts` — Loads `stockfish` lite single-threaded WASM through Cache API (`elotwin-models-v1`), handles depth-`10` candidate evaluation (top `8` Maia moves + best score / forced mate detection), endgame move selection with UCI `Skill Level`, and interruptible background depth-`8` calibration over up to `20` recent games (plies `17`–`60`).
- `src/lib/persona/engine-client.ts` — Manages worker lifecycles, session anti-repeat map (`(color, fen4, moveUci) -> count`), persona rebuilds when feature `01` streams additional batches, Maia load failure error state, and Stockfish load failure warning + degraded no-guardrail mode.

## Barebones UI harness

- `src/components/PersonaHarness.tsx` — Client Component rendered below feature `01`'s lookup form when loaded game count `>= 100`. Displays **Target Elo**, **Opening positions**, **Style profile**, **Blunder rate** (`Estimating...` then `<X>%`), **Engine model** (`5m (Fast)` / `23m (Stronger)`), **Temperature** (`0.2`–`1.5`, step `0.05`, default `0.85`), **Position (FEN or UCI moves)**, **Twin plays as** (`White` / `Black`, default `Black`), **Pick move** / **Thinking...**, **Reset session**, move readout (`UCI`, source, `<N> ms`, and top candidate probabilities), Maia error banner, and Stockfish warning banner.
- `src/components/IngestionForm.tsx` — Passes loaded `NormalizedGame[]` into `<PersonaHarness />` once `>= 100` games are loaded without altering feature `01`'s ingestion behavior.

## Tests

Unit tests live under `src/lib/persona/__tests__/` and run via `pnpm test` (`vitest run`):

- Converts Chess.com ratings to Maia-3's Lichess Elo scale, computes the recency-weighted median target Elo, and clamps to `600`–`2600`.
- Builds separate `white` and `black` opening trees up to ply `30` keyed by 4-field FEN (merging transpositions) with mean-normalized floored `180`-day recency weights.
- Applies Elo-adaptive Bayesian smoothing (`4.5` at `<= 800` Elo down to `2.0` at `>= 2200` Elo, default `3`) when `ply <= 30` and `N >= 0.25`, and returns unblended Maia-3 probabilities when `ply > 30` or `N < 0.25`.
- Applies `0.35^timesPlayed` session anti-repeat decay per `(color, fen4, moveUci)` and restores full weights after session reset.
- Extracts sharp aggression, queen-trade rate, castling side, and castling timing (`<= ply 16` vs `> ply 16`) from normalized games and clamps style candidate nudges to `0.92x`–`1.08x` (`±8%`).
- Computes measured blunder rate (`cpLoss >= 200`) and ACPL from calibration evaluations and starts from Elo-estimated defaults before calibration completes.
- Soft-filters candidate probabilities using win-probability loss (`wpLoss`) above calibrated `wpTolerance` with a `minRetention` floor (guarding catastrophic blunders without forcing missed tactics), and re-weights relative to the least-bad Maia candidate when all exceed `wpTolerance`.
- Triggers endgame takeover at `<= 7` pieces or forced mate in `<= 3` moves, maps target Elo to UCI `Skill Level` (`1`–`20`), and enforces forced mate execution for `targetElo >= 1200`.
- Samples candidate moves using temperature-scaled probabilities (`P_i^(1 / T)`) across the `0.2`–`1.5` range.
- Extracts per-phase think times from `clocksSeconds`, maps them with `±20%` jitter clamped to `[1000, 4000]` ms, and falls back to phase defaults when `clocksSeconds` is `null`.
- Parses valid FEN strings and UCI move sequences and rejects invalid FENs or illegal UCI moves with the exact error copy.
- Reads and persists `elotwin:maia-model` (default `"5m"`) and `elotwin:temperature` (default `0.85`, clamped `0.2`–`1.5`), falling back to defaults on invalid stored values.
- Resolves asset URLs from `NEXT_PUBLIC_ASSETS_BASE_URL` when set and local `/models` and `/engines` paths when unset.
- Degrades to Opening Tree + Maia-3 + style nudging with the Stockfish warning when Stockfish fails, and blocks move generation with the Maia error when Maia-3 fails.

Desktop Chrome proofs (not unit tests) cover Web Worker execution of real Maia-3 ONNX (`5m` and `23m`) and Stockfish lite WASM assets, Cache API storage under `elotwin-models-v1`, `localStorage` persistence across reloads, live background blunder-rate transition (`Estimating...` to `<X>%`), session anti-repeat behavior across repeated clicks and **Reset session**, simulated Maia/Stockfish asset load failures, and visible move + top candidate probability readouts in both development and production builds.
