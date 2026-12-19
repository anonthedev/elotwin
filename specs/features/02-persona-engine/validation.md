# Validation

Tick a proof only after you have seen it. Then tick feature 02 on `specs/roadmap.md`.

Precondition: Feature `01` already works, `pnpm install` has completed, `pnpm dev` and `pnpm build && pnpm start` run locally, and Maia-3 (`5m` and `23m`) ONNX plus Stockfish lite WASM assets are hosted on the configured Cloudflare R2 bucket (`NEXT_PUBLIC_ASSETS_BASE_URL`) or local `public/` directories.

## Automated

Run `pnpm test`.

- [x] Converts Chess.com ratings to Maia-3's Lichess Elo scale, computes the recency-weighted median target Elo, and clamps to `600`–`2600`.
- [x] Builds separate `white` and `black` opening trees up to ply `30` keyed by 4-field FEN (merging transpositions) with mean-normalized floored `180`-day recency weights.
- [x] Applies Elo-adaptive Bayesian smoothing (`4.5` at `<= 800` Elo down to `2.0` at `>= 2200` Elo, default `3`) when `ply <= 30` and `N >= 0.25`, and returns unblended Maia-3 probabilities when `ply > 30` or `N < 0.25`.
- [x] Applies `0.35^timesPlayed` session anti-repeat decay per `(color, fen4, moveUci)` and restores full weights after session reset.
- [x] Extracts sharp aggression, queen-trade rate, castling side, and castling timing (`<= ply 16` vs `> ply 16`) from normalized games and clamps style candidate nudges to `0.92x`–`1.08x` (`±8%`).
- [x] Computes measured blunder rate (`cpLoss >= 200`) and ACPL from calibration evaluations and starts from Elo-estimated defaults before calibration completes.
- [x] Soft-filters candidate probabilities using win-probability loss (`wpLoss`) above calibrated `wpTolerance` with a `minRetention` floor (guarding catastrophic blunders without forcing missed tactics), and re-weights relative to the least-bad Maia candidate when all exceed `wpTolerance`.
- [x] Triggers endgame takeover at `<= 7` pieces or forced mate in `<= 3` moves, maps target Elo to UCI `Skill Level` (`1`–`20`), and enforces forced mate execution for `targetElo >= 1200`.
- [x] Samples candidate moves using temperature-scaled probabilities (`P_i^(1 / T)`) across the `0.2`–`1.5` range.
- [x] Extracts per-phase think times from `clocksSeconds`, maps them with `±20%` jitter clamped to `[1000, 4000]` ms, and falls back to phase defaults when `clocksSeconds` is `null`.
- [x] Parses valid FEN strings and UCI move sequences and rejects invalid FENs or illegal UCI moves with the exact error copy.
- [x] Reads and persists `elotwin:maia-model` (default `"5m"`) and `elotwin:temperature` (default `0.85`, clamped `0.2`–`1.5`), falling back to defaults on invalid stored values.
- [x] Resolves asset URLs from `NEXT_PUBLIC_ASSETS_BASE_URL` when set and local `/models` and `/engines` paths when unset.
- [x] Degrades to Opening Tree + Maia-3 + style nudging with the Stockfish warning when Stockfish fails, and blocks move generation with the Maia error when Maia-3 fails.

## In desktop Chrome

Fill these in when you run it.

- Chrome version:
- OS:
- Date:

- [ ] Loading a valid account (`>= 100` games) on `/` reveals the engine harness showing **Target Elo**, **Opening positions**, **Style profile**, and **Blunder rate** transitioning from `Estimating...` to `<X>%`.
- [ ] **Engine model** defaults to `5m (Fast)` and **Temperature** defaults to `0.85` (`0.2`–`1.5`, step `0.05`); changing both persists `elotwin:maia-model` and `elotwin:temperature` in `localStorage` across a page reload.
- [ ] First engine run caches the downloaded Maia-3 ONNX and Stockfish WASM files under Cache API `elotwin-models-v1` (verified in DevTools Application > Cache Storage), and subsequent loads reuse the cache.
- [ ] Clicking **Pick move** on the starting position (or a UCI opening sequence) disables the button as **Thinking...**, returns a legal UCI move sourced from `Opening + Maia`, shows a simulated think time between `1000 ms` and `4000 ms`, and displays top candidate probabilities.
- [ ] Picking moves repeatedly from the same opening position varies the twin's chosen moves via session anti-repeat decay, and clicking **Reset session** restores the initial opening weights.
- [ ] Entering a `<= 7`-piece endgame FEN returns a legal move sourced from `Endgame Stockfish`.
- [ ] Entering an invalid FEN or illegal UCI move sequence displays `Enter a valid FEN or UCI move sequence.` without running inference.
- [ ] Blocking the Stockfish WASM URL in DevTools Network shows `Stockfish failed to load. The twin will still play, but may not replicate the player accurately enough.` while **Pick move** still generates moves.
- [ ] Blocking the Maia-3 ONNX URL in DevTools Network shows `Could not load the Maia-3 engine. Move generation is unavailable.` and disables **Pick move**.
- [ ] Running `pnpm build && pnpm start` still displays top candidate probabilities in the move readout after picking a move.

## Record

Write which proofs failed, and any browser/OS details, if any box above stays open.
