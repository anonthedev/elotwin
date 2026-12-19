# 02 Persona engine

Builds an in-browser chess persona from the normalized games loaded by feature `01`, selects twin moves inside Web Workers by combining a personal opening tree, Maia-3 ONNX inference, style nudging, session anti-repeat decay, a calibrated Stockfish lite WASM guardrail, and simulated clock pacing, and exposes a barebones move-testing harness on `/`. Leaves feature `01`'s game ingestion rules and copy unchanged, and leaves out an interactive chess board, persistent server storage, and offline handling. Depends on feature `01`.

## Barebones engine harness on `/`

The harness appears on `/` below the feature `01` lookup form once at least `100` qualifying games load, and updates automatically when background game batches finish streaming.

| | |
| --- | --- |
| Summary fields | **Target Elo**, **Opening positions**, **Style profile**, **Blunder rate** |
| Blunder rate while background calibration runs | `Estimating...` |
| Blunder rate once calibration finishes | `<X>%` |
| Position input label | **Position (FEN or UCI moves)** |
| Position input default | `e2e4` (Black to move, matching default **Twin plays as** `Black`; switches to starting position FEN when toggled to `White`) |
| Side selector label | **Twin plays as** |
| Side selector options | `White`, `Black` (default `Black`) |
| Pick button label | **Pick move** |
| Pick button while thinking | **Thinking...** (disabled) |
| Reset button label | **Reset session** |

| Condition | Result |
| --- | --- |
| User clicks **Pick move** with a valid FEN or UCI move sequence whose turn matches **Twin plays as** | Disables **Pick move** as **Thinking...**, computes the twin move, and displays the chosen UCI move, source (`Opening + Maia`, `Maia + Guardrail`, or `Endgame Stockfish`), simulated think time (`<N> ms`), and top candidate probabilities. |
| User clicks **Pick move** with a valid position whose turn does not match **Twin plays as** | Displays `Position is <Turn> to move. Switch Twin plays as to <Turn> or enter a <TwinSide>-to-move position.` and runs no engine inference. |
| User clicks **Pick move** with an invalid FEN or illegal/unparseable UCI move sequence | Displays `Enter a valid FEN or UCI move sequence.` and runs no engine inference. |
| User clicks **Reset session** | Clears session anti-repeat history so previously played twin moves return to their undecayed opening tree weights. |
| Maia-3 fails to load | Displays `Could not load the Maia-3 engine. Move generation is unavailable.` and disables **Pick move**. |
| Stockfish fails to load while Maia-3 loads | Displays warning `Stockfish failed to load. The twin will still play, but may not replicate the player accurately enough.` and continues generating moves with the opening tree, Maia-3, and style nudging without the Stockfish guardrail or blunder calibration. |

## Engine model and temperature controls

| | |
| --- | --- |
| Label | **Engine model** |
| Options | `5m (Fast)` (`5m`), `23m (Stronger)` (`23m`) |
| Default | `5m` |
| Stored key | `elotwin:maia-model` |

| | |
| --- | --- |
| Label | **Temperature** |
| Range and step | `0.2` to `1.5`, step `0.05` |
| Default | `0.85` |
| Stored key | `elotwin:temperature` |

| Condition | Result |
| --- | --- |
| User changes **Engine model** | Persists the selected variant under `elotwin:maia-model` and loads that Maia-3 ONNX model for subsequent moves. |
| User adjusts **Temperature** | Persists the clamped value under `elotwin:temperature` and applies it to weighted random sampling on subsequent moves. |
| Stored values are missing or invalid | Falls back to `5m` and `0.85`. |

## Target Elo and opening tree

- Target Elo uses a piecewise Chess.com-to-Lichess conversion table on Chess.com games so all games sit on Maia-3's Lichess Elo scale, computes the recency-weighted median of `playerElo` across games with a non-null rating, and clamps the result to `600`–`2600`.
- The **Target Elo** summary displays the player's raw recency-weighted platform rating alongside the Lichess/Maia scale value (for example, `520 Chess.com (905 Lichess / Maia scale)` for Chess.com-only profiles, `<N> Lichess` for Lichess-only profiles, or `<C> Chess.com / <L> Lichess (<T> Maia scale)` when both platforms are present).
- Opening trees split strictly by `playerColor` into separate `white` and `black` trees.
- Opening trees record moves up to ply `30` (15 full moves), keyed by 4-field FEN (`board turn castling ep`) to merge transpositions.
- Each game receives a floored exponential recency weight `0.25 + 0.75 * 0.5^(ageDays / 180)` based on `playedAt` relative to build time, normalized across the loaded games to mean `1.0` so recent games weigh up to 4x more than older games without collapsing total opening counts for players using older all-time games.
- When the current ply is `<= 30` and the position's total weighted count `N >= 0.25`, each move's probability blends the opening tree with Maia-3 using Elo-adaptive Bayesian smoothing `(count + alpha * P_maia) / (N + alpha)`, where `alpha` linearly interpolates from `4.5` at `<= 800` Elo down to `2.0` at `>= 2200` Elo (default `3` when Elo is omitted).
- When the current ply is `> 30` or `N < 0.25`, move selection uses Maia-3 probabilities without opening tree blending.
- Session anti-repeat decay multiplies a move's effective opening tree count for `(color, fen4, moveUci)` by `0.35^timesPlayed` within the current browser session, resetting on page reload or when **Reset session** is clicked.
- Move selection samples from the final candidate distribution via temperature-scaled weighted random sampling (`P_i^(1 / T)` normalized) using the user's **Temperature** setting.

