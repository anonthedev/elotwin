#!/usr/bin/env python3
"""Apples-to-apples 5-player chronological benchmark of Maia4All vs. EloTwin baseline.

Runs against the exact same cached games in `.cache/bench/`, using the exact same
chronological 80/20 split (maxGames=1000), Elo conversion, opening tree, and
Opening (plies 1-20) / Move 11+ (plies 21+) / Overall Top-1, Top-3, and Perplexity
metrics as `pnpm bench`.
"""

from __future__ import annotations

import json
import math
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import chess
import numpy as np
import torch
import torch.nn.functional as F

from maia4all.adapt import seed_everything
from maia4all.checkpoints import load_enrichment, load_maia2
from maia4all.chess_utils import (
    board_to_tensor,
    create_elo_dict,
    get_all_possible_moves,
    legal_move_mask,
    map_to_category,
)
from maia4all.evaluate import mix_population_logits
from maia4all.matching import load_pmn
from maia4all.personalization import (
    PersonalizedPolicy,
    initialize_personal_embeddings_from_prototypes,
    policy_logits,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
BENCH_CACHE_DIR = REPO_ROOT / ".cache" / "bench"
MAIA4ALL_DIR = REPO_ROOT / ".cache" / "maia4all"
CHECKPOINTS_DIR = MAIA4ALL_DIR / "checkpoints"
OUT_JSON = REPO_ROOT / "benchmarks" / "baseline" / "maia4all-results.json"

PLAYERS = [
    {"file": "cc_anonthedev.json", "label": "anonthedev (Chess.com)"},
    {"file": "li_thibault.json", "label": "thibault (Lichess)"},
    {"file": "li_ericrosen.json", "label": "EricRosen (Lichess)"},
    {"file": "cc_gothamchess.json", "label": "GothamChess (Chess.com)"},
    {"file": "cc_hikaru.json", "label": "Hikaru (Chess.com)"},
]

# EloTwin constants (exact mirror of src/lib/persona/elo.ts & opening-tree.ts)
MS_PER_DAY = 86_400_000.0
BENCH_OPENING_MAX_PLY = 20
MAX_OPENING_PLY = 30
RECENCY_HALF_LIFE_DAYS = 180.0
OPENING_WEIGHT_FLOOR = 0.25
MIN_TREE_WEIGHT = 0.25
PROBABILITY_FLOOR = 1e-6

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


def clamp_elo(elo: float) -> int:
    return max(600, min(2600, int(round(elo))))


def convert_to_lichess_scale(elo: float, platform: str) -> int:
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
        elo = convert_to_lichess_scale(float(pe), g["platform"])
        w = recency_weight(float(g["playedAt"]), now_ms)
        if w > 0:
            samples.append((elo, w))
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


def split_chronological(
    games: list[dict[str, Any]], max_games: int = 1000, train_ratio: float = 0.8
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], float]:
    ordered = sorted(games, key=lambda g: (g["playedAt"], g["id"]))
    capped = ordered[-max_games:] if len(ordered) > max_games else ordered
    train_count = max(1, min(len(capped) - 1, int(math.floor(len(capped) * train_ratio))))
    train_games = capped[:train_count]
    test_games = capped[train_count:]
    split_now_ms = float(train_games[-1]["playedAt"])
    return train_games, test_games, split_now_ms


def fen4_of(board: chess.Board) -> str:
    return " ".join(board.fen().split(" ")[:4])


def build_opening_tree(
    games: list[dict[str, Any]], now_ms: float
) -> dict[str, dict[str, dict[str, Any]]]:
    raw_weights = [
        OPENING_WEIGHT_FLOOR + (1.0 - OPENING_WEIGHT_FLOOR) * recency_weight(float(g["playedAt"]), now_ms)
        for g in games
    ]
    mean_w = sum(raw_weights) / len(raw_weights) if raw_weights else 1.0
    norm_weights = [w / mean_w for w in raw_weights] if mean_w > 0 else [1.0] * len(games)

    tree: dict[str, dict[str, dict[str, Any]]] = {"white": {}, "black": {}}
    for g, w in zip(games, norm_weights):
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


