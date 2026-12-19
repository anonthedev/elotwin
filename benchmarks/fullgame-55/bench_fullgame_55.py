"""55-player full-game Maia-3 personalization benchmark (plies 1–10 intact).

Evaluates Stock, PersonalEmb, KL-LoRA r=8, and the EloTwin Bayesian Opening Tree
on both Maia-3 23m and 79m using the exact chronological 80/20 protocol from
`benchmarks/modal/bench_maia3_adapt.py`, with GPU-side cached Stock legal-move
reference probabilities from `benchmarks/maia4all-110/bench_maia4all_110.py`.

Usage:
    pnpm modal run benchmarks/fullgame-55/bench_fullgame_55.py --mode pilot --models 23m,79m
    pnpm modal run benchmarks/fullgame-55/bench_fullgame_55.py --mode full --models 23m,79m
"""

from __future__ import annotations

import json
import math
import time
from collections import deque
from pathlib import Path
from typing import Any

import modal

APP_NAME = "elotwin-fullgame-55"
VOLUME_NAME = "elotwin-bench-cache"
CACHE_MOUNT = "/cache"
PLAYERS_REMOTE_DIR = "/fullgame-55-players"
RESULTS_REMOTE_DIR = f"{CACHE_MOUNT}/fullgame-55-results"
PROTOCOL_VERSION = "fullgame55_v2"
L40S_USD_PER_HOUR = 1.95

SYSTEMS = (
    "stock",
    "stockPlusBook",
    "personalEmb",
    "personalEmbPlusBook",
    "lora",
    "loraPlusBook",
)
PHASES = (
    "opening",
    "middlegame",
    "overall",
    "ply_1_10",
    "ply_11_20",
    "ply_21_30",
    "ply_31_plus",
)
BOOK_HIT_PHASES = (
    "overall",
    "opening",
    "ply_1_10",
    "ply_11_20",
    "ply_21_30",
    "ply_31_plus",
)

MS_PER_DAY = 86_400_000.0
BENCH_OPENING_MAX_PLY = 20
MAX_OPENING_PLY = 30
RECENCY_HALF_LIFE_DAYS = 180.0
OPENING_WEIGHT_FLOOR = 0.25
MIN_TREE_WEIGHT = 0.25
PROBABILITY_FLOOR = 1e-6
NUM_MOVES = 4352

CHESSCOM_TO_LICHESS_ANCHORS = [
    (400, 800),
    (600, 975),
    (800, 1150),
    (1000, 1325),
    (1200, 1500),
    (1400, 1675),
    (1600, 1850),
    (1800, 2025),
    (2000, 2175),
    (2200, 2300),
    (2400, 2450),
    (2600, 2600),
]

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

app = modal.App(APP_NAME)
volume = modal.Volume.from_name(VOLUME_NAME, create_if_missing=True)

# Exact same image definition as benchmarks/modal/app.py so Modal reuses cached layers.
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


def clamp_elo(elo: float) -> int:
    return max(600, min(2600, int(round(elo))))


def convert_to_lichess(elo: float, platform: str) -> int:
    if platform == "lichess":
        return clamp_elo(elo)
    anchors = CHESSCOM_TO_LICHESS_ANCHORS
    if elo <= anchors[0][0]:
        slope = (anchors[1][1] - anchors[0][1]) / (anchors[1][0] - anchors[0][0])
        return clamp_elo(anchors[0][1] + (elo - anchors[0][0]) * slope)
    if elo >= anchors[-1][0]:
        return clamp_elo(elo)
    for (x0, y0), (x1, y1) in zip(anchors, anchors[1:]):
        if x0 <= elo <= x1:
            t = (elo - x0) / (x1 - x0)
            return clamp_elo(y0 + t * (y1 - y0))
    return clamp_elo(elo)


def recency_weight(played_at: float, now_ms: float) -> float:
    age_days = max(0.0, (now_ms - played_at) / MS_PER_DAY)
    return 0.5 ** (age_days / RECENCY_HALF_LIFE_DAYS)


def compute_target_elo(games: list[dict[str, Any]], now_ms: float) -> int:
    samples: list[tuple[int, float]] = []
    for g in games:
        pe = g.get("playerElo")
        if pe is None:
            continue
        w = recency_weight(float(g["playedAt"]), now_ms)
        if w > 0:
            samples.append((convert_to_lichess(float(pe), g["platform"]), w))
    if not samples:
        return 1500
    samples.sort(key=lambda x: x[0])
    half = sum(w for _, w in samples) / 2.0
    cum = 0.0
    for val, w in samples:
        cum += w
        if cum >= half:
            return clamp_elo(val)
    return clamp_elo(samples[-1][0])


def compute_bayesian_alpha(target_elo: int) -> float:
    t = max(0.0, min(1.0, (target_elo - 800.0) / 1400.0))
    return 4.5 - t * 2.5


def fen4_of(board: Any) -> str:
    return " ".join(board.fen().split(" ")[:4])


def build_opening_tree(
    games: list[dict[str, Any]], now_ms: float
) -> dict[str, dict[str, dict[str, Any]]]:
    import chess

    raw_w = [
        OPENING_WEIGHT_FLOOR + (1.0 - OPENING_WEIGHT_FLOOR) * recency_weight(float(g["playedAt"]), now_ms)
        for g in games
    ]
    mean_w = sum(raw_w) / len(raw_w) if raw_w else 1.0
    norm_w = [w / mean_w for w in raw_w] if mean_w > 0 else [1.0] * len(games)
    tree: dict[str, dict[str, dict[str, Any]]] = {"white": {}, "black": {}}
    for g, w in zip(games, norm_w):
        if w <= 0:
            continue
        color = g["playerColor"]
        target_map = tree[color]
        board = chess.Board()
        for uci in g["movesUci"][:MAX_OPENING_PLY]:
            try:
                move = chess.Move.from_uci(uci)
            except ValueError:
                break
            if move not in board.legal_moves:
                break
            turn_color = "white" if board.turn == chess.WHITE else "black"
            if turn_color == color:
                f4 = fen4_of(board)
                node = target_map.get(f4)
                if node is None:
                    node = {"totalWeight": 0.0, "moves": {}}
                    target_map[f4] = node
                node["totalWeight"] += w
                node["moves"][move.uci()] = node["moves"].get(move.uci(), 0.0) + w
            board.push(move)
    return tree


