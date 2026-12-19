"""Parallel Modal GPU benchmark of Maia-3 (23m & 79m): Stock vs. Personal Embedding vs. LoRA (+ Opening Tree).

Runs all 10 (model, player) jobs simultaneously across Modal L4 GPUs using the
exact same 5 cached player datasets uploaded to `/cache/bench-players/` and the
exact same chronological 80/20 split (32,876 unseen moves) as `pnpm bench`.

Usage:
    pnpm modal run benchmarks/modal/bench_maia3_adapt.py
"""

from __future__ import annotations

import json
import math
import time
from collections import deque
from pathlib import Path
from typing import Any

import modal

APP_NAME = "elotwin-maia3-adapt"
VOLUME_NAME = "elotwin-bench-cache"
CACHE_MOUNT = "/cache"

app = modal.App(APP_NAME)
volume = modal.Volume.from_name(VOLUME_NAME, create_if_missing=True)

# Exact same image definition as benchmarks/modal/app.py so Modal reuses the cached layers!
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

PLAYERS = [
    {"file": "cc_anonthedev.json", "label": "anonthedev (Chess.com)"},
    {"file": "li_thibault.json", "label": "thibault (Lichess)"},
    {"file": "li_ericrosen.json", "label": "EricRosen (Lichess)"},
    {"file": "cc_gothamchess.json", "label": "GothamChess (Chess.com)"},
    {"file": "cc_hikaru.json", "label": "Hikaru (Chess.com)"},
]

MODELS = ["23m", "79m"]


