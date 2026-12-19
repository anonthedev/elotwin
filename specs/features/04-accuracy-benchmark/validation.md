# Validation

Tick a proof only after you have seen it. Then tick feature 04 on `specs/roadmap.md`.

Precondition: Features `01` and `02` already work, `pnpm install` has completed, and the test machine has network access to `lichess.org` and `api.chess.com` (for uncached players).

## Automated

Run `pnpm test`.

- [x] Splits games strictly chronologically (oldest 80% train, newest 20% test), enforces `maxGames` by keeping the most recent games, and anchors `splitNowMs` to the latest training game.
- [x] Extracts target-player `EvalPosition` records from test games with accurate 4-field FEN, ply, prior UCI history, actual UCI move, and `opening` (`<= 20`) vs `middlegame` (`> 20`) phase tags.
- [x] Computes Top-1 accuracy, Top-3 accuracy, and perplexity (`exp(mean(-ln(max(1e-6, P))))`) accurately across opening, middlegame, and overall buckets.
- [x] Selects deterministic evenly spaced indices for Stockfish sampling without duplicates.
- [x] Parses CLI flags (`--chesscom`, `--lichess`, `--model`, `--max-games`, `--sf-positions`, `--no-stockfish`, `--refresh`, `--json`) and formats the aligned benchmark summary table.

## In terminal (CLI)

Fill these in when you run it.

- Node version: v22.16.0
- OS: Linux
- Date: 2026-12-18

- [x] Running `pnpm bench --chesscom anonthedev --no-stockfish` fetches and caches games in `.cache/bench/`, runs chronological 80/20 Node ONNX evaluation, and prints Opening, Move 11+, and Overall Top-1, Top-3, perplexity, and deltas.
- [x] Re-running `pnpm bench --chesscom anonthedev` reuses `.cache/bench/` and completes Full EloTwin evaluation (including Node Stockfish calibration + guardrail).
- [x] Running `pnpm bench --chesscom anonthedev --no-stockfish --json` prints valid JSON matching the table metrics.

## Record

Write which proofs failed, and any environment details, if any box above stays open.