def chronological_split(
    games: list[dict[str, Any]], max_games: int = 1000
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], float]:
    ordered = sorted(games, key=lambda g: (g["playedAt"], g["id"]))
    capped = ordered[-max_games:] if len(ordered) > max_games else ordered
    train_count = max(1, min(len(capped) - 1, int(math.floor(len(capped) * 0.8))))
    train_games = capped[:train_count]
    test_games = capped[train_count:]
    split_now_ms = float(train_games[-1]["playedAt"])
    return capped, train_games, test_games, split_now_ms


def phase_masks(plies: Any) -> dict[str, Any]:
    import numpy as np

    p = np.asarray(plies)
    return {
        "opening": p <= BENCH_OPENING_MAX_PLY,
        "middlegame": p > BENCH_OPENING_MAX_PLY,
        "overall": np.ones(p.shape[0], dtype=bool),
        "ply_1_10": p <= 10,
        "ply_11_20": (p >= 11) & (p <= 20),
        "ply_21_30": (p >= 21) & (p <= 30),
        "ply_31_plus": p >= 31,
    }


def run_self_test() -> None:
    games = []
    t0 = 1_700_000_000_000
    start_moves = ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "b5a4", "g8f6", "e1g1", "f8e7"]
    for i in range(1000):
        games.append(
            {
                "platform": "lichess",
                "id": f"g{i:04d}",
                "playedAt": t0 + i * 3_600_000,
                "playerElo": 1500 + (i % 7) - 3,
                "playerColor": "white" if i % 2 == 0 else "black",
                "movesUci": start_moves,
            }
        )
    capped, train, test, split_now = chronological_split(list(reversed(games)))
    assert len(capped) == 1000 and len(train) == 800 and len(test) == 200
    assert split_now == float(train[-1]["playedAt"])
    target = compute_target_elo(train, split_now)
    assert 600 <= target <= 2600
    assert compute_bayesian_alpha(800) == 4.5
    assert abs(compute_bayesian_alpha(1500) - 3.25) < 1e-12
    tree = build_opening_tree(train[:16], split_now)
    import chess

    start = fen4_of(chess.Board())
    assert start in tree["white"] or start in tree["black"]
    masks = phase_masks([1, 10, 11, 20, 21, 30, 31, 40])
    assert masks["ply_1_10"].tolist() == [True, True, False, False, False, False, False, False]
    assert masks["opening"].tolist() == [True, True, True, True, False, False, False, False]
    assert masks["ply_31_plus"].tolist() == [False, False, False, False, False, False, True, True]
    print("bench_fullgame_55.py self-test passed")


@app.function(
    image=image,
    volumes={CACHE_MOUNT: volume},
    timeout=300,
)
def ensure_checkpoints_cached(models: list[str]) -> dict[str, str]:
    from maia3.model_registry import resolve_checkpoint_path, resolve_model_spec

    volume.reload()
    paths: dict[str, str] = {}
    for m in models:
        spec = resolve_model_spec(m)
        ckpt_path = resolve_checkpoint_path(spec, cache_dir=f"{CACHE_MOUNT}/hf")
        paths[m] = str(ckpt_path)
        print(f"Cached {m} -> {ckpt_path}", flush=True)
    volume.commit()
    return paths


