"""Step 1: Download Maia4All unseen.tar.zst to Modal Volume, inspect schema, and verify Maia-3 single-FEN encoding.

Usage:
    pnpm modal run benchmarks/maia4all-110/step1_prepare_and_inspect.py
"""

from __future__ import annotations

import inspect
import json
import math
import subprocess
import time
from collections import deque
from pathlib import Path
from typing import Any

import modal

APP_NAME = "elotwin-maia4all-110-prep"
VOLUME_NAME = "elotwin-bench-cache"
CACHE_MOUNT = "/cache"
UNSEEN_DIR = f"{CACHE_MOUNT}/maia4all-unseen"

app = modal.App(APP_NAME)
volume = modal.Volume.from_name(VOLUME_NAME, create_if_missing=True)

# Exact same image definition as benchmarks/modal/bench_maia3_adapt.py to reuse cached layers
image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("git", "zstd", "stockfish")
    .pip_install(
        "torch==2.9.0",
        "chess==1.11.2",
        "einops==0.8.1",
        "numpy==1.26.4",
        "pyarrow==21.0.0",
        "huggingface_hub>=0.28.0",
        "peft>=0.14.0",
        "tqdm",
    )
    .pip_install(
        "git+https://github.com/CSSLab/maia3.git",
        "git+https://github.com/CSSLab/maia4all.git",
        extra_options="--no-deps",
    )
    .env(
        {
            "HF_HOME": f"{CACHE_MOUNT}/hf",
            "TORCH_HOME": f"{CACHE_MOUNT}/torch",
        }
    )
)


