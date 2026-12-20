"""Train rank-8 LoRA adapters for cached featured twins."""

from __future__ import annotations

import argparse
import json
import math
import sys
from collections import deque
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from peft import LoraConfig, get_peft_model
from torch.amp import autocast

from common import ALPHA, RANK, TARGET_MODULES, collect_lora_tensors, load_maia3_23m, pack_adapter


MIN_ELO = 600
MAX_ELO = 2600
RECENCY_HALF_LIFE_DAYS = 180.0
RECENCY_WEIGHT_FLOOR = 0.25
MS_PER_DAY = 86_400_000.0

# Matches src/lib/persona/elo.ts CHESSCOM_TO_LICHESS_ANCHORS.
CHESSCOM_TO_LICHESS_ANCHORS = (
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
)


def clamp_elo(elo: float) -> int:
    return max(MIN_ELO, min(MAX_ELO, int(round(elo))))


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


def extract_positions(
    games: list[dict],
    history_len: int,
    move_to_idx: dict[str, int],
    fallback_elo: int,
    latest_played_at: int,
):
    import chess
    from maia3.dataset import get_historical_tokens, get_legal_moves_mask, tokenize_board
    from maia3.utils import mirror_move

    cfg = type("Cfg", (), {"history": history_len, "include_time_info": False})()
    tokens_list = []
    masks_list = []
    labels_list = []
    self_elos_list = []
    oppo_elos_list = []
    weights_list = []

    for game in games:
        color = game["playerColor"]
        platform = str(game.get("platform") or "lichess")
        raw_self = game.get("playerElo")
        raw_oppo = game.get("opponentElo")
        game_self_elo = (
            convert_to_lichess_scale(float(raw_self), platform)
            if raw_self is not None
            else fallback_elo
        )
        game_oppo_elo = (
            convert_to_lichess_scale(float(raw_oppo), platform)
            if raw_oppo is not None
            else game_self_elo
        )
        played_at = int(game.get("playedAt") or latest_played_at)
        age_days = max(0.0, (latest_played_at - played_at) / MS_PER_DAY)
        decay = 0.5 ** (age_days / RECENCY_HALF_LIFE_DAYS)
        weight = RECENCY_WEIGHT_FLOOR + (1.0 - RECENCY_WEIGHT_FLOOR) * decay

        board = chess.Board()
        history = deque([tokenize_board(board)], maxlen=history_len)
        for uci in game["movesUci"]:
            try:
                move = chess.Move.from_uci(uci)
            except ValueError:
                break
            if move not in board.legal_moves:
                break
            turn_color = "white" if board.turn == chess.WHITE else "black"
            if turn_color == color:
                mirrored = board.turn == chess.BLACK
                move_key = mirror_move(move.uci()) if mirrored else move.uci()
                index = move_to_idx.get(move_key)
                if index is not None:
                    tok = get_historical_tokens(history, cfg, 0.0, 0.0, 0.0, 0.0)[
                        :, : 12 * history_len
                    ]
                    tokens_list.append(tok.to(torch.uint8))
                    masks_list.append(get_legal_moves_mask(board, move_to_idx))
                    labels_list.append(index)
                    self_elos_list.append(game_self_elo)
                    oppo_elos_list.append(game_oppo_elo)
                    weights_list.append(weight)
            board.push(move)
            history.append(tokenize_board(board))

    if not tokens_list:
        raise RuntimeError("No player positions found in games.")
    return {
        "tokens": torch.stack(tokens_list),
        "masks": torch.stack(masks_list),
        "labels": torch.tensor(labels_list, dtype=torch.long),
        "self_elos": torch.tensor(self_elos_list, dtype=torch.long),
        "oppo_elos": torch.tensor(oppo_elos_list, dtype=torch.long),
        "weights": torch.tensor(weights_list, dtype=torch.float32),
    }


def nll_of(model, data, device: torch.device, batch_size: int) -> float:
    total = 0.0
    count = data["labels"].shape[0]
    model.eval()
    with torch.inference_mode():
        for start in range(0, count, batch_size):
            end = min(count, start + batch_size)
            tok = data["tokens"][start:end].to(device=device, dtype=torch.float32)
            mask = data["masks"][start:end].to(device)
            labels = data["labels"][start:end].to(device)
            self_elos = data["self_elos"][start:end].to(device)
            oppo_elos = data["oppo_elos"][start:end].to(device)
            with autocast("cuda", dtype=torch.bfloat16, enabled=device.type == "cuda"):
                logits = model(tok, self_elos, oppo_elos)[0]
            masked = logits.float().masked_fill(~mask, float("-inf"))
            total += float(F.cross_entropy(masked, labels, reduction="sum").item())
    return total / max(1, count)


