"""Build the standalone EloTwin Benchmark Report website from raw JSON results.

Reads:
  - benchmarks/maia4all-110/results/maia3-23m-full-results.json
  - benchmarks/maia4all-110/results/maia3-79m-full-results.json
  - benchmarks/baseline/maia4all-results.json
  - benchmarks/baseline/maia3-23m-adapt-results.json
  - benchmarks/baseline/maia3-79m-adapt-results.json

Outputs:
  - benchmarks/maia4all-110/index.html (100% self-contained static website)

Usage:
    python3 benchmarks/maia4all-110/build_site.py
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np

BASE_DIR = Path(__file__).resolve().parent
RESULTS_DIR = BASE_DIR / "results"
BASELINE_DIR = BASE_DIR.parent / "baseline"
FULLGAME_SUMMARY = BASE_DIR.parent / "fullgame-55" / "results" / "summary_stats.json"
PAPER_URL = "https://github.com/anonthedev/elotwin/blob/main/paper/main.pdf"
L40S_USD_PER_HOUR = 1.95

# Official Maia4All released & paper baselines from .cache/maia4all/RESULTS.md
MAIA4ALL_TABLE1 = {
    "Maia2 (stock)": {
        "800": [0.5220, 4.4040],
        "2000": [0.5220, 4.4040],
        "8000": [0.5220, 4.4040],
        "20000": [0.5220, 4.4040],
        "100000": [0.5220, 4.4040],
    },
    "Maia2-Strength": {
        "800": [0.5241, 4.3540],
        "2000": [0.5254, 4.3296],
        "8000": [0.5266, 4.3082],
        "20000": [0.5269, 4.3035],
        "100000": [0.5281, 4.2903],
    },
    "Maia4All-Strength": {
        "800": [0.5285, 4.2997],
        "2000": [0.5327, 4.2416],
        "8000": [0.5370, 4.1662],
        "20000": [0.5383, 4.1423],
        "100000": [0.5417, 4.0945],
    },
    "Maia4All-Prototype (released)": {
        "800": [0.5349, 4.1937],
        "2000": [0.5379, 4.1513],
        "8000": [0.5406, 4.1050],
        "20000": [0.5419, 4.0926],
        "100000": [0.5443, 4.0577],
    },
    "Maia4All-Prototype (paper)": {
        "800": [0.5322, 4.2988],
        "2000": [0.5334, 4.2669],
        "8000": [0.5348, 4.2431],
        "20000": [0.5365, 4.2295],
        "100000": [0.5381, 4.1899],
    },
}

MAIA4ALL_TABLE2 = {
    "Maia2 (stock)": {
        "skilled": [0.5091, 4.6306],
        "advanced": [0.5380, 4.1026],
        "master": [0.5358, 4.2506],
        "overall": [0.5220, 4.4040],
    },
    "Maia2-Strength": {
        "skilled": [0.5163, 4.5009],
        "advanced": [0.5427, 4.0199],
        "master": [0.5403, 4.1078],
        "overall": [0.5281, 4.2903],
    },
    "Maia4All-Strength": {
        "skilled": [0.5313, 4.2649],
        "advanced": [0.5551, 3.8657],
        "master": [0.5508, 3.9871],
        "overall": [0.5417, 4.0945],
    },
    "Maia4All-Prototype (released)": {
        "skilled": [0.5328, 4.2332],
        "advanced": [0.5593, 3.8252],
        "master": [0.5532, 3.9342],
        "overall": [0.5443, 4.0577],
    },
    "Maia4All-Prototype (paper)": {
        "skilled": [0.5261, 4.4018],
        "advanced": [0.5408, 4.1048],
        "master": [0.5554, 3.9219],
        "overall": [0.5381, 4.1899],
    },
}

ELO_BINS = [
    ("<1100", 0, 1100),
    ("1100–1199", 1100, 1200),
    ("1200–1299", 1200, 1300),
    ("1300–1399", 1300, 1400),
    ("1400–1499", 1400, 1500),
    ("1500–1599", 1500, 1600),
    ("1600–1699", 1600, 1700),
    ("1700–1799", 1700, 1800),
    ("1800–1899", 1800, 1900),
    ("1900–1999", 1900, 2000),
    ("≥2000", 2000, 9999),
]

PREFIXES = ["800", "2000", "8000", "20000", "100000"]


def get_bucket(player: dict[str, Any], method: str, prefix: str | None = None, phase: str = "overall") -> dict[str, Any]:
    if method == "stock":
        return player["stock"][phase]
    assert prefix is not None
    return player["by_prefix"][prefix][method][phase]


def macro(players: list[dict[str, Any]], method: str, prefix: str | None = None, phase: str = "overall") -> dict[str, float]:
    vals = [get_bucket(p, method, prefix, phase) for p in players]
    n = len(vals)
    return {
        "top1": round(sum(v["top1"] for v in vals) / n, 6),
        "top3": round(sum(v["top3"] for v in vals) / n, 6),
        "ppl": round(sum(v["perplexity"] for v in vals) / n, 6),
    }


def paired_bootstrap(
    a_vals: list[float],
    b_vals: list[float],
    *,
    higher_is_better: bool = True,
    n_boot: int = 10000,
    seed: int = 42,
) -> dict[str, Any]:
    a = np.asarray(a_vals, dtype=np.float64)
    b = np.asarray(b_vals, dtype=np.float64)
    diff = a - b
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, len(diff), size=(n_boot, len(diff)))
    boot_means = diff[idx].mean(axis=1)
    lo, hi = np.percentile(boot_means, [2.5, 97.5])
    wins = int((diff > 0).sum()) if higher_is_better else int((diff < 0).sum())
    return {
        "mean": round(float(diff.mean()), 6),
        "lo": round(float(lo), 6),
        "hi": round(float(hi), 6),
        "wins": wins,
        "total": int(len(diff)),
    }


def build_payload() -> dict[str, Any]:
    d23 = json.loads((RESULTS_DIR / "maia3-23m-full-results.json").read_text())
    d79 = json.loads((RESULTS_DIR / "maia3-79m-full-results.json").read_text())
    by_model = {"23m": d23, "79m": d79}

    methods = [
        ("stock", "Stock Maia-3"),
        ("stock_book", "+ Opening Tree ($0)"),
        ("personal_emb", "PersonalEmb"),
        ("personal_emb_book", "PersonalEmb + Book"),
        ("kl_lora", "LoRA r=8"),
        ("kl_lora_book", "LoRA r=8 + Book"),
    ]

    # Table 1 scaling across M
    table1: dict[str, dict[str, list[float]]] = {k: v for k, v in MAIA4ALL_TABLE1.items()}
    for m in ("23m", "79m"):
        ps = by_model[m]["players"]
        for mkey, label in methods:
            name = f"Maia-3 {m} {label}" if mkey != "stock" else f"Stock Maia-3 {m}"
            table1[name] = {}
            for pfx in PREFIXES:
                mc = macro(ps, mkey, None if mkey == "stock" else pfx)
                table1[name][pfx] = [round(mc["top1"], 4), round(mc["ppl"], 4), round(mc["top3"], 4)]

    # Table 2 skill bands at M=100,000
    table2: dict[str, dict[str, list[float]]] = {}
    for k, v in MAIA4ALL_TABLE2.items():
        table2[k] = {band: [vals[0], vals[1], None] for band, vals in v.items()}

    for m in ("23m", "79m"):
        ps = by_model[m]["players"]
        bands = {
            "skilled": [p for p in ps if p["player_elo"] < 1600],
            "advanced": [p for p in ps if 1600 <= p["player_elo"] < 2000],
            "master": [p for p in ps if p["player_elo"] >= 2000],
            "overall": ps,
        }
        for mkey, label in methods:
            name = f"Maia-3 {m} {label}" if mkey != "stock" else f"Stock Maia-3 {m}"
            table2[name] = {}
            for bname, bps in bands.items():
                mc = macro(bps, mkey, None if mkey == "stock" else "100000")
                table2[name][bname] = [round(mc["top1"], 4), round(mc["ppl"], 4), round(mc["top3"], 4)]

    # Same-backbone Maia-2 LoRA control, all 110 players. Report β = 0.
    maia2 = json.loads((RESULTS_DIR / "maia2-lora-full-110.json").read_text())
    m2ps = maia2["players"]

    def m2_macro(beta: str, prefix: str, phase: str = "overall") -> dict[str, float]:
        vals = [p["by_prefix"][prefix]["by_beta"][beta]["val_selected"][phase] for p in m2ps]
        n = len(vals)
        return {
            "top1": sum(v["top1"] for v in vals) / n,
            "top3": sum(v["top3"] for v in vals) / n,
            "ppl": sum(v["perplexity"] for v in vals) / n,
        }

    table1["Maia-2 LoRA r=8"] = {}
    for pfx in PREFIXES:
        mc = m2_macro("0.0", pfx)
        table1["Maia-2 LoRA r=8"][pfx] = [round(mc["top1"], 4), round(mc["ppl"], 4), round(mc["top3"], 4)]

    m2_bands = {
        "skilled": [p for p in m2ps if p["player_elo"] < 1600],
        "advanced": [p for p in m2ps if 1600 <= p["player_elo"] < 2000],
        "master": [p for p in m2ps if p["player_elo"] >= 2000],
        "overall": m2ps,
    }
    table2["Maia-2 LoRA r=8"] = {}
    for bname, bps in m2_bands.items():
        vals = [p["by_prefix"]["100000"]["by_beta"]["0.0"]["val_selected"]["overall"] for p in bps]
        n = len(vals)
        table2["Maia-2 LoRA r=8"][bname] = [
            round(sum(v["top1"] for v in vals) / n, 4),
            round(sum(v["perplexity"] for v in vals) / n, 4),
            round(sum(v["top3"] for v in vals) / n, 4),
        ]

    n2 = len(m2ps)
    maia2_control = {
        "prefixes": PREFIXES,
        "stock_ours": [
            round(sum(p["stock"]["overall"]["top1"] for p in m2ps) / n2, 4),
            round(sum(p["stock"]["overall"]["perplexity"] for p in m2ps) / n2, 4),
        ],
        "prototype": {pfx: MAIA4ALL_TABLE1["Maia4All-Prototype (released)"][pfx] for pfx in PREFIXES},
        "lora_b0": {
            pfx: [round(m2_macro("0.0", pfx)["top1"], 4), round(m2_macro("0.0", pfx)["ppl"], 4)]
            for pfx in PREFIXES
        },
        "lora_b02": {
            pfx: [round(m2_macro("0.2", pfx)["top1"], 4), round(m2_macro("0.2", pfx)["ppl"], 4)]
            for pfx in PREFIXES
        },
        "bands_b0": table2["Maia-2 LoRA r=8"],
        "ply31_stock": [
            round(sum(p["stock"]["ply_31_plus"]["top1"] for p in m2ps) / n2, 4),
            round(sum(p["stock"]["ply_31_plus"]["perplexity"] for p in m2ps) / n2, 4),
        ],
        "ply31_lora": [
            round(m2_macro("0.0", "100000", "ply_31_plus")["top1"], 4),
            round(m2_macro("0.0", "100000", "ply_31_plus")["ppl"], 4),
        ],
        "wins_vs_stock": sum(
            1
            for p in m2ps
            if p["by_prefix"]["100000"]["by_beta"]["0.0"]["val_selected"]["overall"]["top1"]
            > p["stock"]["overall"]["top1"]
        ),
    }

    kl = json.loads((RESULTS_DIR / "maia3-23m-kl-ablation-11p.json").read_text())
    kl_ps = kl["players"]
    kl_prefixes = [str(x) for x in kl["prefixes"]]
    nkl = len(kl_ps)
    kl_rows = []
    for beta in kl["betas"]:
        bkey = str(beta)
        row: dict[str, Any] = {"beta": beta, "by_m": {}}
        for pfx in kl_prefixes:
            vals = [p["by_prefix"][pfx]["by_beta"][bkey]["val_selected"]["overall"] for p in kl_ps]
            row["by_m"][pfx] = [
                round(sum(v["top1"] for v in vals) / nkl, 4),
                round(sum(v["perplexity"] for v in vals) / nkl, 4),
            ]
        kl_rows.append(row)
    kl_sweep = {
        "n": nkl,
        "prefixes": kl_prefixes,
        "stock": [
            round(sum(p["stock"]["overall"]["top1"] for p in kl_ps) / nkl, 4),
            round(sum(p["stock"]["overall"]["perplexity"] for p in kl_ps) / nkl, 4),
        ],
        "rows": kl_rows,
    }

    # 11-bin rating breakdown at M=100,000
    bins_out = []
    for label, lo, hi in ELO_BINS:
        entry: dict[str, Any] = {"bin": label}
        for m in ("23m", "79m"):
            bps = [p for p in by_model[m]["players"] if lo <= p["player_elo"] < hi]
            entry["n"] = len(bps)
            for mkey in ("stock", "stock_book", "personal_emb", "kl_lora", "kl_lora_book"):
                mc = macro(bps, mkey, None if mkey == "stock" else "100000")
                entry[f"{m}_{mkey}"] = [round(mc["top1"], 4), round(mc["ppl"], 4)]
        bins_out.append(entry)

    # Phase decomposition at M=100,000
    phases_out = []
    for m in ("23m", "79m"):
        ps = by_model[m]["players"]
        hit_overall = sum(p["by_prefix"]["100000"]["book_hits"]["hits"] for p in ps) / sum(p["test_total"] for p in ps)
        hit_early = sum(p["by_prefix"]["100000"]["book_hits"]["hits"] for p in ps) / sum(p["stock"]["ply_11_30"]["positions"] for p in ps)
        for mkey, label in [
            ("stock", f"Stock Maia-3 {m}"),
            ("stock_book", f"Maia-3 {m} + Book ($0)"),
            ("personal_emb", f"Maia-3 {m} PersonalEmb"),
            ("kl_lora", f"Maia-3 {m} LoRA r=8"),
            ("kl_lora_book", f"Maia-3 {m} LoRA r=8 + Book"),
        ]:
            early = macro(ps, mkey, None if mkey == "stock" else "100000", "ply_11_30")
            late = macro(ps, mkey, None if mkey == "stock" else "100000", "ply_31_plus")
            ov = macro(ps, mkey, None if mkey == "stock" else "100000", "overall")
            phases_out.append({
                "model": m,
                "method": mkey,
                "label": label,
                "early": [round(early["top1"], 4), round(early["top3"], 4), round(early["ppl"], 4)],
                "late": [round(late["top1"], 4), round(late["top3"], 4), round(late["ppl"], 4)],
                "overall": [round(ov["top1"], 4), round(ov["top3"], 4), round(ov["ppl"], 4)],
                "hit_overall": round(hit_overall, 4) if "book" in mkey else None,
                "hit_early": round(hit_early, 4) if "book" in mkey else None,
            })

    # Paired bootstrap CIs
    ci_specs = [
        ("79m LoRA r=8 vs Stock 79m", "79m", "kl_lora", "stock", "100000", "overall"),
        ("79m LoRA r=8 vs PersonalEmb", "79m", "kl_lora", "personal_emb", "100000", "overall"),
        ("79m LoRA (ply ≥ 31 only) vs Stock", "79m", "kl_lora", "stock", "100000", "ply_31_plus"),
        ("79m LoRA @ M=20k vs Stock", "79m", "kl_lora", "stock", "20000", "overall"),
        ("23m LoRA r=8 vs Stock 23m", "23m", "kl_lora", "stock", "100000", "overall"),
        ("23m LoRA (ply ≥ 31 only) vs Stock", "23m", "kl_lora", "stock", "100000", "ply_31_plus"),
        ("23m LoRA vs Stock 79m (cross-size)", "cross_23_vs_79s", "kl_lora", "stock", "100000", "overall"),
        ("79m LoRA vs 23m LoRA", "cross_79_vs_23", "kl_lora", "kl_lora", "100000", "overall"),
    ]
    boot_rows = []
    p23_map = {p["player_id"]: p for p in d23["players"]}
    p79_map = {p["player_id"]: p for p in d79["players"]}
    pids = sorted(p79_map.keys())
    for label, mode, ma, mb, pfx, phase in ci_specs:
        if mode in ("23m", "79m"):
            pmap = p23_map if mode == "23m" else p79_map
            a_t1 = [get_bucket(pmap[pid], ma, None if ma == "stock" else pfx, phase)["top1"] for pid in pids]
            b_t1 = [get_bucket(pmap[pid], mb, None if mb == "stock" else pfx, phase)["top1"] for pid in pids]
            a_pp = [get_bucket(pmap[pid], ma, None if ma == "stock" else pfx, phase)["perplexity"] for pid in pids]
            b_pp = [get_bucket(pmap[pid], mb, None if mb == "stock" else pfx, phase)["perplexity"] for pid in pids]
        elif mode == "cross_23_vs_79s":
            a_t1 = [get_bucket(p23_map[pid], "kl_lora", pfx, phase)["top1"] for pid in pids]
            b_t1 = [get_bucket(p79_map[pid], "stock", None, phase)["top1"] for pid in pids]
            a_pp = [get_bucket(p23_map[pid], "kl_lora", pfx, phase)["perplexity"] for pid in pids]
            b_pp = [get_bucket(p79_map[pid], "stock", None, phase)["perplexity"] for pid in pids]
        else:
            a_t1 = [get_bucket(p79_map[pid], "kl_lora", pfx, phase)["top1"] for pid in pids]
            b_t1 = [get_bucket(p23_map[pid], "kl_lora", pfx, phase)["top1"] for pid in pids]
            a_pp = [get_bucket(p79_map[pid], "kl_lora", pfx, phase)["perplexity"] for pid in pids]
            b_pp = [get_bucket(p23_map[pid], "kl_lora", pfx, phase)["perplexity"] for pid in pids]
        boot_rows.append({
            "label": label,
            "m": int(pfx),
            "t1": paired_bootstrap(a_t1, b_t1, higher_is_better=True),
            "ppl": paired_bootstrap(a_pp, b_pp, higher_is_better=False),
        })

    # Per-player compact data for the interactive 110-player explorer
    players_explorer: dict[str, list[dict[str, Any]]] = {}
    for m in ("23m", "79m"):
        plist = []
        for p in sorted(by_model[m]["players"], key=lambda x: (x["player_elo"], x["player_id"])):
            rec: dict[str, Any] = {
                "id": p["player_id"],
                "elo": p["player_elo"],
                "train": p["train_total"],
                "stock": [
                    round(p["stock"]["overall"]["top1"], 4),
                    round(p["stock"]["overall"]["perplexity"], 4),
                    round(p["stock"]["ply_31_plus"]["top1"], 4),
                    round(p["stock"]["ply_31_plus"]["perplexity"], 4),
                ],
                "p": {},
            }
            for pfx in PREFIXES:
                bp = p["by_prefix"][pfx]
                rec["p"][pfx] = {
                    "sb": [round(bp["stock_book"]["overall"]["top1"], 4), round(bp["stock_book"]["overall"]["perplexity"], 4)],
                    "pe": [round(bp["personal_emb"]["overall"]["top1"], 4), round(bp["personal_emb"]["overall"]["perplexity"], 4)],
                    "kl": [
                        round(bp["kl_lora"]["overall"]["top1"], 4),
                        round(bp["kl_lora"]["overall"]["perplexity"], 4),
                        round(bp["kl_lora"]["ply_31_plus"]["top1"], 4),
                        round(bp["kl_lora"]["ply_31_plus"]["perplexity"], 4),
                    ],
                    "klb": [round(bp["kl_lora_book"]["overall"]["top1"], 4), round(bp["kl_lora_book"]["overall"]["perplexity"], 4)],
                }
            plist.append(rec)
        players_explorer[m] = plist

    # Economics & timings
    econ = {}
    for m in ("23m", "79m"):
        ps = by_model[m]["players"]
        params = ps[0]["lora_trainable_params"]
        total_gpu_s = sum(p["timings"]["total_sec"] for p in ps)
        per_m = {}
        for pfx in PREFIXES:
            mean_lora_s = sum(p["by_prefix"][pfx]["lora_sec"] for p in ps) / len(ps)
            per_m[pfx] = {
                "sec": round(mean_lora_s, 1),
                "usd": round((mean_lora_s / 3600.0) * L40S_USD_PER_HOUR, 5),
            }
        econ[m] = {
            "params": params,
            "kb_fp16": round(params * 2 / 1024.0),
            "sweep_usd": round((total_gpu_s / 3600.0) * L40S_USD_PER_HOUR, 2),
            "sweep_gpu_hrs": round(total_gpu_s / 3600.0, 2),
            "wall_min": round(by_model[m]["wall_seconds"] / 60.0, 1),
            "per_m": per_m,
        }

    # Full-game 55-player benchmark with plies 1-10 intact.
    fg_json = json.loads(FULLGAME_SUMMARY.read_text())

    def _agg_row(name: str, agg_obj: dict[str, Any], cost: str, tier: str) -> dict[str, Any]:
        return {
            "name": name,
            "open_t1": round(agg_obj["opening"]["top1"] * 100, 1),
            "open_ppl": round(agg_obj["opening"]["perplexity"], 2),
            "late_t1": round(agg_obj["ply_31_plus"]["top1"] * 100, 1),
            "late_ppl": round(agg_obj["ply_31_plus"]["perplexity"], 2),
            "ov_t1": round(agg_obj["overall"]["top1"] * 100, 2),
            "ov_t3": round(agg_obj["overall"]["top3"] * 100, 2),
            "ov_ppl": round(agg_obj["overall"]["perplexity"], 3),
            "ply_1_10": round(agg_obj["ply_1_10"]["top1"] * 100, 2),
            "cost": cost,
            "tier": tier,
        }

    m23 = fg_json["models"]["23m"]["macro"]
    m79 = fg_json["models"]["79m"]["macro"]
    full_game = {
        "systems": [
            _agg_row("Stock Maia-3 23m", m23["stock"], "$0", "stock"),
            _agg_row("Stock Maia-3 23m + Opening Tree", m23["stockPlusBook"], "$0 browser", "elotwin_free"),
            _agg_row("Maia-3 23m LoRA", m23["lora"], "~$0.02 / 430 KB", "elotwin_23"),
            _agg_row("Maia-3 23m LoRA + Book", m23["loraPlusBook"], "~$0.02 / 430 KB", "elotwin_23"),
            _agg_row("Stock Maia-3 79m", m79["stock"], "$0", "stock"),
            _agg_row("Stock Maia-3 79m + Opening Tree", m79["stockPlusBook"], "$0 browser", "elotwin_free"),
            _agg_row("Maia-3 79m LoRA", m79["lora"], "~$0.05 / 854 KB", "elotwin_79"),
            _agg_row("Maia-3 79m LoRA + Book", m79["loraPlusBook"], "~$0.05 / 854 KB", "elotwin_79"),
        ],
        "phases": [
            {
                "name": "Stock 79m",
                "values": [
                    round(m79["stock"]["ply_1_10"]["top1"] * 100, 2),
                    round(m79["stock"]["ply_11_20"]["top1"] * 100, 2),
                    round(m79["stock"]["ply_21_30"]["top1"] * 100, 2),
                    round(m79["stock"]["ply_31_plus"]["top1"] * 100, 2),
                ],
            },
            {
                "name": "Stock 79m + book",
                "values": [
                    round(m79["stockPlusBook"]["ply_1_10"]["top1"] * 100, 2),
                    round(m79["stockPlusBook"]["ply_11_20"]["top1"] * 100, 2),
                    round(m79["stockPlusBook"]["ply_21_30"]["top1"] * 100, 2),
                    round(m79["stockPlusBook"]["ply_31_plus"]["top1"] * 100, 2),
                ],
            },
            {
                "name": "79m LoRA + book",
                "values": [
                    round(m79["loraPlusBook"]["ply_1_10"]["top1"] * 100, 2),
                    round(m79["loraPlusBook"]["ply_11_20"]["top1"] * 100, 2),
                    round(m79["loraPlusBook"]["ply_21_30"]["top1"] * 100, 2),
                    round(m79["loraPlusBook"]["ply_31_plus"]["top1"] * 100, 2),
                ],
            },
        ],
    }

    return {
        "table1": table1,
        "table2": table2,
        "bins": bins_out,
        "phases": phases_out,
        "boot": boot_rows,
        "players": players_explorer,
        "econ": econ,
        "full_game": full_game,
        "maia2_control": maia2_control,
        "kl_sweep": kl_sweep,
    }


HTML_TEMPLATE = r"""<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>EloTwin Research — State of the Art in Personalized Chess AI</title>
  <meta name="description" content="Benchmark report: EloTwin rank-8 LoRA on Maia-3 vs Maia4All across 110 unseen players (225,280 moves), Maia-2 control, KL sweep, and full-game evaluation." />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=JetBrains+Mono:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <style>
    /* 03A Editorial Obsidian & Brass — EloTwin Design Tokens */
    :root, [data-theme="dark"] {
      --bg: #111211;
      --bg-elev: #161816;
      --card: #181a18;
      --card-hover: #1e211e;
      --fg: #f5efe3;
      --fg-soft: #d7d0c2;
      --muted: #9b9589;
      --border: #2a2d29;
      --border-strong: #393d37;
      --brass: #d4a853;
      --brass-bright: #ecd08e;
      --brass-dim: rgba(212, 168, 83, 0.14);
      --felt: #4f946b;
      --felt-bright: #67b888;
      --felt-dim: rgba(79, 148, 107, 0.16);
      --crimson: #e06348;
      --crimson-dim: rgba(224, 99, 72, 0.15);
      --slate: #7a8699;
      --sky: #5ea9e6;
      --violet: #b388eb;
      --radius: 12px;
      --shadow: 0 12px 36px rgba(0, 0, 0, 0.34);
    }

    [data-theme="light"] {
      --bg: #f5f0e6;
      --bg-elev: #efe9dc;
      --card: #fffdf8;
      --card-hover: #faf6ec;
      --fg: #181714;
      --fg-soft: #36332c;
      --muted: #666055;
      --border: #dcd3c1;
      --border-strong: #c8bda6;
      --brass: #a8761c;
      --brass-bright: #855e18;
      --brass-dim: rgba(184, 134, 43, 0.12);
      --felt: #2d6346;
      --felt-bright: #1f4f35;
      --felt-dim: rgba(45, 99, 70, 0.12);
      --crimson: #c84b31;
      --crimson-dim: rgba(200, 75, 49, 0.12);
      --slate: #647082;
      --sky: #2b75b3;
      --violet: #7b4bb7;
      --shadow: 0 10px 28px rgba(24, 23, 20, 0.07);
    }

    * { box-sizing: border-box; }
    html { scroll-behavior: smooth; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--fg);
      font-family: "Plus Jakarta Sans", ui-sans-serif, system-ui, -apple-system, sans-serif;
      font-size: 15px;
      line-height: 1.65;
      background-image:
        radial-gradient(ellipse 75% 42% at 50% -8%, var(--brass-dim), transparent 70%),
        radial-gradient(ellipse 50% 35% at 92% 4%, var(--felt-dim), transparent 65%);
      background-attachment: fixed;
      -webkit-font-smoothing: antialiased;
    }

    .font-serif { font-family: "Instrument Serif", Georgia, serif; font-weight: 400; }
    .font-mono { font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, monospace; font-variant-numeric: tabular-nums; }

    /* Top Nav */
    .nav {
      position: sticky;
      top: 0;
      z-index: 40;
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      background: color-mix(in srgb, var(--bg) 84%, transparent);
      border-bottom: 1px solid var(--border);
    }
    .nav-inner {
      max-width: 1140px;
      margin: 0 auto;
      padding: 12px 24px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      text-decoration: none;
      color: var(--fg);
    }
    .brand-mark {
      width: 28px;
      height: 28px;
      border-radius: 7px;
      background: linear-gradient(135deg, var(--brass), color-mix(in srgb, var(--brass) 65%, #3d2a08));
      color: #14120e;
      display: grid;
      place-items: center;
      font-size: 16px;
      font-weight: 700;
      box-shadow: 0 2px 10px rgba(212, 168, 83, 0.25);
    }
    .brand-name { font-weight: 700; letter-spacing: -0.02em; font-size: 15px; }
    .brand-tag {
      font-size: 11px;
      color: var(--muted);
      border-left: 1px solid var(--border-strong);
      padding-left: 10px;
      font-family: "JetBrains Mono", monospace;
    }
    .nav-links {
      display: flex;
      align-items: center;
      gap: 18px;
      font-size: 13px;
    }
    .nav-links a {
      color: var(--muted);
      text-decoration: none;
      transition: color 0.15s;
    }
    .nav-links a:hover { color: var(--fg); }
    .theme-btn {
      background: var(--card);
      border: 1px solid var(--border);
      color: var(--fg);
      border-radius: 8px;
      padding: 6px 11px;
      font-size: 12px;
      font-family: "JetBrains Mono", monospace;
      cursor: pointer;
      transition: border-color 0.15s, background 0.15s;
    }
    .theme-btn:hover { border-color: var(--brass); }

    /* Layout Container */
    .container {
      max-width: 1140px;
      margin: 0 auto;
      padding: 0 24px 96px;
    }

    /* Hero */
    .hero {
      padding: 64px 0 36px;
      border-bottom: 1px solid var(--border);
    }
    .eyebrow {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-family: "JetBrains Mono", monospace;
      font-size: 11.5px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--brass-bright);
      background: var(--brass-dim);
      border: 1px solid color-mix(in srgb, var(--brass) 35%, transparent);
      padding: 5px 12px;
      border-radius: 999px;
      margin-bottom: 20px;
    }
    .eyebrow-dot {
      width: 7px; height: 7px; border-radius: 50%; background: var(--felt-bright);
      box-shadow: 0 0 0 3px var(--felt-dim);
    }
    .hero h1 {
      font-family: "Instrument Serif", Georgia, serif;
      font-weight: 400;
      font-size: clamp(2.5rem, 5.4vw, 4.25rem);
      line-height: 1.04;
      letter-spacing: -0.015em;
      margin: 0 0 20px;
      max-width: 940px;
    }
    .hero h1 em {
      color: var(--brass-bright);
      font-style: italic;
    }
    .hero-sub {
      font-size: 17px;
      color: var(--fg-soft);
      max-width: 780px;
      margin: 0 0 34px;
      line-height: 1.65;
    }

    /* KPI Strip */
    .kpis {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 14px;
    }
    .kpi {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 18px 18px 16px;
      position: relative;
      overflow: hidden;
      box-shadow: var(--shadow);
    }
    .kpi::before {
      content: "";
      position: absolute;
      inset: 0 0 auto 0;
      height: 2px;
      background: linear-gradient(90deg, var(--brass), transparent);
      opacity: 0.85;
    }
    .kpi.kpi-felt::before { background: linear-gradient(90deg, var(--felt-bright), transparent); }
    .kpi-label {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.07em;
      color: var(--muted);
      font-family: "JetBrains Mono", monospace;
      margin-bottom: 8px;
    }
    .kpi-num {
      font-family: "JetBrains Mono", monospace;
      font-size: 26px;
      font-weight: 700;
      letter-spacing: -0.03em;
      line-height: 1.15;
      color: var(--fg);
    }
    .kpi-num span.unit { font-size: 15px; font-weight: 500; color: var(--muted); }
    .kpi-delta {
      margin-top: 8px;
      font-size: 12.5px;
      color: var(--felt-bright);
      font-weight: 600;
    }
    .kpi-note {
      margin-top: 3px;
      font-size: 12px;
      color: var(--muted);
    }

    /* Sections */
    section {
      padding-top: 64px;
    }
    .sec-head {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: 16px;
      margin-bottom: 24px;
    }
    .sec-num {
      font-family: "JetBrains Mono", monospace;
      font-size: 11.5px;
      text-transform: uppercase;
      letter-spacing: 0.1em;
      color: var(--brass);
      margin-bottom: 6px;
    }
    .sec-title {
      font-family: "Instrument Serif", Georgia, serif;
      font-size: clamp(1.9rem, 3.2vw, 2.65rem);
      line-height: 1.1;
      margin: 0;
      font-weight: 400;
    }
    .sec-desc {
      max-width: 760px;
      color: var(--fg-soft);
      margin: 10px 0 0;
      font-size: 15px;
    }

    /* Cards & Grids */
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 22px 24px;
      box-shadow: var(--shadow);
    }
    .grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; }
    .grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px; }

    /* Controls / Segmented Pills */
    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
    }
    .seg {
      display: inline-flex;
      background: var(--bg-elev);
      border: 1px solid var(--border);
      border-radius: 9px;
      padding: 3px;
      gap: 2px;
    }
    .seg button {
      border: 0;
      background: transparent;
      color: var(--muted);
      font-family: "JetBrains Mono", monospace;
      font-size: 12px;
      padding: 6px 12px;
      border-radius: 6px;
      cursor: pointer;
      transition: all 0.15s;
    }
    .seg button.active {
      background: var(--brass);
      color: #14120e;
      font-weight: 600;
    }
    .seg button:hover:not(.active) { color: var(--fg); }

    /* Competitive Landscape Cards */
    .pillar-tag {
      display: inline-block;
      font-family: "JetBrains Mono", monospace;
      font-size: 10.5px;
      text-transform: uppercase;
      letter-spacing: 0.07em;
      padding: 3px 8px;
      border-radius: 5px;
      margin-bottom: 12px;
    }
    .tag-muted { background: var(--bg-elev); color: var(--muted); border: 1px solid var(--border); }
    .tag-warn { background: var(--crimson-dim); color: var(--crimson); border: 1px solid color-mix(in srgb, var(--crimson) 30%, transparent); }
    .tag-win { background: var(--felt-dim); color: var(--felt-bright); border: 1px solid color-mix(in srgb, var(--felt) 35%, transparent); }
    .pillar h3 { margin: 0 0 8px; font-size: 17px; font-weight: 600; }
    .pillar p { margin: 0 0 12px; color: var(--fg-soft); font-size: 14px; }
    .pillar-stat {
      padding-top: 12px;
      border-top: 1px solid var(--border);
      font-family: "JetBrains Mono", monospace;
      font-size: 12.5px;
      color: var(--muted);
    }
    .pillar-stat strong { color: var(--fg); }
    .card.highlight {
      border-color: color-mix(in srgb, var(--brass) 55%, var(--border));
      background: linear-gradient(180deg, color-mix(in srgb, var(--brass) 6%, var(--card)), var(--card));
    }

    /* Legend & SVG Chart Container */
    .chart-card {
      position: relative;
    }
    .chart-top {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 14px;
    }
    .chart-title { font-size: 16px; font-weight: 600; margin: 0; }
    .chart-sub { font-size: 12.5px; color: var(--muted); margin: 2px 0 0; }
    .legend {
      display: flex;
      flex-wrap: wrap;
      gap: 14px;
      margin-bottom: 14px;
      font-size: 12px;
      color: var(--fg-soft);
    }
    .legend-item {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      cursor: pointer;
      user-select: none;
      transition: opacity 0.15s;
    }
    .legend-item.dim { opacity: 0.3; }
    .swatch { width: 11px; height: 11px; border-radius: 3px; display: inline-block; }
    .swatch.dashed { border: 2px dashed currentColor; background: transparent !important; }
    .svg-wrap { position: relative; width: 100%; }
    svg { display: block; width: 100%; height: auto; overflow: visible; }
    .axis-label { font-family: "JetBrains Mono", monospace; font-size: 11px; fill: var(--muted); }
    .gridline { stroke: var(--border); stroke-dasharray: 3 4; stroke-width: 1; }
    .val-label { font-family: "JetBrains Mono", monospace; font-size: 10.5px; font-weight: 600; }

    /* Tooltip */
    .tooltip {
      position: fixed;
      pointer-events: none;
      z-index: 90;
      background: color-mix(in srgb, var(--card) 96%, #000);
      border: 1px solid var(--border-strong);
      border-radius: 9px;
      padding: 10px 13px;
      font-size: 12px;
      color: var(--fg);
      box-shadow: 0 14px 32px rgba(0, 0, 0, 0.45);
      min-width: 190px;
      max-width: 310px;
      opacity: 0;
      transform: translateY(4px);
      transition: opacity 0.12s, transform 0.12s;
    }
    .tooltip.show { opacity: 1; transform: translateY(0); }
    .tt-title { font-weight: 700; margin-bottom: 6px; font-family: "JetBrains Mono", monospace; color: var(--brass-bright); font-size: 12px; }
    .tt-row { display: flex; justify-content: space-between; gap: 14px; padding: 2px 0; font-family: "JetBrains Mono", monospace; font-size: 11.5px; }
    .tt-key { color: var(--muted); }
    .tt-val { font-weight: 600; color: var(--fg); }
    .tt-good { color: var(--felt-bright); font-weight: 700; }

    /* Callout Banner */
    .callout {
      display: flex;
      gap: 14px;
      align-items: flex-start;
      background: var(--brass-dim);
      border: 1px solid color-mix(in srgb, var(--brass) 35%, transparent);
      border-radius: 10px;
      padding: 14px 18px;
      margin-top: 18px;
      font-size: 13.5px;
      color: var(--fg-soft);
    }
    .callout strong { color: var(--fg); }
    .callout-icon { font-size: 18px; line-height: 1.3; flex-shrink: 0; }
    .callout.felt {
      background: var(--felt-dim);
      border-color: color-mix(in srgb, var(--felt) 35%, transparent);
    }

    /* Tables */
    .table-wrap {
      overflow-x: auto;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      background: var(--card);
      margin-top: 18px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
    }
    th {
      text-align: right;
      padding: 11px 14px;
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--muted);
      border-bottom: 1px solid var(--border);
      background: var(--bg-elev);
      white-space: nowrap;
    }
    th:first-child, td:first-child { text-align: left; }
    td {
      padding: 10px 14px;
      border-bottom: 1px solid color-mix(in srgb, var(--border) 65%, transparent);
      font-family: "JetBrains Mono", monospace;
      font-size: 12.5px;
      text-align: right;
      white-space: nowrap;
    }
    td:first-child {
      font-family: "Plus Jakarta Sans", sans-serif;
      font-size: 13.5px;
      font-weight: 500;
    }
    tr:last-child td { border-bottom: 0; }
    tr.row-win td {
      background: color-mix(in srgb, var(--brass) 9%, transparent);
      font-weight: 600;
    }
    tr.row-win td:first-child { color: var(--brass-bright); font-weight: 700; }
    tr.row-win2 td {
      background: color-mix(in srgb, var(--felt) 8%, transparent);
    }
    tr.row-win2 td:first-child { color: var(--felt-bright); font-weight: 600; }
    tr.row-comp td { color: var(--fg-soft); }
    .sub-ppl { color: var(--muted); font-size: 11.5px; }
    .badge {
      display: inline-block;
      font-family: "JetBrains Mono", monospace;
      font-size: 10.5px;
      padding: 2px 7px;
      border-radius: 5px;
      margin-left: 6px;
      vertical-align: middle;
    }
    .badge-sota { background: var(--brass); color: #14120e; font-weight: 700; }
    .badge-sweet { background: var(--felt-dim); color: var(--felt-bright); border: 1px solid color-mix(in srgb, var(--felt) 40%, transparent); }
    .badge-free { background: var(--bg-elev); color: var(--fg-soft); border: 1px solid var(--border-strong); }
    .badge-comp { background: var(--crimson-dim); color: var(--crimson); }
    .delta-pos { color: var(--felt-bright); font-weight: 600; }

    /* Architecture Flow */
    .arch-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 16px;
      margin-top: 10px;
    }
    .arch-step {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 20px;
      position: relative;
    }
    .arch-num {
      font-family: "JetBrains Mono", monospace;
      font-size: 11px;
      color: var(--brass);
      margin-bottom: 8px;
    }
    .arch-step h3 { margin: 0 0 8px; font-size: 16px; }
    .arch-step p { margin: 0 0 12px; font-size: 13.5px; color: var(--fg-soft); }
    .eq {
      background: var(--bg-elev);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 9px 12px;
      font-family: "JetBrains Mono", monospace;
      font-size: 12px;
      color: var(--brass-bright);
      overflow-x: auto;
    }

    /* Interactive Cost Calculator */
    .calc-grid {
      display: grid;
      grid-template-columns: 1.15fr 0.85fr;
      gap: 20px;
      align-items: stretch;
    }
    .slider-group { margin-bottom: 18px; }
    .slider-label {
      display: flex;
      justify-content: space-between;
      font-size: 13px;
      margin-bottom: 7px;
    }
    .slider-label strong { font-family: "JetBrains Mono", monospace; color: var(--brass-bright); }
    input[type="range"] {
      width: 100%;
      accent-color: var(--brass);
      cursor: pointer;
    }
    .calc-out {
      background: var(--bg-elev);
      border: 1px solid var(--border-strong);
      border-radius: 10px;
      padding: 18px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 14px;
    }
    .calc-metric {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      border-bottom: 1px solid var(--border);
      padding-bottom: 10px;
    }
    .calc-metric:last-child { border-bottom: 0; padding-bottom: 0; }
    .calc-metric span { font-size: 12.5px; color: var(--muted); }
    .calc-metric strong { font-family: "JetBrains Mono", monospace; font-size: 19px; color: var(--fg); }
    .calc-metric strong.accent { color: var(--felt-bright); font-size: 24px; }

    /* Footer */
    footer {
      border-top: 1px solid var(--border);
      padding: 36px 24px 56px;
      max-width: 1140px;
      margin: 0 auto;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 18px;
      font-size: 13px;
      color: var(--muted);
    }
    footer a { color: var(--brass-bright); text-decoration: none; }
    footer a:hover { text-decoration: underline; }

    /* Responsive */
    @media (max-width: 920px) {
      .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .grid-2, .grid-3, .arch-grid, .calc-grid { grid-template-columns: 1fr; }
      .nav-links { display: none; }
    }
    @media (max-width: 520px) {
      .kpis { grid-template-columns: 1fr; }
      .container { padding: 0 16px 64px; }
    }
  </style>
