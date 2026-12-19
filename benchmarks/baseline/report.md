# EloTwin Baseline Benchmark Report (Maia-3 5m + Heuristics + Stockfish)

- **Date:** 2026-12-18
- **Command:** `pnpm bench` (`model=5m`, `maxGames=1000`, `stockfish=on`, `sfPositions=150`)
- **Dataset:** 5 players spanning 903–2600 Lichess/Maia Elo (`32,876` unseen test moves across `861` held-out future games; `3,441` training games)
- **Raw JSON:** [maia3-5m-results.json](./maia3-5m-results.json)
- **Visual charts:** [charts.html](./charts.html)

## Methodology (Fixed Reference Protocol for Maia4All Comparison)

To make any future **Maia4All** (or LoRA fine-tuned Maia-3) benchmark strictly apples-to-apples, use the exact same protocol:

1. Same 5-player roster (`chesscom:anonthedev`, `lichess:thibault`, `lichess:EricRosen`, `chesscom:GothamChess`, `chesscom:Hikaru`) and cached game sets (`.cache/bench/`).
2. Strict chronological **80% train / 20% test** split (`maxGames=1000`), with `splitNowMs` anchored to the latest training game timestamp (zero future leakage).
3. Deterministic probability evaluation (no random sampling, no temperature scaling, no session anti-repeat).
4. Same phase buckets: **Opening (plies 1–20)**, **Move 11+ (plies 21+)**, **Move 11+ (SF sample: 150 evenly spaced plies 21+ per player)**, and **Overall**.
5. Same metrics: **Top-1 accuracy**, **Top-3 accuracy**, and **Perplexity** (`exp(mean(-ln(max(1e-6, P(actual)))))`).
6. All bracketed Elo numbers (`[903]`, `[1731]`, `[2571]`, `[2600]`) are on **Maia-3's Lichess Elo scale** (`600–2600`).

---

## Macro Average Comparison (Before Fix vs. After Fix w/ Stockfish)

| Phase | Moves | Stock Maia-3 (T1 / T3 / Ppl) | Before Fix (`--no-stockfish`) | After Fix (**Stockfish ON**) | Delta vs. Stock Maia-3 |
| --- | ---: | --- | --- | --- | --- |
| **Opening (1–20)** | 8,582 | `55.1% / 83.5% / 3.98` | `62.1% / 86.6% / 3.28` (`+7.0% / -0.70`) | **`63.2% / 86.9% / 3.21`** | **`+8.0% / -0.78`** |
| **Move 11+ (21+)** | 24,294 | `57.0% / 84.0% / 3.72` | `56.8% / 83.8% / 3.77` (`-0.2% / +0.04`) | **`57.1% / 84.1% / 3.72`** | **`+0.0% / -0.00`** |
| **Move 11+ (SF sample)** | 750 | `56.7% / 83.6% / 3.74` | *(not measured)* | **`57.2% / 83.7% / 3.65`** | **`+0.5% / -0.09`** |
| **Overall** | 32,876 | `56.5% / 83.9% / 3.79` | `58.2% / 84.5% / 3.63` (`+1.7% / -0.16`) | **`58.7% / 84.8% / 3.58`** | **`+2.1% / -0.21`** |

---

## Full Per-Player Results (After Fix, Stockfish ON)