def mirror_move(move: chess.Move) -> chess.Move:
    return chess.Move(
        chess.square_mirror(move.from_square),
        chess.square_mirror(move.to_square),
        promotion=move.promotion,
    )


def orient_white(board: chess.Board, move: chess.Move) -> tuple[chess.Board, chess.Move]:
    if board.turn == chess.WHITE:
        return board, move
    return board.mirror(), mirror_move(move)


@dataclass
class PackedSample:
    board_tensor: torch.Tensor
    after_tensor: torch.Tensor | None
    move_idx: int
    ply: int
    fen4: str
    turn_color: str
    actual_uci: str
    mirrored: bool
    legal_mask: torch.Tensor | None = None


def extract_player_samples(
    games: list[dict[str, Any]],
    move_to_index: dict[str, int],
    *,
    include_after: bool = False,
    include_legal: bool = False,
) -> list[PackedSample]:
    samples: list[PackedSample] = []
    for g in games:
        color = g["playerColor"]
        board = chess.Board()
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
                w_board, w_move = orient_white(board, move)
                w_uci = w_move.uci()
                m_idx = move_to_index.get(w_uci)
                if m_idx is not None:
                    b_tensor = board_to_tensor(w_board)
                    a_tensor = None
                    if include_after:
                        after_board = w_board.copy(stack=False)
                        after_board.push(w_move)
                        a_tensor = board_to_tensor(after_board)
                    l_mask = legal_move_mask(w_board, move_to_index) if include_legal else None
                    samples.append(
                        PackedSample(
                            board_tensor=b_tensor,
                            after_tensor=a_tensor,
                            move_idx=m_idx,
                            ply=ply,
                            fen4=fen4_of(board),
                            turn_color=turn_color,
                            actual_uci=move.uci(),
                            mirrored=mirrored,
                            legal_mask=l_mask,
                        )
                    )
            board.push(move)
    return samples


class PhaseBucket:
    def __init__(self) -> None:
        self.positions = 0
        self.top1 = 0
        self.top3 = 0
        self.nll = 0.0

    def record(self, probs_by_uci: dict[str, float], actual_uci: str) -> None:
        total = sum(v for v in probs_by_uci.values() if v > 0.0)
        if total <= 0:
            return
        ranked = sorted(
            ((u, v / total) for u, v in probs_by_uci.items()),
            key=lambda kv: (-kv[1], kv[0]),
        )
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


class VariantAcc:
    def __init__(self) -> None:
        self.opening = PhaseBucket()
        self.middlegame = PhaseBucket()
        self.overall = PhaseBucket()

    def record(self, ply: int, probs: dict[str, float], actual_uci: str) -> None:
        if ply <= BENCH_OPENING_MAX_PLY:
            self.opening.record(probs, actual_uci)
        else:
            self.middlegame.record(probs, actual_uci)
        self.overall.record(probs, actual_uci)

    def summarize(self) -> dict[str, Any]:
        return {
            "opening": self.opening.summarize(),
            "middlegame": self.middlegame.summarize(),
            "overall": self.overall.summarize(),
        }