@app.function(
    image=image,
    gpu="L40S",
    volumes={CACHE_MOUNT: volume},
    timeout=1800,
    max_containers=10,
)
def run_player_experiment(
    model_alias: str,
    player_spec: dict[str, Any],
    force: bool = False,
) -> dict[str, Any]:
    """Run Stock, PersonalEmb, and KL-LoRA r=8 (+ Opening Tree) on one (model, player)."""
    from types import SimpleNamespace

    import chess
    import numpy as np
    import torch
    import torch.nn as nn
    import torch.nn.functional as F
    from peft import LoraConfig, get_peft_model
    from torch.amp import autocast

    from maia3.dataset import get_historical_tokens, get_legal_moves_mask, tokenize_board
    from maia3.model_registry import resolve_checkpoint_path, resolve_model_spec
    from maia3.models import MAIA3Model
    from maia3.utils import get_all_possible_moves, mirror_move, seed_everything

    t0 = time.time()
    volume.reload()

    username = str(player_spec["username"])
    out_dir = Path(RESULTS_REMOTE_DIR) / model_alias
    out_dir.mkdir(parents=True, exist_ok=True)
    ckpt_json_path = out_dir / f"{username}.json"
    if ckpt_json_path.exists() and not force:
        cached = json.loads(ckpt_json_path.read_text(encoding="utf-8"))
        if cached.get("protocol_version") == PROTOCOL_VERSION:
            print(f"[{model_alias} | {username}] resume from checkpoint", flush=True)
            return cached

    seed_everything(42)
    device = torch.device("cuda:0")
    torch.backends.cuda.matmul.allow_tf32 = True
    torch.backends.cudnn.allow_tf32 = True
    torch.set_float32_matmul_precision("high")

    games_path = Path(CACHE_MOUNT) / "fullgame-55-players" / player_spec["file"]
    all_games = json.loads(games_path.read_text(encoding="utf-8"))
    capped, train_games, test_games, split_now_ms = chronological_split(all_games, max_games=1000)
    target_elo = compute_target_elo(train_games, split_now_ms)
    opening_tree = build_opening_tree(train_games, split_now_ms)

    val_games_count = max(12, int(round(len(train_games) * 0.1)))
    fit_games = train_games[:-val_games_count]
    val_games = train_games[-val_games_count:]

    spec = resolve_model_spec(model_alias)
    cfg = SimpleNamespace(**spec.config)
    ckpt_path = resolve_checkpoint_path(spec, cache_dir=f"{CACHE_MOUNT}/hf")

    def load_state_dict() -> dict[str, torch.Tensor]:
        ckpt = torch.load(ckpt_path, map_location=device, weights_only=True)
        sd = ckpt["model_state_dict"] if isinstance(ckpt, dict) and "model_state_dict" in ckpt else ckpt
        return {k.replace("smolgen", "gab"): v for k, v in sd.items()}

    state_dict = load_state_dict()

    def load_fresh_maia3() -> MAIA3Model:
        model = MAIA3Model(cfg).to(device)
        model.load_state_dict(state_dict, strict=False)
        model.to(torch.bfloat16)
        model.eval()
        return model

    all_moves = get_all_possible_moves()
    move_to_idx = {m: i for i, m in enumerate(all_moves)}

    def extract_positions(games: list[dict[str, Any]], include_meta: bool = False) -> dict[str, Any]:
        tokens_list: list[torch.Tensor] = []
        masks_list: list[torch.Tensor] = []
        labels_list: list[int] = []
        plies_list: list[int] = []
        meta_list: list[tuple[str, str, str, bool]] = []

        for g in games:
            color = g["playerColor"]
            board = chess.Board()
            history = deque([tokenize_board(board)], maxlen=cfg.history)
            for ply_idx, uci in enumerate(g["movesUci"]):
                try:
                    move = chess.Move.from_uci(uci)
                except ValueError:
                    break
                if move not in board.legal_moves:
                    break
                turn_color = "white" if board.turn == chess.WHITE else "black"
                ply = ply_idx + 1
                if turn_color == color:
                    mirrored = board.turn == chess.BLACK
                    move_key = mirror_move(move.uci()) if mirrored else move.uci()
                    m_idx = move_to_idx.get(move_key)
                    if m_idx is not None:
                        tok = get_historical_tokens(history, cfg, 0.0, 0.0, 0.0, 0.0)[:, : 12 * cfg.history]
                        mask = get_legal_moves_mask(board, move_to_idx)
                        tokens_list.append(tok.to(torch.uint8))
                        masks_list.append(mask)
                        labels_list.append(m_idx)
                        plies_list.append(ply)
                        if include_meta:
                            meta_list.append((fen4_of(board), turn_color, move.uci(), mirrored))
                board.push(move)
                history.append(tokenize_board(board))

        tokens = torch.stack(tokens_list) if tokens_list else torch.zeros((0, 64, 12 * cfg.history), dtype=torch.uint8)
        masks = torch.stack(masks_list) if masks_list else torch.zeros((0, NUM_MOVES), dtype=torch.bool)
        return {
            "tokens": tokens,
            "masks": masks,
            "labels": torch.tensor(labels_list, dtype=torch.long),
            "plies": np.array(plies_list, dtype=np.int32),
            "meta": meta_list,
        }

    print(f"[{model_alias} | {username}] Tokenizing fit/val/test games...", flush=True)
    fit_data = extract_positions(fit_games, include_meta=False)
    val_data = extract_positions(val_games, include_meta=False)
    test_data = extract_positions(test_games, include_meta=True)
    print(
        f"[{model_alias} | {username}] Elo={target_elo} | "
        f"fit={len(fit_data['labels'])}, val={len(val_data['labels'])}, test={len(test_data['labels'])}",
        flush=True,
    )

    def masks_to_legal_padded(masks: torch.Tensor) -> torch.Tensor:
        n = int(masks.size(0))
        if n == 0:
            return torch.zeros((0, 1), dtype=torch.int16)
        counts = masks.sum(dim=1)
        max_legal = int(counts.max().item()) if n else 1
        max_legal = max(1, max_legal)
        padded = torch.full((n, max_legal), NUM_MOVES, dtype=torch.int16)
        for i in range(n):
            idx = torch.nonzero(masks[i], as_tuple=False).squeeze(-1)
            if idx.numel() > 0:
                padded[i, : idx.numel()] = idx.to(torch.int16)
        return padded

    rank7_indices = [chess.square(file, 6) for file in range(8)]
    rank8_indices = [chess.square(file, 7) for file in range(8)]

    def forward_with_custom_self_emb(
        model: MAIA3Model,
        tokens_f: torch.Tensor,
        self_emb_vec: torch.Tensor,
        oppo_elos: torch.Tensor,
    ) -> torch.Tensor:
        bsz = tokens_f.size(0)
        self_embs = self_emb_vec.to(tokens_f.dtype).view(1, 1, -1).expand(bsz, 64, -1)
        oppo_embs = model.interpolate_elo(oppo_elos).unsqueeze(1).expand(-1, 64, -1)
        embs = torch.cat([tokens_f, self_embs, oppo_embs], dim=-1)
        x = model.token_projection(embs)
        if hasattr(model, "abs_pe"):
            x = model.abs_pe(x)
        x = model.transformer(x)

        sq_from = model.proj_sq_from(x[:, :64, :])
        sq_to = model.proj_sq_to(x[:, :64, :])
        scores_base = torch.einsum("bid,bjd->bij", sq_from, sq_to) / math.sqrt(model.cfg.head_hid_dim)
        scores_flat = scores_base.reshape(bsz, 64 * 64)

        rank8_features = sq_to[:, rank8_indices, :]
        promo_biases = model.promo_bias_proj(rank8_features) * math.sqrt(model.cfg.head_hid_dim)

        promo_logits = []
        for from_file in range(8):
            from_sq = rank7_indices[from_file]
            for to_file in range(8):
                to_sq = rank8_indices[to_file]
                base_score = scores_base[:, from_sq, to_sq]
                for piece_idx in range(4):
                    bias = promo_biases[:, to_file, piece_idx]
                    promo_logits.append((base_score + bias).unsqueeze(1))
        return torch.cat([scores_flat, torch.cat(promo_logits, dim=1)], dim=1)

    class PhaseBucket:
        def __init__(self) -> None:
            self.positions = 0
            self.top1 = 0
            self.top3 = 0
            self.nll = 0.0
            self.nll_exact = 0.0

        def add_from_logits(self, masked_logits: torch.Tensor, labels: torch.Tensor) -> None:
            if labels.numel() == 0:
                return
            probs = torch.softmax(masked_logits.float(), dim=-1)
            top3_idx = torch.topk(probs, k=min(3, probs.size(-1)), dim=-1).indices
            self.positions += int(labels.numel())
            self.top1 += int((top3_idx[:, 0] == labels).sum().item())
            self.top3 += int((top3_idx == labels.unsqueeze(1)).any(dim=1).sum().item())
            p_raw = probs.gather(1, labels.unsqueeze(1)).squeeze(1)
            p_floor = p_raw.clamp_min(PROBABILITY_FLOOR)
            p_exact = p_raw.clamp_min(1e-12)
            self.nll += float((-torch.log(p_floor)).double().sum().item())
            self.nll_exact += float((-torch.log(p_exact)).double().sum().item())

        def add_from_dict(self, probs_by_uci: dict[str, float], actual_uci: str) -> None:
            total = sum(v for v in probs_by_uci.values() if v > 0.0)
            if total <= 0:
                return
            ranked = sorted(((u, v / total) for u, v in probs_by_uci.items()), key=lambda kv: (-kv[1], kv[0]))
            self.positions += 1
            if ranked and ranked[0][0] == actual_uci:
                self.top1 += 1
            if any(u == actual_uci for u, _ in ranked[:3]):
                self.top3 += 1
            p_norm = probs_by_uci.get(actual_uci, 0.0) / total
            self.nll += -math.log(max(PROBABILITY_FLOOR, p_norm))
            self.nll_exact += -math.log(max(1e-12, p_norm))

        def summarize(self) -> dict[str, Any]:
            if self.positions == 0:
                return {
                    "positions": 0,
                    "top1": 0.0,
                    "top3": 0.0,
                    "nll": 0.0,
                    "perplexity": 0.0,
                    "nllExact": 0.0,
                    "perplexityExact": 0.0,
                }
            mean_nll = self.nll / self.positions
            mean_exact = self.nll_exact / self.positions
            return {
                "positions": self.positions,
                "top1": self.top1 / self.positions,
                "top3": self.top3 / self.positions,
                "nll": mean_nll,
                "perplexity": math.exp(mean_nll),
                "nllExact": mean_exact,
                "perplexityExact": math.exp(mean_exact),
            }

    def empty_phase_map() -> dict[str, PhaseBucket]:
        return {name: PhaseBucket() for name in PHASES}

    def summarize_phase_map(buckets: dict[str, PhaseBucket]) -> dict[str, Any]:
        return {name: buckets[name].summarize() for name in PHASES}

    def add_to_phases(buckets: dict[str, PhaseBucket], ply: int, adder) -> None:
        adder(buckets["overall"])
        if ply <= BENCH_OPENING_MAX_PLY:
            adder(buckets["opening"])
        else:
            adder(buckets["middlegame"])
        if ply <= 10:
            adder(buckets["ply_1_10"])
        elif ply <= 20:
            adder(buckets["ply_11_20"])
        elif ply <= 30:
            adder(buckets["ply_21_30"])
        else:
            adder(buckets["ply_31_plus"])

    def book_hit_summary(hits: dict[str, int], positions: dict[str, int]) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for name in BOOK_HIT_PHASES:
            n = int(positions.get(name, 0))
            h = int(hits.get(name, 0))
            out[name] = {
                "hits": h,
                "positions": n,
                "hitRate": (h / n) if n else 0.0,
            }
        return out

    alpha = compute_bayesian_alpha(target_elo)

    def eval_dataset_with_fn(
        data: dict[str, Any],
        logits_fn,
        *,
        with_opening_tree: bool = False,
        batch_size: int = 256,
        collect_book_hits: bool = False,
    ) -> tuple[dict[str, Any], dict[str, Any] | None, dict[str, Any] | None]:
        raw_buckets = empty_phase_map()
        book_buckets = empty_phase_map()
        hit_counts = {name: 0 for name in BOOK_HIT_PHASES}
        pos_counts = {name: 0 for name in BOOK_HIT_PHASES}
        n = len(data["labels"])
        plies = data["plies"]
        meta = data["meta"]

        with torch.inference_mode():
            for start in range(0, n, batch_size):
                end = min(n, start + batch_size)
                tok = data["tokens"][start:end].to(device=device, dtype=torch.bfloat16)
                mask = data["masks"][start:end].to(device)
                lbl = data["labels"][start:end].to(device)
                elos = torch.full((end - start,), target_elo, dtype=torch.long, device=device)

                with autocast("cuda", dtype=torch.bfloat16):
                    logits = logits_fn(tok, elos)
                masked = logits.float().masked_fill(~mask, float("-inf"))

                probs_gpu = torch.softmax(masked, dim=-1)
                top3_gpu = torch.topk(probs_gpu, k=min(3, probs_gpu.size(-1)), dim=-1).indices
                t1_gpu = top3_gpu[:, 0] == lbl
                t3_gpu = (top3_gpu == lbl.unsqueeze(1)).any(dim=1)
                p_raw_gpu = probs_gpu.gather(1, lbl.unsqueeze(1)).squeeze(1)
                nll_gpu = -torch.log(p_raw_gpu.clamp_min(PROBABILITY_FLOOR))
                nll_exact_gpu = -torch.log(p_raw_gpu.clamp_min(1e-12))

                pl_slice = plies[start:end]
                phase_sel = phase_masks(pl_slice)
                for phase_name, sel in phase_sel.items():
                    idx = torch.as_tensor(np.where(sel)[0], device=device)
                    if idx.numel() > 0:
                        bkt = raw_buckets[phase_name]
                        bkt.positions += int(idx.numel())
                        bkt.top1 += int(t1_gpu[idx].sum().item())
                        bkt.top3 += int(t3_gpu[idx].sum().item())
                        bkt.nll += float(nll_gpu[idx].double().sum().item())
                        bkt.nll_exact += float(nll_exact_gpu[idx].double().sum().item())

                if with_opening_tree:
                    t1_cpu = t1_gpu.cpu().tolist()
                    t3_cpu = t3_gpu.cpu().tolist()
                    nll_cpu = nll_gpu.double().cpu().tolist()
                    nll_exact_cpu = nll_exact_gpu.double().cpu().tolist()
                    probs_batch = probs_gpu.cpu()
                    mask_cpu = data["masks"][start:end]
                    for i in range(end - start):
                        ply_i = int(pl_slice[i])
                        fen4, turn_color, actual_uci, mirrored = meta[start + i]
                        node = opening_tree[turn_color].get(fen4) if ply_i <= MAX_OPENING_PLY else None
                        use_tree = node is not None and node["totalWeight"] >= MIN_TREE_WEIGHT
                        if collect_book_hits:
                            pos_counts["overall"] += 1
                            if ply_i <= 20:
                                pos_counts["opening"] += 1
                            if ply_i <= 10:
                                pos_counts["ply_1_10"] += 1
                            elif ply_i <= 20:
                                pos_counts["ply_11_20"] += 1
                            elif ply_i <= 30:
                                pos_counts["ply_21_30"] += 1
                            else:
                                pos_counts["ply_31_plus"] += 1
                            if use_tree:
                                hit_counts["overall"] += 1
                                if ply_i <= 20:
                                    hit_counts["opening"] += 1
                                if ply_i <= 10:
                                    hit_counts["ply_1_10"] += 1
                                elif ply_i <= 20:
                                    hit_counts["ply_11_20"] += 1
                                elif ply_i <= 30:
                                    hit_counts["ply_21_30"] += 1
                                else:
                                    hit_counts["ply_31_plus"] += 1
                        if not use_tree:
                            t1_i = int(t1_cpu[i])
                            t3_i = int(t3_cpu[i])
                            nll_i = float(nll_cpu[i])
                            nll_exact_i = float(nll_exact_cpu[i])

                            def _add(bucket: PhaseBucket, t1=t1_i, t3=t3_i, nll=nll_i, nllx=nll_exact_i) -> None:
                                bucket.positions += 1
                                bucket.top1 += t1
                                bucket.top3 += t3
                                bucket.nll += nll
                                bucket.nll_exact += nllx

                            add_to_phases(book_buckets, ply_i, _add)
                        else:
                            legal_idxs = torch.nonzero(mask_cpu[i], as_tuple=False).squeeze(-1).tolist()
                            n_w = node["totalWeight"]
                            tree_moves = node["moves"]
                            blended: dict[str, float] = {}
                            for idx in legal_idxs:
                                uci = mirror_move(all_moves[idx]) if mirrored else all_moves[idx]
                                pm = float(probs_batch[i, idx].item())
                                blended[uci] = (tree_moves.get(uci, 0.0) + alpha * pm) / (n_w + alpha)
                            add_to_phases(
                                book_buckets,
                                ply_i,
                                lambda bucket, b=blended, a=actual_uci: bucket.add_from_dict(b, a),
                            )

        raw_summary = summarize_phase_map(raw_buckets)
        book_summary = summarize_phase_map(book_buckets) if with_opening_tree else None
        hits = book_hit_summary(hit_counts, pos_counts) if collect_book_hits else None
        return raw_summary, book_summary, hits

    def val_mg_nll(logits_fn, batch_size: int = 256) -> float:
        res, _, _ = eval_dataset_with_fn(val_data, logits_fn, with_opening_tree=False, batch_size=batch_size)
        if res["middlegame"]["positions"] > 0:
            return float(res["middlegame"]["nll"])
        return float(res["overall"]["nll"])

    # =========================================================================
    # 1) STOCK MAIA-3 (bf16 weights) + cache Stock legal-move refs on fit_data
    # =========================================================================
    base_model = load_fresh_maia3()
    for p in base_model.parameters():
        p.requires_grad_(False)

    stock_fn = lambda tok, elos: base_model(tok, elos, elos)[0]
    stock_res, stock_book_res, book_hits = eval_dataset_with_fn(
        test_data, stock_fn, with_opening_tree=True, collect_book_hits=True
    )
    stock_val_nll = val_mg_nll(stock_fn)
    print(
        f"[{model_alias} | {username}] Stock: "
        f"Op={stock_res['opening']['top1']*100:.1f}%/{stock_res['opening']['perplexity']:.2f} "
        f"Mg={stock_res['middlegame']['top1']*100:.1f}%/{stock_res['middlegame']['perplexity']:.2f} "
        f"(val_mg_ppl={math.exp(stock_val_nll):.3f})",
        flush=True,
    )

    t_ref = time.time()
    n_fit = len(fit_data["labels"])
    fit_legal_padded = masks_to_legal_padded(fit_data["masks"]).to(device)
    max_legal = int(fit_legal_padded.size(1)) if n_fit else 1
    ref_legal_probs = torch.empty((n_fit, max_legal), dtype=torch.float16, device=device)
    ref_entropies = torch.empty((n_fit,), dtype=torch.float32, device=device)
    with torch.inference_mode():
        ref_bs = 512
        for s in range(0, n_fit, ref_bs):
            e = min(n_fit, s + ref_bs)
            tok = fit_data["tokens"][s:e].to(device=device, dtype=torch.bfloat16)
            mask = fit_data["masks"][s:e].to(device)
            elos = torch.full((e - s,), target_elo, dtype=torch.long, device=device)
            with autocast("cuda", dtype=torch.bfloat16):
                logits = base_model(tok, elos, elos)[0]
            masked = logits.float().masked_fill(~mask, float("-inf"))
            probs = torch.softmax(masked, dim=-1)
            probs_pad = F.pad(probs, (0, 1), value=0.0)
            leg_idx = fit_legal_padded[s:e].long()
            p_leg = probs_pad.gather(1, leg_idx)
            ref_legal_probs[s:e] = p_leg.to(torch.float16)
            ref_entropies[s:e] = -(p_leg * torch.log(p_leg.clamp_min(1e-12))).sum(dim=-1)
    ref_pass_sec = time.time() - t_ref

    # =========================================================================
    # 2) PERSONAL EMBEDDING
    # =========================================================================
    t_emb = time.time()
    with torch.no_grad():
        e_init = (
            base_model.interpolate_elo(torch.tensor([target_elo], dtype=torch.long, device=device))[0]
            .detach()
            .float()
            .clone()
        )

    self_emb = nn.Parameter(e_init.clone())
    emb_opt = torch.optim.Adam([self_emb], lr=0.01)
    best_emb = e_init.clone()
    best_emb_val = stock_val_nll
    best_emb_epoch = 0

    emb_bs = 512
    rng = np.random.default_rng(42)

    for epoch in range(1, 7):
        perm = rng.permutation(n_fit)
        for start in range(0, n_fit, emb_bs):
            idx = perm[start : start + emb_bs]
            tok = fit_data["tokens"][idx].to(device=device, dtype=torch.bfloat16)
            mask = fit_data["masks"][idx].to(device)
            lbl = fit_data["labels"][idx].to(device)
            elos = torch.full((len(idx),), target_elo, dtype=torch.long, device=device)

            emb_opt.zero_grad(set_to_none=True)
            with autocast("cuda", dtype=torch.bfloat16):
                logits = forward_with_custom_self_emb(base_model, tok, self_emb, elos)
            masked = logits.float().masked_fill(~mask, float("-inf"))
            loss = F.cross_entropy(masked, lbl) + 1e-3 * (self_emb - e_init).square().sum()
            loss.backward()
            emb_opt.step()

        cur_val = val_mg_nll(lambda t, e: forward_with_custom_self_emb(base_model, t, self_emb, e))
        if cur_val < best_emb_val:
            best_emb_val = cur_val
            best_emb = self_emb.detach().clone()
            best_emb_epoch = epoch

    emb_sec = time.time() - t_emb
    emb_fn = lambda tok, elos: forward_with_custom_self_emb(base_model, tok, best_emb, elos)
    emb_res, emb_book_res, _ = eval_dataset_with_fn(test_data, emb_fn, with_opening_tree=True)
    print(
        f"[{model_alias} | {username}] PersonalEmb ({emb_sec:.1f}s): "
        f"Op={emb_res['opening']['top1']*100:.1f}%/{emb_res['opening']['perplexity']:.2f} "
        f"Mg={emb_res['middlegame']['top1']*100:.1f}%/{emb_res['middlegame']['perplexity']:.2f} "
        f"(best_val_mg_ppl={math.exp(best_emb_val):.3f}, epoch={best_emb_epoch})",
        flush=True,
    )

    # =========================================================================
    # 3) KL-LoRA r=8 using cached Stock ref_legal_probs
    # =========================================================================
    t_lora = time.time()
    lora_base = load_fresh_maia3()
    for p in lora_base.parameters():
        p.requires_grad_(False)
    lora_cfg = LoraConfig(
        r=8,
        lora_alpha=16,
        lora_dropout=0.1,
        target_modules=["linear1", "linear2", "proj_sq_from", "proj_sq_to", "token_projection"],
        bias="none",
    )
    lora_model = get_peft_model(lora_base, lora_cfg)
    lora_params: list[nn.Parameter] = []
    for _name, p in lora_model.named_parameters():
        if p.requires_grad:
            p.data = p.data.float()
            lora_params.append(p)
    trainable_params = sum(p.numel() for p in lora_params)

    lora_epochs = 5
    lora_bs = 256
    total_steps = max(1, lora_epochs * math.ceil(n_fit / lora_bs))
    lora_opt = torch.optim.AdamW(lora_params, lr=3e-4, weight_decay=0.01)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(lora_opt, T_max=total_steps)
    beta_kl = 0.20

    best_lora_state = {k: v.detach().cpu().clone() for k, v in lora_model.state_dict().items() if "lora_" in k}
    best_lora_val = stock_val_nll
    best_lora_epoch = 0

    # Step-0 sanity: KL(p_stock || p_lora) must be ~0 against cached refs.
    lora_model.eval()
    with torch.inference_mode():
        s_n = min(64, n_fit)
        tok0 = fit_data["tokens"][:s_n].to(device=device, dtype=torch.bfloat16)
        mask0 = fit_data["masks"][:s_n].to(device)
        elos0 = torch.full((s_n,), target_elo, dtype=torch.long, device=device)
        with autocast("cuda", dtype=torch.bfloat16):
            lg0 = lora_model(tok0, elos0, elos0)[0]
        m0 = lg0.float().masked_fill(~mask0, float("-inf"))
        lp0 = F.pad(F.log_softmax(m0, dim=-1), (0, 1), value=0.0)
        g0 = lp0.gather(1, fit_legal_padded[:s_n].long())
        rp0 = ref_legal_probs[:s_n].float()
        kl0 = float((-(rp0 * g0).sum(dim=-1) - ref_entropies[:s_n]).mean().item())
        assert abs(kl0) < 0.02, f"Expected ~0 KL at step 0, got {kl0}"

    for epoch in range(1, lora_epochs + 1):
        lora_model.train()
        perm = rng.permutation(n_fit)
        for start in range(0, n_fit, lora_bs):
            idx = perm[start : start + lora_bs]
            idx_t = torch.as_tensor(idx, device=device, dtype=torch.long)
            tok = fit_data["tokens"][idx].to(device=device, dtype=torch.bfloat16)
            mask = fit_data["masks"][idx].to(device)
            lbl = fit_data["labels"][idx].to(device)
            elos = torch.full((len(idx),), target_elo, dtype=torch.long, device=device)
            leg_idx = fit_legal_padded[idx_t].long()

            lora_opt.zero_grad(set_to_none=True)
            with autocast("cuda", dtype=torch.bfloat16):
                logits = lora_model(tok, elos, elos)[0]
            masked = logits.float().masked_fill(~mask, float("-inf"))
            ce_loss = F.cross_entropy(masked, lbl)

            log_p_pad = F.pad(F.log_softmax(masked, dim=-1), (0, 1), value=0.0)
            gathered_log_p = log_p_pad.gather(1, leg_idx)
            ref_p = ref_legal_probs[idx_t].float()
            kl_loss = (-(ref_p * gathered_log_p).sum(dim=-1) - ref_entropies[idx_t]).mean()

            loss = ce_loss + beta_kl * kl_loss
            loss.backward()
            torch.nn.utils.clip_grad_norm_(lora_params, 1.0)
            lora_opt.step()
            scheduler.step()

        lora_model.eval()
        cur_val = val_mg_nll(lambda t, e: lora_model(t, e, e)[0], batch_size=lora_bs)
        if cur_val < best_lora_val:
            best_lora_val = cur_val
            best_lora_state = {k: v.detach().cpu().clone() for k, v in lora_model.state_dict().items() if "lora_" in k}
            best_lora_epoch = epoch

    lora_model.load_state_dict(best_lora_state, strict=False)
    lora_model.eval()
    lora_sec = time.time() - t_lora
    lora_fell_back = best_lora_epoch == 0

    lora_fn = lambda tok, elos: lora_model(tok, elos, elos)[0]
    lora_res, lora_book_res, _ = eval_dataset_with_fn(
        test_data, lora_fn, with_opening_tree=True, batch_size=lora_bs
    )
    assert stock_res["ply_31_plus"]["top1"] == stock_book_res["ply_31_plus"]["top1"], "Zero-hit ply_31_plus mismatch (stock)"
    assert abs(stock_res["ply_31_plus"]["nll"] - stock_book_res["ply_31_plus"]["nll"]) < 1e-6, "Zero-hit ply_31_plus NLL mismatch (stock)"
    assert lora_res["ply_31_plus"]["top1"] == lora_book_res["ply_31_plus"]["top1"], "Zero-hit ply_31_plus mismatch (lora)"
    assert abs(lora_res["ply_31_plus"]["nll"] - lora_book_res["ply_31_plus"]["nll"]) < 1e-6, "Zero-hit ply_31_plus NLL mismatch (lora)"
    print(
        f"[{model_alias} | {username}] LoRA r=8 ({lora_sec:.1f}s, {trainable_params:,} params): "
        f"Op={lora_res['opening']['top1']*100:.1f}%/{lora_res['opening']['perplexity']:.2f} "
        f"Mg={lora_res['middlegame']['top1']*100:.1f}%/{lora_res['middlegame']['perplexity']:.2f} "
        f"(best_val_mg_ppl={math.exp(best_lora_val):.3f}, epoch={best_lora_epoch})",
        flush=True,
    )

    result = {
        "protocol_version": PROTOCOL_VERSION,
        "model": model_alias,
        "username": username,
        "label": player_spec.get("label") or username,
        "bin": player_spec.get("bin"),
        "profileElo": player_spec.get("profileElo"),
        "targetElo": target_elo,
        "trainGames": len(train_games),
        "testGames": len(test_games),
        "cappedGames": len(capped),
        "fitPositions": len(fit_data["labels"]),
        "valPositions": len(val_data["labels"]),
        "testPositions": len(test_data["labels"]),
        "loraTrainableParams": int(trainable_params),
        "embTrainSeconds": emb_sec,
        "loraTrainSeconds": lora_sec,
        "refPassSeconds": ref_pass_sec,
        "totalSeconds": time.time() - t0,
        "bookHits": book_hits,
        "valDiagnostics": {
            "stockValMgPpl": math.exp(stock_val_nll),
            "embBestValMgPpl": math.exp(best_emb_val),
            "embBestEpoch": best_emb_epoch,
            "loraBestValMgPpl": math.exp(best_lora_val),
            "loraBestEpoch": best_lora_epoch,
            "loraFellBackToStock": lora_fell_back,
        },
        "stock": stock_res,
        "stockPlusBook": stock_book_res,
        "personalEmb": emb_res,
        "personalEmbPlusBook": emb_book_res,
        "lora": lora_res,
        "loraPlusBook": lora_book_res,
    }

    tmp = out_dir / f".{username}.json.tmp"
    tmp.write_text(json.dumps(result, indent=2), encoding="utf-8")
    tmp.replace(ckpt_json_path)
    volume.commit()
    return result


