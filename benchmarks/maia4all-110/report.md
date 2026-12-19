# Maia-3 Personalization Benchmark on Maia4All 110-Player Unseen Cohort

- **Dataset:** Official `lilvjosephtang/maia4all` `data/unseen.tar.zst` — **110 unseen players** across 11 Elo bins (`735–2413` Lichess Blitz), **2,048 held-out test moves per player (225,280 total test moves)**, up to 100,000 chronological training moves per player (`10,800,591` total train positions).
- **Strict Apples-to-Apples Protocol:** Identical `M` prefixes (`train[:min(M, N_train)]`), identical `player_elo` conditioning (no opponent Elo leakage), identical exact `F.cross_entropy` perplexity (`exp(mean_nll)`), identical macro-averaging across players, and identical Table 2 rating bands (`Skilled <1600`: 60 players, `Advanced 1600–1999`: 40 players, `Master >=2000`: 10 players).
- **Zero Test Leakage:** Early stopping for `PersonalEmb` and `KL-LoRA r=8` uses only the last 10% (capped at 2,048) of each player's `M`-position training prefix, with Stock (`epoch=0`) always kept as fallback. EloTwin's Bayesian Opening Tree (`+ Book`, plies `11–30`) is built solely from `train[:M]` with fixed Elo-dependent prior `alpha(elo)`.
- **Maia-3 `23m` Raw JSON:** [maia3-23m-full-results.json](./results/maia3-23m-full-results.json) — `110` players, mean `105.7s`/player across all 5 `M` regimes on Modal L40S (`3.23` GPU-hrs, `$6.30` actual, `1217s` wall-clock).
- **Maia-3 `79m` Raw JSON:** [maia3-79m-full-results.json](./results/maia3-79m-full-results.json) — `110` players, mean `214.0s`/player across all 5 `M` regimes on Modal L40S (`6.54` GPU-hrs, `$12.75` actual, `2472s` wall-clock).
- **Visual Charts:** [charts.html](./charts.html)

## Executive Summary