def macro_average(reports: list[dict[str, Any]]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for phase in ("opening", "middlegame", "overall"):
        items = [r[phase] for r in reports if r[phase]["positions"] > 0]
        n = len(items)
        out[phase] = {
            "positions": sum(x["positions"] for x in items),
            "top1": round(sum(x["top1"] for x in items) / n, 4),
            "top3": round(sum(x["top3"] for x in items) / n, 4),
            "perplexity": round(sum(x["perplexity"] for x in items) / n, 3),
        }
    return out


def probs_dict_from_logits(
    logits_1d: torch.Tensor,
    legal_mask_1d: torch.Tensor,
    index_to_move: list[str],
    mirrored: bool,
) -> dict[str, float]:
    masked = logits_1d.masked_fill(~legal_mask_1d, float("-inf"))
    probs = torch.softmax(masked, dim=-1)
    legal_indices = torch.nonzero(legal_mask_1d, as_tuple=False).squeeze(-1).tolist()
    out: dict[str, float] = {}
    for idx in legal_indices:
        uci = index_to_move[idx]
        if mirrored:
            uci = mirror_move(chess.Move.from_uci(uci)).uci()
        out[uci] = float(probs[idx].item())
    return out


def blend_with_opening_tree(
    probs: dict[str, float],
    tree: dict[str, dict[str, dict[str, Any]]],
    turn_color: str,
    fen4: str,
    ply: int,
    target_elo: int,
) -> dict[str, float]:
    if ply > MAX_OPENING_PLY:
        return probs
    node = tree[turn_color].get(fen4)
    if node is None or node["totalWeight"] < MIN_TREE_WEIGHT:
        return probs
    n_weight = node["totalWeight"]
    alpha = compute_bayesian_alpha(target_elo)
    moves = node["moves"]
    blended = {
        uci: (moves.get(uci, 0.0) + alpha * p_model) / (n_weight + alpha)
        for uci, p_model in probs.items()
    }
    total = sum(blended.values())
    return {uci: v / total for uci, v in blended.items()} if total > 0 else probs


@torch.inference_mode()
def compute_pmn_embedding(
    pmn: torch.nn.Module,
    prototypes: torch.Tensor,
    train_samples: list[PackedSample],
    device: torch.device,
) -> torch.Tensor:
    # PMN was trained on ply > 10 histories of 400 positions.
    eligible = [s for s in train_samples if s.ply > 10]
    if len(eligible) < 400:
        eligible = train_samples
    length = 400
    n_windows = len(eligible) // length
    if n_windows < 1:
        raise ValueError(f"Need at least 400 positions for PMN, got {len(eligible)}")

    window_logits: list[torch.Tensor] = []
    # 4 windows * 400 boards = 1600 boards per pass (~600 MB VRAM, safe for 4 GB RTX 3050).
    for start in range(0, n_windows, 4):
        end = min(n_windows, start + 4)
        count = end - start
        chunk = eligible[start * length : end * length]
        before = torch.stack([s.board_tensor for s in chunk]).view(count, length, 18, 8, 8).to(device)
        after = torch.stack([s.after_tensor for s in chunk]).view(count, length, 18, 8, 8).to(device)
        logits = pmn(before, after)
        window_logits.append(logits.cpu())

    mean_logits = torch.cat(window_logits, dim=0).mean(dim=0, keepdim=True).to(device)
    init = initialize_personal_embeddings_from_prototypes(mean_logits, prototypes, top_k=10)
    return init.embeddings  # shape [1, 128]


def adapt_single_player(
    enriched_backbone: torch.nn.Module,
    e_init: torch.Tensor,
    train_samples: list[PackedSample],
    device: torch.device,
    *,
    updates: int = 200,
    lr: float = 0.01,
    anchor_weight: float = 0.0,
    rows_per_update: int = 4000,
    micro_batch: int = 256,
    seed: int = 42,
) -> torch.Tensor:
    seed_everything(seed)
    policy = PersonalizedPolicy(enriched_backbone, e_init.to(device))
    policy.train()
    initial = policy.player_embedding.weight.detach().clone() if anchor_weight > 0 else None
    optimizer = torch.optim.Adam([policy.player_embedding.weight], lr=lr, weight_decay=0.0)

    # Pre-stack boards & labels in CPU pinned memory once for fast micro-batching.
    all_boards = torch.stack([s.board_tensor for s in train_samples])
    all_labels = torch.tensor([s.move_idx for s in train_samples], dtype=torch.long)
    n_total = len(train_samples)
    sample_size = min(rows_per_update, n_total)
    rng = np.random.default_rng(seed)

    for update in range(updates):
        optimizer.zero_grad(set_to_none=True)
        if sample_size == n_total:
            indices = rng.permutation(n_total)
        else:
            indices = rng.choice(n_total, size=sample_size, replace=False)

        total_loss = 0.0
        for start in range(0, sample_size, micro_batch):
            sub_idx = indices[start : start + micro_batch]
            b = all_boards[sub_idx].to(device, non_blocking=True)
            y = all_labels[sub_idx].to(device, non_blocking=True)
            p_idx = torch.zeros(len(sub_idx), dtype=torch.long, device=device)
            logits = policy(b, p_idx)
            # Scale by chunk weight so accumulated gradient equals exact full-batch mean CE!
            loss = F.cross_entropy(logits, y, reduction="sum") / float(sample_size)
            loss.backward()
            total_loss += float(loss.detach())

        if initial is not None:
            anchor_loss = anchor_weight * (policy.player_embedding.weight - initial).square().sum()
            anchor_loss.backward()

        optimizer.step()
        if update == 0 or (update + 1) % 50 == 0 or update + 1 == updates:
            print(f"    adapt {update + 1:3d}/{updates}: loss={total_loss:.4f}", flush=True)

    return policy.player_embedding.weight.detach().clone()


def main() -> None:
    t_start = time.time()
    device = torch.device("cuda:0" if torch.cuda.is_available() else "cpu")
    print(f"Running Maia4All benchmark on {device}...", flush=True)

    seed_everything(42)
    index_to_move = get_all_possible_moves()
    move_to_index = {m: i for i, m in enumerate(index_to_move)}
    elo_dict = create_elo_dict()

    print("Loading Maia2, Enrichment, and PMN checkpoints...", flush=True)
    maia2 = load_maia2(CHECKPOINTS_DIR / "maia2.pt", device)
    enrichment = load_enrichment(CHECKPOINTS_DIR / "enrichment.pt", device)
    pmn = load_pmn(CHECKPOINTS_DIR / "pmn.pt", device)

    player_reports: list[dict[str, Any]] = []

    for spec in PLAYERS:
        p_t0 = time.time()
        games = json.loads((BENCH_CACHE_DIR / spec["file"]).read_text(encoding="utf-8"))
        train_games, test_games, split_now_ms = split_chronological(games, max_games=1000)
        target_elo = compute_target_elo(train_games, split_now_ms)
        elo_idx = map_to_category(target_elo, elo_dict)
        opening_tree = build_opening_tree(train_games, split_now_ms)

        print(
            f"\n[{spec['label']}] Train={len(train_games)}, Test={len(test_games)}, Target Elo={target_elo}",
            flush=True,
        )
        train_samples = extract_player_samples(
            train_games, move_to_index, include_after=True, include_legal=False
        )
        test_samples = extract_player_samples(
            test_games, move_to_index, include_after=False, include_legal=True
        )
        print(
            f"  Train positions={len(train_samples)}, Test positions={len(test_samples)}",
            flush=True,
        )

        # 1) PMN prototype initialization
        e_init = compute_pmn_embedding(pmn, enrichment.prototype_embeddings, train_samples, device)

        # 2) Adapt 128-dim embedding using Maia4All paper hyperparameters
        # (M >= 8000 -> updates=200, lr=0.01, anchor=0.0, mix=0.25;
        #  M < 8000 -> updates=200, lr=0.003, anchor=0.01, mix=0.25 per configs/paper.json)
        n_train = len(train_samples)
        if n_train < 4000:
            updates, lr, anchor_w = 200, 0.003, 0.01
        else:
            updates, lr, anchor_w = 200, 0.01, 0.0
        mix_w = 0.25

        t_adapt = time.time()
        adapted_emb = adapt_single_player(
            enrichment.backbone,
            e_init,
            train_samples,
            device,
            updates=updates,
            lr=lr,
            anchor_weight=anchor_w,
        )
        adapt_sec = time.time() - t_adapt
        print(f"  Adapted in {adapt_sec:.1f}s (M={n_train}, lr={lr}, anchor={anchor_w}, mix={mix_w})", flush=True)

        # 3) Evaluate all 4 variants in one pass over the exact unseen test split
        maia2_acc = VariantAcc()
        proto_pure_acc = VariantAcc()
        proto_mix_acc = VariantAcc()
        proto_book_acc = VariantAcc()

        batch_size = 256
        with torch.inference_mode():
            for start in range(0, len(test_samples), batch_size):
                chunk = test_samples[start : start + batch_size]
                boards = torch.stack([s.board_tensor for s in chunk]).to(device)
                legals = torch.stack([s.legal_mask for s in chunk]).to(device)
                ratings = torch.full((len(chunk),), elo_idx, dtype=torch.long, device=device)

                base_logits = maia2(boards, ratings, ratings)[0]
                personal_emb = adapted_emb.expand(len(chunk), -1)
                pers_logits = policy_logits(enrichment.backbone, boards, personal_emb, personal_emb)
                mixed_logits = mix_population_logits(pers_logits, base_logits, mix_w)

                for i, s in enumerate(chunk):
                    p_maia2 = probs_dict_from_logits(base_logits[i], legals[i], index_to_move, s.mirrored)
                    p_pure = probs_dict_from_logits(pers_logits[i], legals[i], index_to_move, s.mirrored)
                    p_mix = probs_dict_from_logits(mixed_logits[i], legals[i], index_to_move, s.mirrored)
                    p_book = blend_with_opening_tree(
                        p_mix, opening_tree, s.turn_color, s.fen4, s.ply, target_elo
                    )

                    maia2_acc.record(s.ply, p_maia2, s.actual_uci)
                    proto_pure_acc.record(s.ply, p_pure, s.actual_uci)
                    proto_mix_acc.record(s.ply, p_mix, s.actual_uci)
                    proto_book_acc.record(s.ply, p_book, s.actual_uci)

        rep = {
            "label": spec["label"],
            "targetElo": target_elo,
            "trainGames": len(train_games),
            "testGames": len(test_games),
            "trainPositions": len(train_samples),
            "testPositions": len(test_samples),
            "adaptSeconds": round(adapt_sec, 2),
            "maia2Stock": maia2_acc.summarize(),
            "maia4AllPure": proto_pure_acc.summarize(),
            "maia4AllPrototype": proto_mix_acc.summarize(),
            "maia4AllPlusBook": proto_book_acc.summarize(),
        }
        player_reports.append(rep)

        m2 = rep["maia2Stock"]
        m4 = rep["maia4AllPrototype"]
        mb = rep["maia4AllPlusBook"]
        print(
            f"  Done in {time.time() - p_t0:.1f}s | "
            f"Op: M2={m2['opening']['top1']*100:.1f}%/{m2['opening']['perplexity']:.2f} -> "
            f"M4All={m4['opening']['top1']*100:.1f}%/{m4['opening']['perplexity']:.2f} -> "
            f"+Book={mb['opening']['top1']*100:.1f}%/{mb['opening']['perplexity']:.2f} | "
            f"Mg: M2={m2['middlegame']['top1']*100:.1f}%/{m2['middlegame']['perplexity']:.2f} -> "
            f"M4All={m4['middlegame']['top1']*100:.1f}%/{m4['middlegame']['perplexity']:.2f}",
            flush=True,
        )

    aggregate = {
        "maia2Stock": macro_average([r["maia2Stock"] for r in player_reports]),
        "maia4AllPure": macro_average([r["maia4AllPure"] for r in player_reports]),
        "maia4AllPrototype": macro_average([r["maia4AllPrototype"] for r in player_reports]),
        "maia4AllPlusBook": macro_average([r["maia4AllPlusBook"] for r in player_reports]),
    }

    payload = {
        "generatedAt": time.strftime("%Y-%m-%d"),
        "device": str(device),
        "gpuName": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "cpu",
        "elapsedSeconds": round(time.time() - t_start, 1),
        "players": player_reports,
        "aggregate": aggregate,
    }
    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    OUT_JSON.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")

    print("\n=== MAIA4ALL MACRO AVERAGE (5 PLAYERS, 32,876 MOVES) ===")
    for key, title in (
        ("maia2Stock", "Maia-2 (Stock)         "),
        ("maia4AllPure", "Maia4All-Proto (pure)  "),
        ("maia4AllPrototype", "Maia4All-Proto (mix.25)"),
        ("maia4AllPlusBook", "Maia4All + OpeningTree "),
    ):
        a = aggregate[key]
        print(
            f"{title} | "
            f"Op: {a['opening']['top1']*100:5.1f}%/{a['opening']['top3']*100:5.1f}%/{a['opening']['perplexity']:.2f} | "
            f"Mg: {a['middlegame']['top1']*100:5.1f}%/{a['middlegame']['top3']*100:5.1f}%/{a['middlegame']['perplexity']:.2f} | "
            f"Ov: {a['overall']['top1']*100:5.1f}%/{a['overall']['top3']*100:5.1f}%/{a['overall']['perplexity']:.2f}"
        )
    print(f"\nSaved to {OUT_JSON} (total {time.time() - t_start:.1f}s)")


if __name__ == "__main__":
    main()
