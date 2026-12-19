# Plan

Extends the existing Stockfish Web Worker (`src/workers/stockfish.worker.ts`) and `PersonaEngineController` (`src/lib/persona/engine-client.ts`) with single-position and full-game `depth 12` analysis, adds pure post-game review math (`src/lib/review/`) and opening prep / ECO lookup helpers (`src/lib/prep/`), adds arrow-drawing support (`drawable.autoShapes`) to `ChessBoard.tsx`, integrates on-demand review and `?moves=<uci-csv>` pre-loaded lines into `PlayView.tsx` and `src/lib/game/store.ts`, and adds the `/prep` route (`src/app/prep/page.tsx` + `src/components/PrepView.tsx`). Reuses `src/lib/persona/opening-tree.ts` (`MAX_OPENING_PLY`, `MIN_TREE_WEIGHT`), `src/lib/persona/guardrail.ts` (`cpToWinProb`), `src/lib/game/rules.ts`, `src/lib/game/store.ts`, and `src/components/ChessBoard.tsx`. Must not change `src/lib/bench/`, `scripts/bench.mts`, `supabase/migrations/`, database or Storage schemas, feature `01` ingestion filtering, or active timed game rules (no eval hints during live games, no takebacks).

## Bundled ECO opening dataset and prep helpers

- `src/lib/prep/eco.ts` — Compact bundled ECO opening lookup table keyed by 4-field FEN (`fen4`) covering major standard opening lines (`A00`–`E99`, ~400–600 canonical lines built from standard ECO PGN/UCI sequences at module init or precomputed map) plus pure lookup functions: `lookupOpeningByMoves(moves: MoveRecord[] | string[])` returning the deepest matching `{ eco: string; name: string; ply: number } | null` and `isBookPosition(fen4: string)` for ECO book detection.
- `src/lib/prep/repertoire.ts` — Pure opening-tree exploration and drill helpers:
  - `getTwinBookMoves(tree: OpeningTree, color: PlayerColor, fen4: string, fen: string, ply: number)`: returns sorted `RepertoireMoveEntry[]` (`uci`, `san`, `from`, `to`, `weight`, `share`, `ecoName`) when `ply <= MAX_OPENING_PLY` and `node.totalWeight >= MIN_TREE_WEIGHT`, or empty array when out of book.
  - `pickTwinDrillMove(entries: RepertoireMoveEntry[], mode: DrillReplyMode, rng?: () => number)`: selects either highest-weight move (`mainline`) or weight-proportional sample (`weighted`).
  - `buildBookArrows(entries: RepertoireMoveEntry[], maxArrows = 3)`: produces `ChessBoardArrow[]` (`orig`, `dest`, `brush`, `modifiers.lineWidth`) scaled by move frequency share.
  - `buildPrepUrl(chesscom?: string, lichess?: string)`: builds `/prep?chesscom=...&lichess=...`.
  - `readStoredDrillReplyMode()` / `writeStoredDrillReplyMode(mode)` using `localStorage` key `elotwin:drill-reply-mode` (default `"weighted"`).

## Pure post-game review engine

- `src/lib/review/types.ts` — Pure types: `MoveClassification` (`"book" | "best" | "good" | "inaccuracy" | "mistake" | "blunder"`), `PlyEvalInput` (`ply`, `uci`, `san`, `fenBefore`, `fenAfter`, `fen4Before`, `fen4After`, `moverColor`, `bestMoveUci`, `bestMoveSan`, `bestScoreCpBefore`, `playedScoreCpBefore`, `mateInBefore`, `evalCpWhiteAfter`, `mateInWhiteAfter`), `AnalyzedMove`, `SideReviewSummary`, and `GameReviewResult`.
- `src/lib/review/analysis.ts` — Pure classification and summary math:
  - `REVIEW_DEPTH = 12`, `BOOK_MAX_PLY = 20`.
  - `classifyMove({ ply, uci, bestMoveUci, wpLoss, isBook })`: implements exact thresholds (`Book`, `Best <= 0.01` or top move, `Good <= 0.05`, `Inaccuracy <= 0.10`, `Mistake <= 0.20`, `Blunder > 0.20`).
  - `computeMoveAccuracy(wpLoss, classification)`: `100` for `Book`, else `clamp(103.1668 * exp(-0.04354 * (wpLoss * 100)) - 3.1669, 0, 100)`.
  - `buildGameReviewSummary(plyInputs, openingTree, twinColor, ecoLookup)`: computes per-ply `AnalyzedMove[]`, White/Black `SideReviewSummary` (accuracy rounded to 1 decimal, counts per classification), and detected ECO opening name.
  - `formatEvalScore(evalCpWhite, mateInWhite)` (`+1.4`, `-0.8`, `M3`, `-M2`, `0.0`) and `evalToBarPercent(evalCpWhite, mateInWhite)` (maps score to `0–100%` White bar fill).

## Stockfish worker and engine client extensions