| Player (Maia/Lichess Elo) | Blunder | Phase | Pos | Stock Maia-3 (T1/T3/Ppl) | +Opening+Style (T1/T3/Ppl) | Full EloTwin (T1/T3/Ppl) | Delta (T1 / Ppl) |
| --- | ---: | --- | ---: | --- | --- | --- | --- |
| **anonthedev** (Chess.com) `[903]` | 15% | Opening (1–20) | 604 | `52.2% / 76.8% / 4.92` | `52.5% / 78.0% / 4.88` | `52.5% / 78.0% / 4.88` | `+0.3% / -0.04` |
| *(241 train / 61 test)* | | Move 11+ (21+) | 1,054 | `52.3% / 79.5% / 4.68` | `52.4% / 79.6% / 4.68` | `52.4% / 79.6% / 4.68` | `+0.1% / -0.00` |
| | | Move 11+ (SF sample) | 150 | `50.7% / 82.7% / 4.59` | `50.7% / 82.7% / 4.59` | `50.7% / 82.7% / 4.57` | `+0.0% / -0.02` |
| | | Overall | 1,658 | `52.2% / 78.5% / 4.76` | `52.4% / 79.0% / 4.75` | `52.4% / 79.0% / 4.75` | `+0.2% / -0.02` |
| **thibault** (Lichess) `[1731]` | 3% | Opening (1–20) | 1,989 | `58.8% / 87.3% / 3.41` | `66.8% / 88.9% / 2.80` | `66.8% / 88.9% / 2.80` | `+7.9% / -0.61` |
| *(800 train / 200 test)* | | Move 11+ (21+) | 4,839 | `58.4% / 85.1% / 3.42` | `58.4% / 85.1% / 3.42` | `58.3% / 85.1% / 3.42` | `-0.0% / +0.00` |
| | | Move 11+ (SF sample) | 150 | `61.3% / 83.3% / 3.22` | `61.3% / 83.3% / 3.22` | `60.7% / 82.7% / 3.25` | `-0.7% / +0.03` |
| | | Overall | 6,828 | `58.5% / 85.7% / 3.42` | `60.8% / 86.2% / 3.23` | `60.8% / 86.2% / 3.23` | `+2.3% / -0.19` |
| **EricRosen** (Lichess) `[2571]` | 5% | Opening (1–20) | 1,998 | `56.7% / 88.1% / 3.44` | `70.2% / 92.4% / 2.38` | `70.2% / 92.4% / 2.38` | `+13.5% / -1.06` |
| *(800 train / 200 test)* | | Move 11+ (21+) | 5,337 | `60.0% / 86.0% / 3.36` | `60.1% / 86.0% / 3.35` | `60.1% / 86.0% / 3.35` | `+0.1% / -0.01` |
| | | Move 11+ (SF sample) | 150 | `58.0% / 86.0% / 3.39` | `58.0% / 86.0% / 3.39` | `58.7% / 86.7% / 3.19` | `+0.7% / -0.20` |
| | | Overall | 7,335 | `59.1% / 86.6% / 3.38` | `62.8% / 87.8% / 3.05` | `62.8% / 87.8% / 3.05` | `+3.7% / -0.33` |
| **GothamChess** (Chess.com) `[2600]` | 3% | Opening (1–20) | 1,992 | `51.6% / 80.9% / 4.50` | `64.3% / 88.0% / 3.04` | `64.3% / 88.0% / 3.04` | `+12.7% / -1.46` |
| *(800 train / 200 test)* | | Move 11+ (21+) | 6,112 | `57.6% / 85.5% / 3.53` | `57.6% / 85.5% / 3.53` | `57.6% / 85.5% / 3.52` | `-0.0% / -0.00` |
| | | Move 11+ (SF sample) | 150 | `52.7% / 84.0% / 4.17` | `52.7% / 84.0% / 4.17` | `52.7% / 82.7% / 4.05` | `+0.0% / -0.13` |
| | | Overall | 8,104 | `56.1% / 84.4% / 3.74` | `59.2% / 86.1% / 3.40` | `59.2% / 86.1% / 3.40` | `+3.1% / -0.35` |
| **Hikaru** (Chess.com) `[2600]` | 0% | Opening (1–20) | 1,999 | `56.5% / 84.3% / 3.63` | `62.1% / 87.0% / 2.93` | `62.1% / 87.0% / 2.93` | `+5.7% / -0.70` |
| *(800 train / 200 test)* | | Move 11+ (21+) | 6,952 | `56.9% / 84.1% / 3.65` | `56.9% / 84.2% / 3.65` | `57.0% / 84.2% / 3.64` | `+0.1% / -0.00` |
| | | Move 11+ (SF sample) | 150 | `60.7% / 82.0% / 3.32` | `60.7% / 82.0% / 3.31` | `63.3% / 84.0% / 3.17` | `+2.7% / -0.14` |
| | | Overall | 8,951 | `56.8% / 84.2% / 3.65` | `58.1% / 84.8% / 3.47` | `58.1% / 84.8% / 3.47` | `+1.3% / -0.17` |

---

## Maia-3 `5m` vs. `23m` Head-to-Head (Stock vs. Full EloTwin w/ Stockfish ON)

Raw `23m` JSON saved at [maia3-23m-results.json](./maia3-23m-results.json) (`pnpm bench --model 23m`, CUDA on RTX 3050, 4m 02s including first-time download).

