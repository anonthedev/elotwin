#!/usr/bin/env python3
"""Generate report.md and summary_stats.json for the 55-player full-game benchmark.

Usage:
    .cache/maia4all/.venv/bin/python benchmarks/fullgame-55/build_report.py
    .cache/maia4all/.venv/bin/python benchmarks/fullgame-55/build_report.py --mode pilot
    .cache/maia4all/.venv/bin/python benchmarks/fullgame-55/build_report.py --self-test
"""

from __future__ import annotations

import argparse
import json
import math
import tempfile
from pathlib import Path
from typing import Any

import numpy as np

BASE_DIR = Path(__file__).resolve().parent
RESULTS_DIR = BASE_DIR / "results"
L40S_USD_PER_HOUR = 1.95

SYSTEMS = (
    ("stock", "Stock Maia-3"),
    ("stockPlusBook", "Stock + Book"),
    ("personalEmb", "PersonalEmb"),
    ("personalEmbPlusBook", "PersonalEmb + Book"),
    ("lora", "KL-LoRA r=8"),
    ("loraPlusBook", "KL-LoRA r=8 + Book"),
)

PHASES = (
    ("overall", "Overall"),
    ("opening", "Opening 1–20"),
    ("ply_1_10", "Ply 1–10"),
    ("ply_11_20", "Ply 11–20"),
    ("ply_21_30", "Ply 21–30"),
    ("middlegame", "Middlegame 21+"),
    ("ply_31_plus", "Ply 31+"),
)

DELTA_PAIRS = (
    ("LoRA vs Stock", "lora", "stock"),
    ("LoRA+Book vs LoRA", "loraPlusBook", "lora"),
    ("Stock+Book vs Stock", "stockPlusBook", "stock"),
    ("LoRA+Book vs Stock", "loraPlusBook", "stock"),
    ("LoRA+Book vs Stock+Book", "loraPlusBook", "stockPlusBook"),
    ("LoRA vs PersonalEmb", "lora", "personalEmb"),
)

ELO_BINS = [
    ("<1100", 600, 1100),
    ("1100-1199", 1100, 1200),
    ("1200-1299", 1200, 1300),
    ("1300-1399", 1300, 1400),
    ("1400-1499", 1400, 1500),
    ("1500-1599", 1500, 1600),
    ("1600-1699", 1600, 1700),
    ("1700-1799", 1700, 1800),
    ("1800-1899", 1800, 1900),
    ("1900-1999", 1900, 2000),
    (">=2000", 2000, 9999),
]

BOOK_HIT_PHASES = (
    ("overall", "Overall"),
    ("opening", "Opening 1–20"),
    ("ply_1_10", "Ply 1–10"),
    ("ply_11_20", "Ply 11–20"),
    ("ply_21_30", "Ply 21–30"),
    ("ply_31_plus", "Ply 31+"),
)


def player_elo(player: dict[str, Any]) -> int:
    if player.get("targetElo") is not None:
        return int(player["targetElo"])
    if player.get("profileElo") is not None:
        return int(player["profileElo"])
    return 1500


def get_bucket(player: dict[str, Any], method: str, phase: str = "overall") -> dict[str, Any]:
    return player[method][phase]


def macro(players: list[dict[str, Any]], method: str, phase: str = "overall") -> dict[str, float]:
    vals = [get_bucket(p, method, phase) for p in players if get_bucket(p, method, phase)["positions"] > 0]
    n = len(vals)
    if n == 0:
        return {"top1": 0.0, "top3": 0.0, "perplexity": 0.0, "nll": 0.0, "positions": 0.0}
    return {
        "top1": sum(v["top1"] for v in vals) / n,
        "top3": sum(v["top3"] for v in vals) / n,
        "perplexity": sum(v["perplexity"] for v in vals) / n,
        "nll": sum(float(v.get("nll", math.log(max(v["perplexity"], 1e-12)))) for v in vals) / n,
        "positions": float(sum(int(v["positions"]) for v in vals)),
    }