def _macro_average(reports: list[dict[str, Any]], key: str) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for phase in PHASES:
        items = [r[key][phase] for r in reports if r[key][phase]["positions"] > 0]
        n = len(items)
        if n == 0:
            out[phase] = {"positions": 0, "top1": 0.0, "top3": 0.0, "nll": 0.0, "perplexity": 0.0}
            continue
        out[phase] = {
            "positions": sum(int(x["positions"]) for x in items),
            "top1": sum(x["top1"] for x in items) / n,
            "top3": sum(x["top3"] for x in items) / n,
            "nll": sum(x["nll"] for x in items) / n,
            "perplexity": sum(x["perplexity"] for x in items) / n,
        }
    return out


def _repo_root() -> Path:
    return Path(__file__).resolve().parents[2]


def _load_roster(roster_path: Path) -> dict[str, Any]:
    if not roster_path.exists():
        raise FileNotFoundError(
            f"Roster not found: {roster_path}. Run collect_roster.py first."
        )
    return json.loads(roster_path.read_text(encoding="utf-8"))


def _select_players(roster: dict[str, Any], mode: str) -> list[dict[str, Any]]:
    players = list(roster.get("players") or [])
    if mode == "full":
        return players
    if mode != "pilot":
        raise ValueError(f"Unsupported mode: {mode} (use 'pilot' or 'full')")
    selected: list[dict[str, Any]] = []
    seen_bins: set[str] = set()
    for p in players:
        b = p.get("bin")
        if b in seen_bins:
            continue
        seen_bins.add(b)
        selected.append(p)
    return selected


