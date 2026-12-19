# 04 Accuracy benchmark

Provides a command-line benchmark that evaluates move-prediction accuracy and perplexity of **EloTwin** against **Stock Maia-3** on held-out future games across a chronological 80/20 split, broken down by opening (plies 1–20), move 11+ (plies 21+), and overall. Reuses feature `01` ingestion and feature `02` persona profile, opening tree, style nudging, and Stockfish win-probability guardrail logic. Leaves browser UI and server routes unchanged. Depends on features `01` and `02`.

## Benchmark methodology

- Fetches up to `1000` qualifying games per player (configurable) via feature `01` ingestion and sorts them chronologically oldest to newest.
- Splits each player's games strictly by time: the oldest `80%` form the training set and the newest `20%` form the unseen test set.
- Builds the player's persona profile strictly from the training set with reference time anchored to the latest training game timestamp so no future data leaks into recency weights, Target Elo, opening tree, style profile, or blunder calibration.
- Evaluates deterministic move distributions (no random sampling, no temperature scaling, no session anti-repeat decay) on every target-player move in the test set across three variants:
  - **Stock Maia-3**: Elo-conditioned Maia-3 policy distribution alone.
  - **+Opening+Style**: Maia-3 blended with the personal opening tree (plies `<= 30`, `N >= 0.25`, Elo-adaptive Bayesian prior) and calibrated `±8%` style nudging outside opening-tree hits.
  - **Full EloTwin**: **+Opening+Style** followed by Stockfish depth-`10` `wpLoss` soft-filtering (on a deterministic evenly spaced sample of up to `150` Move 11+ positions per player by default, or skipped when the no-Stockfish flag is passed), plus an un-diluted `Move 11+ (SF sample)` row comparing all three variants on the exact Stockfish-evaluated subset.

## Metrics and output

- For each variant and phase (`Opening (1-20)`, `Move 11+ (21+)`, `Move 11+ (SF sample)` when Stockfish is enabled, and `Overall`), reports:
  - Position count
  - Top-1 accuracy (share of positions where the highest-probability legal move matches the player's actual move)
  - Top-3 accuracy (share of positions where the player's actual move ranks in the top 3 legal moves)
  - Perplexity (`exp(mean(-ln(max(1e-6, P(actual)))))`)
- Reports deltas (`EloTwin - Stock Maia-3`) per player and macro-averaged across all benchmarked players.
- Prints an aligned text table to stdout by default, or structured JSON when the JSON flag is passed.

## Players, flags, and caching

| Input / option | Behavior |
| --- | --- |
| Default invocation (no username flags) | Benchmarks the built-in 5-player multi-Elo roster (`chesscom:anonthedev`, `lichess:thibault`, `lichess:EricRosen`, `chesscom:GothamChess`, `chesscom:Hikaru`). |
| Custom player flags (`--chesscom`, `--lichess`) | Benchmarks only the specified player instead of the default roster. |
| Model flag (`--model`) | Selects `5m` (default) or `23m`. |
| Device flag (`--device`) | Selects `auto` (default, tries CUDA GPU with warmup probe and falls back to CPU), `cuda`, or `cpu`. |
| Max games flag (`--max-games`) | Caps games per player before the 80/20 split (default `1000`). |
| Stockfish cap flag (`--sf-positions`) | Caps Move 11+ positions evaluated by Stockfish per player (default `150`). |
| Fast mode flag (`--no-stockfish`) | Skips Stockfish calibration and guardrail evaluation. |
| Refresh flag (`--refresh`) | Bypasses the local benchmark game cache and re-fetches from upstream APIs. |
| JSON flag (`--json`) | Emits machine-readable JSON instead of the formatted table. |

- Fetched qualifying games are cached locally per `(platform, username)` so repeat runs reuse cached games unless `--refresh` is passed.

## Offline, accounts, and access

| State | Result |
| --- | --- |
| Cached player games present locally | Reuses cached games without network calls unless `--refresh` is passed. |
| Uncached player with upstream error or fewer than 100 games | Logs the player error and skips that player without crashing the remaining roster. |
| Offline with uncached players | Fails to fetch uncached players and reports the upstream error. |

## Out of this feature

- Browser UI for running or visualizing benchmarks.
- Persistent remote benchmark storage or CI regression gates.
- Maia4All / GPU LoRA fine-tuning comparisons.