def paired_bootstrap(
    a_vals: list[float],
    b_vals: list[float],
    *,
    higher_is_better: bool = True,
    n_boot: int = 10000,
    seed: int = 42,
) -> dict[str, float]:
    a = np.asarray(a_vals, dtype=np.float64)
    b = np.asarray(b_vals, dtype=np.float64)
    diff = a - b
    mean_diff = float(diff.mean()) if len(diff) else 0.0
    if len(diff) == 0:
        return {"mean": 0.0, "ci_lo": 0.0, "ci_hi": 0.0, "wins": 0, "ties": 0, "total": 0}
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, len(diff), size=(n_boot, len(diff)))
    boot_means = diff[idx].mean(axis=1)
    lo, hi = np.percentile(boot_means, [2.5, 97.5])
    wins = int((diff > 0).sum()) if higher_is_better else int((diff < 0).sum())
    ties = int((diff == 0).sum())
    return {
        "mean": mean_diff,
        "ci_lo": float(lo),
        "ci_hi": float(hi),
        "wins": wins,
        "ties": ties,
        "total": int(len(diff)),
    }


def group_split(players: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    return {
        "skilled": [p for p in players if player_elo(p) < 1600],
        "advanced": [p for p in players if 1600 <= player_elo(p) < 2000],
        "master": [p for p in players if player_elo(p) >= 2000],
        "overall": players,
    }


def bin_split(players: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    out: dict[str, list[dict[str, Any]]] = {}
    for name, lo, hi in ELO_BINS:
        if name == "<1100":
            out[name] = [p for p in players if player_elo(p) < 1100]
        elif name == ">=2000":
            out[name] = [p for p in players if player_elo(p) >= 2000]
        else:
            out[name] = [p for p in players if lo <= player_elo(p) < hi]
    return out


def fmt_cell(t1: float, ppl: float, t3: float | None = None) -> str:
    if t3 is None:
        return f"`{t1:.4f} / {ppl:.4f}`"
    return f"`{t1:.4f} / {t3:.4f} / {ppl:.4f}`"


def fmt_ci_pp(st: dict[str, float]) -> str:
    return f"`{st['mean']*100:+.2f} pp` (`[{st['ci_lo']*100:+.2f}, {st['ci_hi']*100:+.2f}]`)"


def fmt_ci_ppl(st: dict[str, float]) -> str:
    return f"`{st['mean']:+.4f}` (`[{st['ci_lo']:+.4f}, {st['ci_hi']:+.4f}]`)"


def mean_book_hits(players: list[dict[str, Any]], phase: str) -> dict[str, float]:
    hits = []
    rates = []
    positions = 0
    hit_sum = 0
    for p in players:
        bh = (p.get("bookHits") or {}).get(phase) or {}
        n = int(bh.get("positions") or 0)
        h = int(bh.get("hits") or 0)
        positions += n
        hit_sum += h
        if n > 0:
            rates.append(float(bh.get("hitRate", h / n)))
            hits.append(h)
    n_players = max(1, len(rates))
    return {
        "meanHitRate": (sum(rates) / n_players) if rates else 0.0,
        "microHitRate": (hit_sum / positions) if positions else 0.0,
        "hits": float(hit_sum),
        "positions": float(positions),
    }


def build_summary(data_by_model: dict[str, dict[str, Any]], mode: str) -> dict[str, Any]:
    summary: dict[str, Any] = {
        "mode": mode,
        "models": {},
    }
    for model, payload in data_by_model.items():
        players = payload["players"]
        n = len(players)
        model_sum: dict[str, Any] = {
            "numPlayers": n,
            "macro": {},
            "deltas": {},
            "eloGroups": {},
            "eloBins": {},
            "bookHits": {},
            "timing": {},
        }
        for method, _label in SYSTEMS:
            model_sum["macro"][method] = {phase: macro(players, method, phase) for phase, _ in PHASES}
        for phase, _ in PHASES:
            model_sum["deltas"][phase] = {}
            for label, a_key, b_key in DELTA_PAIRS:
                st_t1 = paired_bootstrap(
                    [get_bucket(p, a_key, phase)["top1"] for p in players],
                    [get_bucket(p, b_key, phase)["top1"] for p in players],
                    higher_is_better=True,
                )
                st_pp = paired_bootstrap(
                    [get_bucket(p, a_key, phase)["perplexity"] for p in players],
                    [get_bucket(p, b_key, phase)["perplexity"] for p in players],
                    higher_is_better=False,
                )
                model_sum["deltas"][phase][label] = {"top1": st_t1, "perplexity": st_pp}
        groups = group_split(players)
        for gname, grecs in groups.items():
            model_sum["eloGroups"][gname] = {
                "n": len(grecs),
                "macro": {
                    method: {phase: macro(grecs, method, phase) for phase, _ in PHASES}
                    for method, _ in SYSTEMS
                }
                if grecs
                else {},
            }
        bins = bin_split(players)
        for bname, brecs in bins.items():
            model_sum["eloBins"][bname] = {
                "n": len(brecs),
                "macro": {
                    method: macro(brecs, method, "overall")
                    for method, _ in SYSTEMS
                }
                if brecs
                else {},
            }
        model_sum["bookHits"]["overallPlayers"] = {
            phase: mean_book_hits(players, phase) for phase, _ in BOOK_HIT_PHASES
        }
        model_sum["bookHits"]["eloGroups"] = {
            gname: {phase: mean_book_hits(grecs, phase) for phase, _ in BOOK_HIT_PHASES}
            for gname, grecs in groups.items()
            if grecs
        }
        gpu_s = sum(float(p.get("totalSeconds") or 0.0) for p in players)
        model_sum["timing"] = {
            "meanTotalSeconds": gpu_s / max(1, n),
            "totalGpuSeconds": gpu_s,
            "meanEmbSeconds": sum(float(p.get("embTrainSeconds") or 0.0) for p in players) / max(1, n),
            "meanLoraSeconds": sum(float(p.get("loraTrainSeconds") or 0.0) for p in players) / max(1, n),
            "loraTrainableParams": int(players[0].get("loraTrainableParams") or 0) if players else 0,
            "estimatedUsd": (gpu_s / 3600.0) * L40S_USD_PER_HOUR,
            "wallSeconds": float(payload.get("elapsedWallSeconds") or 0.0),
        }
        summary["models"][model] = model_sum
    return summary


def build_report(data_by_model: dict[str, dict[str, Any]], mode: str) -> str:
    models = [m for m in ("23m", "79m") if m in data_by_model]
    n_players = 0
    for m in models:
        n_players = max(n_players, len(data_by_model[m]["players"]))
    lines: list[str] = []
    mode_label = "pilot (1 player per Elo bin)" if mode == "pilot" else "full 55-player roster"
    lines.append("# Maia-3 Full-Game Personalization Benchmark (55 Lichess Blitz Players)")
    lines.append("")
    lines.append(
        f"- **Dataset:** Fresh Lichess rated blitz games with intact PGNs (plies `1–10` preserved), "
        f"**{n_players} players** stratified across the 11 Maia4All Elo bins, chronological 80/20 split, "
        f"latest ≤1000 games per player."
    )
    lines.append(
        "- **Protocol:** Exact chronological 80/20 split (`capped = ordered[-1000:]`), "
        "`target_elo` from the recency-weighted median of **train** games only (half-life 180 days, Lichess scale 600–2600), "
        "EloTwin Bayesian Opening Tree on train plies `1–30`, internal 90/10 fit/val split inside train, "
        "and Maia-3 8-ply board history. Metrics use `PROBABILITY_FLOOR = 1e-6`."
    )
    lines.append(
        "- **Zero Test Leakage:** PersonalEmb and KL-LoRA early stopping use only the last 10% of train games, "
        "with Stock (`epoch=0`) kept as fallback. Opening-tree construction never sees test games."
    )
    lines.append(f"- **Mode:** `{mode}` ({mode_label}).")
    for m in models:
        d = data_by_model[m]
        ps = d["players"]
        gpu_s = sum(float(p.get("totalSeconds") or 0.0) for p in ps)
        mean_s = gpu_s / max(1, len(ps))
        usd = (gpu_s / 3600.0) * L40S_USD_PER_HOUR
        wall = float(d.get("elapsedWallSeconds") or 0.0)
        lines.append(
            f"- **Maia-3 `{m}` Raw JSON:** [maia3-{m}-{mode}-results.json](./results/maia3-{m}-{mode}-results.json) — "
            f"`{len(ps)}` players, mean `{mean_s:.1f}s`/player on Modal L40S "
            f"(`{gpu_s/3600:.2f}` GPU-hrs, `${usd:.2f}` estimated, `{wall:.0f}s` wall-clock)."
        )
    lines.append("")

    lines.append("## Executive Summary")
    lines.append("")
    bullet = 1
    for m in models:
        ps = data_by_model[m]["players"]
        stock = macro(ps, "stock")
        lora = macro(ps, "lora")
        lora_book = macro(ps, "loraPlusBook")
        st_t1 = paired_bootstrap(
            [get_bucket(p, "lora")["top1"] for p in ps],
            [get_bucket(p, "stock")["top1"] for p in ps],
            higher_is_better=True,
        )
        st_pp = paired_bootstrap(
            [get_bucket(p, "lora")["perplexity"] for p in ps],
            [get_bucket(p, "stock")["perplexity"] for p in ps],
            higher_is_better=False,
        )
        ply = macro(ps, "loraPlusBook", "ply_1_10")
        ply_stock = macro(ps, "stock", "ply_1_10")
        lines.append(
            f"{bullet}. **Maia-3 `{m}` KL-LoRA r=8 + Book:** "
            f"**`{lora_book['top1']*100:.2f}%` Top-1 / `{lora_book['perplexity']:.4f}` perplexity** overall "
            f"(Stock `{stock['top1']*100:.2f}% / {stock['perplexity']:.4f}`). "
            f"Pure KL-LoRA vs Stock: {fmt_ci_pp(st_t1)} Top-1 and {fmt_ci_ppl(st_pp)} perplexity, "
            f"improving `{st_t1['wins']}/{st_t1['total']}` players in Top-1. "
            f"On previously redacted plies `1–10`, LoRA+Book reaches `{ply['top1']*100:.2f}% / {ply['perplexity']:.4f}` "
            f"vs Stock `{ply_stock['top1']*100:.2f}% / {ply_stock['perplexity']:.4f}`."
        )
        bullet += 1
    lines.append("")

    # Table 1: overall & phase macro averages
    lines.append("---")
    lines.append("")
    lines.append("## Table 1: Overall & Phase Macro-Averages")
    lines.append("")
    lines.append(
        "Macro-averaged **Top-1 / Top-3 / Perplexity** across players. "
        "Ply `1–10` is the slice stripped from the official Maia4All parquet release."
    )
    lines.append("")
    header_phases = [label for _, label in PHASES]
    lines.append("| Model & Method | " + " | ".join(header_phases) + " |")
    lines.append("| --- | " + " | ".join("---:" for _ in PHASES) + " |")
    for m in models:
        ps = data_by_model[m]["players"]
        for key, label in SYSTEMS:
            cells = []
            for phase, _ in PHASES:
                agg = macro(ps, key, phase)
                cells.append(fmt_cell(agg["top1"], agg["perplexity"], agg["top3"]))
            lines.append(f"| Maia-3 `{m}` {label} | " + " | ".join(cells) + " |")
    lines.append("")

    # Table 2: paired bootstrap
    lines.append("---")
    lines.append("")
    lines.append(f"## Table 2: Paired Bootstrap 95% CIs & Per-Player Win Rates (`N = {n_players}`)")
    lines.append("")
    lines.append("10,000 paired bootstrap resamples (`seed=42`) across players.")
    lines.append("")
    lines.append("| Model | Comparison | Phase | Δ Top-1 (95% CI) | Δ Perplexity (95% CI) | Top-1 Wins | Perplexity Wins |")
    lines.append("| --- | --- | --- | ---: | ---: | ---: | ---: |")
    for m in models:
        ps = data_by_model[m]["players"]
        for phase, phase_label in PHASES:
            for label, a_key, b_key in DELTA_PAIRS:
                st_t1 = paired_bootstrap(
                    [get_bucket(p, a_key, phase)["top1"] for p in ps],
                    [get_bucket(p, b_key, phase)["top1"] for p in ps],
                    higher_is_better=True,
                )
                st_pp = paired_bootstrap(
                    [get_bucket(p, a_key, phase)["perplexity"] for p in ps],
                    [get_bucket(p, b_key, phase)["perplexity"] for p in ps],
                    higher_is_better=False,
                )
                lines.append(
                    f"| `{m}` | {label} | {phase_label} | {fmt_ci_pp(st_t1)} | {fmt_ci_ppl(st_pp)} | "
                    f"`{st_t1['wins']}/{st_t1['total']}` | `{st_pp['wins']}/{st_pp['total']}` |"
                )
    lines.append("")

    # Table 3: Elo groups and 11 bins
    lines.append("---")
    lines.append("")
    lines.append("## Table 3: Elo-Group and 11-Bin Breakdown (Overall)")
    lines.append("")
    lines.append("Groups use each player's zero-leakage `targetElo` (train-only recency-weighted median).")
    lines.append("")
    lines.append("| Model & Method | Skilled (`<1600`) | Advanced (`1600–1999`) | Master (`>=2000`) | Overall |")
    lines.append("| --- | ---: | ---: | ---: | ---: |")
    for m in models:
        gs = group_split(data_by_model[m]["players"])
        for key, label in SYSTEMS:
            cells = []
            for g in ("skilled", "advanced", "master", "overall"):
                if not gs[g]:
                    cells.append("—")
                else:
                    agg = macro(gs[g], key)
                    cells.append(fmt_cell(agg["top1"], agg["perplexity"]))
            lines.append(f"| Maia-3 `{m}` {label} | " + " | ".join(cells) + " |")
    lines.append("")
    lines.append("### 11 Maia4All Elo bins")
    lines.append("")
    lines.append("| Elo Bin | N | " + " | ".join(f"`{m}` Stock" for m in models) + " | " + " | ".join(f"`{m}` LoRA+Book" for m in models) + " |")
    lines.append("| --- | ---: | " + " | ".join("---:" for _ in models) + " | " + " | ".join("---:" for _ in models) + " |")
    # Use first available model for N counts; bins are roster-aligned.
    ref_players = data_by_model[models[0]]["players"]
    ref_bins = bin_split(ref_players)
    for bname, _lo, _hi in ELO_BINS:
        n = len(ref_bins[bname])
        cells = [f"`{bname}`", str(n)]
        for m in models:
            brecs = bin_split(data_by_model[m]["players"])[bname]
            if brecs:
                agg = macro(brecs, "stock")
                cells.append(fmt_cell(agg["top1"], agg["perplexity"]))
            else:
                cells.append("—")
        for m in models:
            brecs = bin_split(data_by_model[m]["players"])[bname]
            if brecs:
                agg = macro(brecs, "loraPlusBook")
                cells.append(fmt_cell(agg["top1"], agg["perplexity"]))
            else:
                cells.append("—")
        lines.append("| " + " | ".join(cells) + " |")
    lines.append("")

    # Table 4: book hits
    lines.append("---")
    lines.append("")
    lines.append("## Table 4: Opening-Book Hit Rates by Phase and Elo Group")
    lines.append("")
    lines.append(
        "A hit is a test position at ply `≤ 30` whose train-built Bayesian Opening Tree node has "
        "`totalWeight ≥ 0.25`. Hit rates are macro-averaged across players."
    )
    lines.append("")
    lines.append("| Model | Group | " + " | ".join(label for _, label in BOOK_HIT_PHASES) + " |")
    lines.append("| --- | --- | " + " | ".join("---:" for _ in BOOK_HIT_PHASES) + " |")
    for m in models:
        ps = data_by_model[m]["players"]
        groups = group_split(ps)
        for gname, glabel in (
            ("overall", "Overall"),
            ("skilled", "Skilled <1600"),
            ("advanced", "Advanced 1600–1999"),
            ("master", "Master >=2000"),
        ):
            grecs = groups[gname]
            cells = []
            for phase, _ in BOOK_HIT_PHASES:
                if not grecs:
                    cells.append("—")
                else:
                    stats = mean_book_hits(grecs, phase)
                    cells.append(f"`{stats['meanHitRate']*100:.1f}%`")
            lines.append(f"| `{m}` | {glabel} | " + " | ".join(cells) + " |")
    lines.append("")

    # Table 5: timing / cost
    lines.append("---")
    lines.append("")
    lines.append("## Table 5: Timing, Adapter Size & Modal L40S Cost")
    lines.append("")
    lines.append("| Model | LoRA Params (fp16 size) | Mean Emb Time | Mean LoRA Time | Mean Total / Player | GPU-hrs | Est. Cost |")
    lines.append("| --- | ---: | ---: | ---: | ---: | ---: | ---: |")
    for m in models:
        ps = data_by_model[m]["players"]
        params = int(ps[0].get("loraTrainableParams") or 0) if ps else 0
        kb = params * 2 / 1024.0
        mean_emb = sum(float(p.get("embTrainSeconds") or 0.0) for p in ps) / max(1, len(ps))
        mean_lora = sum(float(p.get("loraTrainSeconds") or 0.0) for p in ps) / max(1, len(ps))
        mean_tot = sum(float(p.get("totalSeconds") or 0.0) for p in ps) / max(1, len(ps))
        gpu_s = sum(float(p.get("totalSeconds") or 0.0) for p in ps)
        usd = (gpu_s / 3600.0) * L40S_USD_PER_HOUR
        lines.append(
            f"| **Maia-3 `{m}`** | `{params:,}` (`{kb:.0f} KB`) | `{mean_emb:.1f}s` | `{mean_lora:.1f}s` | "
            f"`{mean_tot:.1f}s` | `{gpu_s/3600:.2f}` | `${usd:.2f}` |"
        )
    lines.append("")
    lines.append(
        "Validation diagnostics (mean): "
        + "; ".join(
            (
                f"`{m}` stock val MG ppl "
                f"`{sum(p['valDiagnostics']['stockValMgPpl'] for p in data_by_model[m]['players']) / max(1, len(data_by_model[m]['players'])):.3f}`, "
                f"LoRA fallback `{sum(1 for p in data_by_model[m]['players'] if p.get('valDiagnostics', {}).get('loraFellBackToStock'))}"
                f"/{len(data_by_model[m]['players'])}`"
            )
            for m in models
            if data_by_model[m]["players"] and data_by_model[m]["players"][0].get("valDiagnostics")
        )
        + "."
    )
    lines.append("")
    return "\n".join(lines)


def _mock_phase(top1: float, ppl: float, positions: int) -> dict[str, Any]:
    return {
        "positions": positions,
        "top1": top1,
        "top3": min(0.99, top1 + 0.22),
        "nll": math.log(ppl),
        "perplexity": ppl,
        "nllExact": math.log(ppl),
        "perplexityExact": ppl,
    }


def _mock_system(base_top1: float, base_ppl: float, lift: float) -> dict[str, Any]:
    out = {}
    phase_pos = {
        "overall": 1200,
        "opening": 400,
        "middlegame": 800,
        "ply_1_10": 180,
        "ply_11_20": 220,
        "ply_21_30": 200,
        "ply_31_plus": 600,
    }
    for phase, n in phase_pos.items():
        adj = 0.03 if phase in {"opening", "ply_1_10", "ply_11_20"} else 0.0
        out[phase] = _mock_phase(min(0.95, base_top1 + lift + adj), max(1.5, base_ppl - 8 * lift), n)
    return out


def make_mock_results(mode: str, model: str) -> dict[str, Any]:
    n = 11 if mode == "pilot" else 55
    players = []
    bins = [b[0] for b in ELO_BINS]
    for i in range(n):
        bin_name = bins[i % 11]
        if bin_name == "<1100":
            elo = 950
        elif bin_name == ">=2000":
            elo = 2150
        else:
            elo = int(bin_name.split("-")[0]) + 40
        lift_lora = 0.025 + 0.0001 * i
        player = {
            "protocol_version": "fullgame55_v1",
            "model": model,
            "username": f"mock{i:02d}",
            "bin": bin_name,
            "profileElo": elo,
            "targetElo": elo,
            "trainGames": 800,
            "testGames": 200,
            "fitPositions": 20000,
            "valPositions": 2200,
            "testPositions": 1200,
            "loraTrainableParams": 220000 if model == "23m" else 440000,
            "embTrainSeconds": 12.0,
            "loraTrainSeconds": 28.0 if model == "23m" else 51.0,
            "totalSeconds": 70.0 if model == "23m" else 110.0,
            "bookHits": {
                phase: {
                    "hits": 40 if phase != "ply_31_plus" else 0,
                    "positions": 200,
                    "hitRate": 0.0 if phase == "ply_31_plus" else 0.2,
                }
                for phase, _ in BOOK_HIT_PHASES
            },
            "valDiagnostics": {
                "stockValMgPpl": 4.1,
                "embBestValMgPpl": 3.9,
                "embBestEpoch": 3,
                "loraBestValMgPpl": 3.5,
                "loraBestEpoch": 4,
                "loraFellBackToStock": False,
            },
            "stock": _mock_system(0.50, 4.20, 0.0),
            "stockPlusBook": _mock_system(0.50, 4.20, 0.012),
            "personalEmb": _mock_system(0.50, 4.20, 0.008),
            "personalEmbPlusBook": _mock_system(0.50, 4.20, 0.018),
            "lora": _mock_system(0.50, 4.20, lift_lora),
            "loraPlusBook": _mock_system(0.50, 4.20, lift_lora + 0.01),
        }
        players.append(player)
    return {
        "generatedAt": "2026-12-19T00:00:00Z",
        "protocol_version": "fullgame55_v1",
        "mode": mode,
        "model": model,
        "numPlayers": n,
        "elapsedWallSeconds": 123.0,
        "players": players,
        "aggregate": {},
    }


def run_self_test() -> None:
    data = {m: make_mock_results("pilot", m) for m in ("23m", "79m")}
    report = build_report(data, "pilot")
    summary = build_summary(data, "pilot")
    assert "Table 1: Overall & Phase Macro-Averages" in report
    assert "Paired Bootstrap" in report
    assert "Ply 1–10" in report
    assert "Opening-Book Hit Rates" in report
    assert "LoRA vs Stock" in report
    assert "23m" in summary["models"] and "79m" in summary["models"]
    assert summary["models"]["23m"]["numPlayers"] == 11
    delta = summary["models"]["23m"]["deltas"]["overall"]["LoRA vs Stock"]["top1"]
    assert delta["total"] == 11
    assert delta["wins"] == 11
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        (tmp_path / "report.md").write_text(report, encoding="utf-8")
        (tmp_path / "summary_stats.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
        assert (tmp_path / "report.md").stat().st_size > 500
    print("build_report.py self-test passed")


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Build the fullgame-55 benchmark report")
    p.add_argument("--mode", choices=("pilot", "full"), default="full")
    p.add_argument("--self-test", action="store_true")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.self_test:
        run_self_test()
        return 0

    data_by_model: dict[str, dict[str, Any]] = {}
    for m in ("23m", "79m"):
        path = RESULTS_DIR / f"maia3-{m}-{args.mode}-results.json"
        if path.exists():
            data_by_model[m] = json.loads(path.read_text(encoding="utf-8"))
    if not data_by_model:
        raise FileNotFoundError(
            f"No {args.mode} results JSON found in {RESULTS_DIR}. "
            f"Expected maia3-23m-{args.mode}-results.json and/or maia3-79m-{args.mode}-results.json."
        )

    report_md = build_report(data_by_model, args.mode)
    summary = build_summary(data_by_model, args.mode)
    report_path = BASE_DIR / ("report.md" if args.mode == "full" else "report-pilot.md")
    summary_path = RESULTS_DIR / (
        "summary_stats.json" if args.mode == "full" else "summary_stats-pilot.json"
    )
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    report_path.write_text(report_md, encoding="utf-8")
    summary_path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(f"Generated {report_path} and {summary_path} for models={list(data_by_model.keys())}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