## Style nudging

Four style dimensions are extracted from the loaded games and summarized under **Style profile**:

- Aggression: frequency of sharp moves (checks, captures, and pawn advances into the opponent's half of the board).
- Queen-trade rate: frequency of queen exchanges when queens are on the board.
- Castling side: distribution across kingside (`O-O`), queenside (`O-O-O`), and uncastled games.
- Castling timing: share of early castling (`<= ply 16`) versus late castling (`> ply 16`).

Outside opening-tree hits, candidate moves from Maia-3 receive a calibrated multiplicative weight adjustment aligned with how closely each candidate matches the player's style profile relative to empirical baselines, clamped to `0.92x`–`1.08x` (`±8%`) before renormalization; opening-tree hits skip style nudging so empirical opening frequencies stay undistorted.

## Stockfish guardrail and blunder calibration

- Initial blunder tolerance starts from a target-Elo estimate so the twin is immediately playable once games load.
- A background Stockfish calibration pass evaluates middlegame moves (plies `17`–`60`) across up to `20` of the player's most recent games at depth `8` to measure actual blunder rate (share of moves with centipawn loss `>= 200`) and average centipawn loss, updating **Blunder rate** from `Estimating...` to `<X>%` when complete.
- During live move generation outside endgame takeover, Stockfish evaluates Maia-3's top `8` candidates at depth `10` and converts centipawn scores into expected win probability `W(cp) = 1 / (1 + 10^(-cp / 400))`.
- Candidates whose win-probability loss (`wpLoss = max(0, W(best) - W(move))`) exceeds the player's Elo- and blunder-rate-calibrated tolerance `wpTolerance` (guarding only catastrophic win-probability blunders for lower-Elo twins) are smoothly down-weighted by `max(minRetention, exp(-(wpLoss - wpTolerance) / wpPenaltyScale))` so missed sharp tactics do not force low-probability engine combos.
- If every Maia-3 candidate exceeds `wpTolerance`, penalties are measured relative to the least-bad Maia-3 candidate's `wpLoss` with the same `minRetention` floor rather than collapsing deterministically to a single move.
- Endgame takeover hands move selection to Stockfish (`Endgame Stockfish`) when total pieces on the board (including kings) are `<= 7` or Stockfish detects a forced mate in `<= 3` moves for the twin.
- In endgame takeover, Stockfish plays with UCI `Skill Level` set to `clamp(round((targetElo - 600) / 100), 1, 20)`, except that twins with `targetElo >= 1200` always execute detected forced mates in `<= 3` moves.

## Simulated clock pacing

- For games where `clocksSeconds` is non-null, per-ply think time is computed as `max(0, prevPlayerClock - currPlayerClock + incrementSeconds)` and bucketed into opening (plies `1`–`16`), middlegame (plies `17`–`60`), and endgame (plies `61+`).
- Each phase's median think time maps into the `[1000, 4000]` ms playable range with `±20%` random jitter, clamped strictly between `1000` ms and `4000` ms.
- When no loaded games contain `clocksSeconds`, simulated think time falls back to phase ranges within `[1000, 4000]` ms: opening `1000`–`1500` ms, middlegame `1500`–`2800` ms, and endgame `1200`–`2200` ms.

## Offline, accounts, and access

| State | Result |
| --- | --- |
| Signed-out visitor | Full access to persona building, model switching, temperature control, and move generation. |
| Model and WASM asset caching | Downloads ONNX and Stockfish WASM assets from the configured asset host and caches them in browser Cache API under `elotwin-models-v1`. |
| Maia-3 engine unavailable | Shows `Could not load the Maia-3 engine. Move generation is unavailable.` and blocks move generation. |
| Stockfish engine unavailable | Shows `Stockfish failed to load. The twin will still play, but may not replicate the player accurately enough.` and continues without guardrail or blunder calibration. |
| Offline browser | Out of this feature; deferred to a later feature. |

## Out of this feature

- Interactive chess board, drag-and-drop play loop, game clock UI, and full game state management.
- Persistent storage of opening trees, persona metadata, or hot caches in a database or object store.
- Offline detection and guaranteed offline playback.
- Accuracy benchmark tool.
- On-demand GPU LoRA fine-tuning.