- `src/workers/stockfish.worker.ts` — Adds `analyzePosition` (returns `{ bestMove, bestScoreCp, forcedMateIn, evalCpByUci }` for a single FEN + optional `playedMoveUci` at `depth`) and `analyzeGame` (iterates positions sequentially with per-ply `reviewProgress` streaming messages and generation-counter cancellation via `cancelReview`) without disrupting `evaluateCandidates`, `pickEndgameMove`, or `calibrate`.
- `src/lib/persona/engine-client.ts` — Extends `StockfishBackend` and `PersonaEngineController` with `analyzePosition(fen, playedMoveUci, depth)`, `analyzeGame(jobs, depth, onProgress)`, and `cancelReview()`, plus a lightweight Stockfish-only initializer `initStockfishOnly()` so `/prep` Book Drill can use Stockfish without having to download/initialize Maia-3 ONNX weights.

## Pre-loaded opening lines in game rules and store

- `src/lib/game/rules.ts` — Adds `createGameStateFromUciMoves(uciMoves: string[])` (validates and replays UCI moves from `STARTPOS_FEN`, returning `{ state, valid }` so invalid move lists are rejected cleanly), extends `parsePlayQuery` to parse optional `moves` query parameter (comma-separated UCI moves), and adds `buildPlayUrlWithMoves(chesscom, lichess, uciMoves)`.
- `src/lib/game/store.ts` — Adds `startingMovesUci: string[]` to `EloTwinStoreState`, updates `startGame`, `rematch`, `switchSides`, and adds `setStartingMoves(uciMoves: string[])` / `clearStartingMoves()` so pre-loaded lines start with clocks paused until the first live move played after `startGame`, while keeping all prior opening moves in `chess.moves` for move history, PGN export, and review.

## Shared visual components and routes

- `src/components/ChessBoard.tsx` — Adds optional `arrows?: ChessBoardArrow[]` prop wired to `chessground` `drawable: { enabled: false, visible: true, autoShapes }` so review best-move arrows and Explorer frequency arrows render cleanly without breaking drag/click interaction.
- `src/components/EvalBar.tsx` — Vertical evaluation bar component showing White/Black advantage fill and formatted score, respecting board orientation.
- `src/components/EvalGraph.tsx` — Clickable responsive SVG advantage chart (`±6.0` pawns clamp) with active-ply indicator and mistake/blunder dot highlights.
- `src/components/PlayView.tsx` — Adds **Opening prep** link in header, pre-loaded **Starting position** banner + **Reset to start** in pre-game setup, **Review game** / **Cancel review** / **Exit review** controls in game-over banner, `EvalBar`, `EvalGraph`, **Review summary** card, move classification badges, and best-move arrow in review view.
- `src/components/IngestionForm.tsx` — Adds secondary **Opening prep** button beside **Play twin** that validates non-empty usernames and routes to `/prep?chesscom=...&lichess=...`.
- `src/app/prep/page.tsx` + `src/components/PrepView.tsx` — Dedicated `/prep` route wrapped in `<Suspense>`, reusing `useEloTwinStore` for zero-refetch twin loading from `/play` or direct URL loading via feature `06` cache / feature `01` stream, implementing **Explorer** and **Book drill** tabs, ECO opening banner, interactive `ChessBoard` with arrows, `EvalBar` in Book drill, and **Play from here** handoff.

## Tests

Unit tests live under `src/lib/review/__tests__/`, `src/lib/prep/__tests__/`, and `src/lib/game/__tests__/` and run via `pnpm test` (`vitest run`):

- Classifies moves across `Book`, `Best`, `Good`, `Inaccuracy`, `Mistake`, and `Blunder` using exact `wpLoss` boundaries and computes Lichess-style per-side accuracy percentages and classification counts.
- Formats centipawn and forced-mate scores (`+1.4`, `-0.8`, `M3`, `-M2`, `0.0`) and maps scores to bounded evaluation-bar percentages.
- Detects deepest matching ECO code and opening name for standard opening sequences and returns `null` for unclassified lines.
- Extracts sorted twin book moves from `OpeningTree` with frequency shares, respects `MAX_OPENING_PLY` and `MIN_TREE_WEIGHT`, builds frequency-scaled board arrows, and selects `Mainline` vs `Weighted` drill responses deterministically with an injected RNG.
- Persists and validates `elotwin:drill-reply-mode` with fallback to `Weighted` on missing or invalid values.
- Parses `?moves=<uci-csv>` in `parsePlayQuery`, replays valid UCI opening lines into `LiveChessState`, rejects illegal move lists cleanly, and builds `/play?...&moves=...` and `/prep?...` URLs.
- Initializes a timed game from a pre-loaded opening line in `useEloTwinStore`, keeps clocks unstarted until the first live move after `startGame`, and preserves the pre-loaded line across `rematch` / `switchSides` until cleared.

Manual proofs on Desktop Chrome (not unit tests) cover running post-game Stockfish `depth 12` review with progress/cancel/exit, inspecting the eval bar, clickable eval graph, best-move arrow, and accuracy summary on `/play`, navigating between `/`, `/play`, and `/prep` without re-fetching a loaded twin, exploring a twin's opening repertoire with frequency arrows and ECO names, completing a `Weighted` and `Mainline` Book Drill with live Stockfish feedback, and launching a timed game via **Play from here** with **Reset to start**.