@app.function(
    image=image,
    volumes={CACHE_MOUNT: volume},
    timeout=600,
)
def download_and_inspect_unseen() -> dict[str, Any]:
    import chess
    import numpy as np
    import pyarrow.parquet as pq
    from huggingface_hub import hf_hub_download

    t0 = time.time()
    volume.reload()

    unseen_root = Path(UNSEEN_DIR)
    manifest_path = unseen_root / "manifest.json"
    if not manifest_path.exists():
        print("Downloading lilvjosephtang/maia4all data/unseen.tar.zst...", flush=True)
        tar_path = hf_hub_download(
            repo_id="lilvjosephtang/maia4all",
            filename="data/unseen.tar.zst",
            repo_type="dataset",
            cache_dir=f"{CACHE_MOUNT}/hf",
        )
        print(f"Downloaded to {tar_path} in {time.time() - t0:.1f}s. Extracting...", flush=True)
        unseen_root.mkdir(parents=True, exist_ok=True)
        # Extract into a temp dir and inspect top-level structure
        subprocess.run(
            ["tar", "--use-compress-program=zstd", "-xf", tar_path, "-C", str(unseen_root)],
            check=True,
        )
        # If archive extracted a nested `unseen/` dir, flatten it cleanly
        nested = unseen_root / "unseen" / "manifest.json"
        if nested.exists() and not manifest_path.exists():
            nested_dir = unseen_root / "unseen"
            for child in list(nested_dir.iterdir()):
                child.rename(unseen_root / child.name)
            nested_dir.rmdir()
        volume.commit()
        print(f"Extracted and committed to {UNSEEN_DIR} in {time.time() - t0:.1f}s.", flush=True)
    else:
        print(f"Already extracted at {UNSEEN_DIR}.", flush=True)

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    players = list(manifest["players"])
    player_elos = manifest.get("player_elos", {})
    if not player_elos and "player_metadata" in manifest:
        player_elos = {p: int(manifest["player_metadata"][p]["elo"]) for p in players}

    # Inspect schema and sample stats across players
    train_files = manifest["splits"]["train"]["files"]
    test_files = manifest["splits"]["test"]["files"]

    def file_for(files: list[dict[str, Any]], pid: str) -> Path:
        for item in files:
            p = item.get("player_id")
            if p is None:
                p = next(iter(item.get("positions_per_player", {}).keys()))
            if p == pid:
                return unseen_root / item["file"]
        raise KeyError(pid)

    sample_train_path = file_for(train_files, players[0])
    sample_test_path = file_for(test_files, players[0])
    pf = pq.ParquetFile(sample_train_path)
    schema_str = str(pf.schema_arrow)

    # Check row counts across all 110 players + Elo bins + ply distribution on 11 players
    train_counts = []
    test_counts = []
    bin_counts = {"skilled": 0, "advanced": 0, "master": 0}
    elo_list = []
    for pid in players:
        elo = int(player_elos[pid])
        elo_list.append(elo)
        if elo < 1600:
            bin_counts["skilled"] += 1
        elif elo < 2000:
            bin_counts["advanced"] += 1
        else:
            bin_counts["master"] += 1
        train_counts.append(pq.ParquetFile(file_for(train_files, pid)).metadata.num_rows)
        test_counts.append(pq.ParquetFile(file_for(test_files, pid)).metadata.num_rows)

    # Detailed inspection on 11 representative players (1 per bin: 0, 10, ..., 100)
    turns_seen: dict[str, int] = {}
    plies_all: list[int] = []
    plies_le30 = 0
    plies_total = 0
    illegal_moves = 0
    sample_rows = []
    pos_idx_monotonic = True

    for idx in range(0, 110, 10):
        pid = players[idx]
        t_table = pq.read_table(file_for(test_files, pid))
        d = t_table.to_pydict()
        p_idxs = d["position_index"]
        if any(p_idxs[i] > p_idxs[i + 1] for i in range(len(p_idxs) - 1)):
            pos_idx_monotonic = False
        for i in range(len(d["fen"])):
            fen = d["fen"][i]
            turn = fen.split(" ")[1]
            turns_seen[turn] = turns_seen.get(turn, 0) + 1
            ply = int(d["ply"][i])
            plies_all.append(ply)
            plies_total += 1
            if ply <= 30:
                plies_le30 += 1
            if i < 2 and idx in (0, 50, 100):
                b = chess.Board(fen)
                m = chess.Move.from_uci(d["move"][i])
                if m not in b.legal_moves:
                    illegal_moves += 1
                sample_rows.append(
                    {
                        "player_id": d["player_id"][i],
                        "player_elo": d["player_elo"][i],
                        "active_elo": d["active_elo"][i],
                        "opponent_elo": d["opponent_elo"][i],
                        "ply": ply,
                        "position_index": d["position_index"][i],
                        "fen": fen,
                        "move": d["move"][i],
                        "legal": m in b.legal_moves,
                    }
                )

    # Check consecutive position_index / game reconstruction possibility on train split of players[0]
    tr0 = pq.read_table(sample_train_path).slice(0, 50).to_pydict()
    tr0_plies = tr0["ply"][:30]

    # Check Maia-3 dataset/inference code
    import maia3.dataset as m3_ds
    import maia3.models as m3_models

    m3_src = inspect.getsource(m3_ds)

    return {
        "num_players": len(players),
        "first_10_players": [(p, int(player_elos[p])) for p in players[:10]],
        "last_10_players": [(p, int(player_elos[p])) for p in players[-10:]],
        "elo_groups": bin_counts,
        "elo_min_max": [min(elo_list), max(elo_list)],
        "train_rows_min_max_total": [min(train_counts), max(train_counts), sum(train_counts)],
        "test_rows_min_max_total": [min(test_counts), max(test_counts), sum(test_counts)],
        "schema": schema_str,
        "turns_seen_in_11_test_players": turns_seen,
        "test_ply_min_max_p10_p50_p90": [
            int(np.min(plies_all)),
            int(np.max(plies_all)),
            int(np.percentile(plies_all, 10)),
            int(np.percentile(plies_all, 50)),
            int(np.percentile(plies_all, 90)),
        ],
        "test_ply_le30_fraction": round(plies_le30 / max(1, plies_total), 4),
        "pos_idx_monotonic": pos_idx_monotonic,
        "illegal_moves_in_sample": illegal_moves,
        "sample_rows": sample_rows,
        "train0_first30_plies": tr0_plies,
        "maia3_dataset_source": m3_src[:6000],
    }


