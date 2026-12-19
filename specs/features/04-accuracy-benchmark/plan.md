# Plan

Implements `pnpm bench` (`tsx scripts/bench.mts`) using `onnxruntime-node` + `maia3-js` (Node native batched inference) and Node `stockfish-19-lite-single.js`, reusing `src/lib/ingestion/` and `src/lib/persona/`. Adds `onnxruntime-node` and `tsx` as devDependencies, `"bench": "tsx scripts/bench.mts"` in `package.json`, and ignores `/.cache/` in `.gitignore`. Leaves all browser UI routes, API routes, and `next.config.ts` unchanged.

## Pure benchmark splitting, sampling, scoring, and formatting

- `src/lib/bench/types.ts` — Defines `BenchPlayerSpec`, `BenchOptions`, `EvalPosition`, `PhaseMetrics`, `VariantPhaseReport`, `PlayerBenchReport`, and `BenchReport`.
- `src/lib/bench/split.ts` — Pure chronological splitter `splitChronological(games, { maxGames, trainRatio })` sorting oldest-to-newest, slicing the latest `maxGames`, splitting `80/20`, anchoring `splitNowMs` to the latest training game timestamp, and extracting deterministic `EvalPosition[]` (`fen`, `fen4`, `ply`, `priorMovesUci`, `actualUci`, `phase`) from test games via `chessops`. Also provides `selectEvenlySpacedIndices(total, limit)` for deterministic Stockfish sampling.
- `src/lib/bench/metrics.ts` — Pure deterministic scorer `scoreMoveDistribution(probs, actualUci)` (top-1 hit, top-3 hit, negative log-likelihood with `1e-6` probability floor), phase accumulator (`Opening (1-20)`, `Move 11+ (21+)`, `Overall`), un-diluted `Move 11+ (SF sample)` macro aggregator, perplexity computation (`Math.exp(meanNll)`), delta computation, and ASCII table formatter `formatBenchTable(report)`.
- `src/lib/bench/stockfish-node.ts` — Lightweight Node adapter spawning/driving `node_modules/stockfish/bin/stockfish-19-lite-single.js` over UCI for depth-`8` blunder calibration (`buildCalibrationJobs`) and depth-`10` MultiPV candidate evaluation (`evaluateCandidates`).
- `scripts/bench.mts` — CLI entry point parsing flags (`--chesscom`, `--lichess`, `--model`, `--device`, `--max-games`, `--sf-positions`, `--no-stockfish`, `--refresh`, `--json`), loading `.env.local` if present, automatically binding local `.cache/cudnn` libraries when present so CUDA works without manual `LD_LIBRARY_PATH`, caching fetched `NormalizedGame[]` under `.cache/bench/`, running batched `Maia3` inference (`predictBatch` with `topK: 0`, CUDA-first with CPU fallback), computing **Stock Maia-3**, **+Opening+Style**, and **Full EloTwin** metrics, and printing either the formatted table or JSON.

## Tests

Unit tests live under `src/lib/bench/__tests__/` and run via `pnpm test` (`vitest run`):

- Splits games strictly chronologically (oldest 80% train, newest 20% test), enforces `maxGames` by keeping the most recent games, and anchors `splitNowMs` to the latest training game.
- Extracts target-player `EvalPosition` records from test games with accurate 4-field FEN, ply, prior UCI history, actual UCI move, and `opening` (`<= 20`) vs `middlegame` (`> 20`) phase tags.
- Computes Top-1 accuracy, Top-3 accuracy, and perplexity (`exp(mean(-ln(max(1e-6, P))))`) accurately across opening, middlegame, and overall buckets.
- Selects deterministic evenly spaced indices for Stockfish sampling without duplicates.
- Parses CLI flags (`--chesscom`, `--lichess`, `--model`, `--max-games`, `--sf-positions`, `--no-stockfish`, `--refresh`, `--json`) and formats the aligned benchmark summary table.

CLI proofs (not unit tests) cover running `pnpm bench --chesscom anonthedev` end-to-end against real Node ONNX + Stockfish + cached Chess.com games and verifying `--json` and `--no-stockfish` output in the terminal.