</head>
<body>
  <nav class="nav">
    <div class="nav-inner">
      <a class="brand" href="#top">
        <span class="brand-mark">♞</span>
        <span class="brand-name">EloTwin</span>
        <span class="brand-tag">BENCHMARK REPORT</span>
      </a>
      <div class="nav-links">
        <a href="#landscape">Why We Win</a>
        <a href="#table1">History Scaling</a>
        <a href="#table2">Skill Bands</a>
        <a href="#players">All 110 Players</a>
        <a href="#fullgame">Full Games</a>
        <a href="#ablations">Ablations</a>
        <a href="#architecture">How It Works</a>
        <a href="#economics">Economics</a>
        <a href="https://github.com/anonthedev/elotwin/blob/main/paper/main.pdf">Paper</a>
      </div>
      <button class="theme-btn" id="themeToggle" type="button">☀ Light</button>
    </div>
  </nav>

  <main class="container" id="top">
    <!-- HERO -->
    <header class="hero">
      <div class="eyebrow">
        <span class="eyebrow-dot"></span>
        Official Maia4All 110-Player Unseen Cohort · 225,280 Held-Out Moves
      </div>
      <h1>How EloTwin Sets a New <em>State of the Art</em> in Personalized Chess AI</h1>
      <p class="hero-sub">
        We evaluated EloTwin's <strong>rank-8 LoRA + Bayesian Opening Tree</strong> on Maia-3 head-to-head against
        <strong>Maia-2</strong>, <strong>Maia4All-Strength</strong>, and <strong>Maia4All-Prototype (TMLR 2026)</strong> on their own
        official 110-player unseen benchmark cohort (735–2413 Elo) — plus a 55-player full-game benchmark with 378,013 held-out moves.
        The same adapter on Maia-2 reaches <strong>55.32%</strong> at <code>M = 100,000</code>. A KL sweep shows the accuracy comes from LoRA.
        Every Maia4All player improved. Zero test leakage. Under 2 cents per user to train.
        <a href="https://github.com/anonthedev/elotwin/blob/main/paper/main.pdf">Read the paper</a>.
      </p>

      <div class="kpis">
        <div class="kpi">
          <div class="kpi-label">New SOTA (79m LoRA + Book)</div>
          <div class="kpi-num">58.21% <span class="unit">/ 3.511</span></div>
          <div class="kpi-delta">+3.78 pp &amp; -0.547 ppl vs Maia4All</div>
          <div class="kpi-note">Top-3: 85.07% · Master ≥2000: 62.17%</div>
        </div>
        <div class="kpi kpi-felt">
          <div class="kpi-label">Per-Player Win Rate (vs Stock)</div>
          <div class="kpi-num">110 / 110 <span class="unit">(100%)</span></div>
          <div class="kpi-delta">Zero regressions in T1 or Perplexity</div>
          <div class="kpi-note">Consistent across all 11 Elo bins</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">System Crossover vs Maia4All</div>
          <div class="kpi-num">M = 800 <span class="unit">(~34 games)</span></div>
          <div class="kpi-delta">54.83% / 3.957 beats Maia4All @ 100k</div>
          <div class="kpi-note">Maia-3 base + 0.76 pp LoRA lift (scales to +4.10 pp)</div>
        </div>
        <div class="kpi kpi-felt">
          <div class="kpi-label">Production Sweet Spot (23m)</div>
          <div class="kpi-num">430 KB <span class="unit">· $0.007</span></div>
          <div class="kpi-delta">57.70% / 3.582 (+3.27 pp vs Maia4All)</div>
          <div class="kpi-note">12s train @ 20k moves · beats Stock 79m</div>
        </div>
      </div>
    </header>

    <!-- SECTION 1: MARKET LANDSCAPE -->
    <section id="landscape">
      <div class="sec-head">
        <div>
          <div class="sec-num">01 / Market Landscape</div>
          <h2 class="sec-title">Why Every Existing Approach Hits a Ceiling</h2>
          <p class="sec-desc">
            Predicting a specific human's next chess move requires capturing two very different things:
            their exact <strong>opening repertoire</strong> and their recurring <strong>middlegame &amp; endgame habits</strong>.
            Existing chess AIs leave massive accuracy on the table.
          </p>
        </div>
      </div>

      <div class="grid-3">
        <div class="card pillar">
          <span class="pillar-tag tag-muted">1 · Generic Elo Models</span>
          <h3>Maia-2 &amp; Stock Maia-3</h3>
          <p>
            Conditioned only on rating band. They predict what an <em>average</em> 1600 player plays — not whether
            <em>you</em> play the King's Indian, trade queens early, or push flank pawns in endgames.
          </p>
          <div class="pillar-stat">
            110-player ceiling: <strong>52.20%</strong> (Maia-2) · <strong>54.07%</strong> (Stock Maia-3 79m)
          </div>
        </div>

        <div class="card pillar">
          <span class="pillar-tag tag-warn">2 · Frozen Embedding Vectors</span>
          <h3>Maia4All (TMLR 2026) &amp; PersonalEmb</h3>
          <p>
            Freezes the neural weights and compresses a player's style into a 128-float vector (with prototype
            enrichment &amp; matching-network init in Maia4All on Maia-2, or direct embedding tuning via PersonalEmb on
            Maia-3). On Maia-3, a 128-d embedding alone gains <strong>+0.72 to +1.02 pp</strong> over stock.
          </p>
          <div class="pillar-stat">
            110-player ceiling: <strong>54.43% / 4.058</strong> (Maia4All released) · <strong>54.80%</strong> (79m Emb)
          </div>
        </div>

        <div class="card pillar highlight">
          <span class="pillar-tag tag-win">3 · EloTwin Architecture</span>
          <h3>Opening Tree + LoRA on Maia-3</h3>
          <p>
            Pairs a <strong>$0 Bayesian Opening Tree</strong> (for exact early repertoire memory) with a
            <strong>rank-8 LoRA</strong> adapter and chronological validation early stopping with automatic Stock fallback.
            The 110-player Maia-3 tables use <code>β = 0.2</code>; the completed sweep shows <code>β = 0</code> matches that accuracy.
          </p>
          <div class="pillar-stat">
            110-player result: <strong>58.21% / 3.511</strong> · Full games: <strong>61.42% / 3.227</strong>
          </div>
        </div>
      </div>
    </section>

    <!-- SECTION 2: TABLE 1 HISTORY SCALING -->
    <section id="table1">
      <div class="sec-head">
        <div>
          <div class="sec-num">02 / History Scaling (Maia4All Table 1)</div>
          <h2 class="sec-title">Scaling From 25 Games to 3,000 Games</h2>
          <p class="sec-desc">
            Every system evaluated on the exact same chronological prefix of <code>M ∈ {800, 2k, 8k, 20k, 100k}</code>
            training moves per player, tested on 2,048 unseen future moves per player (225,280 total).
            Click legend items to isolate curves; hover any point for exact metrics.
          </p>
        </div>
        <div class="controls">
          <div class="seg" id="t1MetricSeg">
            <button type="button" class="active" data-metric="top1">Top-1 Accuracy ↑</button>
            <button type="button" data-metric="ppl">Perplexity ↓</button>
          </div>
        </div>
      </div>

      <div class="card chart-card">
        <div class="chart-top">
          <div>
            <h3 class="chart-title" id="t1ChartTitle">Top-1 Move Accuracy Across Player History Size (M)</h3>
            <p class="chart-sub">Macro-averaged across all 110 unseen players · Dashed lines = existing baselines, Solid lines = EloTwin</p>
          </div>
        </div>
        <div class="legend" id="t1Legend"></div>
        <div class="svg-wrap" id="t1Chart"></div>

        <div class="callout">
          <div class="callout-icon">⚡</div>
          <div>
            <strong>System-Level Crossover at M = 800 (~25 games):</strong> At <code>M = 800</code> moves,
            EloTwin <code>79m LoRA</code> reaches <strong>54.83% / 3.957</strong> — already ahead of
            <code>Maia4All-Prototype</code> at <strong>100,000 moves</strong> (<code>54.43% / 4.058</code>).
            At <code>M = 800</code>, that lead combines Maia-3's stronger base (<code>+1.87 pp</code> over Maia-2)
            with <code>+0.76 pp</code> of LoRA adaptation; as history grows to <code>M = 100,000</code>, LoRA's own
            personalization lift scales steeply to <strong>+4.10 pp</strong> over Stock Maia-3 (and <strong>+2.55 pp</strong>
            on pure <code>ply ≥ 31</code>).
          </div>
        </div>
      </div>

      <div class="table-wrap">
        <table id="t1Table"></table>
      </div>
    </section>

    <!-- SECTION 3: TABLE 2 SKILL BANDS & 11 ELO BINS -->
    <section id="table2">
      <div class="sec-head">
        <div>
          <div class="sec-num">03 / Strength Scaling (Maia4All Table 2 &amp; 11 Elo Bins)</div>
          <h2 class="sec-title">Dominant From 735 Elo Beginners to 2400+ Masters</h2>
          <p class="sec-desc">
            Full-history performance (<code>M = 100,000</code>) split by Maia4All's exact Table 2 skill tiers
            (<strong>Skilled &lt;1600</strong>: 60 players, <strong>Advanced 1600–1999</strong>: 40 players,
            <strong>Master ≥2000</strong>: 10 players) and across all 11 fine-grained 100-Elo rating bins.
          </p>
        </div>
        <div class="controls">
          <div class="seg" id="t2ViewSeg">
            <button type="button" class="active" data-view="bands">Table 2 Skill Bands</button>
            <button type="button" data-view="bins">All 11 Elo Bins</button>
          </div>
          <div class="seg" id="t2MetricSeg">
            <button type="button" class="active" data-metric="top1">Top-1 ↑</button>
            <button type="button" data-metric="ppl">Perplexity ↓</button>
          </div>
        </div>
      </div>

      <div class="card chart-card">
        <div class="chart-top">
          <div>
            <h3 class="chart-title" id="t2ChartTitle">Table 2: Top-1 Accuracy by Skill Band (M = 100,000)</h3>
            <p class="chart-sub" id="t2ChartSub">Hover any bar for exact Top-1, Perplexity, and margin over Maia4All-Prototype</p>
          </div>
        </div>
        <div class="legend" id="t2Legend"></div>
        <div class="svg-wrap" id="t2Chart"></div>

        <div class="callout felt">
          <div class="callout-icon">♛</div>
          <div>
            <strong>Massive Master-Tier Breakthrough:</strong> On players rated <strong>≥2000 Elo</strong>,
            <code>Maia4All-Prototype</code> stalls at <strong>55.32% / 3.934</strong> (actually lower than its 1600–1999 score).
            EloTwin <code>79m LoRA + Book</code> surges to <strong>62.17% / 3.028</strong> — a staggering
            <strong>+6.85 percentage point</strong> accuracy lead and <strong>-0.906 perplexity</strong> drop.
          </div>
        </div>
      </div>

      <div class="table-wrap">
        <table id="t2Table"></table>
      </div>
    </section>

    <!-- SECTION 4: ALL 110 PLAYERS & STATISTICAL RIGOR -->
    <section id="players">
      <div class="sec-head">
        <div>
          <div class="sec-num">04 / Every Single Player &amp; Statistical Proof</div>
          <h2 class="sec-title">110 Out of 110 Players Improved — Not a Single Regression</h2>
          <p class="sec-desc">
            Averages can hide outliers. Below is every individual unseen player in the cohort plotted by Elo.
            Switch models, history budgets, or isolate pure <strong>ply ≥ 31 middlegame/endgame</strong> (where the Opening Tree never fires).
          </p>
        </div>
        <div class="controls">
          <div class="seg" id="plModelSeg">
            <button type="button" class="active" data-model="79m">Maia-3 79m</button>
            <button type="button" data-model="23m">Maia-3 23m</button>
          </div>
          <div class="seg" id="plPrefixSeg">
            <button type="button" data-pfx="800">M=800</button>
            <button type="button" data-pfx="2000">M=2k</button>
            <button type="button" data-pfx="8000">M=8k</button>
            <button type="button" data-pfx="20000">M=20k</button>
            <button type="button" class="active" data-pfx="100000">M=100k</button>
          </div>
          <div class="seg" id="plPhaseSeg">
            <button type="button" class="active" data-phase="overall">All Plies (11+)</button>
            <button type="button" data-phase="late">Pure Middlegame (31+)</button>
          </div>
        </div>
      </div>

      <div class="card chart-card">
        <div class="chart-top">
          <div>
            <h3 class="chart-title" id="plChartTitle">Per-Player Top-1 Lift: LoRA r=8 vs Stock Maia-3 79m (M = 100,000)</h3>
            <p class="chart-sub" id="plChartSub">Each vertical segment shows one unseen player's jump from Stock (muted dot) to LoRA (highlighted dot). Hover any player to inspect.</p>
          </div>
          <div class="font-mono" id="plWinSummary" style="font-size:13px; color:var(--felt-bright); font-weight:700;"></div>
        </div>
        <div class="svg-wrap" id="plChart"></div>
      </div>

      <div class="grid-2" style="margin-top:18px;">
        <div class="card">
          <h3 class="chart-title" style="margin-bottom:4px;">Pure Middlegame Proof (Why It's Not Just an Opening Book)</h3>
          <p class="chart-sub" style="margin-bottom:14px;">
            Maia4All's dataset strips plies 1–10 (moves 1–5), leaving 41.5% in plies 11–30 and 58.5% in <strong>plies ≥ 31</strong> where EloTwin's Opening Tree <em>never</em> triggers.
          </p>
          <div class="table-wrap" style="margin-top:0;">
            <table id="phaseTable"></table>
          </div>
        </div>

        <div class="card">
          <h3 class="chart-title" style="margin-bottom:4px;">Paired Bootstrap 95% Confidence Intervals (10,000 Resamples)</h3>
          <p class="chart-sub" style="margin-bottom:14px;">
            Resampled across all <code>N = 110</code> players. Every single lower bound sits far above zero.
          </p>
          <div class="table-wrap" style="margin-top:0;">
            <table id="bootTable"></table>
          </div>
        </div>
      </div>
    </section>

    <!-- SECTION 5: REAL FULL-GAME BENCHMARK -->
    <section id="fullgame">
      <div class="sec-head">
        <div>
          <div class="sec-num">05 / Real Full-Game Benchmark (Plies 1–30 Intact)</div>
          <h2 class="sec-title">What Happens on Real Unstripped Games: 61.42% Top-1</h2>
          <p class="sec-desc">
            Because Maia4All discards plies 1–10, it hides the positions where a player repeats an opening repertoire most often.
            On the 55-player full-game cohort (<strong>378,013 unseen moves</strong>), stock Maia-3 79m scores <strong>56.21%</strong>,
            stock 79m plus the opening book scores <strong>59.02%</strong>, and 79m LoRA plus the book scores <strong>61.42%</strong>.
          </p>
        </div>
      </div>

      <div class="grid-2">
        <div class="card chart-card">
          <h3 class="chart-title">Full-Game Macro Average (Opening vs Move 11+ vs Overall)</h3>
          <p class="chart-sub">55 players · 378,013 held-out moves · Top-1 Accuracy %</p>
          <div class="svg-wrap" id="fgSystemChart" style="margin-top:12px;"></div>
        </div>

        <div class="card chart-card">
          <h3 class="chart-title">Maia-3 79m Top-1 by Game Phase</h3>
          <p class="chart-sub">Stock, stock plus the opening book, and LoRA plus the book</p>
          <div class="svg-wrap" id="fgPlayerChart" style="margin-top:12px;"></div>
        </div>
      </div>

      <div class="table-wrap">
        <table id="fgTable"></table>
      </div>
    </section>

    <!-- SECTION 6: COMPLETED CONTROLS -->
    <section id="ablations">
      <div class="sec-head">
        <div>
          <div class="sec-num">06 / Completed Controls</div>
          <h2 class="sec-title">Rank-8 LoRA Carries the Gain. The KL Penalty Does Not.</h2>
          <p class="sec-desc">
            The Maia-2 control and the KL sweep are finished.
            On all 110 unseen players, rank-8 LoRA on Maia-2 reaches <strong>55.32% / 3.943</strong> at <code>M = 100,000</code>,
            above Maia4All-Prototype's <strong>54.43% / 4.058</strong>.
            On an 11-player Maia-3 23m sweep, <code>β = 0</code> reaches <strong>57.83%</strong> and <code>β = 0.2</code> reaches <strong>57.69%</strong>.
          </p>
        </div>
      </div>

      <div class="card">
        <h3 class="chart-title" style="margin-bottom:4px;">Same-Backbone Control: Maia-2 LoRA, β = 0</h3>
        <p class="chart-sub" style="margin-bottom:14px;">
          All 110 unseen players. Maia4All-Prototype leads at short histories. Maia-2 LoRA leads at <code>M = 100,000</code>.
        </p>
        <div class="table-wrap" style="margin-top:0;">
          <table id="maia2Table"></table>
        </div>
      </div>
      <div class="card" style="margin-top:18px;">
        <h3 class="chart-title" style="margin-bottom:4px;">KL Sweep on Maia-3 23m, 11 Players</h3>
        <p class="chart-sub" style="margin-bottom:14px;">
          One player from each rating bin. Validation-selected checkpoints. Stock 23m on this subset scores 53.51% / 4.265.
        </p>
        <div class="table-wrap" style="margin-top:0;">
          <table id="klTable"></table>
        </div>
      </div>

      <div class="callout" style="margin-top:18px;">
        <div class="callout-icon">🔬</div>
        <div>
          <strong>What the completed runs show:</strong>
          At <code>M = 100,000</code>, Maia-2 LoRA improves all 110 players over stock Maia-2 and beats Maia4All-Prototype in every skill band.
          Maia4All-Prototype still leads Maia-2 LoRA at <code>M ≤ 8,000</code>.
          On the KL sweep, <code>β = 0</code> and <code>β = 0.2</code> differ by at most 0.14 top-1 points.
          Larger penalties hurt: <code>β = 0.5</code> loses 0.47 points and <code>β = 1.0</code> loses 0.94 points versus <code>β = 0</code> at <code>M = 100,000</code>.
          The 110-player Maia-3 tables above are the completed <code>β = 0.2</code> runs.
        </div>
      </div>
    </section>

    <!-- SECTION 7: HOW IT WORKS -->
    <section id="architecture">
      <div class="sec-head">
        <div>
          <div class="sec-num">07 / Architecture &amp; Scientific Rigor</div>
          <h2 class="sec-title">How the EloTwin Stack Works</h2>
          <p class="sec-desc">
            EloTwin combines a $0 in-browser opening book with a lightweight per-player rank-8 LoRA adapter
            and zero-leakage chronological validation fallback.
          </p>
        </div>
      </div>

      <div class="arch-grid">
        <div class="arch-step">
          <div class="arch-num">LAYER 01 · $0 IN-BROWSER</div>
          <h3>Bayesian Opening Tree</h3>
          <p>
            Indexes every opening position up to ply 30 from the player's history and blends empirical frequencies
            with the neural policy via an Elo-calibrated Dirichlet prior <code>α(elo)</code>. Zero GPU training;
            adds <strong>+7.9 pp</strong> in real openings.
          </p>
          <div class="eq">P(m|s) = (c(s,m) + α · p_model(m|s)) / (N(s) + α)</div>
        </div>

        <div class="arch-step">
          <div class="arch-num">LAYER 02 · ~430 KB ADAPTER</div>
          <h3>Rank-8 LoRA Adapter</h3>
          <p>
            Injects rank-8 LoRA adapters into Maia-3's MLP and square-projection layers (<code>linear1</code>,
            <code>linear2</code>, <code>proj_sq_from</code>, <code>proj_sq_to</code>, <code>token_projection</code>).
            The completed 110-player Maia-3 runs trained with cross-entropy plus a forward-KL penalty at <code>β = 0.2</code>.
            The sweep shows plain LoRA at <code>β = 0</code> reaches the same top-1 accuracy.
          </p>
          <div class="eq">L = CE(p_θ, y) + β · KL(p_stock ‖ p_θ) · β ∈ {0, 0.2}</div>
        </div>

        <div class="arch-step">
          <div class="arch-num">LAYER 03 · CLEAN SEPARATION</div>
          <h3>Zero-Leakage Early Stopping &amp; Clean Inference</h3>
          <p>
            Early stopping validates strictly on the last 10% of the player's <em>training</em> prefix — never the test set —
            with Stock as an automatic fallback. Elo conditioning uses <code>(player_elo, player_elo)</code>, matching
            Maia4All's official evaluator bit-for-bit.
          </p>
          <div class="eq">Val = train[-min(2048, 10%)] · Fallback = Stock</div>
        </div>
      </div>

      <div class="callout" style="margin-top:18px;">
        <div class="callout-icon">🔬</div>
        <div>
          <strong>Completed controls:</strong> Rank-8 LoRA on Maia-3 beats Stock Maia-3, a same-backbone 128-d embedding, and Maia4All's released checkpoints.
          The same adapter on Maia-2 beats Maia4All-Prototype at <code>M = 100,000</code>.
          The KL sweep shows the accuracy gain comes from LoRA.
        </div>
      </div>
    </section>

    <!-- SECTION 7: PRODUCTION ECONOMICS -->
    <section id="economics">
      <div class="sec-head">
        <div>
          <div class="sec-num">08 / Production Economics</div>
          <h2 class="sec-title">State-of-the-Art Personalization for Less Than a Penny</h2>
          <p class="sec-desc">
            Every timing and dollar figure below is measured directly from our 110-player Modal L40S runs
            (<strong>$6.30 total</strong> for all 110 players × 5 regimes on <code>23m</code>, <strong>$12.75 total</strong> on <code>79m</code>).
            Model your production rollout below.
          </p>
        </div>
      </div>

      <div class="card">
        <div class="calc-grid">
          <div>
            <h3 class="chart-title" style="margin-bottom:14px;">Interactive Rollout Cost &amp; Storage Estimator</h3>

            <div class="slider-group">
              <div class="slider-label">
                <span>Model Tier</span>
              </div>
              <div class="seg" id="calcTierSeg">
                <button type="button" data-tier="free">Free Browser ($0)</button>
                <button type="button" class="active" data-tier="23m">23m LoRA (Default)</button>
                <button type="button" data-tier="79m">79m LoRA (Pro)</button>
              </div>
            </div>

            <div class="slider-group">
              <div class="slider-label">
                <span>Training History per User</span>
                <strong id="calcMovesVal">20,000 moves (~600 games)</strong>
              </div>
              <input type="range" id="calcMoves" min="0" max="4" step="1" value="3" />
            </div>

            <div class="slider-group" style="margin-bottom:0;">
              <div class="slider-label">
                <span>Personalized Twins Trained</span>
                <strong id="calcUsersVal">1,000 users</strong>
              </div>
              <input type="range" id="calcUsers" min="100" max="20000" step="100" value="1000" />
            </div>
          </div>

          <div class="calc-out">
            <div class="calc-metric">
              <span>Expected 110-Player Top-1 / Perplexity</span>
              <strong id="calcAcc">56.36% / 3.736</strong>
            </div>
            <div class="calc-metric">
              <span>Train Time per Twin (1× L40S GPU)</span>
              <strong id="calcTime">11.9 sec</strong>
            </div>
            <div class="calc-metric">
              <span>Cost per Personalized Twin</span>
              <strong id="calcPerUser">$0.0065</strong>
            </div>
            <div class="calc-metric">
              <span>Adapter Storage (all users, fp16)</span>
              <strong id="calcStorage">420 MB</strong>
            </div>
            <div class="calc-metric">
              <span>Total GPU Spend for Rollout</span>
              <strong class="accent" id="calcTotal">$6.50</strong>
            </div>
          </div>
        </div>
      </div>

      <div class="table-wrap">
        <table id="econTable"></table>
      </div>
    </section>
  </main>

  <footer>
    <div>
      <strong style="color:var(--fg);">EloTwin Personalization Benchmark Report</strong><br />
      Evaluated on official <code>lilvjosephtang/maia4all</code> <code>data/unseen.tar.zst</code> (110 players · 225,280 moves), the Maia-2 LoRA control, the 11-player KL sweep, and the 55-player full-game cohort (378,013 moves).
      Paper: <a href="https://github.com/anonthedev/elotwin/blob/main/paper/main.pdf">github.com/anonthedev/elotwin/blob/main/paper/main.pdf</a>
    </div>
    <div style="text-align:right;">
      Raw artifacts: <a href="./report.md">report.md</a> · <a href="./charts.html">charts.html</a> ·
      <a href="./results/maia3-23m-full-results.json">23m JSON</a> · <a href="./results/maia3-79m-full-results.json">79m JSON</a> ·
      <a href="./results/maia2-lora-full-110.json">Maia-2 LoRA JSON</a> · <a href="./results/maia3-23m-kl-ablation-11p.json">KL sweep JSON</a>
    </div>
  </footer>

  <div class="tooltip" id="tooltip"></div>

  <script>
    const DATA = __PAYLOAD_JSON__;

    // ---------- Theme Toggle ----------
    const themeBtn = document.getElementById("themeToggle");
    function setTheme(t) {
      document.documentElement.setAttribute("data-theme", t);
      themeBtn.textContent = t === "dark" ? "☀ Light" : "☾ Dark";
      try { localStorage.setItem("elotwin-bench-theme", t); } catch {}
    }
    try {
      const saved = localStorage.getItem("elotwin-bench-theme");
      if (saved === "light" || saved === "dark") setTheme(saved);
    } catch {}
    themeBtn.addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme");
      setTheme(cur === "dark" ? "light" : "dark");
    });

    // ---------- Floating Tooltip ----------
    const tip = document.getElementById("tooltip");
    function showTip(evt, html) {
      tip.innerHTML = html;
      tip.classList.add("show");
      moveTip(evt);
    }
    function moveTip(evt) {
      const pad = 16;
      const w = tip.offsetWidth || 220;
      const h = tip.offsetHeight || 110;
      let x = evt.clientX + pad;
      let y = evt.clientY + pad;
      if (x + w > window.innerWidth - 10) x = evt.clientX - w - pad;
      if (y + h > window.innerHeight - 10) y = evt.clientY - h - pad;
      tip.style.left = Math.max(8, x) + "px";
      tip.style.top = Math.max(8, y) + "px";
    }
    function hideTip() { tip.classList.remove("show"); }

    const fmtPct = (v) => (v * 100).toFixed(2) + "%";
    const fmtPpl = (v) => v.toFixed(3);
    const fmtPpl4 = (v) => v.toFixed(4);

    // =========================================================================
    // SECTION 2: TABLE 1 SCALING CHART & TABLE
    // =========================================================================
    const T1_SERIES = [
      { key: "Maia2 (stock)", label: "Maia-2 (Stock)", color: "#7a8699", dashed: true, width: 1.8 },
      { key: "Maia4All-Prototype (released)", label: "Maia4All-Prototype (TMLR '26)", color: "#e06348", dashed: true, width: 2.4 },
      { key: "Maia-2 LoRA r=8", label: "Maia-2 LoRA r=8", color: "#e8a87c", dashed: false, width: 2.2 },
      { key: "Stock Maia-3 23m", label: "Stock Maia-3 23m", color: "#5ea9e6", dashed: true, width: 1.7 },
      { key: "Maia-3 23m + Opening Tree ($0)", label: "23m + Book ($0)", color: "#38bdf8", dashed: false, width: 1.9, hidden: true },
      { key: "Maia-3 23m PersonalEmb", label: "23m PersonalEmb", color: "#94a3b8", dashed: false, width: 1.9 },
      { key: "Maia-3 23m LoRA r=8 + Book", label: "EloTwin 23m LoRA + Book", color: "#4f946b", dashed: false, width: 3.0 },
      { key: "Stock Maia-3 79m", label: "Stock Maia-3 79m", color: "#b388eb", dashed: true, width: 1.7 },
      { key: "Maia-3 79m LoRA r=8 + Book", label: "EloTwin 79m LoRA + Book", color: "#d4a853", dashed: false, width: 3.4 },
    ];
    const T1_PREFIXES = ["800", "2000", "8000", "20000", "100000"];
    const T1_XLABELS = ["M = 800 (~25g)", "M = 2k (~60g)", "M = 8k (~250g)", "M = 20k (~600g)", "M = 100k (~3k g)"];
    let t1Metric = "top1";
    const t1Hidden = new Set(T1_SERIES.filter(s => s.hidden).map(s => s.key));

    function renderT1() {
      const legend = document.getElementById("t1Legend");
      legend.innerHTML = T1_SERIES.map(s => `
        <span class="legend-item ${t1Hidden.has(s.key) ? "dim" : ""}" data-key="${s.key}">
          <span class="swatch ${s.dashed ? "dashed" : ""}" style="background:${s.color}; color:${s.color}"></span>
          ${s.label}
        </span>
      `).join("");
      legend.querySelectorAll(".legend-item").forEach(el => {
        el.addEventListener("click", () => {
          const k = el.dataset.key;
          if (t1Hidden.has(k)) t1Hidden.delete(k); else t1Hidden.add(k);
          renderT1();
        });
      });

      const isTop1 = t1Metric === "top1";
      document.getElementById("t1ChartTitle").textContent = isTop1
        ? "Top-1 Move Accuracy Across Player History Size (M)"
        : "Move Perplexity Across Player History Size (M) — Lower Is Better";

      const W = 960, H = 350, PL = 64, PR = 112, PT = 24, PB = 44;
      const PW = W - PL - PR, PH = H - PT - PB;
      const yMin = isTop1 ? 0.515 : 3.45;
      const yMax = isTop1 ? 0.590 : 4.48;
      const xPos = (i) => PL + (i / (T1_PREFIXES.length - 1)) * PW;
      const yPos = (v) => PT + PH - ((v - yMin) / (yMax - yMin)) * PH;

      let svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;

      // Gridlines
      const ticks = isTop1
        ? [0.52, 0.53, 0.54, 0.55, 0.56, 0.57, 0.58, 0.59]
        : [3.5, 3.65, 3.8, 3.95, 4.1, 4.25, 4.4];
      for (const t of ticks) {
        const y = yPos(t);
        svg += `<line class="gridline" x1="${PL}" y1="${y.toFixed(1)}" x2="${W - PR}" y2="${y.toFixed(1)}" />`;
        svg += `<text class="axis-label" x="${PL - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end">${isTop1 ? (t * 100).toFixed(0) + "%" : t.toFixed(2)}</text>`;
      }

      // Highlight crossover horizontal guide for Maia4All @ 100k
      const m4_100k = DATA.table1["Maia4All-Prototype (released)"]["100000"][isTop1 ? 0 : 1];
      const yCross = yPos(m4_100k);
      svg += `<line x1="${PL}" y1="${yCross.toFixed(1)}" x2="${W - PR}" y2="${yCross.toFixed(1)}" stroke="#e06348" stroke-opacity="0.4" stroke-width="1.2" stroke-dasharray="3 4" />`;
      // Callout badge pointing to M=800 crossover (placed cleanly in open space)
      const badgeX = PL + 12;
      const badgeY = isTop1 ? yPos(0.578) : yPos(3.64);
      const elo800 = DATA.table1["Maia-3 79m LoRA r=8 + Book"]["800"][isTop1 ? 0 : 1];
      const yElo800 = yPos(elo800);
      svg += `<line x1="${PL}" y1="${(badgeY + 26).toFixed(1)}" x2="${PL}" y2="${(yElo800 - 6).toFixed(1)}" stroke="#d4a853" stroke-opacity="0.55" stroke-width="1.2" stroke-dasharray="2 2" />`;
      svg += `<rect x="${badgeX - 6}" y="${badgeY}" width="316" height="24" rx="5" fill="var(--bg-elev)" stroke="#e06348" stroke-opacity="0.55" />`;
      svg += `<text x="${badgeX + 4}" y="${(badgeY + 15.5).toFixed(1)}" fill="#e06348" font-family="JetBrains Mono, monospace" font-size="10.5" font-weight="600">Maia4All 100k ceiling: ${isTop1 ? fmtPct(m4_100k) : fmtPpl(m4_100k)} (beaten @ M=800)</text>`;

      // X axis labels
      T1_XLABELS.forEach((lbl, i) => {
        svg += `<text class="axis-label" x="${xPos(i).toFixed(1)}" y="${H - 12}" text-anchor="middle">${lbl}</text>`;
      });

      // Series lines & endpoints
      const endLabels = [];
      for (const s of T1_SERIES) {
        if (t1Hidden.has(s.key)) continue;
        const pts = T1_PREFIXES.map((p, i) => {
          const val = DATA.table1[s.key][p][isTop1 ? 0 : 1];
          return { x: xPos(i), y: yPos(val), val, p };
        });
        const d = pts.map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");
        svg += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width}" ${s.dashed ? 'stroke-dasharray="6 4"' : ""} stroke-linecap="round" stroke-linejoin="round" />`;
        pts.forEach(pt => {
          svg += `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${s.width > 2.5 ? 4.5 : 3.2}" fill="${s.color}" stroke="var(--card)" stroke-width="1.5" />`;
        });
        const last = pts[pts.length - 1];
        endLabels.push({ y: last.y, origY: last.y, text: isTop1 ? fmtPct(last.val) : fmtPpl(last.val), color: s.color, bold: s.width > 2.5 });
      }

      // De-collide right-side labels
      endLabels.sort((a, b) => a.y - b.y);
      for (let i = 1; i < endLabels.length; i++) {
        if (endLabels[i].y - endLabels[i - 1].y < 15.5) endLabels[i].y = endLabels[i - 1].y + 15.5;
      }
      for (const el of endLabels) {
        svg += `<text class="val-label" x="${W - PR + 10}" y="${(el.y + 4).toFixed(1)}" fill="${el.color}" font-weight="${el.bold ? 700 : 500}">${el.text}</text>`;
      }

      // Interactive hover columns
      T1_PREFIXES.forEach((p, i) => {
        const cx = xPos(i);
        const colW = PW / (T1_PREFIXES.length - 1);
        const rx = i === 0 ? PL - 12 : cx - colW / 2;
        const rw = (i === 0 || i === T1_PREFIXES.length - 1) ? colW / 2 + 12 : colW;
        svg += `<rect class="t1-hover-col" data-idx="${i}" x="${rx.toFixed(1)}" y="${PT}" width="${rw.toFixed(1)}" height="${PH}" fill="transparent" style="cursor:crosshair" />`;
      });

      svg += `</svg>`;
      const wrap = document.getElementById("t1Chart");
      wrap.innerHTML = svg;

      wrap.querySelectorAll(".t1-hover-col").forEach(rect => {
        rect.addEventListener("mousemove", (evt) => {
          const i = Number(rect.dataset.idx);
          const p = T1_PREFIXES[i];
          const rows = T1_SERIES.filter(s => !t1Hidden.has(s.key))
            .map(s => {
              const vals = DATA.table1[s.key][p];
              return { label: s.label, t1: vals[0], ppl: vals[1], color: s.color };
            })
            .sort((a, b) => isTop1 ? b.t1 - a.t1 : a.ppl - b.ppl);
          const html = `<div class="tt-title">${T1_XLABELS[i]}</div>` + rows.map(r => `
            <div class="tt-row">
              <span class="tt-key" style="color:${r.color}">${r.label}</span>
              <span class="tt-val">${fmtPct(r.t1)} / ${fmtPpl(r.ppl)}</span>
            </div>
          `).join("");
          showTip(evt, html);
        });
        rect.addEventListener("mouseleave", hideTip);
      });
    }

    function renderT1Table() {
      const order = [
        { k: "Maia2 (stock)", cls: "row-comp" },
        { k: "Maia2-Strength", cls: "row-comp" },
        { k: "Maia4All-Strength", cls: "row-comp" },
        { k: "Maia4All-Prototype (paper)", cls: "row-comp" },
        { k: "Maia4All-Prototype (released)", cls: "row-comp", badge: '<span class="badge badge-comp">Prev SOTA</span>' },
        { k: "Maia-2 LoRA r=8", cls: "", badge: '<span class="badge badge-comp">Same-backbone control</span>' },
        { k: "Stock Maia-3 23m", cls: "" },
        { k: "Maia-3 23m + Opening Tree ($0)", cls: "", badge: '<span class="badge badge-free">$0 Browser</span>' },
        { k: "Maia-3 23m PersonalEmb", cls: "" },
        { k: "Maia-3 23m LoRA r=8", cls: "" },
        { k: "Maia-3 23m LoRA r=8 + Book", cls: "row-win2", badge: '<span class="badge badge-sweet">Sweet Spot</span>' },
        { k: "Stock Maia-3 79m", cls: "" },
        { k: "Maia-3 79m PersonalEmb", cls: "" },
        { k: "Maia-3 79m LoRA r=8", cls: "" },
        { k: "Maia-3 79m LoRA r=8 + Book", cls: "row-win", badge: '<span class="badge badge-sota">NEW SOTA</span>' },
      ];
      const cols = [
        ["800", "M = 800 (~25g)"],
        ["2000", "M = 2,000 (~60g)"],
        ["8000", "M = 8,000 (~250g)"],
        ["20000", "M = 20,000 (~600g)"],
        ["100000", "M = 100,000 (~3k g)"],
      ];
      let html = `<thead><tr><th>Method (Top-1 / Perplexity)</th>${cols.map(c => `<th>${c[1]}</th>`).join("")}</tr></thead><tbody>`;
      for (const r of order) {
        html += `<tr class="${r.cls}"><td>${r.k}${r.badge || ""}</td>`;
        for (const [p] of cols) {
          const v = DATA.table1[r.k][p];
          html += `<td>${fmtPct(v[0])} <span class="sub-ppl">/ ${fmtPpl(v[1])}</span></td>`;
        }
        html += `</tr>`;
      }
      html += `</tbody>`;
      document.getElementById("t1Table").innerHTML = html;
    }

    document.getElementById("t1MetricSeg").addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      document.querySelectorAll("#t1MetricSeg button").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      t1Metric = btn.dataset.metric;
      renderT1();
    });

    // =========================================================================
    // SECTION 3: TABLE 2 SKILL BANDS & 11 ELO BINS
    // =========================================================================
    let t2View = "bands";
    let t2Metric = "top1";

    function renderT2() {
      const isTop1 = t2Metric === "top1";
      const wrap = document.getElementById("t2Chart");
      const legend = document.getElementById("t2Legend");

      if (t2View === "bands") {
        document.getElementById("t2ChartTitle").textContent = isTop1
          ? "Table 2: Top-1 Accuracy by Skill Band (M = 100,000)"
          : "Table 2: Perplexity by Skill Band (M = 100,000) — Lower Is Better";
        document.getElementById("t2ChartSub").textContent =
          "Exact Maia4All Table 2 splits: Skilled (<1600, N=60), Advanced (1600–1999, N=40), Master (≥2000, N=10), Overall (N=110)";

        const series = [
          { key: "Maia2 (stock)", label: "Maia-2", color: "#7a8699" },
          { key: "Maia4All-Prototype (released)", label: "Maia4All-Proto", color: "#e06348" },
          { key: "Maia-2 LoRA r=8", label: "Maia-2 LoRA", color: "#e8a87c" },
          { key: "Stock Maia-3 79m", label: "Stock Maia-3 79m", color: "#b388eb" },
          { key: "Maia-3 23m LoRA r=8 + Book", label: "EloTwin 23m LoRA + Book", color: "#4f946b" },
          { key: "Maia-3 79m LoRA r=8 + Book", label: "EloTwin 79m LoRA + Book", color: "#d4a853" },
        ];
        legend.innerHTML = series.map(s => `
          <span class="legend-item"><span class="swatch" style="background:${s.color}"></span>${s.label}</span>
        `).join("");

        const groups = [
          { key: "skilled", label: "Skilled (<1600 · N=60)" },
          { key: "advanced", label: "Advanced (1600–1999 · N=40)" },
          { key: "master", label: "Master (≥2000 · N=10)" },
          { key: "overall", label: "Overall (All 110)" },
        ];

        const W = 960, H = 340, PL = 62, PR = 24, PT = 28, PB = 44;
        const PW = W - PL - PR, PH = H - PT - PB;
        const yMin = isTop1 ? 0.48 : 2.8;
        const yMax = isTop1 ? 0.64 : 4.8;
        const yPos = (v) => PT + PH - ((v - yMin) / (yMax - yMin)) * PH;

        let svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;
        const ticks = isTop1 ? [0.48, 0.52, 0.56, 0.60, 0.64] : [2.8, 3.3, 3.8, 4.3, 4.8];
        for (const t of ticks) {
          const y = yPos(t);
          svg += `<line class="gridline" x1="${PL}" y1="${y.toFixed(1)}" x2="${W - PR}" y2="${y.toFixed(1)}" />`;
          svg += `<text class="axis-label" x="${PL - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end">${isTop1 ? (t * 100).toFixed(0) + "%" : t.toFixed(1)}</text>`;
        }

        const gw = PW / groups.length;
        const barGap = 6;
        const bw = (gw - 46 - barGap * (series.length - 1)) / series.length;

        groups.forEach((g, gi) => {
          const gx = PL + gi * gw + 23;
          series.forEach((s, si) => {
            const vals = DATA.table2[s.key][g.key];
            const val = vals[isTop1 ? 0 : 1];
            const bx = gx + si * (bw + barGap);
            const by = yPos(val);
            const bh = PT + PH - by;
            const m4 = DATA.table2["Maia4All-Prototype (released)"][g.key];
            svg += `<rect class="t2-bar" data-group="${g.label}" data-method="${s.label}" data-t1="${vals[0]}" data-ppl="${vals[1]}" data-m4t1="${m4[0]}" data-m4ppl="${m4[1]}" x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(2, bh).toFixed(1)}" rx="4" fill="${s.color}" style="cursor:pointer" />`;
            if (si === 1 || si === 5) {
              svg += `<text class="val-label" x="${(bx + bw / 2).toFixed(1)}" y="${(by - 6).toFixed(1)}" text-anchor="middle" fill="${s.color}">${isTop1 ? (val * 100).toFixed(1) + "%" : val.toFixed(2)}</text>`;
            }
          });
          svg += `<text class="axis-label" x="${(PL + gi * gw + gw / 2).toFixed(1)}" y="${H - 12}" text-anchor="middle">${g.label}</text>`;
        });
        svg += `</svg>`;
        wrap.innerHTML = svg;

        wrap.querySelectorAll(".t2-bar").forEach(bar => {
          bar.addEventListener("mousemove", (evt) => {
            const t1 = Number(bar.dataset.t1), ppl = Number(bar.dataset.ppl);
            const dt1 = (t1 - Number(bar.dataset.m4t1)) * 100;
            const dppl = ppl - Number(bar.dataset.m4ppl);
            showTip(evt, `
              <div class="tt-title">${bar.dataset.method}</div>
              <div class="tt-row"><span class="tt-key">Band</span><span class="tt-val">${bar.dataset.group}</span></div>
              <div class="tt-row"><span class="tt-key">Top-1</span><span class="tt-val">${fmtPct(t1)}</span></div>
              <div class="tt-row"><span class="tt-key">Perplexity</span><span class="tt-val">${fmtPpl(ppl)}</span></div>
              <div class="tt-row"><span class="tt-key">vs Maia4All</span><span class="tt-good">${dt1 >= 0 ? "+" : ""}${dt1.toFixed(2)} pp / ${dppl >= 0 ? "+" : ""}${dppl.toFixed(3)}</span></div>
            `);
          });
          bar.addEventListener("mouseleave", hideTip);
        });
      } else {
        // All 11 Elo bins
        document.getElementById("t2ChartTitle").textContent = isTop1
          ? "Top-1 Accuracy Across All 11 Rating Bins (10 Players Each, M = 100,000)"
          : "Perplexity Across All 11 Rating Bins (10 Players Each, M = 100,000) — Lower Is Better";
        document.getElementById("t2ChartSub").textContent =
          "LoRA delivers +3.1 to +5.2 pp Top-1 gain in every single rating bin from <1100 through ≥2000 Elo";

        const series = [
          { key: "79m_stock", label: "Stock Maia-3 79m", color: "#b388eb", dashed: true },
          { key: "79m_personal_emb", label: "79m PersonalEmb", color: "#5ea9e6", dashed: false },
          { key: "23m_kl_lora_book", label: "EloTwin 23m LoRA + Book", color: "#4f946b", dashed: false },
          { key: "79m_kl_lora_book", label: "EloTwin 79m LoRA + Book", color: "#d4a853", dashed: false },
        ];
        legend.innerHTML = series.map(s => `
          <span class="legend-item"><span class="swatch ${s.dashed ? "dashed" : ""}" style="background:${s.color}; color:${s.color}"></span>${s.label}</span>
        `).join("");

        const bins = DATA.bins;
        const W = 960, H = 340, PL = 62, PR = 26, PT = 24, PB = 48;
        const PW = W - PL - PR, PH = H - PT - PB;
        const yMin = isTop1 ? 0.49 : 2.95;
        const yMax = isTop1 ? 0.635 : 4.75;
        const xPos = (i) => PL + (i / (bins.length - 1)) * PW;
        const yPos = (v) => PT + PH - ((v - yMin) / (yMax - yMin)) * PH;

        let svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;
        const ticks = isTop1 ? [0.50, 0.53, 0.56, 0.59, 0.62] : [3.0, 3.4, 3.8, 4.2, 4.6];
        for (const t of ticks) {
          const y = yPos(t);
          svg += `<line class="gridline" x1="${PL}" y1="${y.toFixed(1)}" x2="${W - PR}" y2="${y.toFixed(1)}" />`;
          svg += `<text class="axis-label" x="${PL - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end">${isTop1 ? (t * 100).toFixed(0) + "%" : t.toFixed(1)}</text>`;
        }

        // Shaded gain band between Stock 79m and 79m LoRA + Book
        const topPts = bins.map((b, i) => `${xPos(i).toFixed(1)},${yPos(b["79m_kl_lora_book"][isTop1 ? 0 : 1]).toFixed(1)}`);
        const botPts = bins.map((b, i) => `${xPos(i).toFixed(1)},${yPos(b["79m_stock"][isTop1 ? 0 : 1]).toFixed(1)}`).reverse();
        svg += `<polygon points="${topPts.concat(botPts).join(" ")}" fill="rgba(212, 168, 83, 0.13)" />`;

        for (const s of series) {
          const pts = bins.map((b, i) => ({ x: xPos(i), y: yPos(b[s.key][isTop1 ? 0 : 1]) }));
          const d = pts.map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");
          svg += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.key.includes("79m_kl") ? 3.2 : 2.2}" ${s.dashed ? 'stroke-dasharray="6 4"' : ""} />`;
          pts.forEach(pt => {
            svg += `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="3.6" fill="${s.color}" stroke="var(--card)" stroke-width="1.3" />`;
          });
        }

        bins.forEach((b, i) => {
          svg += `<text class="axis-label" x="${xPos(i).toFixed(1)}" y="${H - 14}" text-anchor="middle">${b.bin}</text>`;
          const colW = PW / (bins.length - 1);
          svg += `<rect class="bin-col" data-idx="${i}" x="${(xPos(i) - colW / 2).toFixed(1)}" y="${PT}" width="${colW.toFixed(1)}" height="${PH}" fill="transparent" style="cursor:crosshair" />`;
        });
        svg += `</svg>`;
        wrap.innerHTML = svg;

        wrap.querySelectorAll(".bin-col").forEach(col => {
          col.addEventListener("mousemove", (evt) => {
            const b = bins[Number(col.dataset.idx)];
            const st = b["79m_stock"], kl = b["79m_kl_lora_book"], kl23 = b["23m_kl_lora_book"], pe = b["79m_personal_emb"];
            const dt1 = (kl[0] - st[0]) * 100, dppl = kl[1] - st[1];
            showTip(evt, `
              <div class="tt-title">Elo Bin ${b.bin} (N = ${b.n})</div>
              <div class="tt-row"><span class="tt-key" style="color:#d4a853">79m LoRA + Book</span><span class="tt-val">${fmtPct(kl[0])} / ${fmtPpl(kl[1])}</span></div>
              <div class="tt-row"><span class="tt-key" style="color:#4f946b">23m LoRA + Book</span><span class="tt-val">${fmtPct(kl23[0])} / ${fmtPpl(kl23[1])}</span></div>
              <div class="tt-row"><span class="tt-key" style="color:#5ea9e6">79m PersonalEmb</span><span class="tt-val">${fmtPct(pe[0])} / ${fmtPpl(pe[1])}</span></div>
              <div class="tt-row"><span class="tt-key" style="color:#b388eb">Stock 79m</span><span class="tt-val">${fmtPct(st[0])} / ${fmtPpl(st[1])}</span></div>
              <div class="tt-row"><span class="tt-key">79m Lift vs Stock</span><span class="tt-good">+${dt1.toFixed(2)} pp / ${dppl.toFixed(3)}</span></div>
            `);
          });
          col.addEventListener("mouseleave", hideTip);
        });
      }
    }

    function renderT2Table() {
      const order = [
        { k: "Maia2 (stock)", cls: "row-comp" },
        { k: "Maia4All-Strength", cls: "row-comp" },
        { k: "Maia4All-Prototype (paper)", cls: "row-comp" },
        { k: "Maia4All-Prototype (released)", cls: "row-comp", badge: '<span class="badge badge-comp">Prev SOTA</span>' },
        { k: "Maia-2 LoRA r=8", cls: "", badge: '<span class="badge badge-comp">Same-backbone control</span>' },
        { k: "Stock Maia-3 23m", cls: "" },
        { k: "Maia-3 23m + Opening Tree ($0)", cls: "" },
        { k: "Maia-3 23m PersonalEmb", cls: "" },
        { k: "Maia-3 23m LoRA r=8 + Book", cls: "row-win2", badge: '<span class="badge badge-sweet">Sweet Spot</span>' },
        { k: "Stock Maia-3 79m", cls: "" },
        { k: "Maia-3 79m PersonalEmb", cls: "" },
        { k: "Maia-3 79m LoRA r=8", cls: "" },
        { k: "Maia-3 79m LoRA r=8 + Book", cls: "row-win", badge: '<span class="badge badge-sota">NEW SOTA</span>' },
      ];
      let html = `<thead><tr>
        <th>Method @ M = 100,000</th>
        <th>Skilled (&lt;1600)</th>
        <th>Advanced (1600–1999)</th>
        <th>Master (≥2000)</th>
        <th>Overall (110)</th>
        <th>Top-3</th>
      </tr></thead><tbody>`;
      for (const r of order) {
        const d = DATA.table2[r.k];
        const t3 = d.overall[2] != null ? fmtPct(d.overall[2]) : "—";
        html += `<tr class="${r.cls}">
          <td>${r.k}${r.badge || ""}</td>
          <td>${fmtPct(d.skilled[0])} <span class="sub-ppl">/ ${fmtPpl(d.skilled[1])}</span></td>
          <td>${fmtPct(d.advanced[0])} <span class="sub-ppl">/ ${fmtPpl(d.advanced[1])}</span></td>
          <td>${fmtPct(d.master[0])} <span class="sub-ppl">/ ${fmtPpl(d.master[1])}</span></td>
          <td>${fmtPct(d.overall[0])} <span class="sub-ppl">/ ${fmtPpl(d.overall[1])}</span></td>
          <td>${t3}</td>
        </tr>`;
      }
      html += `</tbody>`;
      document.getElementById("t2Table").innerHTML = html;
    }

    document.getElementById("t2ViewSeg").addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      document.querySelectorAll("#t2ViewSeg button").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      t2View = btn.dataset.view;
      renderT2();
    });
    document.getElementById("t2MetricSeg").addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      document.querySelectorAll("#t2MetricSeg button").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      t2Metric = btn.dataset.metric;
      renderT2();
    });

    // =========================================================================
    // SECTION 4: ALL 110 PLAYERS INTERACTIVE EXPLORER
    // =========================================================================
    let plModel = "79m";
    let plPrefix = "100000";
    let plPhase = "overall";

    function renderPlayers() {
      const list = DATA.players[plModel];
      const isLate = plPhase === "late";
      const t1Idx = isLate ? 2 : 0;
      const ppIdx = isLate ? 3 : 1;

      let winsT1 = 0, winsPpl = 0, sumDeltaT1 = 0, sumDeltaPpl = 0;
      const pts = list.map(p => {
        const sT1 = p.stock[t1Idx], sPpl = p.stock[ppIdx];
        const kT1 = p.p[plPrefix].kl[t1Idx], kPpl = p.p[plPrefix].kl[ppIdx];
        const peT1 = p.p[plPrefix].pe[0];
        if (kT1 > sT1) winsT1++;
        if (kPpl < sPpl) winsPpl++;
        sumDeltaT1 += (kT1 - sT1);
        sumDeltaPpl += (kPpl - sPpl);
        return { id: p.id, elo: p.elo, train: p.train, sT1, sPpl, kT1, kPpl, peT1, dt1: kT1 - sT1, dppl: kPpl - sPpl };
      });

      const meanDt1 = (sumDeltaT1 / pts.length) * 100;
      const meanDppl = sumDeltaPpl / pts.length;
      document.getElementById("plChartTitle").textContent =
        `All 110 Unseen Players: LoRA r=8 vs Stock Maia-3 ${plModel} (M = ${Number(plPrefix).toLocaleString()} · ${isLate ? "Pure ply ≥ 31" : "All plies"})`;
      document.getElementById("plWinSummary").textContent =
        `Win Rate: ${winsT1}/110 Top-1 · ${winsPpl}/110 Perplexity (Avg ${meanDt1 >= 0 ? "+" : ""}${meanDt1.toFixed(2)} pp / ${meanDppl.toFixed(3)} ppl)`;

      const W = 960, H = 360, PL = 56, PR = 22, PT = 22, PB = 42;
      const PW = W - PL - PR, PH = H - PT - PB;
      const yMin = 0.42, yMax = 0.72;
      const xPos = (i) => PL + ((i + 0.5) / pts.length) * PW;
      const yPos = (v) => PT + PH - ((Math.max(yMin, Math.min(yMax, v)) - yMin) / (yMax - yMin)) * PH;

      let svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;
      for (const t of [0.45, 0.50, 0.55, 0.60, 0.65, 0.70]) {
        const y = yPos(t);
        svg += `<line class="gridline" x1="${PL}" y1="${y.toFixed(1)}" x2="${W - PR}" y2="${y.toFixed(1)}" />`;
        svg += `<text class="axis-label" x="${PL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end">${(t * 100).toFixed(0)}%</text>`;
      }

      // Vertical Elo tier separators (Skilled <1600 = 60, Advanced 1600-1999 = 40, Master >=2000 = 10)
      const x60 = PL + (60 / 110) * PW;
      const x100 = PL + (100 / 110) * PW;
      svg += `<line x1="${x60.toFixed(1)}" y1="${PT}" x2="${x60.toFixed(1)}" y2="${PT + PH}" stroke="var(--border-strong)" stroke-dasharray="4 4" />`;
      svg += `<line x1="${x100.toFixed(1)}" y1="${PT}" x2="${x100.toFixed(1)}" y2="${PT + PH}" stroke="var(--border-strong)" stroke-dasharray="4 4" />`;
      svg += `<text class="axis-label" x="${(PL + (x60 - PL) / 2).toFixed(1)}" y="${H - 12}" text-anchor="middle">Skilled (&lt;1600 · 60 players)</text>`;
      svg += `<text class="axis-label" x="${(x60 + (x100 - x60) / 2).toFixed(1)}" y="${H - 12}" text-anchor="middle">Advanced (1600–1999 · 40)</text>`;
      svg += `<text class="axis-label" x="${(x100 + (W - PR - x100) / 2).toFixed(1)}" y="${H - 12}" text-anchor="middle">Master (≥2000)</text>`;

      const accent = plModel === "79m" ? "#d4a853" : "#4f946b";
      pts.forEach((pt, i) => {
        const x = xPos(i);
        const ys = yPos(pt.sT1);
        const yk = yPos(pt.kT1);
        const improved = pt.dt1 >= 0;
        const col = improved ? accent : "#e06348";
        svg += `<line x1="${x.toFixed(1)}" y1="${ys.toFixed(1)}" x2="${x.toFixed(1)}" y2="${yk.toFixed(1)}" stroke="${col}" stroke-width="2" stroke-opacity="0.72" />`;
        svg += `<circle cx="${x.toFixed(1)}" cy="${ys.toFixed(1)}" r="2.2" fill="#7a8699" />`;
        svg += `<circle cx="${x.toFixed(1)}" cy="${yk.toFixed(1)}" r="3.1" fill="${col}" />`;
        svg += `<rect class="pl-hit" data-idx="${i}" x="${(x - 4).toFixed(1)}" y="${PT}" width="8" height="${PH}" fill="transparent" style="cursor:crosshair" />`;
      });
      svg += `</svg>`;

      const wrap = document.getElementById("plChart");
      wrap.innerHTML = svg;
      wrap.querySelectorAll(".pl-hit").forEach(el => {
        el.addEventListener("mousemove", (evt) => {
          const pt = pts[Number(el.dataset.idx)];
          showTip(evt, `
            <div class="tt-title">${pt.id} · ${pt.elo} Elo</div>
            <div class="tt-row"><span class="tt-key">Avail Train Moves</span><span class="tt-val">${pt.train.toLocaleString()}</span></div>
            <div class="tt-row"><span class="tt-key">Stock ${plModel}</span><span class="tt-val">${fmtPct(pt.sT1)} / ${fmtPpl(pt.sPpl)}</span></div>
            <div class="tt-row"><span class="tt-key" style="color:${accent}">LoRA r=8</span><span class="tt-val">${fmtPct(pt.kT1)} / ${fmtPpl(pt.kPpl)}</span></div>
            <div class="tt-row"><span class="tt-key">Personal Lift</span><span class="tt-good">${pt.dt1 >= 0 ? "+" : ""}${(pt.dt1 * 100).toFixed(2)} pp / ${pt.dppl >= 0 ? "+" : ""}${pt.dppl.toFixed(3)} ppl</span></div>
          `);
        });
        el.addEventListener("mouseleave", hideTip);
      });
    }

    function wireSeg(id, cb) {
      document.getElementById(id).addEventListener("click", (e) => {
        const btn = e.target.closest("button");
        if (!btn) return;
        document.querySelectorAll(`#${id} button`).forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        cb(btn);
      });
    }
    wireSeg("plModelSeg", (b) => { plModel = b.dataset.model; renderPlayers(); });
    wireSeg("plPrefixSeg", (b) => { plPrefix = b.dataset.pfx; renderPlayers(); });
    wireSeg("plPhaseSeg", (b) => { plPhase = b.dataset.phase; renderPlayers(); });

    function renderPhaseAndBoot() {
      // Phase table
      const pRows = DATA.phases.filter(r => r.model === "79m" || r.method === "kl_lora" || r.method === "stock");
      let ph = `<thead><tr><th>Model &amp; Method (M=100k)</th><th>Ply 11–30</th><th>Pure Ply ≥ 31</th></tr></thead><tbody>`;
      for (const r of pRows) {
        const cls = r.model === "79m" && r.method === "kl_lora_book" ? "row-win" : (r.model === "23m" && r.method === "kl_lora" ? "row-win2" : "");
        ph += `<tr class="${cls}">
          <td>${r.label}</td>
          <td>${fmtPct(r.early[0])} <span class="sub-ppl">/ ${fmtPpl(r.early[2])}</span></td>
          <td>${fmtPct(r.late[0])} <span class="sub-ppl">/ ${fmtPpl(r.late[2])}</span></td>
        </tr>`;
      }
      ph += `</tbody>`;
      document.getElementById("phaseTable").innerHTML = ph;

      // Bootstrap table
      let bh = `<thead><tr><th>Comparison (N=110)</th><th>Δ Top-1 (95% CI)</th><th>Δ Perplexity (95% CI)</th><th>Win Rate</th></tr></thead><tbody>`;
      for (const r of DATA.boot) {
        bh += `<tr>
          <td>${r.label}</td>
          <td class="delta-pos">+${(r.t1.mean * 100).toFixed(2)} pp <span class="sub-ppl">[+${(r.t1.lo * 100).toFixed(2)}, +${(r.t1.hi * 100).toFixed(2)}]</span></td>
          <td class="delta-pos">${r.ppl.mean.toFixed(3)} <span class="sub-ppl">[${r.ppl.lo.toFixed(3)}, ${r.ppl.hi.toFixed(3)}]</span></td>
          <td>${r.t1.wins}/110 T1 · ${r.ppl.wins}/110 ppl</td>
        </tr>`;
      }
      bh += `</tbody>`;
      document.getElementById("bootTable").innerHTML = bh;
    }

    // =========================================================================
    // SECTION 5: REAL FULL-GAME 5-PLAYER BENCHMARK
    // =========================================================================
    function renderFullGame() {
      const sys = DATA.full_game.systems;
      // Horizontal bar chart of Overall Top-1
      const W = 500, H = 250, PL = 185, PR = 58, PT = 14, PB = 20;
      const PW = W - PL - PR;
      const rowH = (H - PT - PB) / sys.length;
      const colors = {
        baseline: "#7a8699",
        competitor: "#e06348",
        stock: "#5ea9e6",
        elotwin_free: "#38bdf8",
        elotwin_23: "#4f946b",
        elotwin_79: "#d4a853",
      };
      let svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;
      sys.forEach((s, i) => {
        const y = PT + i * rowH + 6;
        const bh = rowH - 12;
        const w = ((s.ov_t1 - 50) / 16) * PW;
        const col = colors[s.tier];
        svg += `<text x="${PL - 10}" y="${(y + bh / 2 + 4).toFixed(1)}" text-anchor="end" fill="var(--fg-soft)" font-size="11" font-family="Plus Jakarta Sans, sans-serif">${s.name}</text>`;
        svg += `<rect x="${PL}" y="${y.toFixed(1)}" width="${Math.max(8, w).toFixed(1)}" height="${bh.toFixed(1)}" rx="4" fill="${col}" />`;
        svg += `<text class="val-label" x="${(PL + w + 7).toFixed(1)}" y="${(y + bh / 2 + 4).toFixed(1)}" fill="${col}">${s.ov_t1.toFixed(1)}%</text>`;
      });
      svg += `</svg>`;
      document.getElementById("fgSystemChart").innerHTML = svg;

      // Grouped bars for 79m top-1 by phase
      const pls = DATA.full_game.phases;
      const phaseLabels = ["1–10", "11–20", "21–30", "31+"];
      const W2 = 500, H2 = 250, PL2 = 44, PR2 = 14, PT2 = 26, PB2 = 34;
      const PW2 = W2 - PL2 - PR2, PH2 = H2 - PT2 - PB2;
      const yPos2 = (v) => PT2 + PH2 - ((v - 40) / 40) * PH2;
      let svg2 = `<svg viewBox="0 0 ${W2} ${H2}" xmlns="http://www.w3.org/2000/svg">`;
      for (const t of [45, 55, 65, 75]) {
        const y = yPos2(t);
        svg2 += `<line class="gridline" x1="${PL2}" y1="${y.toFixed(1)}" x2="${W2 - PR2}" y2="${y.toFixed(1)}" />`;
        svg2 += `<text class="axis-label" x="${PL2 - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end">${t}%</text>`;
      }
      const gw = PW2 / phaseLabels.length;
      const bw = 16;
      const phaseColors = ["#7a8699", "#38bdf8", "#d4a853"];
      phaseLabels.forEach((label, i) => {
        const cx = PL2 + i * gw + gw / 2;
        pls.forEach((p, bi) => {
          const v = p.values[i];
          const x = cx - 28 + bi * (bw + 3);
          const y = yPos2(v);
          svg2 += `<rect class="fg-bar" data-p="Ply ${label}" data-m="${p.name}" data-v="${v}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw}" height="${(PT2 + PH2 - y).toFixed(1)}" rx="3" fill="${phaseColors[bi]}" style="cursor:pointer" />`;
        });
        svg2 += `<text class="axis-label" x="${cx.toFixed(1)}" y="${H2 - 12}" text-anchor="middle">${label}</text>`;
      });
      svg2 += `</svg>`;
      const wrap2 = document.getElementById("fgPlayerChart");
      wrap2.innerHTML = svg2;
      wrap2.querySelectorAll(".fg-bar").forEach(el => {
        el.addEventListener("mousemove", (evt) => {
          showTip(evt, `
            <div class="tt-title">${el.dataset.p}</div>
            <div class="tt-row"><span class="tt-key">${el.dataset.m}</span><span class="tt-good">${Number(el.dataset.v).toFixed(1)}% Top-1</span></div>
          `);
        });
        el.addEventListener("mouseleave", hideTip);
      });

      // Full-game table
      let html = `<thead><tr>
        <th>System (55 players, 378,013 moves)</th>
        <th>Opening (Plies 1–20)</th>
        <th>Ply 31+</th>
        <th>Overall (T1 / T3 / Ppl)</th>
        <th>Per-User Cost / Size</th>
      </tr></thead><tbody>`;
      for (const s of sys) {
        const cls = s.tier === "elotwin_79" ? "row-win" : (s.tier === "elotwin_23" ? "row-win2" : "");
        html += `<tr class="${cls}">
          <td>${s.name}</td>
          <td>${s.open_t1.toFixed(1)}% <span class="sub-ppl">/ ${s.open_ppl.toFixed(2)}</span></td>
          <td>${s.late_t1.toFixed(1)}% <span class="sub-ppl">/ ${s.late_ppl.toFixed(2)}</span></td>
          <td>${s.ov_t1.toFixed(2)}% / ${s.ov_t3.toFixed(2)}% <span class="sub-ppl">/ ${s.ov_ppl.toFixed(3)}</span></td>
          <td>${s.cost}</td>
        </tr>`;
      }
      html += `</tbody>`;
      document.getElementById("fgTable").innerHTML = html;
    }

    function renderAblations() {
      const m2 = DATA.maia2_control;
      const pfxLabel = { "800": "800", "2000": "2,000", "8000": "8,000", "20000": "20,000", "100000": "100,000" };
      const cell = (pair) => `${fmtPct(pair[0])} <span class="sub-ppl">/ ${fmtPpl(pair[1])}</span>`;
      let m2html = `<thead><tr><th>Method</th>${m2.prefixes.map(p => `<th>M = ${pfxLabel[p]}</th>`).join("")}</tr></thead><tbody>`;
      m2html += `<tr class="row-comp"><td>Maia-2 stock, ours</td>${m2.prefixes.map(() => `<td>${cell(m2.stock_ours)}</td>`).join("")}</tr>`;
      m2html += `<tr class="row-comp"><td>Maia4All-Prototype</td>${m2.prefixes.map(p => `<td>${cell(m2.prototype[p])}</td>`).join("")}</tr>`;
      m2html += `<tr class="row-win"><td>Maia-2 LoRA, β = 0</td>${m2.prefixes.map(p => `<td>${cell(m2.lora_b0[p])}</td>`).join("")}</tr>`;
      m2html += `<tr><td>Maia-2 LoRA, β = 0.2</td>${m2.prefixes.map(p => `<td>${cell(m2.lora_b02[p])}</td>`).join("")}</tr>`;
      m2html += `</tbody>`;
      document.getElementById("maia2Table").innerHTML = m2html;

      const kl = DATA.kl_sweep;
      let klhtml = `<thead><tr><th>β</th>${kl.prefixes.map(p => `<th>M = ${pfxLabel[p]}</th>`).join("")}</tr></thead><tbody>`;
      klhtml += `<tr class="row-comp"><td>Stock 23m</td>${kl.prefixes.map(() => `<td>${cell(kl.stock)}</td>`).join("")}</tr>`;
      for (const row of kl.rows) {
        const cls = row.beta === 0 ? "row-win" : "";
        const label = Number(row.beta).toFixed(2);
        klhtml += `<tr class="${cls}"><td>${label}</td>${kl.prefixes.map(p => `<td>${cell(row.by_m[p])}</td>`).join("")}</tr>`;
      }
      klhtml += `</tbody>`;
      document.getElementById("klTable").innerHTML = klhtml;
    }

    // =========================================================================
    // SECTION 8: INTERACTIVE ECONOMICS CALCULATOR & TABLE
    // =========================================================================
    const CALC_PREFIXES = [
      { key: "800", label: "800 moves (~25 games)" },
      { key: "2000", label: "2,000 moves (~60 games)" },
      { key: "8000", label: "8,000 moves (~250 games)" },
      { key: "20000", label: "20,000 moves (~600 games)" },
      { key: "100000", label: "100,000 moves (~3,000 games)" },
    ];
    let calcTier = "23m";
    const movesInput = document.getElementById("calcMoves");
    const usersInput = document.getElementById("calcUsers");

    function updateCalc() {
      const pfx = CALC_PREFIXES[Number(movesInput.value)];
      const users = Number(usersInput.value);
      document.getElementById("calcMovesVal").textContent = pfx.label;
      document.getElementById("calcUsersVal").textContent = users.toLocaleString() + " users";

      if (calcTier === "free") {
        const v = DATA.table1["Maia-3 23m + Opening Tree ($0)"][pfx.key];
        document.getElementById("calcAcc").textContent = `${fmtPct(v[0])} / ${fmtPpl(v[1])}`;
        document.getElementById("calcTime").textContent = "0.0 sec (in-browser)";
        document.getElementById("calcPerUser").textContent = "$0.0000";
        document.getElementById("calcStorage").textContent = `${(users * 45 / 1024).toFixed(1)} MB (JSON book)`;
        document.getElementById("calcTotal").textContent = "$0.00";
      } else {
        const mName = `Maia-3 ${calcTier} LoRA r=8 + Book`;
        const v = DATA.table1[mName][pfx.key];
        const e = DATA.econ[calcTier];
        const pm = e.per_m[pfx.key];
        const totalUsd = pm.usd * users;
        const totalMb = (e.kb_fp16 * users) / 1024;
        document.getElementById("calcAcc").textContent = `${fmtPct(v[0])} / ${fmtPpl(v[1])}`;
        document.getElementById("calcTime").textContent = `${pm.sec.toFixed(1)} sec`;
        document.getElementById("calcPerUser").textContent = `$${pm.usd.toFixed(4)}`;
        document.getElementById("calcStorage").textContent = totalMb >= 1024 ? `${(totalMb / 1024).toFixed(2)} GB` : `${totalMb.toFixed(0)} MB`;
        document.getElementById("calcTotal").textContent = `$${totalUsd.toFixed(2)}`;
      }
    }

    wireSeg("calcTierSeg", (b) => { calcTier = b.dataset.tier; updateCalc(); });
    movesInput.addEventListener("input", updateCalc);
    usersInput.addEventListener("input", updateCalc);

    function renderEconTable() {
      const e23 = DATA.econ["23m"], e79 = DATA.econ["79m"];
      document.getElementById("econTable").innerHTML = `
        <thead><tr>
          <th>Model</th>
          <th>Trainable Params (fp16)</th>
          <th>M = 8,000 (~250g)</th>
          <th>M = 20,000 (~600g)</th>
          <th>M = 100,000 (~3k g)</th>
          <th>Full 110-Player Benchmark Spend</th>
        </tr></thead>
        <tbody>
          <tr class="row-win2">
            <td>Maia-3 23m LoRA r=8 <span class="badge badge-sweet">Default Tier</span></td>
            <td>${e23.params.toLocaleString()} (${e23.kb_fp16} KB)</td>
            <td>${e23.per_m["8000"].sec}s <span class="sub-ppl">($${e23.per_m["8000"].usd.toFixed(4)})</span></td>
            <td>${e23.per_m["20000"].sec}s <span class="sub-ppl">($${e23.per_m["20000"].usd.toFixed(4)})</span></td>
            <td>${e23.per_m["100000"].sec}s <span class="sub-ppl">($${e23.per_m["100000"].usd.toFixed(4)})</span></td>
            <td>$${e23.sweep_usd.toFixed(2)} <span class="sub-ppl">(${e23.sweep_gpu_hrs} L40S hrs)</span></td>
          </tr>
          <tr class="row-win">
            <td>Maia-3 79m LoRA r=8 <span class="badge badge-sota">Pro Tier</span></td>
            <td>${e79.params.toLocaleString()} (${e79.kb_fp16} KB)</td>
            <td>${e79.per_m["8000"].sec}s <span class="sub-ppl">($${e79.per_m["8000"].usd.toFixed(4)})</span></td>
            <td>${e79.per_m["20000"].sec}s <span class="sub-ppl">($${e79.per_m["20000"].usd.toFixed(4)})</span></td>
            <td>${e79.per_m["100000"].sec}s <span class="sub-ppl">($${e79.per_m["100000"].usd.toFixed(4)})</span></td>
            <td>$${e79.sweep_usd.toFixed(2)} <span class="sub-ppl">(${e79.sweep_gpu_hrs} L40S hrs)</span></td>
          </tr>
        </tbody>
      `;
    }

    // Boot
    renderT1();
    renderT1Table();
    renderT2();
    renderT2Table();
    renderPlayers();
    renderPhaseAndBoot();
    renderFullGame();
    renderAblations();
    updateCalc();
    renderEconTable();
  </script>
</body>
</html>
"""


def main() -> None:
    payload = build_payload()
    payload_json = json.dumps(payload, separators=(",", ":"))
    html = HTML_TEMPLATE.replace("__PAYLOAD_JSON__", payload_json)
    out_path = BASE_DIR / "index.html"
    out_path.write_text(html, encoding="utf-8")
    print(f"Built {out_path} ({len(html):,} bytes, embedded {len(payload['players']['79m'])} players x 2 models)")


if __name__ == "__main__":
    main()