@app.function(
    image=image,
    volumes={CACHE_MOUNT: volume},
    timeout=300,
)
def ensure_checkpoints_cached(models: list[str]) -> dict[str, str]:
    """Download Maia-3 checkpoints once onto the shared Modal Volume before fan-out."""
    from maia3.model_registry import resolve_checkpoint_path, resolve_model_spec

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
    timeout=1200,
)
def run_player_experiment(
    model_alias: str,
    player_spec: dict[str, str],
) -> dict[str, Any]:
    """Run Stock, Personal Embedding, and LoRA (r=8) + Opening Tree on one (model, player)."""
    import copy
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
    seed_everything(42)
    device = torch.device("cuda:0")
    torch.backends.cuda.matmul.allow_tf32 = True
    torch.backends.cudnn.allow_tf32 = True

    # ---- EloTwin constants & pure helpers (exact mirror of TS codebase) ----
    MS_PER_DAY = 86_400_000.0
    BENCH_OPENING_MAX_PLY = 20
    MAX_OPENING_PLY = 30
    RECENCY_HALF_LIFE_DAYS = 180.0
    OPENING_WEIGHT_FLOOR = 0.25
    MIN_TREE_WEIGHT = 0.25
    PROBABILITY_FLOOR = 1e-6

    CHESSCOM_TO_LICHESS_ANCHORS = [
        (400, 800), (600, 975), (800, 1150), (1000, 1325),
        (1200, 1500), (1400, 1675), (1600, 1850), (1800, 2025),
        (2000, 2175), (2200, 2300), (2400, 2450), (2600, 2600),
    ]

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
        samples = []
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

    def fen4_of(board: chess.Board) -> str:
        return " ".join(board.fen().split(" ")[:4])

    def build_opening_tree(games: list[dict[str, Any]], now_ms: float) -> dict[str, dict[str, dict[str, Any]]]:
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

    # ---- Load player games & exact chronological 80/20 split ----
    games_path = Path(CACHE_MOUNT) / "bench-players" / player_spec["file"]
    all_games = json.loads(games_path.read_text(encoding="utf-8"))
    ordered = sorted(all_games, key=lambda g: (g["playedAt"], g["id"]))
    capped = ordered[-1000:] if len(ordered) > 1000 else ordered
    train_count = max(1, min(len(capped) - 1, int(math.floor(len(capped) * 0.8))))
    train_games = capped[:train_count]
    test_games = capped[train_count:]
    split_now_ms = float(train_games[-1]["playedAt"])
    target_elo = compute_target_elo(train_games, split_now_ms)
    opening_tree = build_opening_tree(train_games, split_now_ms)

    # Internal train/val split strictly inside train_games (90% fit / 10% early-stop val)
    val_games_count = max(12, int(round(len(train_games) * 0.1)))
    fit_games = train_games[:-val_games_count]
    val_games = train_games[-val_games_count:]

    # ---- Load Maia-3 checkpoint ----
    spec = resolve_model_spec(model_alias)
    cfg = SimpleNamespace(**spec.config)
    ckpt_path = resolve_checkpoint_path(spec, cache_dir=f"{CACHE_MOUNT}/hf")

    def load_fresh_maia3() -> MAIA3Model:
        model = MAIA3Model(cfg).to(device)
        ckpt = torch.load(ckpt_path, map_location=device, weights_only=True)
        sd = ckpt["model_state_dict"] if isinstance(ckpt, dict) and "model_state_dict" in ckpt else ckpt
        renamed = {k.replace("smolgen", "gab"): v for k, v in sd.items()}
        model.load_state_dict(renamed, strict=False)
        model.eval()
        return model

    all_moves = get_all_possible_moves()
    move_to_idx = {m: i for i, m in enumerate(all_moves)}

    # ---- Tokenize games with exact Maia-3 8-ply history ----
    def extract_positions(games: list[dict[str, Any]], include_meta: bool = False):
        tokens_list: list[torch.Tensor] = []
        masks_list: list[torch.Tensor] = []
        labels_list: list[int] = []
        plies_list: list[int] = []
        meta_list: list[tuple[str, str, str, bool]] = []  # (fen4, turn_color, actual_uci, mirrored)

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
                        tokens_list.append(tok.to(torch.uint8))  # 0/1 binary, 4x smaller in RAM!
                        masks_list.append(mask)
                        labels_list.append(m_idx)
                        plies_list.append(ply)
                        if include_meta:
                            meta_list.append((fen4_of(board), turn_color, move.uci(), mirrored))
                board.push(move)
                history.append(tokenize_board(board))

        return {
            "tokens": torch.stack(tokens_list),  # (N, 64, 96) uint8
            "masks": torch.stack(masks_list),    # (N, 4352) bool
            "labels": torch.tensor(labels_list, dtype=torch.long),
            "plies": np.array(plies_list, dtype=np.int32),
            "meta": meta_list,
        }

    print(f"[{model_alias} | {player_spec['label']}] Tokenizing fit/val/test games...", flush=True)
    fit_data = extract_positions(fit_games, include_meta=False)
    val_data = extract_positions(val_games, include_meta=False)
    test_data = extract_positions(test_games, include_meta=True)
    print(
        f"[{model_alias} | {player_spec['label']}] Elo={target_elo} | "
        f"fit={len(fit_data['labels'])}, val={len(val_data['labels'])}, test={len(test_data['labels'])}",
        flush=True,
    )

    # ---- Helper: Maia-3 forward with explicit custom self_elo_emb ----
    def forward_with_custom_self_emb(
        model: MAIA3Model,
        tokens_f: torch.Tensor,
        self_emb_vec: torch.Tensor,
        oppo_elos: torch.Tensor,
    ) -> torch.Tensor:
        bsz = tokens_f.size(0)
        self_embs = self_emb_vec.view(1, 1, -1).expand(bsz, 64, -1)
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

        rank7_indices = [chess.square(file, 6) for file in range(8)]
        rank8_indices = [chess.square(file, 7) for file in range(8)]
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

    # ---- Metrics accumulator ----
    class PhaseBucket:
        def __init__(self) -> None:
            self.positions = 0
            self.top1 = 0
            self.top3 = 0
            self.nll = 0.0

        def add_from_logits(self, masked_logits: torch.Tensor, labels: torch.Tensor) -> None:
            probs = torch.softmax(masked_logits.float(), dim=-1)
            top3_idx = torch.topk(probs, k=min(3, probs.size(-1)), dim=-1).indices
            self.positions += labels.numel()
            self.top1 += int((top3_idx[:, 0] == labels).sum().item())
            self.top3 += int((top3_idx == labels.unsqueeze(1)).any(dim=1).sum().item())
            p_act = probs.gather(1, labels.unsqueeze(1)).squeeze(1).clamp_min(PROBABILITY_FLOOR)
            self.nll += float((-torch.log(p_act)).double().sum().item())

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
            p_act = max(PROBABILITY_FLOOR, probs_by_uci.get(actual_uci, 0.0) / total)
            self.nll += -math.log(p_act)

        def summarize(self) -> dict[str, Any]:
            if self.positions == 0:
                return {"positions": 0, "top1": 0.0, "top3": 0.0, "perplexity": 0.0}
            return {
                "positions": self.positions,
                "top1": round(self.top1 / self.positions, 4),
                "top3": round(self.top3 / self.positions, 4),
                "perplexity": round(math.exp(self.nll / self.positions), 3),
            }

    def eval_dataset_with_fn(
        data: dict[str, Any],
        logits_fn,
        *,
        with_opening_tree: bool = False,
        batch_size: int = 256,
    ) -> tuple[dict[str, Any], dict[str, Any] | None]:
        raw_op, raw_mg, raw_ov = PhaseBucket(), PhaseBucket(), PhaseBucket()
        bk_op, bk_mg, bk_ov = PhaseBucket(), PhaseBucket(), PhaseBucket()
        n = len(data["labels"])
        plies = data["plies"]
        meta = data["meta"]
        alpha = compute_bayesian_alpha(target_elo)

        with torch.inference_mode():
            for start in range(0, n, batch_size):
                end = min(n, start + batch_size)
                tok = data["tokens"][start:end].to(device, dtype=torch.float32)
                mask = data["masks"][start:end].to(device)
                lbl = data["labels"][start:end].to(device)
                elos = torch.full((end - start,), target_elo, dtype=torch.long, device=device)

                with autocast("cuda", dtype=torch.bfloat16):
                    logits = logits_fn(tok, elos)
                masked = logits.float().masked_fill(~mask, float("-inf"))

                pl_slice = plies[start:end]
                op_idx = torch.as_tensor(np.where(pl_slice <= BENCH_OPENING_MAX_PLY)[0], device=device)
                mg_idx = torch.as_tensor(np.where(pl_slice > BENCH_OPENING_MAX_PLY)[0], device=device)
                if op_idx.numel() > 0:
                    raw_op.add_from_logits(masked[op_idx], lbl[op_idx])
                if mg_idx.numel() > 0:
                    raw_mg.add_from_logits(masked[mg_idx], lbl[mg_idx])
                raw_ov.add_from_logits(masked, lbl)

                if with_opening_tree:
                    probs_batch = torch.softmax(masked, dim=-1).cpu()
                    mask_cpu = data["masks"][start:end]
                    for i in range(end - start):
                        ply_i = int(pl_slice[i])
                        fen4, turn_color, actual_uci, mirrored = meta[start + i]
                        node = opening_tree[turn_color].get(fen4) if ply_i <= MAX_OPENING_PLY else None
                        use_tree = node is not None and node["totalWeight"] >= MIN_TREE_WEIGHT
                        if not use_tree:
                            # Exact same probabilities as raw
                            p_row = probs_batch[i]
                            top3_i = torch.topk(p_row, k=3).indices
                            lbl_i = int(data["labels"][start + i])
                            p_act = max(PROBABILITY_FLOOR, float(p_row[lbl_i].item()))
                            nll_i = -math.log(p_act)
                            t1_i = int(top3_i[0].item() == lbl_i)
                            t3_i = int((top3_i == lbl_i).any().item())
                            for bucket in (bk_op if ply_i <= BENCH_OPENING_MAX_PLY else bk_mg, bk_ov):
                                bucket.positions += 1
                                bucket.top1 += t1_i
                                bucket.top3 += t3_i
                                bucket.nll += nll_i
                        else:
                            legal_idxs = torch.nonzero(mask_cpu[i], as_tuple=False).squeeze(-1).tolist()
                            n_w = node["totalWeight"]
                            tree_moves = node["moves"]
                            blended: dict[str, float] = {}
                            for idx in legal_idxs:
                                uci = mirror_move(all_moves[idx]) if mirrored else all_moves[idx]
                                pm = float(probs_batch[i, idx].item())
                                blended[uci] = (tree_moves.get(uci, 0.0) + alpha * pm) / (n_w + alpha)
                            if ply_i <= BENCH_OPENING_MAX_PLY:
                                bk_op.add_from_dict(blended, actual_uci)
                            else:
                                bk_mg.add_from_dict(blended, actual_uci)
                            bk_ov.add_from_dict(blended, actual_uci)

        raw_summary = {
            "opening": raw_op.summarize(),
            "middlegame": raw_mg.summarize(),
            "overall": raw_ov.summarize(),
        }
        book_summary = (
            {
                "opening": bk_op.summarize(),
                "middlegame": bk_mg.summarize(),
                "overall": bk_ov.summarize(),
            }
            if with_opening_tree
            else None
        )
        return raw_summary, book_summary

    def val_mg_nll(logits_fn, batch_size: int = 256) -> float:
        res, _ = eval_dataset_with_fn(val_data, logits_fn, with_opening_tree=False, batch_size=batch_size)
        return math.log(max(1e-6, res["middlegame"]["perplexity"])) if res["middlegame"]["positions"] > 0 else math.log(max(1e-6, res["overall"]["perplexity"]))

    # =========================================================================
    # 1) STOCK MAIA-3 (and cache stock probs on fit_data for LoRA KL anchor)
    # =========================================================================
    base_model = load_fresh_maia3()
    for p in base_model.parameters():
        p.requires_grad_(False)

    stock_fn = lambda tok, elos: base_model(tok, elos, elos)[0]
    stock_res, stock_book_res = eval_dataset_with_fn(test_data, stock_fn, with_opening_tree=True)
    stock_val_nll = val_mg_nll(stock_fn)
    print(
        f"[{model_alias} | {player_spec['label']}] Stock: "
        f"Op={stock_res['opening']['top1']*100:.1f}%/{stock_res['opening']['perplexity']:.2f} "
        f"Mg={stock_res['middlegame']['top1']*100:.1f}%/{stock_res['middlegame']['perplexity']:.2f} "
        f"(val_mg_ppl={math.exp(stock_val_nll):.3f})",
        flush=True,
    )

    # =========================================================================
    # 2) PERSONAL EMBEDDING (128-dim trainable self_elo vector, frozen backbone)
    # =========================================================================
    t_emb = time.time()
    with torch.no_grad():
        e_init = base_model.interpolate_elo(torch.tensor([target_elo], dtype=torch.long, device=device))[0].detach().clone()

    self_emb = nn.Parameter(e_init.clone())
    emb_opt = torch.optim.Adam([self_emb], lr=0.01)
    best_emb = e_init.clone()
    best_emb_val = stock_val_nll

    n_fit = len(fit_data["labels"])
    emb_bs = 512
    rng = np.random.default_rng(42)

    for epoch in range(6):
        perm = rng.permutation(n_fit)
        for start in range(0, n_fit, emb_bs):
            idx = perm[start : start + emb_bs]
            tok = fit_data["tokens"][idx].to(device, dtype=torch.float32)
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

    emb_sec = time.time() - t_emb
    emb_fn = lambda tok, elos: forward_with_custom_self_emb(base_model, tok, best_emb, elos)
    emb_res, emb_book_res = eval_dataset_with_fn(test_data, emb_fn, with_opening_tree=True)
    print(
        f"[{model_alias} | {player_spec['label']}] PersonalEmb ({emb_sec:.1f}s): "
        f"Op={emb_res['opening']['top1']*100:.1f}%/{emb_res['opening']['perplexity']:.2f} "
        f"Mg={emb_res['middlegame']['top1']*100:.1f}%/{emb_res['middlegame']['perplexity']:.2f} "
        f"(best_val_mg_ppl={math.exp(best_emb_val):.3f})",
        flush=True,
    )

    # =========================================================================
    # 3) LoRA (rank=8 on transformer FFN + move head + token_proj, KL-regularized)
    # =========================================================================
    t_lora = time.time()
    lora_base = load_fresh_maia3()
    lora_cfg = LoraConfig(
        r=8,
        lora_alpha=16,
        lora_dropout=0.1,
        target_modules=["linear1", "linear2", "proj_sq_from", "proj_sq_to", "token_projection"],
        bias="none",
    )
    lora_model = get_peft_model(lora_base, lora_cfg)
    trainable_params = sum(p.numel() for p in lora_model.parameters() if p.requires_grad)

    lora_epochs = 5
    lora_bs = 256
    total_steps = max(1, lora_epochs * math.ceil(n_fit / lora_bs))
    lora_opt = torch.optim.AdamW(
        [p for p in lora_model.parameters() if p.requires_grad],
        lr=3e-4,
        weight_decay=0.01,
    )
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(lora_opt, T_max=total_steps)
    beta_kl = 0.20

    best_lora_state = {k: v.detach().cpu().clone() for k, v in lora_model.state_dict().items() if "lora_" in k}
    best_lora_val = stock_val_nll

    for epoch in range(lora_epochs):
        lora_model.train()
        # Keep base model dropout off; only LoRA dropout active
        perm = rng.permutation(n_fit)
        for start in range(0, n_fit, lora_bs):
            idx = perm[start : start + lora_bs]
            tok = fit_data["tokens"][idx].to(device, dtype=torch.float32)
            mask = fit_data["masks"][idx].to(device)
            lbl = fit_data["labels"][idx].to(device)
            elos = torch.full((len(idx),), target_elo, dtype=torch.long, device=device)

            with torch.no_grad(), autocast("cuda", dtype=torch.bfloat16):
                ref_logits = base_model(tok, elos, elos)[0].float().masked_fill(~mask, float("-inf"))
                ref_probs = torch.softmax(ref_logits, dim=-1)

            lora_opt.zero_grad(set_to_none=True)
            with autocast("cuda", dtype=torch.bfloat16):
                logits = lora_model(tok, elos, elos)[0]
            masked = logits.float().masked_fill(~mask, float("-inf"))
            ce_loss = F.cross_entropy(masked, lbl)

            # KL(p_stock || p_lora) over legal moves keeps tactical prior intact
            log_p_lora = F.log_softmax(masked, dim=-1)
            safe_log_p = torch.where(mask, log_p_lora, torch.zeros_like(log_p_lora))
            safe_log_ref = torch.where(mask, torch.log(ref_probs.clamp_min(1e-9)), torch.zeros_like(ref_probs))
            kl_loss = (ref_probs * (safe_log_ref - safe_log_p)).sum(dim=-1).mean()

            loss = ce_loss + beta_kl * kl_loss
            loss.backward()
            torch.nn.utils.clip_grad_norm_(lora_model.parameters(), 1.0)
            lora_opt.step()
            scheduler.step()

        lora_model.eval()
        cur_val = val_mg_nll(lambda t, e: lora_model(t, e, e)[0], batch_size=lora_bs)
        if cur_val < best_lora_val:
            best_lora_val = cur_val
            best_lora_state = {k: v.detach().cpu().clone() for k, v in lora_model.state_dict().items() if "lora_" in k}

    # Restore best val-selected LoRA adapter
    lora_model.load_state_dict(best_lora_state, strict=False)
    lora_model.eval()
    lora_sec = time.time() - t_lora

    lora_fn = lambda tok, elos: lora_model(tok, elos, elos)[0]
    lora_res, lora_book_res = eval_dataset_with_fn(
        test_data, lora_fn, with_opening_tree=True, batch_size=lora_bs
    )
    print(
        f"[{model_alias} | {player_spec['label']}] LoRA r=8 ({lora_sec:.1f}s, {trainable_params:,} params): "
        f"Op={lora_res['opening']['top1']*100:.1f}%/{lora_res['opening']['perplexity']:.2f} "
        f"Mg={lora_res['middlegame']['top1']*100:.1f}%/{lora_res['middlegame']['perplexity']:.2f} "
        f"(best_val_mg_ppl={math.exp(best_lora_val):.3f})",
        flush=True,
    )

    result = {
        "model": model_alias,
        "label": player_spec["label"],
        "targetElo": target_elo,
        "trainGames": len(train_games),
        "testGames": len(test_games),
        "fitPositions": len(fit_data["labels"]),
        "valPositions": len(val_data["labels"]),
        "testPositions": len(test_data["labels"]),
        "loraTrainableParams": int(trainable_params),
        "embTrainSeconds": round(emb_sec, 1),
        "loraTrainSeconds": round(lora_sec, 1),
        "totalSeconds": round(time.time() - t0, 1),
        "stock": stock_res,
        "stockPlusBook": stock_book_res,
        "personalEmb": emb_res,
        "personalEmbPlusBook": emb_book_res,
        "lora": lora_res,
        "loraPlusBook": lora_book_res,
    }
    res_dir = Path(CACHE_MOUNT) / "adapt-results"
    res_dir.mkdir(parents=True, exist_ok=True)
    (res_dir / f"{model_alias}_{player_spec['file']}").write_text(
        json.dumps(result, indent=2), encoding="utf-8"
    )
    volume.commit()
    return result