| Phase (Macro Average) | Stock `5m` | EloTwin `5m` | Stock `23m` | EloTwin `23m` | EloTwin `23m` vs. Stock `23m` |
| --- | --- | --- | --- | --- | --- |
| **Opening (1–20)** (8,582) | `55.1% / 83.5% / 3.98` | `63.2% / 86.9% / 3.21` | `56.3% / 84.2% / 3.83` | **`64.2% / 87.5% / 3.11`** | **`+7.9% / -0.71`** |
| **Move 11+ (21+)** (24,294) | `57.0% / 84.0% / 3.72` | `57.1% / 84.1% / 3.72` | `58.9% / 85.3% / 3.46` | **`58.9% / 85.3% / 3.46`** | **`+0.0% / -0.00`** |
| **Move 11+ (SF sample)** (750) | `56.7% / 83.6% / 3.74` | `57.2% / 83.7% / 3.65` | `59.3% / 85.2% / 3.47` | **`60.0% / 85.3% / 3.43`** | **`+0.7% / -0.04`** |
| **Overall** (32,876) | `56.5% / 83.9% / 3.79` | `58.7% / 84.8% / 3.58` | `58.2% / 85.0% / 3.55` | **`60.3% / 85.9% / 3.37`** | **`+2.1% / -0.19`** |

Per-player **Move 11+ (21+)** jump from `5m` → `23m`:
- `anonthedev` `[903]`: `52.4% / 4.68` → `52.4% / 4.54` (`+0.0% / -0.14`)
- `thibault` `[1731]`: `58.3% / 3.42` → `60.0% / 3.24` (`+1.7% / -0.18`)
- `EricRosen` `[2571]`: `60.1% / 3.35` → `62.2% / 3.06` (`+2.1% / -0.29`)
- `GothamChess` `[2600]`: `57.6% / 3.52` → `60.4% / 3.21` (`+2.8% / -0.31`)
- `Hikaru` `[2600]`: `57.0% / 3.64` → `59.6% / 3.26` (`+2.6% / -0.38`)

---

## Maia4All vs. EloTwin (`Maia-3 5m` & `23m`) Head-to-Head

Evaluated on the **exact same 5 players, chronological 80/20 split, and 32,876 unseen moves** using [`benchmarks/maia4all/run_bench.py`](../maia4all/run_bench.py) on `NVIDIA GeForce RTX 3050 Laptop GPU` (official `CSSLab/maia4all` checkpoints `maia2.pt`, `enrichment.pt`, `pmn.pt`; 200 Adam updates per player, ~3.5 min GPU adaptation per player). Raw JSON: [maia4all-results.json](./maia4all-results.json).

| System | Opening (1–20) (T1 / T3 / Ppl) | Move 11+ (21+) (T1 / T3 / Ppl) | Overall (32,876) (T1 / T3 / Ppl) | Per-User GPU Training |
| --- | --- | --- | --- | --- |
| **Maia-2 (Stock)** | `42.5% / 70.4% / 6.80` | `50.7% / 79.2% / 4.65` | `48.3% / 76.7% / 5.17` | None |
| **Maia4All-Prototype** (mix `0.25`) | `49.5% / 79.1% / 4.88` | `51.2% / 79.8% / 4.51` | `50.8% / 79.6% / 4.60` | ~3.5 min RTX 3050 |
| **Maia4All + EloTwin Opening Tree** | `59.3% / 84.4% / 3.60` | `51.2% / 79.8% / 4.51` | `53.3% / 81.0% / 4.25` | ~3.5 min RTX 3050 |
| **Stock Maia-3 `5m`** | `55.1% / 83.5% / 3.98` | `57.0% / 84.0% / 3.72` | `56.5% / 83.9% / 3.79` | None ($0 in-browser) |
| **EloTwin (`Maia-3 5m` + Book + SF)** | `63.2% / 86.9% / 3.21` | `57.1% / 84.1% / 3.72` *(SF: `57.2% / 3.65`)* | `58.7% / 84.8% / 3.58` | None ($0 in-browser) |
| **Stock Maia-3 `23m`** | `56.3% / 84.2% / 3.83` | `58.9% / 85.3% / 3.46` | `58.2% / 85.0% / 3.55` | None ($0 in-browser) |
| **EloTwin (`Maia-3 23m` + Book + SF)** | **`64.2% / 87.5% / 3.11`** | **`58.9% / 85.3% / 3.46`** *(SF: **`60.0% / 3.43`**)* | **`60.3% / 85.9% / 3.37`** | None ($0 in-browser) |