def _remote_player_files() -> set[str]:
    try:
        entries = volume.listdir(PLAYERS_REMOTE_DIR)
    except Exception:
        return set()
    names: set[str] = set()
    for entry in entries:
        path = getattr(entry, "path", str(entry))
        names.add(Path(path).name)
    return names


def upload_missing_player_files(players: list[dict[str, Any]]) -> None:
    repo_root = _repo_root()
    local_dir = repo_root / ".cache" / "fullgame-55" / "players"
    remote_names = _remote_player_files()
    missing: list[tuple[Path, str]] = []
    for p in players:
        fname = p["file"]
        local_path = local_dir / fname
        if not local_path.exists():
            raise FileNotFoundError(f"Missing local player file: {local_path}")
        if fname not in remote_names:
            missing.append((local_path, fname))
    if not missing:
        print(f"All {len(players)} player files already present on volume {PLAYERS_REMOTE_DIR}/", flush=True)
        return
    print(f"Uploading {len(missing)} missing player files to {PLAYERS_REMOTE_DIR}/ ...", flush=True)
    with volume.batch_upload(force=True) as batch:
        for local_path, fname in missing:
            batch.put_file(str(local_path), f"{PLAYERS_REMOTE_DIR}/{fname}")
    print("Upload complete.", flush=True)


