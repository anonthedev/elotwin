"""Maia-2 same-backbone LoRA control on the official 110-player unseen cohort.

Runs locally on the RTX 3050. Writes new JSON under results/ and does not
touch the existing Maia-3 result files.

Protocol matches the Maia-3 LoRA runs: chronological M prefixes, the last 10%
of each prefix (capped at 2,048) as validation, stock fallback, AdamW, cosine
decay, rank 8, alpha 16, dropout 0.1, and both player/opponent inputs set to
the player's Maia-2 Elo category (the same call Maia4All's evaluator makes).

Betas are 0 and 0.2. Both the validation-selected checkpoint and the raw final
epoch are scored. The backbone stays in eval mode; only the adapter dropout is
on during training, so the frozen CNN trunk can be cached once per player.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import time
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / ".cache" / "maia4all" / "src"))

import chess
import numpy as np
import pyarrow.parquet as pq
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.amp import autocast

from maia4all.checkpoints import load_maia2
from maia4all.chess_utils import create_elo_dict, get_all_possible_moves, map_to_category
from maia4all.dataset import Dataset, _encode_board, decode_boards

DATA_ROOT = REPO / ".cache" / "maia4all" / "data"
CHECKPOINT = REPO / ".cache" / "maia4all" / "checkpoints" / "maia2.pt"
ENCODED_DIR = REPO / ".cache" / "maia4all" / "encoded-maia2"
PLAYER_DIR = REPO / "benchmarks" / "maia4all-110" / "results" / "maia2-players"
RESULTS_DIR = REPO / "benchmarks" / "maia4all-110" / "results"

PREFIXES = [800, 2000, 8000, 20000, 100000]
BETAS = [0.0, 0.2]
SCHEDULE = {
    800: {"epochs": 8, "bs": 256, "eval_every": 2, "lr": 3e-4},
    2000: {"epochs": 6, "bs": 256, "eval_every": 2, "lr": 3e-4},
    8000: {"epochs": 5, "bs": 256, "eval_every": 1, "lr": 3e-4},
    20000: {"epochs": 3, "bs": 256, "eval_every": 1, "lr": 3e-4},
    100000: {"epochs": 2, "bs": 256, "eval_every": 1, "lr": 3e-4},
}
SCHEDULE_VERSION = "maia2-lora-r8-b0-b02-v1"
PROTOTYPE_M100K_TOP1 = 0.5443
PROTOTYPE_M100K_PPL = 4.0577
LORA_TARGETS = ("to_qkv", "elo_query", "to_out.0", "net.1", "net.4", "fc_1")


def seed_everything(seed: int) -> None:
    np.random.seed(seed)
    torch.manual_seed(seed)
    torch.cuda.manual_seed_all(seed)


class LoRALinear(nn.Module):
    def __init__(self, base: nn.Linear, r: int = 8, alpha: int = 16, dropout: float = 0.1):
        super().__init__()
        self.weight = base.weight
        self.bias = base.bias
        self.weight.requires_grad_(False)
        if self.bias is not None:
            self.bias.requires_grad_(False)
        self.scale = alpha / r
        self.drop_p = dropout
        self.lora_A = nn.Parameter(torch.empty(r, base.in_features, device=base.weight.device))
        self.lora_B = nn.Parameter(torch.zeros(base.out_features, r, device=base.weight.device))
        nn.init.kaiming_uniform_(self.lora_A, a=math.sqrt(5))
        self.lora_train = False

    def reset(self) -> None:
        nn.init.kaiming_uniform_(self.lora_A, a=math.sqrt(5))
        nn.init.zeros_(self.lora_B)

    def forward(self, inputs: torch.Tensor) -> torch.Tensor:
        base_out = F.linear(inputs, self.weight, self.bias)
        adapted = F.dropout(inputs, self.drop_p, training=self.lora_train)
        update = (adapted @ self.lora_A.transpose(0, 1)) @ self.lora_B.transpose(0, 1)
        return base_out + update * self.scale


def _replace(root: nn.Module, dotted: str, module: nn.Module) -> None:
    parent: nn.Module = root
    parts = dotted.split(".")
    for part in parts[:-1]:
        parent = parent[int(part)] if part.isdigit() else getattr(parent, part)
    last = parts[-1]
    if last.isdigit():
        parent[int(last)] = module
    else:
        setattr(parent, last, module)


def attach_lora(model: nn.Module) -> list[LoRALinear]:
    names = [
        name
        for name, module in model.named_modules()
        if isinstance(module, nn.Linear) and any(name == suffix or name.endswith("." + suffix) or name.endswith(suffix) for suffix in LORA_TARGETS)
    ]
    # endswith("net.1") also matches a name that merely contains it; filter exactly.
    names = [name for name in names if any(name == suffix or name.endswith("." + suffix) for suffix in LORA_TARGETS)]
    wrapped: list[LoRALinear] = []
    for name in names:
        module = model.get_submodule(name)
        if not isinstance(module, nn.Linear):
            continue
        lora = LoRALinear(module)
        _replace(model, name, lora)
        wrapped.append(lora)
    if len(wrapped) != 11:
        found = [name for name, module in model.named_modules() if isinstance(module, LoRALinear)]
        raise RuntimeError(f"Expected 11 LoRA linears (2 layers x 5 + fc_1), found {len(wrapped)}: {found}")
    return wrapped


def set_lora_train(modules: list[LoRALinear], training: bool) -> None:
    for module in modules:
        module.lora_train = training


def lora_state(modules: list[LoRALinear]) -> list[tuple[torch.Tensor, torch.Tensor]]:
    return [(module.lora_A.detach().cpu().clone(), module.lora_B.detach().cpu().clone()) for module in modules]


def load_lora_state(modules: list[LoRALinear], state: list[tuple[torch.Tensor, torch.Tensor]]) -> None:
    for module, (matrix_a, matrix_b) in zip(modules, state, strict=True):
        module.lora_A.data.copy_(matrix_a.to(module.lora_A.device))
        module.lora_B.data.copy_(matrix_b.to(module.lora_B.device))


def reset_lora(modules: list[LoRALinear]) -> None:
    for module in modules:
        module.reset()


def encode_split(path: Path, move_to_index: dict[str, int], vocab: int) -> dict[str, torch.Tensor]:
    table = pq.read_table(path, columns=["fen", "move", "ply"])
    fens = table.column("fen").to_pylist()
    moves = table.column("move").to_pylist()
    plies = table.column("ply").to_pylist()
    count = len(fens)
    squares = np.zeros((count, 64), dtype=np.uint8)
    turn = np.zeros((count,), dtype=np.uint8)
    castling = np.zeros((count,), dtype=np.uint8)
    ep_square = np.full((count,), 64, dtype=np.uint8)
    labels = np.empty((count,), dtype=np.int16)
    ply_arr = np.asarray(plies, dtype=np.int16)
    legal_lists: list[list[int]] = []
    max_legal = 1
    for index, fen in enumerate(fens):
        board = chess.Board(fen)
        if board.turn != chess.WHITE:
            raise ValueError(f"Expected White-to-move FEN in {path} row {index}")
        sq, side, rights, ep = _encode_board(board)
        squares[index] = sq
        turn[index] = side
        castling[index] = rights
        ep_square[index] = ep
        uci = moves[index]
        if uci not in move_to_index:
            raise ValueError(f"Move {uci} is outside the Maia-2 vocabulary ({path} row {index})")
        label = move_to_index[uci]
        labels[index] = label
        legal = [move_to_index[move.uci()] for move in board.legal_moves]
        if label not in legal:
            raise ValueError(f"Target {uci} is illegal in {path} row {index}")
        legal_lists.append(legal)
        max_legal = max(max_legal, len(legal))
    legal_index = np.zeros((count, max_legal), dtype=np.int16)
    n_legal = np.empty((count,), dtype=np.int16)
    for index, legal in enumerate(legal_lists):
        legal_index[index, : len(legal)] = legal
        n_legal[index] = len(legal)
    return {
        "squares": torch.from_numpy(squares),
        "turn": torch.from_numpy(turn),
        "castling": torch.from_numpy(castling),
        "ep_square": torch.from_numpy(ep_square),
        "labels": torch.from_numpy(labels),
        "plies": torch.from_numpy(ply_arr),
        "legal_index": torch.from_numpy(legal_index),
        "n_legal": torch.from_numpy(n_legal),
        "vocab": torch.tensor(vocab),
    }


def load_encoded(player_id: str, dataset: Dataset, move_to_index: dict[str, int], vocab: int) -> dict[str, Any]:
    ENCODED_DIR.mkdir(parents=True, exist_ok=True)
    path = ENCODED_DIR / f"{player_id}.pt"
    if path.exists():
        return torch.load(path, map_location="cpu", weights_only=False)
    files = {split: dataset.split_files(split)[player_id] for split in ("train", "test")}
    payload = {
        "player_id": player_id,
        "player_elo": int(dataset.player_elos[player_id]),
        "train": encode_split(files["train"], move_to_index, vocab),
        "test": encode_split(files["test"], move_to_index, vocab),
    }
    torch.save(payload, path)
    return payload


def legal_mask(legal_index: torch.Tensor, n_legal: torch.Tensor, vocab: int) -> torch.Tensor:
    batch, width = legal_index.shape
    valid = torch.arange(width, device=legal_index.device).unsqueeze(0) < n_legal.unsqueeze(1)
    mask = torch.zeros((batch, vocab), dtype=torch.bool, device=legal_index.device)
    rows = torch.arange(batch, device=legal_index.device).unsqueeze(1).expand_as(legal_index)
    mask[rows[valid], legal_index[valid].long()] = True
    return mask


def move_logits(model: nn.Module, features: torch.Tensor, elo_index: int) -> torch.Tensor:
    batch = features.shape[0]
    embeddings = features.reshape(batch, features.shape[1], 64)
    tokens = model.to_patch_embedding(embeddings)
    tokens = tokens + model.pos_embedding
    tokens = model.dropout(tokens)
    elo = torch.full((batch,), elo_index, dtype=torch.long, device=features.device)
    elo_embedding = torch.cat((model.elo_embedding(elo), model.elo_embedding(elo)), dim=1)
    hidden = model.transformer(tokens, elo_embedding).mean(dim=1)
    hidden = model.last_ln(hidden)
    return model.fc_1(hidden)


def cnn_features(model: nn.Module, encoded: dict[str, torch.Tensor], device: torch.device, batch_size: int = 512) -> torch.Tensor:
    count = encoded["squares"].shape[0]
    features = torch.empty((count, 8, 8, 8), dtype=torch.bfloat16, device=device)
    for start in range(0, count, batch_size):
        end = min(count, start + batch_size)
        boards = decode_boards(
            encoded["squares"][start:end].to(device),
            encoded["turn"][start:end].to(device),
            encoded["castling"][start:end].to(device),
            encoded["ep_square"][start:end].to(device),
        )
        with torch.inference_mode(), autocast("cuda", dtype=torch.bfloat16):
            features[start:end] = model.chess_cnn(boards)
    return features


def summarize(masked_logits: torch.Tensor, labels: torch.Tensor, plies: torch.Tensor) -> dict[str, dict[str, float | int]]:
    nll = F.cross_entropy(masked_logits, labels, reduction="none")
    top3 = masked_logits.topk(min(3, masked_logits.shape[-1]), dim=-1).indices
    top1_hit = (top3[:, 0] == labels).float()
    top3_hit = (top3 == labels.unsqueeze(1)).any(dim=1).float()
    out: dict[str, dict[str, float | int]] = {}
    for name, cond in (
        ("overall", torch.ones(labels.shape[0], dtype=torch.bool, device=labels.device)),
        ("ply_11_30", plies <= 30),
        ("ply_31_plus", plies >= 31),
    ):
        count = int(cond.sum().item())
        if count == 0:
            out[name] = {"positions": 0, "top1": 0.0, "top3": 0.0, "perplexity": 0.0}
            continue
        mean_nll = float(nll[cond].mean().item())
        out[name] = {
            "positions": count,
            "top1": float(top1_hit[cond].mean().item()),
            "top3": float(top3_hit[cond].mean().item()),
            "perplexity": float(math.exp(mean_nll)),
        }
    return out


def batched_logits(
    model: nn.Module,
    features: torch.Tensor,
    elo_index: int,
    batch_size: int,
) -> torch.Tensor:
    chunks = []
    for start in range(0, features.shape[0], batch_size):
        end = min(features.shape[0], start + batch_size)
        with torch.inference_mode(), autocast("cuda", dtype=torch.bfloat16):
            chunks.append(move_logits(model, features[start:end], elo_index).float())
    return torch.cat(chunks, dim=0)


def masked_from_logits(
    logits: torch.Tensor,
    legal_index: torch.Tensor,
    n_legal: torch.Tensor,
    vocab: int,
) -> torch.Tensor:
    return logits.masked_fill(~legal_mask(legal_index, n_legal, vocab), float("-inf"))


def macro_top1(players: list[dict[str, Any]], beta: float, prefix: int, mode: str) -> tuple[float, float]:
    top1 = []
    perplexity = []
    for player in players:
        bucket = player["by_prefix"][str(prefix)]["by_beta"][str(beta)][mode]["overall"]
        top1.append(bucket["top1"])
        perplexity.append(bucket["perplexity"])
    return sum(top1) / len(top1), sum(perplexity) / len(perplexity)


def run_player(
    model: nn.Module,
    lora_modules: list[LoRALinear],
    dataset: Dataset,
    move_to_index: dict[str, int],
    vocab: int,
    player_id: str,
    device: torch.device,
    force: bool,
) -> dict[str, Any]:
    PLAYER_DIR.mkdir(parents=True, exist_ok=True)
    destination = PLAYER_DIR / f"{player_id}.json"
    if destination.exists() and not force:
        cached = json.loads(destination.read_text(encoding="utf-8"))
        if cached.get("schedule_version") == SCHEDULE_VERSION:
            print(f"[cache] {player_id}", flush=True)
            return cached

    started = time.time()
    encoded = load_encoded(player_id, dataset, move_to_index, vocab)
    raw_elo = int(encoded["player_elo"])
    elo_index = map_to_category(raw_elo, create_elo_dict())
    train = encoded["train"]
    test = encoded["test"]
    print(f"[encode] {player_id} elo={raw_elo} train={train['labels'].shape[0]} test={test['labels'].shape[0]}", flush=True)

    model.eval()
    set_lora_train(lora_modules, False)
    reset_lora(lora_modules)
    train_features = cnn_features(model, train, device)
    test_features = cnn_features(model, test, device)

    # Same CNN activation must take the cached head path and the full forward to the same logits.
    sample_board = decode_boards(
        train["squares"][:1].to(device),
        train["turn"][:1].to(device),
        train["castling"][:1].to(device),
        train["ep_square"][:1].to(device),
    )
    elo_tensor = torch.tensor([elo_index], device=device)
    with torch.inference_mode(), autocast("cuda", dtype=torch.bfloat16):
        live_features = model.chess_cnn(sample_board)
        full = model(sample_board, elo_tensor, elo_tensor)[0].float()
        cached = move_logits(model, live_features, elo_index).float()
    if not torch.equal(full, cached):
        raise RuntimeError(f"Cached head path diverged from full forward (max {(full - cached).abs().max().item():.4f})")

    train_legal = train["legal_index"].to(device)
    train_nlegal = train["n_legal"].to(device)
    train_labels = train["labels"].to(device, dtype=torch.long)
    test_legal = test["legal_index"].to(device)
    test_nlegal = test["n_legal"].to(device)
    test_labels = test["labels"].to(device, dtype=torch.long)
    test_plies = test["plies"].to(device, dtype=torch.long)
    n_train = int(train_labels.shape[0])

    stock_logits = batched_logits(model, train_features, elo_index, 512)
    stock_masked = masked_from_logits(stock_logits, train_legal, train_nlegal, vocab)
    ref_losses = F.cross_entropy(stock_masked, train_labels, reduction="none")
    stock_log_probs = F.log_softmax(stock_masked, dim=-1)
    width = train_legal.shape[1]
    valid = torch.arange(width, device=device).unsqueeze(0) < train_nlegal.unsqueeze(1)
    gathered_log = stock_log_probs.gather(1, train_legal.long().clamp(max=vocab - 1))
    gathered_log = torch.where(valid, gathered_log, torch.zeros_like(gathered_log))
    gathered_p = torch.where(valid, gathered_log.exp(), torch.zeros_like(gathered_log))
    ref_probs = gathered_p.to(torch.float16)
    ref_entropy = -(gathered_p * gathered_log).sum(dim=-1)
    del stock_logits, stock_masked, stock_log_probs, gathered_log, gathered_p

    test_stock = masked_from_logits(batched_logits(model, test_features, elo_index, 512), test_legal, test_nlegal, vocab)
    stock_metrics = summarize(test_stock, test_labels, test_plies)
    del test_stock

    def eval_split(features: torch.Tensor, legal_index: torch.Tensor, n_legal: torch.Tensor, labels: torch.Tensor, start: int, end: int) -> float:
        total = 0.0
        with torch.inference_mode():
            for cursor in range(start, end, 512):
                stop = min(end, cursor + 512)
                with autocast("cuda", dtype=torch.bfloat16):
                    logits = move_logits(model, features[cursor:stop], elo_index)
                masked = masked_from_logits(logits.float(), legal_index[cursor:stop], n_legal[cursor:stop], vocab)
                total += float(F.cross_entropy(masked, labels[cursor:stop], reduction="sum").item())
        return total / max(1, end - start)

    def eval_test() -> dict[str, dict[str, float | int]]:
        logits = batched_logits(model, test_features, elo_index, 512)
        masked = masked_from_logits(logits, test_legal, test_nlegal, vocab)
        return summarize(masked, test_labels, test_plies)

    by_prefix: dict[str, Any] = {}
    lora_params = [parameter for module in lora_modules for parameter in (module.lora_A, module.lora_B)]
    for prefix in PREFIXES:
        avail = min(prefix, n_train)
        val_n = min(2048, max(120, int(round(avail * 0.10))))
        fit_n = avail - val_n
        val_start, val_end = fit_n, avail
        stock_val_nll = float(ref_losses[val_start:val_end].mean().item())
        schedule = SCHEDULE[prefix]
        steps_per_epoch = math.ceil(fit_n / schedule["bs"])
        half_step = max(1, steps_per_epoch // 2)
        eval_half = prefix >= 100000
        by_beta: dict[str, Any] = {}
        for beta in BETAS:
            beta_started = time.time()
            seed_everything(1042 + prefix)
            reset_lora(lora_modules)
            set_lora_train(lora_modules, False)
            total_steps = max(1, schedule["epochs"] * steps_per_epoch)
            optimizer = torch.optim.AdamW(lora_params, lr=schedule["lr"], weight_decay=0.01)
            scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=total_steps)
            best_state = lora_state(lora_modules)
            best_val = stock_val_nll
            best_epoch = 0.0
            final_val_nll = stock_val_nll
            for epoch in range(1, schedule["epochs"] + 1):
                set_lora_train(lora_modules, True)
                permutation = torch.randperm(fit_n, device=device)
                for step, start in enumerate(range(0, fit_n, schedule["bs"]), start=1):
                    index = permutation[start : start + schedule["bs"]]
                    optimizer.zero_grad(set_to_none=True)
                    with autocast("cuda", dtype=torch.bfloat16):
                        logits = move_logits(model, train_features[index], elo_index)
                    masked = masked_from_logits(logits.float(), train_legal[index], train_nlegal[index], vocab)
                    loss = F.cross_entropy(masked, train_labels[index])
                    if beta > 0:
                        log_probs = F.log_softmax(masked, dim=-1)
                        valid_rows = torch.arange(train_legal.shape[1], device=device).unsqueeze(0) < train_nlegal[index].unsqueeze(1)
                        gathered = log_probs.gather(1, train_legal[index].long().clamp(max=vocab - 1))
                        gathered = torch.where(valid_rows, gathered, torch.zeros_like(gathered))
                        ref_p = ref_probs[index].float()
                        kl_loss = (-(ref_p * gathered).sum(dim=-1) - ref_entropy[index]).mean()
                        loss = loss + beta * kl_loss
                    loss.backward()
                    torch.nn.utils.clip_grad_norm_(lora_params, 1.0)
                    optimizer.step()
                    scheduler.step()
                    if eval_half and step == half_step:
                        set_lora_train(lora_modules, False)
                        current = eval_split(train_features, train_legal, train_nlegal, train_labels, val_start, val_end)
                        if current < best_val:
                            best_val = current
                            best_epoch = epoch - 0.5
                            best_state = lora_state(lora_modules)
                        set_lora_train(lora_modules, True)
                if epoch % schedule["eval_every"] == 0 or epoch == schedule["epochs"]:
                    set_lora_train(lora_modules, False)
                    current = eval_split(train_features, train_legal, train_nlegal, train_labels, val_start, val_end)
                    final_val_nll = current
                    if current < best_val:
                        best_val = current
                        best_epoch = float(epoch)
                        best_state = lora_state(lora_modules)
            set_lora_train(lora_modules, False)
            final_metrics = eval_test()
            if best_epoch == float(schedule["epochs"]):
                selected = final_metrics
            elif best_epoch == 0.0:
                selected = stock_metrics
            else:
                load_lora_state(lora_modules, best_state)
                selected = eval_test()
            by_beta[str(beta)] = {
                "beta": beta,
                "sec": round(time.time() - beta_started, 2),
                "best_epoch": best_epoch,
                "fell_back_to_stock": best_epoch == 0.0,
                "best_val_ppl": round(math.exp(best_val), 4),
                "final_val_ppl": round(math.exp(final_val_nll), 4),
                "val_selected": selected,
                "final_epoch": final_metrics,
            }
        by_prefix[str(prefix)] = {
            "avail_train": avail,
            "fit_n": fit_n,
            "val_n": val_n,
            "stock_val_ppl": round(math.exp(stock_val_nll), 4),
            "by_beta": by_beta,
        }
        b0 = by_beta["0.0"]["val_selected"]["overall"]
        b02 = by_beta["0.2"]["val_selected"]["overall"]
        print(
            f"  M={prefix:<6} val β0 {b0['top1']*100:.2f}%/{b0['perplexity']:.3f}  "
            f"β0.2 {b02['top1']*100:.2f}%/{b02['perplexity']:.3f}",
            flush=True,
        )

    trainable = sum(parameter.numel() for parameter in lora_params)
    result = {
        "schedule_version": SCHEDULE_VERSION,
        "model": "maia2",
        "player_id": player_id,
        "player_elo": raw_elo,
        "elo_category": elo_index,
        "lora_targets": list(LORA_TARGETS),
        "lora_trainable_params": trainable,
        "train_total": n_train,
        "test_total": int(test_labels.shape[0]),
        "prefixes": PREFIXES,
        "betas": BETAS,
        "total_sec": round(time.time() - started, 2),
        "stock": stock_metrics,
        "by_prefix": by_prefix,
    }
    temporary = destination.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(result), encoding="utf-8")
    temporary.replace(destination)
    stock = stock_metrics["overall"]
    full = by_prefix["100000"]["by_beta"]["0.0"]["val_selected"]["overall"]
    print(
        f"[done] {player_id} {result['total_sec']:.0f}s  stock {stock['top1']*100:.2f}%/{stock['perplexity']:.3f}  "
        f"M=100k β0 {full['top1']*100:.2f}%/{full['perplexity']:.3f}",
        flush=True,
    )
    del train_features, test_features, ref_losses, ref_probs, ref_entropy
    torch.cuda.empty_cache()
    return result


def write_bundle(path: Path, players: list[dict[str, Any]], kind: str) -> None:
    payload = {
        "schedule_version": SCHEDULE_VERSION,
        "model": "maia2",
        "kind": kind,
        "prefixes": PREFIXES,
        "betas": BETAS,
        "prototype_m100k_top1": PROTOTYPE_M100K_TOP1,
        "prototype_m100k_perplexity": PROTOTYPE_M100K_PPL,
        "players": players,
    }
    path.write_text(json.dumps(payload), encoding="utf-8")


def beats_prototype(players: list[dict[str, Any]]) -> tuple[bool, str]:
    lines = []
    beaten = False
    for beta in BETAS:
        for mode in ("val_selected", "final_epoch"):
            top1, perplexity = macro_top1(players, beta, 100000, mode)
            win = top1 > PROTOTYPE_M100K_TOP1
            beaten = beaten or (mode == "val_selected" and win)
            lines.append(
                f"β={beta:.2f} {mode}: {top1*100:.2f}% / {perplexity:.4f}  "
                f"vs Prototype {PROTOTYPE_M100K_TOP1*100:.2f}% / {PROTOTYPE_M100K_PPL:.4f}  "
                f"top-1 {'higher' if win else 'not higher'}"
            )
    return beaten, "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--max-players", type=int, default=0, help="Stop the pilot after this many players. Skips the 110 continuation.")
    parser.add_argument("--full-only", action="store_true")
    args = parser.parse_args()
    if not torch.cuda.is_available():
        raise SystemExit("CUDA is not available")
    device = torch.device("cuda")
    torch.backends.cuda.matmul.allow_tf32 = True
    torch.backends.cudnn.allow_tf32 = True
    dataset = Dataset(DATA_ROOT)
    players = list(dataset.players)
    pilot_ids = [players[index] for index in range(0, len(players), 10)]
    if args.max_players:
        pilot_ids = pilot_ids[: args.max_players]
    moves = get_all_possible_moves()
    move_to_index = {move: index for index, move in enumerate(moves)}
    vocab = len(moves)
    model = load_maia2(CHECKPOINT, device)
    model.eval()
    for parameter in model.parameters():
        parameter.requires_grad_(False)
    lora_modules = attach_lora(model)
    for parameter in model.parameters():
        parameter.requires_grad_(False)
    for module in lora_modules:
        module.lora_A.requires_grad_(True)
        module.lora_B.requires_grad_(True)
    trainable = sum(module.lora_A.numel() + module.lora_B.numel() for module in lora_modules)
    print(f"Maia-2 LoRA params {trainable} ({trainable * 2 / 1024:.1f} KB fp16) on {torch.cuda.get_device_name(0)}", flush=True)

    if not args.full_only:
        pilot_results = [
            run_player(model, lora_modules, dataset, move_to_index, vocab, player_id, device, args.force)
            for player_id in pilot_ids
        ]
        RESULTS_DIR.mkdir(parents=True, exist_ok=True)
        write_bundle(RESULTS_DIR / "maia2-lora-pilot-11p.json", pilot_results, "pilot")
        won, report = beats_prototype(pilot_results)
        print(report, flush=True)
        if args.max_players:
            print("Smoke limit set; not continuing to 110.", flush=True)
            return
        if not won:
            print("Pilot val-selected top-1 does not beat Maia4All-Prototype at M=100k. Stopping before the 110-player run.", flush=True)
            return
        print("Pilot beats Maia4All-Prototype on val-selected M=100k top-1. Continuing to all 110 players.", flush=True)

    full_results = [
        run_player(model, lora_modules, dataset, move_to_index, vocab, player_id, device, args.force) for player_id in players
    ]
    write_bundle(RESULTS_DIR / "maia2-lora-full-110.json", full_results, "full")
    _, report = beats_prototype(full_results)
    print("FULL 110\n" + report, flush=True)


if __name__ == "__main__":
    main()