1. **Massive New State of the Art on Maia4All (110 Unseen Players, 225,280 Moves):** `Maia-3 79m KL-LoRA r=8 + Book` reaches **`58.21%` Top-1 / `85.07%` Top-3 / `3.5107` perplexity** at `M=100,000` — beating the official released `Maia4All-Prototype` (`54.43% / 4.0577`) by **`+3.78` percentage points Top-1** and **`-0.5470` perplexity** (and beating the paper's reported `53.81% / 4.1899` by **`+4.40` pp / `-0.6792` ppl**).
2. **Near-Universal Per-Player Personalization Lift:** Pure `KL-LoRA r=8` (without Book) beats `Stock Maia-3 79m` (`54.07% / 4.0800`) by `+4.10 pp` (`[+3.76, +4.46]`) Top-1 and `-0.5661` (`[-0.6310, -0.5083]`) perplexity, improving **`110/110`** players in Top-1 accuracy and **`110/110`** players in perplexity!
3. **System-Level Crossover at `M = 800` (~25 games):** At **`M = 800`** positions, `Maia-3 79m KL-LoRA r=8` (`54.83% / 3.9572`) already surpasses `Maia4All-Prototype` at **`M = 100,000`** (`54.43% / 4.0577`) — combining Maia-3's stronger base (`+1.87 pp` over Maia-2) with `+0.76 pp` of LoRA lift at `M=800` (scaling steeply to **`+4.10 pp`** over Stock `79m` by `M=100,000`). At **`M = 2,000`**, `79m KL-LoRA` reaches **`55.44% / 3.8731`**.
4. **Production Sweet Spot (`Maia-3 23m KL-LoRA r=8`):** Reaches **`57.70%` Top-1 / `3.5819` perplexity** (`+3.96` pp / `-0.5526` ppl over Stock `23m`; improves **`110/110`** players in perplexity) with only a **~440 KB LoRA adapter** and ~18–40s L40S training (`~$0.01–$0.02/user`), easily beating Stock `79m` and crushing `Maia4All-Prototype` by **`+3.27` pp / `-0.4758` ppl**.

---

## Table 1: History-Scaling Comparison (`M = 20,000, 8,000, 2,000, 800`)

Macro-averaged **Top-1 Accuracy / Perplexity** across all 110 unseen players (225,280 moves). Column order matches the Maia4All paper's Table 1.

| Method | M = 20,000 | M = 8,000 | M = 2,000 | M = 800 |
| --- | ---: | ---: | ---: | ---: |
| Maia2 (stock) | `0.5220 / 4.4040` | `0.5220 / 4.4040` | `0.5220 / 4.4040` | `0.5220 / 4.4040` |
| Maia2-Strength | `0.5269 / 4.3035` | `0.5266 / 4.3082` | `0.5254 / 4.3296` | `0.5241 / 4.3540` |
| Maia4All-Strength | `0.5383 / 4.1423` | `0.5370 / 4.1662` | `0.5327 / 4.2416` | `0.5285 / 4.2997` |
| Maia4All-Prototype (released) | `0.5419 / 4.0926` | `0.5406 / 4.1050` | `0.5379 / 4.1513` | `0.5349 / 4.1937` |
| Maia4All-Prototype (paper) | `0.5365 / 4.2295` | `0.5348 / 4.2431` | `0.5334 / 4.2669` | `0.5322 / 4.2988` |
| **Stock Maia-3 `23m`** | `0.5365 / 4.1418` | `0.5365 / 4.1418` | `0.5365 / 4.1418` | `0.5365 / 4.1418` |
| Maia-3 `23m` + Book | `0.5392 / 4.1188` | `0.5382 / 4.1285` | `0.5372 / 4.1374` | `0.5369 / 4.1395` |
| Maia-3 `23m` PersonalEmb | `0.5449 / 4.0000` | `0.5434 / 4.0258` | `0.5420 / 4.0501` | `0.5403 / 4.0818` |
| Maia-3 `23m` PersonalEmb + Book | `0.5472 / 3.9808` | `0.5448 / 4.0144` | `0.5426 / 4.0464` | `0.5407 / 4.0798` |
| **Maia-3 `23m` KL-LoRA `r=8`** | `0.5630 / 3.7420` | `0.5589 / 3.8032` | `0.5481 / 3.9494` | `0.5437 / 4.0206` |
| **Maia-3 `23m` KL-LoRA `r=8` + Book** | `0.5636 / 3.7361` | `0.5594 / 3.7988` | `0.5486 / 3.9466` | `0.5440 / 4.0189` |
| **Stock Maia-3 `79m`** | `0.5407 / 4.0800` | `0.5407 / 4.0800` | `0.5407 / 4.0800` | `0.5407 / 4.0800` |
| Maia-3 `79m` + Book | `0.5432 / 4.0583` | `0.5422 / 4.0676` | `0.5414 / 4.0759` | `0.5411 / 4.0779` |
| Maia-3 `79m` PersonalEmb | `0.5464 / 3.9865` | `0.5453 / 4.0009` | `0.5452 / 4.0106` | `0.5437 / 4.0335` |
| Maia-3 `79m` PersonalEmb + Book | `0.5487 / 3.9675` | `0.5467 / 3.9898` | `0.5457 / 4.0070` | `0.5439 / 4.0317` |
| **Maia-3 `79m` KL-LoRA `r=8`** | `0.5699 / 3.6670` | `0.5651 / 3.7400` | `0.5544 / 3.8731` | `0.5483 / 3.9572` |
| **Maia-3 `79m` KL-LoRA `r=8` + Book** | `0.5703 / 3.6635` | `0.5654 / 3.7374` | `0.5548 / 3.8706` | `0.5486 / 3.9556` |

---

## Table 2: Full-History Comparison at `M = 100,000` by Skill Band

Macro-averaged **Top-1 Accuracy / Perplexity** at `M = 100,000` (`Skilled <1600`: 60 players, `Advanced 1600–1999`: 40 players, `Master >=2000`: 10 players, `Overall`: 110 players).

| Method | Skilled (`<1600`) | Advanced (`1600–1999`) | Master (`>=2000`) | Overall (110) | Overall Top-3 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Maia2 (stock) | `0.5091 / 4.6306` | `0.5380 / 4.1026` | `0.5358 / 4.2506` | `0.5220 / 4.4040` | — |
| Maia2-Strength | `0.5163 / 4.5009` | `0.5427 / 4.0199` | `0.5403 / 4.1078` | `0.5281 / 4.2903` | — |
| Maia4All-Strength | `0.5313 / 4.2649` | `0.5551 / 3.8657` | `0.5508 / 3.9871` | `0.5417 / 4.0945` | — |
| Maia4All-Prototype (released) | `0.5328 / 4.2332` | `0.5593 / 3.8252` | `0.5532 / 3.9342` | `0.5443 / 4.0577` | — |
| Maia4All-Prototype (paper) | `0.5261 / 4.4018` | `0.5408 / 4.1048` | `0.5554 / 3.9219` | `0.5381 / 4.1899` | — |
| **Stock Maia-3 `23m`** | `0.5171 / 4.4427` | `0.5559 / 3.8079` | `0.5759 / 3.6719` | `0.5365 / 4.1418` | `0.8141` |
| Maia-3 `23m` + Book | `0.5213 / 4.3977` | `0.5627 / 3.7456` | `0.5855 / 3.5968` | `0.5422 / 4.0877` | `0.8165` |
| Maia-3 `23m` PersonalEmb | `0.5295 / 4.2376` | `0.5636 / 3.7082` | `0.5832 / 3.4605` | `0.5468 / 3.9744` | `0.8234` |
| Maia-3 `23m` PersonalEmb + Book | `0.5330 / 4.2027` | `0.5696 / 3.6551` | `0.5916 / 3.3961` | `0.5516 / 3.9302` | `0.8253` |
| **Maia-3 `23m` KL-LoRA `r=8`** | `0.5603 / 3.8072` | `0.5915 / 3.3733` | `0.6093 / 3.1450` | `0.5761 / 3.5892` | `0.8470` |
| **Maia-3 `23m` KL-LoRA `r=8` + Book** | `0.5611 / 3.8016` | `0.5920 / 3.3662` | `0.6118 / 3.1265` | `0.5770 / 3.5819` | `0.8471` |
| **Stock Maia-3 `79m`** | `0.5197 / 4.3849` | `0.5616 / 3.7472` | `0.5840 / 3.5814` | `0.5407 / 4.0800` | `0.8174` |
| Maia-3 `79m` + Book | `0.5236 / 4.3429` | `0.5682 / 3.6876` | `0.5929 / 3.5110` | `0.5461 / 4.0290` | `0.8197` |
| Maia-3 `79m` PersonalEmb | `0.5289 / 4.2486` | `0.5661 / 3.6777` | `0.5899 / 3.3863` | `0.5480 / 3.9626` | `0.8239` |
| Maia-3 `79m` PersonalEmb + Book | `0.5323 / 4.2132` | `0.5725 / 3.6228` | `0.5984 / 3.3247` | `0.5529 / 3.9178` | `0.8261` |
| **Maia-3 `79m` KL-LoRA `r=8`** | `0.5648 / 3.7377` | `0.5978 / 3.2971` | `0.6195 / 3.0383` | `0.5817 / 3.5139` | `0.8508` |
| **Maia-3 `79m` KL-LoRA `r=8` + Book** | `0.5651 / 3.7351` | `0.5977 / 3.2948` | `0.6217 / 3.0281` | `0.5821 / 3.5107` | `0.8507` |

---

## Paired Bootstrap 95% CIs & Per-Player Win Rates (`N = 110` Players)

10,000 paired bootstrap resamples across the 110 unseen players at `M = 100,000` (and `M = 20,000`).

| Comparison | M | Δ Top-1 (95% CI) | Δ Perplexity (95% CI) | Top-1 Win Rate | Perplexity Win Rate |
| --- | ---: | ---: | ---: | ---: | ---: |
| `23m` PersonalEmb vs Stock | `100,000` | `+1.02 pp` (`[+0.85, +1.22]`) | `-0.1674` (`[-0.2047, -0.1361]`) | `97/110` (88.2%) | `109/110` (99.1%) |
| `23m` KL-LoRA `r=8` vs Stock | `100,000` | `+3.96 pp` (`[+3.62, +4.31]`) | `-0.5526` (`[-0.6168, -0.4956]`) | `110/110` (100.0%) | `110/110` (100.0%) |
| `23m` KL-LoRA `r=8` vs PersonalEmb | `100,000` | `+2.93 pp` (`[+2.68, +3.19]`) | `-0.3852` (`[-0.4198, -0.3524]`) | `110/110` (100.0%) | `110/110` (100.0%) |
| `23m` KL-LoRA + Book vs KL-LoRA | `100,000` | `+0.09 pp` (`[+0.05, +0.12]`) | `-0.0073` (`[-0.0097, -0.0048]`) | `68/110` (61.8%) | `74/110` (67.3%) |
| `23m` KL-LoRA `r=8` vs Stock | `20,000` | `+2.65 pp` (`[+2.31, +2.98]`) | `-0.3998` (`[-0.4611, -0.3434]`) | `106/110` (96.4%) | `108/110` (98.2%) |
| `23m` KL-LoRA `r=8` vs Stock (ply >= 31 only) | `100,000` | `+2.47 pp` (`[+2.20, +2.75]`) | `-0.3519` (`[-0.4016, -0.3083]`) | `105/110` (95.5%) | `110/110` (100.0%) |
| `79m` PersonalEmb vs Stock | `100,000` | `+0.72 pp` (`[+0.55, +0.91]`) | `-0.1174` (`[-0.1534, -0.0891]`) | `90/110` (81.8%) | `102/110` (92.7%) |
| `79m` KL-LoRA `r=8` vs Stock | `100,000` | `+4.10 pp` (`[+3.76, +4.46]`) | `-0.5661` (`[-0.6310, -0.5083]`) | `110/110` (100.0%) | `110/110` (100.0%) |
| `79m` KL-LoRA `r=8` vs PersonalEmb | `100,000` | `+3.38 pp` (`[+3.08, +3.68]`) | `-0.4487` (`[-0.4917, -0.4084]`) | `110/110` (100.0%) | `110/110` (100.0%) |
| `79m` KL-LoRA + Book vs KL-LoRA | `100,000` | `+0.04 pp` (`[+0.00, +0.07]`) | `-0.0032` (`[-0.0051, -0.0011]`) | `51/110` (46.4%) | `64/110` (58.2%) |
| `79m` KL-LoRA `r=8` vs Stock | `20,000` | `+2.92 pp` (`[+2.57, +3.27]`) | `-0.4130` (`[-0.4768, -0.3543]`) | `107/110` (97.3%) | `108/110` (98.2%) |
| `79m` KL-LoRA `r=8` vs Stock (ply >= 31 only) | `100,000` | `+2.55 pp` (`[+2.28, +2.82]`) | `-0.3586` (`[-0.4088, -0.3150]`) | `109/110` (99.1%) | `110/110` (100.0%) |
| `79m` KL-LoRA vs `23m` KL-LoRA | `100,000` | `+0.57 pp` (`[+0.44, +0.69]`) | `-0.0753` (`[-0.0809, -0.0699]`) | `90/110` (81.8%) | `110/110` (100.0%) |
| `79m` KL-LoRA + Book vs `23m` KL-LoRA + Book | `100,000` | `+0.51 pp` (`[+0.38, +0.64]`) | `-0.0712` (`[-0.0767, -0.0658]`) | `88/110` (80.0%) | `110/110` (100.0%) |
| `23m` KL-LoRA vs `79m` Stock | `100,000` | `+3.53 pp` (`[+3.18, +3.91]`) | `-0.4908` (`[-0.5546, -0.4332]`) | `108/110` (98.2%) | `110/110` (100.0%) |

---

## Phase Decomposition: Early Moves (`ply 11–30`) vs. Pure Middlegame/Endgame (`ply >= 31`)

In `data/unseen.tar.zst`, plies `<= 10` are stripped, so `ply 11–30` represents ~41.5% of test positions (where EloTwin's `+ Book` can fire) and `ply >= 31` represents ~58.5% of test positions (where `+ Book` **never** fires, isolating pure neural personalization).

| Model & Method (`M = 100,000`) | Early (`ply 11–30`) T1 / T3 / Ppl | Pure Late (`ply >= 31`) T1 / T3 / Ppl | Book Hit Rate (`overall` / `ply 11–30`) |
| --- | ---: | ---: | ---: |
| Stock Maia-3 `23m` | `0.5061 / 0.7905 / 4.6289` | `0.5546 / 0.8280 / 3.8885` | — |
| Maia-3 `23m` + Book | `0.5208 / 0.7967 / 4.4775` | `0.5546 / 0.8280 / 3.8885` | `3.5%` / `9.2%` |
| Maia-3 `23m` PersonalEmb | `0.5186 / 0.8035 / 4.3878` | `0.5632 / 0.8347 / 3.7616` | — |
| **Maia-3 `23m` KL-LoRA `r=8`** | `0.5697 / 0.8429 / 3.7098` | `0.5793 / 0.8489 / 3.5366` | — |
| **Maia-3 `23m` KL-LoRA `r=8` + Book** | `0.5719 / 0.8431 / 3.6919` | `0.5793 / 0.8489 / 3.5366` | `3.5%` / `9.2%` |
| Stock Maia-3 `79m` | `0.5092 / 0.7932 / 4.5724` | `0.5595 / 0.8317 / 3.8242` | — |
| Maia-3 `79m` + Book | `0.5231 / 0.7990 / 4.4293` | `0.5595 / 0.8317 / 3.8242` | `3.5%` / `9.2%` |
| Maia-3 `79m` PersonalEmb | `0.5184 / 0.8016 / 4.4105` | `0.5651 / 0.8368 / 3.7325` | — |
| **Maia-3 `79m` KL-LoRA `r=8`** | `0.5753 / 0.8466 / 3.6292` | `0.5849 / 0.8526 / 3.4657` | — |
| **Maia-3 `79m` KL-LoRA `r=8` + Book** | `0.5761 / 0.8465 / 3.6220` | `0.5849 / 0.8526 / 3.4657` | `3.5%` / `9.2%` |

---

## 11-Bin Rating Breakdown at `M = 100,000` (10 Players per Bin)

| Elo Bin | N | `23m` Stock | `23m` KL-LoRA + Book | `79m` Stock | `79m` PersonalEmb | **`79m` KL-LoRA + Book** | `79m` Δ Top-1 / Δ Ppl |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `<1100` | 10 | `0.5072 / 4.6773` | `0.5546 / 3.9568` | `0.5078 / 4.6329` | `0.5203 / 4.4256` | **`0.5593 / 3.8947`** | `+5.15 pp / -0.738` |
| `1100-1199` | 10 | `0.5167 / 4.3892` | `0.5647 / 3.7216` | `0.5183 / 4.3395` | `0.5275 / 4.2275` | **`0.5696 / 3.6631`** | `+5.14 pp / -0.676` |
| `1200-1299` | 10 | `0.5072 / 4.7220` | `0.5506 / 3.9548` | `0.5088 / 4.6531` | `0.5183 / 4.5032` | **`0.5537 / 3.8761`** | `+4.48 pp / -0.777` |
| `1300-1399` | 10 | `0.5131 / 4.4641` | `0.5572 / 3.8708` | `0.5176 / 4.4156` | `0.5217 / 4.3226` | **`0.5597 / 3.8095`** | `+4.21 pp / -0.606` |
| `1400-1499` | 10 | `0.5313 / 4.1794` | `0.5658 / 3.7000` | `0.5338 / 4.1176` | `0.5443 / 4.0036` | **`0.5699 / 3.6354`** | `+3.60 pp / -0.482` |
| `1500-1599` | 10 | `0.5270 / 4.2245` | `0.5737 / 3.6058` | `0.5316 / 4.1506` | `0.5414 / 4.0090` | **`0.5784 / 3.5317`** | `+4.68 pp / -0.619` |
| `1600-1699` | 10 | `0.5378 / 4.0418` | `0.5803 / 3.5019` | `0.5435 / 3.9858` | `0.5498 / 3.8856` | **`0.5830 / 3.4285`** | `+3.96 pp / -0.557` |
| `1700-1799` | 10 | `0.5464 / 3.9350` | `0.5799 / 3.5286` | `0.5502 / 3.8594` | `0.5554 / 3.7841` | **`0.5848 / 3.4435`** | `+3.46 pp / -0.416` |
| `1800-1899` | 10 | `0.5652 / 3.6855` | `0.6044 / 3.2174` | `0.5727 / 3.6341` | `0.5761 / 3.5691` | **`0.6118 / 3.1604`** | `+3.91 pp / -0.474` |
| `1900-1999` | 10 | `0.5742 / 3.5696` | `0.6035 / 3.2167` | `0.5799 / 3.5096` | `0.5830 / 3.4720` | **`0.6111 / 3.1469`** | `+3.12 pp / -0.363` |
| `>=2000` | 10 | `0.5759 / 3.6719` | `0.6118 / 3.1265` | `0.5840 / 3.5814` | `0.5899 / 3.3863` | **`0.6217 / 3.0281`** | `+3.77 pp / -0.553` |

---

## Per-User Training Latency, Adapter Size & Modal L40S Cost

| Model | LoRA Params (fp16 size) | `M = 8,000` LoRA Time / Cost | `M = 20,000` LoRA Time / Cost | `M = 100,000` LoRA (2 ep) Time / Cost | Full 110-Player Sweep Actual Cost |
| --- | ---: | ---: | ---: | ---: | ---: |
| **Maia-3 `23m`** | `219,904` (`430 KB`) | `8.0s` (`$0.0044`) | `11.9s` (`$0.0065`) | `41.5s` (`$0.0225`) | `$6.30` |
| **Maia-3 `79m`** | `436,992` (`854 KB`) | `18.4s` (`$0.0100`) | `27.4s` (`$0.0149`) | `95.5s` (`$0.0517`) | `$12.75` |

---

## Key Engineering & Scientific Conclusions

1. **Rank-8 LoRA (`β_KL = 0.2`) far outperforms a direct 128-d embedding on Maia-3:** A 128-dim `PersonalEmb` on frozen Maia-3 gains only `+0.72` to `+1.02 pp` over Stock at `M=100k`, whereas `KL-LoRA r=8` scales steeply from `M=800` through `M=100,000` (`+3.96` to `+4.10 pp` over Stock, with `+2.47` to `+2.55 pp` in pure `ply >= 31` middlegame/endgame where no opening book applies).
2. **Why `+ Book` gain is smaller here than on full PGN games:** `data/unseen.tar.zst` discards plies `1–10` (the densest part of a player's opening repertoire), so `+ Book` only matches `~3.5%` of all test positions (`~9.2%` of `ply 11–30`), adding `+0.5–0.6 pp` over Stock and `+0.04–0.09 pp` on top of `KL-LoRA` (vs. `+7.9 pp` on plies `1–20` / `+2.1 pp` overall in full PGN games in [benchmarks/baseline/report.md](../baseline/report.md), where plies `1–30` are intact). In EloTwin production, **Bayesian Opening Tree + KL-LoRA `r=8`** remain cleanly complementary: the Book memorizes exact opening theory at `$0`, while KL-LoRA captures deep middlegame/endgame style.
3. **`Maia-3 23m` KL-LoRA `r=8` vs. `79m`:** `23m` KL-LoRA `r=8` already beats **Stock `79m`** by `+3.53 pp` Top-1 / `-0.49` perplexity while costing ~2.2× less to train (`~42s` at 100k, `~12s` at 20k = `<$0.01/user`) and shipping a ~430 KB adapter — making `23m` KL-LoRA the ideal default tier and `79m` KL-LoRA the maximum-fidelity pro tier.
4. **Scope & Open Ablations:** This benchmark establishes the end-to-end gain of the full training recipe (`rank-8 LoRA + forward-KL β=0.2 + zero-leakage chronological early stopping`) under Maia4All's exact `(player_elo, player_elo)` evaluation protocol. Two controlled ablations remain queued before formal publication: (a) sweeping `β_KL = 0` vs. `0.2` to isolate KL regularization from early stopping, and (b) running the same rank-8 LoRA adapter directly on `Maia-2` to isolate adaptation method from the Maia-3 backbone.
