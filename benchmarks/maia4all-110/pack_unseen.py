"""Pre-pack all 110 Maia4All unseen players into compact GPU-ready .pt tensors on Modal Volume.

Each player's Parquet shards (up to 100k train + 2,048 test) are parsed once in parallel across
Modal CPU workers and saved to `/cache/maia4all-unseen-packed/{player_id}.pt` (~20 MB/player).
Includes a strict assertion verifying bit-exact match with `maia3.dataset.tokenize_board` and
`get_legal_moves_mask`.

Usage:
    pnpm modal run benchmarks/maia4all-110/pack_unseen.py
"""

from __future__ import annotations

import json
import time
from collections import deque
from pathlib import Path
from typing import Any

import modal

APP_NAME = "elotwin-maia4all-110-pack"
VOLUME_NAME = "elotwin-bench-cache"
CACHE_MOUNT = "/cache"
UNSEEN_DIR = f"{CACHE_MOUNT}/maia4all-unseen"
PACKED_DIR = f"{CACHE_MOUNT}/maia4all-unseen-packed"

app = modal.App(APP_NAME)
volume = modal.Volume.from_name(VOLUME_NAME, create_if_missing=True)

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
    cpu=2.0,
    memory=4096,
    volumes={CACHE_MOUNT: volume},
    timeout=600,
)
def pack_player_batch(player_ids: list[str], force: bool = False) -> list[dict[str, Any]]:
    from types import SimpleNamespace

    import chess
    import numpy as np
    import pyarrow.parquet as pq
    import torch

    from maia3.dataset import get_historical_tokens, get_legal_moves_mask, tokenize_board
    from maia3.model_registry import resolve_model_spec
    from maia3.utils import get_all_possible_moves

    volume.reload()
    unseen_root = Path(UNSEEN_DIR)
    packed_root = Path(PACKED_DIR)
    packed_root.mkdir(parents=True, exist_ok=True)

    manifest = json.loads((unseen_root / "manifest.json").read_text(encoding="utf-8"))
    player_elos = manifest.get("player_elos", {})
    if not player_elos and "player_metadata" in manifest:
        player_elos = {p: int(manifest["player_metadata"][p]["elo"]) for p in manifest["players"]}

    def split_file_map(split: str) -> dict[str, Path]:
        out: dict[str, Path] = {}
        for item in manifest["splits"][split]["files"]:
            p = item.get("player_id") or next(iter(item.get("positions_per_player", {}).keys()))
            out[str(p)] = unseen_root / item["file"]
        return out

    train_map = split_file_map("train")
    test_map = split_file_map("test")

    all_moves = get_all_possible_moves()
    move_to_idx = {m: i for i, m in enumerate(all_moves)}
    num_moves = len(all_moves)  # 4352

    PIECE_CODE = {
        (chess.PAWN, chess.WHITE): 1,
        (chess.KNIGHT, chess.WHITE): 2,
        (chess.BISHOP, chess.WHITE): 3,
        (chess.ROOK, chess.WHITE): 4,
        (chess.QUEEN, chess.WHITE): 5,
        (chess.KING, chess.WHITE): 6,
        (chess.PAWN, chess.BLACK): 7,
        (chess.KNIGHT, chess.BLACK): 8,
        (chess.BISHOP, chess.BLACK): 9,
        (chess.ROOK, chess.BLACK): 10,
        (chess.QUEEN, chess.BLACK): 11,
        (chess.KING, chess.BLACK): 12,
    }

    spec23 = resolve_model_spec("23m")
    cfg = SimpleNamespace(**spec23.config)

    def encode_split(parquet_path: Path, verify_first: bool = False) -> dict[str, Any]:
        tbl = pq.read_table(parquet_path, columns=["fen", "move", "ply"]).to_pydict()
        fens = tbl["fen"]
        moves = tbl["move"]
        plies = tbl["ply"]
        n = len(fens)

        squares = np.zeros((n, 64), dtype=np.uint8)
        labels = np.empty((n,), dtype=np.int16)
        plies_arr = np.array(plies, dtype=np.int16)
        legal_lists: list[list[int]] = []
        max_legal = 0

        book_indices: list[int] = []
        book_keys: list[str] = []

        for i in range(n):
            fen = fens[i]
            board = chess.Board(fen)
            if board.turn != chess.WHITE:
                raise ValueError(f"Expected pre-mirrored White-to-move FEN, got: {fen}")
            for sq, piece in board.piece_map().items():
                squares[i, sq] = PIECE_CODE[(piece.piece_type, piece.color)]

            m_idx = move_to_idx[moves[i]]
            labels[i] = m_idx

            leg = [move_to_idx[m.uci()] for m in board.legal_moves if m.uci() in move_to_idx]
            if len(leg) > max_legal:
                max_legal = len(leg)
            legal_lists.append(leg)

            ply_i = int(plies[i])
            if ply_i <= 30:
                fen4 = " ".join(fen.split(" ")[:4])
                book_indices.append(i)
                book_keys.append(f"{ply_i & 1}|{fen4}")

            if verify_first and i < 5:
                # Verify bit-exact parity with maia3.dataset
                bt = tokenize_board(board)
                ref_tok = get_historical_tokens(deque([bt], maxlen=cfg.history), cfg, 0.0, 0.0, 0.0, 0.0)[
                    :, : 12 * cfg.history
                ]
                sq_t = torch.from_numpy(squares[i : i + 1])
                codes = torch.arange(1, 13, dtype=torch.uint8).view(1, 1, 12)
                my_tok = (sq_t.unsqueeze(-1) == codes).float().repeat(1, 1, 8)[0]
                assert torch.equal(ref_tok, my_tok), f"Tokenization mismatch at row {i}"

                ref_mask = get_legal_moves_mask(board, move_to_idx)
                my_mask = torch.zeros((num_moves,), dtype=torch.bool)
                my_mask[torch.tensor(leg, dtype=torch.long)] = True
                assert torch.equal(ref_mask, my_mask), f"Legal mask mismatch at row {i}"
                assert my_mask[m_idx].item(), f"Label move not in legal mask at row {i}"

        legal_padded = np.full((n, max_legal), num_moves, dtype=np.int16)
        for i, leg in enumerate(legal_lists):
            legal_padded[i, : len(leg)] = leg

        return {
            "squares": torch.from_numpy(squares),
            "legal_padded": torch.from_numpy(legal_padded),
            "labels": torch.from_numpy(labels),
            "plies": torch.from_numpy(plies_arr),
            "book_indices": torch.tensor(book_indices, dtype=torch.int32),
            "book_keys": book_keys,
        }

    summaries: list[dict[str, Any]] = []
    for idx_in_batch, pid in enumerate(player_ids):
        out_path = packed_root / f"{pid}.pt"
        if out_path.exists() and not force:
            summaries.append({"player_id": pid, "status": "cached", "bytes": out_path.stat().st_size})
            continue
        t0 = time.time()
        tr = encode_split(train_map[pid], verify_first=(idx_in_batch == 0))
        te = encode_split(test_map[pid], verify_first=(idx_in_batch == 0))
        payload = {
            "player_id": pid,
            "player_elo": int(player_elos[pid]),
            "train": tr,
            "test": te,
        }
        tmp_path = packed_root / f".{pid}.pt.tmp"
        torch.save(payload, tmp_path)
        tmp_path.rename(out_path)
        summaries.append(
            {
                "player_id": pid,
                "elo": int(player_elos[pid]),
                "train_n": int(tr["labels"].numel()),
                "test_n": int(te["labels"].numel()),
                "max_legal_tr": int(tr["legal_padded"].shape[1]),
                "book_tr": int(tr["book_indices"].numel()),
                "book_te": int(te["book_indices"].numel()),
                "bytes": out_path.stat().st_size,
                "sec": round(time.time() - t0, 1),
            }
        )

    volume.commit()
    return summaries


@app.function(image=image, volumes={CACHE_MOUNT: volume}, timeout=120)
def list_unseen_players() -> list[str]:
    volume.reload()
    manifest = json.loads((Path(UNSEEN_DIR) / "manifest.json").read_text(encoding="utf-8"))
    return [str(p) for p in manifest["players"]]


@app.local_entrypoint()
def main(force: bool = False) -> None:
    t0 = time.time()
    players = list_unseen_players.remote()
    print(f"Packing {len(players)} unseen players in parallel across 22 CPU workers...", flush=True)
    # 22 chunks of 5 players each -> fast parallel packing & clean volume commits
    chunks = [players[i : i + 5] for i in range(0, len(players), 5)]
    results = []
    for batch_res in pack_player_batch.map(chunks, kwargs={"force": force}):
        results.extend(batch_res)

    total_bytes = sum(r["bytes"] for r in results)
    print(
        f"Packed {len(results)} players in {time.time() - t0:.1f}s wall-clock "
        f"(total {total_bytes / (1024**3):.2f} GB on Modal Volume)."
    )
    for r in results[:3]:
        print("  sample:", r)