def train_one(
    payload: dict,
    stock_model: nn.Module,
    cfg,
    device: torch.device,
    batch_size: int,
    epochs: int,
) -> dict:
    from maia3.utils import get_all_possible_moves

    games = sorted(payload["games"], key=lambda g: (g["playedAt"], g["id"]))
    latest_played_at = max((int(g.get("playedAt") or 0) for g in games), default=0)
    fallback_elo = clamp_elo(float(payload.get("targetElo") or 1500))
    split = max(1, int(len(games) * 0.9))
    if split >= len(games):
        split = len(games) - 1
    fit_games = games[:split]
    val_games = games[split:]
    move_to_idx = {move: i for i, move in enumerate(get_all_possible_moves())}
    fit = extract_positions(
        fit_games, cfg.history, move_to_idx, fallback_elo, latest_played_at
    )
    val = extract_positions(
        val_games, cfg.history, move_to_idx, fallback_elo, latest_played_at
    )

    stock_val = nll_of(stock_model, val, device, batch_size)
    stock_model.to("cpu")
    if device.type == "cuda":
        torch.cuda.empty_cache()

    lora_base, _ = load_maia3_23m(device, ".cache/lora/hf")
    lora_base.to(torch.bfloat16)
    for param in lora_base.parameters():
        param.requires_grad_(False)
    lora_cfg = LoraConfig(
        r=RANK,
        lora_alpha=ALPHA,
        lora_dropout=0.1,
        target_modules=list(TARGET_MODULES),
        bias="none",
    )
    model = get_peft_model(lora_base, lora_cfg)
    for param in model.parameters():
        if param.requires_grad:
            param.data = param.data.float()

    optimizer = torch.optim.AdamW(
        [p for p in model.parameters() if p.requires_grad],
        lr=3e-4,
        weight_decay=0.01,
    )
    steps = max(1, epochs * math.ceil(fit["labels"].shape[0] / batch_size))
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=steps)

    best_state = collect_lora_tensors(model)
    best_val = stock_val
    used_stock = True

    n_fit = fit["labels"].shape[0]
    for epoch in range(epochs):
        model.train()
        perm = torch.randperm(n_fit)
        for start in range(0, n_fit, batch_size):
            idx = perm[start : start + batch_size]
            tok = fit["tokens"][idx].to(device=device, dtype=torch.float32)
            mask = fit["masks"][idx].to(device)
            labels = fit["labels"][idx].to(device)
            self_elos = fit["self_elos"][idx].to(device)
            oppo_elos = fit["oppo_elos"][idx].to(device)
            weights = fit["weights"][idx].to(device)
            optimizer.zero_grad(set_to_none=True)
            with autocast("cuda", dtype=torch.bfloat16, enabled=device.type == "cuda"):
                logits = model(tok, self_elos, oppo_elos)[0]
            masked = logits.float().masked_fill(~mask, float("-inf"))
            per_pos_loss = F.cross_entropy(masked, labels, reduction="none")
            loss = (per_pos_loss * weights).sum() / weights.sum().clamp_min(1e-6)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
            scheduler.step()

        val_nll = nll_of(model, val, device, batch_size)
        print(
            f"  epoch {epoch + 1}/{epochs} val_nll={val_nll:.4f} stock_val={stock_val:.4f}",
            flush=True,
        )
        if val_nll < best_val:
            best_val = val_nll
            best_state = collect_lora_tensors(model)
            used_stock = False

    return {
        "usedStock": used_stock,
        "stockValNll": stock_val,
        "bestValNll": best_val,
        "fitPositions": int(n_fit),
        "valPositions": int(val["labels"].shape[0]),
        "adapter": None if used_stock else pack_adapter(best_state),
        "tensorNames": sorted(best_state),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--games-dir", default=".cache/lora/games")
    parser.add_argument("--out-dir", default=".cache/lora/adapters")
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--epochs", type=int, default=2)
    parser.add_argument("--only", default="")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    device = torch.device("cuda:0" if torch.cuda.is_available() else "cpu")
    print(f"device={device}", flush=True)
    stock, cfg = load_maia3_23m(device, ".cache/lora/hf")
    stock.to(torch.bfloat16 if device.type == "cuda" else torch.float32)

    games_dir = Path(args.games_dir)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    only = {part.strip().lower() for part in args.only.split(",") if part.strip()}

    results = []
    for path in sorted(games_dir.glob("*.json")):
        payload = json.loads(path.read_text())
        label = str(payload.get("displayName") or path.stem)
        if only and label.lower() not in only and path.stem.lower() not in only:
            continue
        adapter_path = out_dir / f"{path.stem}.elora"
        meta_path = out_dir / f"{path.stem}.json"
        if not args.force and adapter_path.exists() and meta_path.exists():
            print(f"skip existing {label}", flush=True)
            continue
        print(f"train {label} ({len(payload['games'])} games)", flush=True)
        try:
            trained = train_one(
                payload, stock, cfg, device, args.batch_size, args.epochs
            )
        except torch.cuda.OutOfMemoryError:
            torch.cuda.empty_cache()
            if args.batch_size <= 8:
                raise
            print("  OOM, retrying with smaller batch", flush=True)
            trained = train_one(
                payload, stock, cfg, device, max(8, args.batch_size // 2), args.epochs
            )

        meta = {
            "twinKey": payload["twinKey"],
            "displayName": label,
            "chesscomUsername": payload.get("chesscomUsername") or "",
            "lichessUsername": payload.get("lichessUsername") or "",
            "usedStock": trained["usedStock"],
            "stockValNll": trained["stockValNll"],
            "bestValNll": trained["bestValNll"],
            "fitPositions": trained["fitPositions"],
            "valPositions": trained["valPositions"],
            "tensorNames": trained["tensorNames"],
        }
        meta_path.write_text(json.dumps(meta, indent=2))
        if trained["adapter"] is None:
            print(f"  stock fallback for {label}", flush=True)
        else:
            adapter_path.write_bytes(trained["adapter"])
            print(
                f"  wrote {adapter_path.name} ({adapter_path.stat().st_size} bytes)",
                flush=True,
            )
        results.append(meta)
        stock.to(device)
        if device.type == "cuda":
            torch.cuda.empty_cache()

    (out_dir / "summary.json").write_text(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