def _macro_average(reports: list[dict[str, Any]], key: str) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for phase in ("opening", "middlegame", "overall"):
        items = [r[key][phase] for r in reports if r[key][phase]["positions"] > 0]
        n = len(items)
        out[phase] = {
            "positions": sum(x["positions"] for x in items),
            "top1": round(sum(x["top1"] for x in items) / n, 4),
            "top3": round(sum(x["top3"] for x in items) / n, 4),
            "perplexity": round(sum(x["perplexity"] for x in items) / n, 3),
        }
    return out


@app.local_entrypoint()
def main() -> None:
    t0 = time.time()
    print("Step 1: Ensuring Maia-3 23m & 79m checkpoints are cached on Modal Volume...", flush=True)
    ensure_checkpoints_cached.remote(MODELS)

    jobs = [(m, p) for m in MODELS for p in PLAYERS]
    print(f"Step 2: Fanning out {len(jobs)} jobs in parallel across Modal L4 GPUs...", flush=True)
    results = list(run_player_experiment.starmap(jobs))

    repo_root = Path(__file__).resolve().parents[2]
    for model_alias in MODELS:
        subset = [r for r in results if r["model"] == model_alias]
        # Preserve canonical player order
        order = {p["label"]: i for i, p in enumerate(PLAYERS)}
        subset.sort(key=lambda r: order[r["label"]])

        aggregate = {
            key: _macro_average(subset, key)
            for key in (
                "stock",
                "stockPlusBook",
                "personalEmb",
                "personalEmbPlusBook",
                "lora",
                "loraPlusBook",
            )
        }
        payload = {
            "generatedAt": time.strftime("%Y-%m-%d"),
            "model": model_alias,
            "gpu": "Modal NVIDIA L40S (parallel fan-out)",
            "elapsedWallSeconds": round(time.time() - t0, 1),
            "players": subset,
            "aggregate": aggregate,
        }
        out_path = repo_root / "benchmarks" / "baseline" / f"maia3-{model_alias}-adapt-results.json"
        out_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")

        print(f"\n=== MAIA-3 {model_alias.upper()} MACRO AVERAGE (5 PLAYERS, 32,876 MOVES) ===")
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
                f"Op: {a['opening']['top1']*100:5.1f}%/{a['opening']['top3']*100:5.1f}%/{a['opening']['perplexity']:.2f} | "
                f"Mg: {a['middlegame']['top1']*100:5.1f}%/{a['middlegame']['top3']*100:5.1f}%/{a['middlegame']['perplexity']:.2f} | "
                f"Ov: {a['overall']['top1']*100:5.1f}%/{a['overall']['top3']*100:5.1f}%/{a['overall']['perplexity']:.2f}"
            )
        print(f"  Saved -> {out_path}")

    print(f"\nAll 10 Modal GPU jobs completed in {time.time() - t0:.1f}s wall-clock!")