### Per-Player Maia4All vs. EloTwin `23m` Breakdown

| Player (Maia Elo) | Phase | Maia-2 Stock | Maia4All-Proto | Maia4All + Book | EloTwin `23m` | EloTwin `23m` vs. Maia4All |
| --- | --- | --- | --- | --- | --- | --- |
| **anonthedev** `[903]` | Opening | `35.4% / 7.57` | `47.5% / 5.66` | `47.7% / 5.19` | **`53.0% / 4.78`** | **`+5.5% / -0.88`** |
| | Move 11+ | `47.5% / 5.46` | `47.2% / 5.27` | `47.2% / 5.27` | **`52.4% / 4.54`** | **`+5.2% / -0.73`** |
| **thibault** `[1731]` | Opening | `47.5% / 5.97` | `59.6% / 3.36` | **`67.4% / 2.78`** | `67.0% / 2.76` | `+7.4% / -0.60` |
| | Move 11+ | `55.2% / 3.78` | `55.3% / 3.72` | `55.3% / 3.72` | **`60.0% / 3.24`** | **`+4.7% / -0.48`** |
| **EricRosen** `[2571]` | Opening | `43.1% / 6.75` | `49.6% / 4.71` | `66.0% / 2.83` | **`71.7% / 2.29`** | **`+22.1% / -2.42`** |
| | Move 11+ | `53.9% / 4.16` | `54.8% / 4.07` | `54.9% / 4.06` | **`62.2% / 3.06`** | **`+7.4% / -1.01`** |
| **GothamChess** `[2600]` | Opening | `41.5% / 7.26` | `46.4% / 5.52` | `57.8% / 3.64` | **`65.7% / 2.91`** | **`+19.3% / -2.61`** |
| | Move 11+ | `49.5% / 4.73` | `50.8% / 4.55` | `50.8% / 4.55` | **`60.4% / 3.21`** | **`+9.6% / -1.34`** |
| **Hikaru** `[2600]` | Opening | `45.0% / 6.45` | `44.3% / 5.12` | `57.5% / 3.57` | **`63.6% / 2.82`** | **`+19.3% / -2.30`** |
| | Move 11+ | `47.6% / 5.13` | `47.7% / 4.94` | `47.8% / 4.94` | **`59.6% / 3.26`** | **`+11.9% / -1.68`** |

### Verdict

1. **Do not adopt `CSSLab/maia4all` (Maia-2 backbone):** EloTwin on `Maia-3 23m` beats `Maia4All-Prototype` by **`+9.5%` Top-1 and `-1.23` perplexity overall** (`60.3% / 3.37` vs. `50.8% / 4.60`) — and even beats `Maia4All + Opening Tree` by **`+7.0% / -0.88`** — at **$0 in-browser** instead of ~3.5 min GPU adaptation per user.
2. **Real personalization signal proven for future Maia-3 fine-tuning:** Over its own Maia-2 backbone, Maia4All's 128-dim embedding genuinely improved Move 11+ perplexity on **5/5 players** (`+0.5%` Top-1, `-0.14` perplexity macro).

---

## Maia-3 `23m` & `79m` Personalization on Modal (Personal Embedding vs. KL-Regularized LoRA `r=8`)

Evaluated on the **exact same 5 players, chronological 80/20 split, and 32,876 unseen moves** using [`benchmarks/modal/bench_maia3_adapt.py`](../modal/bench_maia3_adapt.py) fanned out across 10 Modal `L40S` GPUs (`305s` wall-clock total). Internal early-stopping validation used the last 10% of `trainGames` only (zero test leakage). Raw JSONs: [maia3-23m-adapt-results.json](./maia3-23m-adapt-results.json), [maia3-79m-adapt-results.json](./maia3-79m-adapt-results.json).