@app.function(
    image=image,
    gpu="L40S",
    volumes={CACHE_MOUNT: volume},
    timeout=300,
)
def sanity_check_maia3_tokenization() -> dict[str, Any]:
    """Compare single-FEN tokenization strategies on Stock Maia-3 23m for 3 unseen players."""
    from types import SimpleNamespace

    import chess
    import pyarrow.parquet as pq
    import torch
    import torch.nn.functional as F
    from torch.amp import autocast

    from maia3.dataset import get_historical_tokens, get_legal_moves_mask, tokenize_board
    from maia3.model_registry import resolve_checkpoint_path, resolve_model_spec
    from maia3.models import MAIA3Model
    from maia3.utils import get_all_possible_moves

    volume.reload()
    device = torch.device("cuda:0")
    unseen_root = Path(UNSEEN_DIR)
    manifest = json.loads((unseen_root / "manifest.json").read_text(encoding="utf-8"))
    players = list(manifest["players"])
    player_elos = manifest.get("player_elos", {})
    if not player_elos and "player_metadata" in manifest:
        player_elos = {p: int(manifest["player_metadata"][p]["elo"]) for p in players}

    spec = resolve_model_spec("23m")
    cfg = SimpleNamespace(**spec.config)
    ckpt_path = resolve_checkpoint_path(spec, cache_dir=f"{CACHE_MOUNT}/hf")
    model = MAIA3Model(cfg).to(device)
    ckpt = torch.load(ckpt_path, map_location=device, weights_only=True)
    sd = ckpt["model_state_dict"] if isinstance(ckpt, dict) and "model_state_dict" in ckpt else ckpt
    model.load_state_dict({k.replace("smolgen", "gab"): v for k, v in sd.items()}, strict=False)
    model.eval()

    all_moves = get_all_possible_moves()
    move_to_idx = {m: i for i, m in enumerate(all_moves)}

    test_files = manifest["splits"]["test"]["files"]

    def test_file(pid: str) -> Path:
        for item in test_files:
            p = item.get("player_id") or next(iter(item.get("positions_per_player", {}).keys()))
            if p == pid:
                return unseen_root / item["file"]
        raise KeyError(pid)

    check_players = [players[0], players[55], players[105]]
    results: dict[str, Any] = {"cfg_history": cfg.history, "players": {}}

    for pid in check_players:
        elo = int(player_elos[pid])
        elo_clamped = max(600, min(2600, elo))
        tbl = pq.read_table(test_file(pid)).to_pydict()
        n = len(tbl["fen"])

        # Strategy A: 1-element history (zero-padded older 7 frames, via get_historical_tokens)
        # Strategy B: 8x repeated current board (deque([tok]*8))
        # Strategy C: same as A, but using active_elo & opponent_elo from Parquet instead of player_elo
        toks_a, toks_b, masks, labels, act_elos, opp_elos = [], [], [], [], [], []
        for i in range(n):
            board = chess.Board(tbl["fen"][i])
            bt = tokenize_board(board)
            h_a = deque([bt], maxlen=cfg.history)
            h_b = deque([bt] * cfg.history, maxlen=cfg.history)
            toks_a.append(get_historical_tokens(h_a, cfg, 0.0, 0.0, 0.0, 0.0)[:, : 12 * cfg.history])
            toks_b.append(get_historical_tokens(h_b, cfg, 0.0, 0.0, 0.0, 0.0)[:, : 12 * cfg.history])
            masks.append(get_legal_moves_mask(board, move_to_idx))
            labels.append(move_to_idx[tbl["move"][i]])
            act_elos.append(max(600, min(2600, int(tbl["active_elo"][i]))))
            opp_elos.append(max(600, min(2600, int(tbl["opponent_elo"][i]))))

        T_a = torch.stack(toks_a)
        T_b = torch.stack(toks_b)
        M = torch.stack(masks)
        L = torch.tensor(labels, dtype=torch.long)
        AE = torch.tensor(act_elos, dtype=torch.long)
        OE = torch.tensor(opp_elos, dtype=torch.long)
        PE = torch.full((n,), elo_clamped, dtype=torch.long)

        def eval_combo(T: torch.Tensor, se: torch.Tensor, oe: torch.Tensor) -> dict[str, float]:
            t1 = t3 = 0
            nll = 0.0
            with torch.inference_mode():
                for s in range(0, n, 256):
                    e = min(n, s + 256)
                    with autocast("cuda", dtype=torch.bfloat16):
                        logits = model(T[s:e].to(device), se[s:e].to(device), oe[s:e].to(device))[0]
                    masked = logits.float().masked_fill(~M[s:e].to(device), float("-inf"))
                    lbl = L[s:e].to(device)
                    top3 = torch.topk(masked, k=3, dim=-1).indices
                    t1 += int((top3[:, 0] == lbl).sum().item())
                    t3 += int((top3 == lbl.unsqueeze(1)).any(dim=1).sum().item())
                    nll += float(F.cross_entropy(masked, lbl, reduction="sum").item())
            return {
                "top1": round(t1 / n, 4),
                "top3": round(t3 / n, 4),
                "ppl": round(math.exp(nll / n), 4),
            }

        results["players"][f"{pid} (elo={elo})"] = {
            "A_zero_pad_player_elo": eval_combo(T_a, PE, PE),
            "B_repeat8_player_elo": eval_combo(T_b, PE, PE),
            "C_zero_pad_active_opp_elo": eval_combo(T_a, AE, OE),
            "D_repeat8_active_opp_elo": eval_combo(T_b, AE, OE),
        }

    return results


@app.local_entrypoint()
def main() -> None:
    info = download_and_inspect_unseen.remote()
    print("=== DATASET INSPECTION ===")
    src = info.pop("maia3_dataset_source")
    print(json.dumps(info, indent=2))
    print("\n=== MAIA3 DATASET SOURCE (first 6000 chars) ===")
    print(src)

    print("\n=== SANITY CHECK MAIA-3 23M TOKENIZATION ===")
    sanity = sanity_check_maia3_tokenization.remote()
    print(json.dumps(sanity, indent=2))