@app.local_entrypoint()
def main(
    mode: str = "full",
    models: str = "23m,79m",
    force: bool = False,
    roster: str = "benchmarks/fullgame-55/roster.json",
) -> None:
    t0 = time.time()
    repo_root = _repo_root()
    roster_path = Path(roster)
    if not roster_path.is_absolute():
        roster_path = repo_root / roster_path
    roster_payload = _load_roster(roster_path)
    selected = _select_players(roster_payload, mode)
    if not selected:
        raise RuntimeError(f"No players selected for mode={mode}")

    model_list = [m.strip() for m in models.split(",") if m.strip()]
    print("Step 1: Ensuring Maia-3 checkpoints are cached on Modal Volume...", flush=True)
    ensure_checkpoints_cached.remote(model_list)

    print("Step 2: Uploading missing player JSON files to the Modal Volume...", flush=True)
    upload_missing_player_files(selected)

    out_dir = repo_root / "benchmarks" / "fullgame-55" / "results"
    out_dir.mkdir(parents=True, exist_ok=True)

    for model_alias in model_list:
        tm = time.time()
        print(
            f"\nLaunching {len(selected)} jobs for Maia-3 {model_alias} "
            f"(mode={mode}, force={force})...",
            flush=True,
        )
        jobs = [(model_alias, p, force) for p in selected]
        raw_results = list(
            run_player_experiment.starmap(jobs, return_exceptions=True, wrap_returned_exceptions=False)
        )
        results = []
        for p, r in zip(selected, raw_results):
            if isinstance(r, BaseException):
                print(f"  [FAILED] {model_alias} | {p['username']}: {type(r).__name__}: {r}", flush=True)
            else:
                results.append(r)
        if len(results) < len(selected):
            print(
                f"  WARNING: {len(selected) - len(results)} job(s) failed for {model_alias}. "
                "Re-run the same command to resume; finished players load from checkpoints.",
                flush=True,
            )
        if not results:
            continue
        order = {p["username"]: i for i, p in enumerate(selected)}
        results.sort(key=lambda r: order.get(r["username"], 10**9))

        aggregate = {key: _macro_average(results, key) for key in SYSTEMS}
        gpu_s = sum(float(r["totalSeconds"]) for r in results)
        payload = {
            "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "protocol_version": PROTOCOL_VERSION,
            "mode": mode,
            "model": model_alias,
            "gpu": "Modal NVIDIA L40S",
            "numPlayers": len(results),
            "elapsedWallSeconds": time.time() - tm,
            "gpuSeconds": gpu_s,
            "estimatedUsd": (gpu_s / 3600.0) * L40S_USD_PER_HOUR,
            "players": results,
            "aggregate": aggregate,
        }
        out_path = out_dir / f"maia3-{model_alias}-{mode}-results.json"
        out_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")

        print(f"\n=== MAIA-3 {model_alias.upper()} MACRO AVERAGE ({mode.upper()}, N={len(results)}) ===")
        for key, label in (
            ("stock", "Stock Maia-3         "),
            ("stockPlusBook", "Stock + OpeningTree  "),
            ("personalEmb", "Personal Embedding   "),
            ("personalEmbPlusBook", "PersonalEmb + Book   "),
            ("lora", "LoRA r=8 (KL=0.2)    "),
            ("loraPlusBook", "LoRA r=8 + Book      "),
        ):
            a = aggregate[key]
            print(
                f"  {label} | "
                f"Op: {a['opening']['top1']*100:5.1f}%/{a['opening']['perplexity']:.2f} | "
                f"Ply1-10: {a['ply_1_10']['top1']*100:5.1f}%/{a['ply_1_10']['perplexity']:.2f} | "
                f"Mg: {a['middlegame']['top1']*100:5.1f}%/{a['middlegame']['perplexity']:.2f} | "
                f"Ov: {a['overall']['top1']*100:5.1f}%/{a['overall']['perplexity']:.2f}"
            )
        print(f"  Saved -> {out_path} (wall={time.time() - tm:.1f}s)")

    print(f"\nDone. Total wall-clock: {time.time() - t0:.1f}s.")


if __name__ == "__main__":
    import sys

    if "--self-test" in sys.argv:
        run_self_test()