| System (Macro Avg, 5 players, 32,876 moves) | Opening (1–20) | Move 11+ (21+) | Overall (T1 / T3 / Ppl) | Adapter Size | L40S Train Time |
| --- | --- | --- | --- | ---: | ---: |
| **Maia4All-Prototype** (TMLR 2026, Maia-2) | `49.5% / 4.88` | `51.2% / 4.51` | `50.8% / 79.6% / 4.60` | 512 B | ~3.5m (3050) |
| **Stock Maia-3 `23m`** | `56.3% / 3.83` | `58.8% / 3.47` | `58.2% / 85.1% / 3.56` | 0 | 0s |
| **Maia-3 `23m` + Book** ($0 browser) | `64.0% / 3.11` | `58.9% / 3.46` | `60.2% / 85.9% / 3.37` | 0 | 0s |
| **Maia-3 `23m` PersonalEmb + Book** | `64.3% / 3.10` | `59.2% / 3.44` | `60.6% / 86.0% / 3.35` | 512 B | ~36s |
| **Maia-3 `23m` LoRA `r=8` (KL=0.2) + Book** | `64.7% / 3.01` | **`59.4% / 3.38`** | **`60.8% / 86.4% / 3.27`** | ~440 KB | **~41s** |
| **Stock Maia-3 `79m`** | `56.4% / 3.77` | `59.5% / 3.36` | `58.7% / 85.7% / 3.47` | 0 | 0s |
| **Maia-3 `79m` + Book** | `64.2% / 3.07` | `59.7% / 3.36` | `60.8% / 86.5% / 3.29` | 0 | 0s |
| **Maia-3 `79m` PersonalEmb + Book** | `64.5% / 3.06` | `59.8% / 3.34` | `61.1% / 86.7% / 3.26` | 512 B | ~83s |
| **Maia-3 `79m` LoRA `r=8` (KL=0.2) + Book** | **`65.5% / 2.97`** | **`60.4% / 3.26`** | **`61.7% / 87.1% / 3.18`** | ~870 KB | **~105s** |

### Per-Player Move 11+ & Overall Lift (`79m` Stock → `79m` LoRA `r=8` + Book)

| Player (Maia Elo) | Stock `79m` Move 11+ | LoRA `79m` Move 11+ | Move 11+ Delta | Stock `79m` Overall | **LoRA `79m` + Book Overall** |
| --- | --- | --- | --- | --- | --- |
| **anonthedev** `[903]` | `52.9% / 4.49` | `52.7% / 4.43` | `-0.2% / -0.06` | `52.4% / 4.60` | `52.3% / 4.56` |
| **thibault** `[1731]` | `59.7% / 3.19` | **`61.4% / 3.00`** | **`+1.7% / -0.19`** | `59.4% / 3.24` | **`64.1% / 2.83`** |
| **EricRosen** `[2571]` | `63.2% / 2.96` | **`64.1% / 2.88`** | **`+0.9% / -0.09`** | `62.1% / 3.01` | **`66.5% / 2.68`** |
| **GothamChess** `[2600]` | `61.4% / 3.08` | **`61.9% / 3.02`** | **`+0.5% / -0.06`** | `59.6% / 3.32` | **`63.3% / 2.95`** |
| **Hikaru** `[2600]` | `60.5% / 3.09` | **`61.9% / 2.97`** | **`+1.4% / -0.13`** | `60.1% / 3.16` | **`62.5% / 2.90`** |
| **MACRO AVG** | `59.5% / 3.36` | **`60.4% / 3.26`** | **`+0.9% / -0.10`** | `58.7% / 3.47` | **`61.7% / 3.18`** |

### Key Conclusions
1. **KL-regularized LoRA `r=8` on Maia-3 works on Move 11+ across 5/5 players:** Beats Stock `23m` by **`+0.6% / -0.09` ppl** and Stock `79m` by **`+0.9% / -0.10` ppl** on Move 11+, while ALSO lifting Opening accuracy another **`+0.7% to +1.3%`** *on top of* the Bayesian Opening Tree.
2. **`23m` LoRA `r=8` + Book (`60.8% / 3.27`) beats `Stock 79m + Book` (`60.8% / 3.29`)** at 3.5× smaller model size (~440 KB adapter, ~41s L40S train time ≈ `$0.02/user`).
3. **`79m` LoRA `r=8` + Book (`61.7% / 3.18`)** sets a massive new ceiling — **`+3.0%` Top-1 / `-0.29` ppl** over Stock `79m`, and **`+10.9%` Top-1 / `-1.42` ppl** over Maia4All.
