"""Large-scale Maia-3 personalization benchmark on the official Maia4All 110-player unseen cohort.

Evaluates Stock Maia-3, PersonalEmb (128-dim self_elo vector), KL-LoRA r=8 (beta_kl=0.20),
and + Book (EloTwin Bayesian Opening Tree on plies 11-30) across all 5 Maia4All regimes:
  - Table 1: M in {800, 2000, 8000, 20000}
  - Table 2: M = 100,000 (Skilled <1600, Advanced 1600-1999, Master >=2000, Overall)

Features:
  - Reads pre-packed GPU-ready tensors from `/cache/maia4all-unseen-packed/{pid}.pt`
  - Keeps player tensors (~25 MB) + cached exact Stock legal-move reference probs (~18 MB)
    resident in L40S VRAM for zero CPU bottleneck and ~40% faster KL-LoRA training
  - Strict zero-leakage chronological internal validation split inside each M prefix
  - Per-player JSON checkpointing to `/cache/maia4all-110-results/{model}/{pid}.json`
    so runs are 100% resumable and no work is ever lost

Usage:
    # 11-player pilot (1 per Elo bin) on 23m & 79m:
    pnpm modal run benchmarks/maia4all-110/bench_maia4all_110.py --mode pilot --models 23m,79m

    # Full 110-player run on 23m:
    pnpm modal run benchmarks/maia4all-110/bench_maia4all_110.py --mode full --models 23m

    # Full 110-player run on 79m:
    pnpm modal run benchmarks/maia4all-110/bench_maia4all_110.py --mode full --models 79m
"""

from __future__ import annotations

import json
import math
import time
from pathlib import Path
from typing import Any

import modal

APP_NAME = "elotwin-maia4all-110-bench"
VOLUME_NAME = "elotwin-bench-cache"
CACHE_MOUNT = "/cache"
UNSEEN_DIR = f"{CACHE_MOUNT}/maia4all-unseen"
PACKED_DIR = f"{CACHE_MOUNT}/maia4all-unseen-packed"
RESULTS_DIR = f"{CACHE_MOUNT}/maia4all-110-results"

PREFIXES = [800, 2000, 8000, 20000, 100000]
NUM_MOVES = 4352
L40S_USD_PER_HOUR = 1.95
SCHEDULE_VERSION = "v2_calibrated"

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


@app.function(image=image, volumes={CACHE_MOUNT: volume}, timeout=300)
def prepare_run(models: list[str]) -> dict[str, Any]:
    """Ensure Maia-3 checkpoints are cached and return ordered player list + Elo map."""
    from maia3.model_registry import resolve_checkpoint_path, resolve_model_spec

    volume.reload()
    for m in models:
        spec = resolve_model_spec(m)
        ckpt = resolve_checkpoint_path(spec, cache_dir=f"{CACHE_MOUNT}/hf")
        print(f"Checkpoint cached: {m} -> {ckpt}", flush=True)

    manifest = json.loads((Path(UNSEEN_DIR) / "manifest.json").read_text(encoding="utf-8"))
    players = [str(p) for p in manifest["players"]]
    player_elos = manifest.get("player_elos", {})
    if not player_elos and "player_metadata" in manifest:
        player_elos = {p: int(manifest["player_metadata"][p]["elo"]) for p in players}
    volume.commit()
    return {
        "players": players,
        "player_elos": {p: int(player_elos[p]) for p in players},
    }


@app.function(
    image=image,
    gpu="L40S",
    volumes={CACHE_MOUNT: volume},
    timeout=1800,
    max_containers=30,
)
def run_player_benchmark(
    model_alias: str,
    player_id: str,
    prefixes: list[int],
    lora_100k_epochs: int = 2,
    pilot_epoch_trace: bool = False,
    force: bool = False,
) -> dict[str, Any]:
    """Run Stock, PersonalEmb, KL-LoRA r=8, and + Book across all M prefixes for 1 player."""
    from types import SimpleNamespace

    import chess
    import numpy as np
    import torch
    import torch.nn as nn
    import torch.nn.functional as F
    from peft import LoraConfig, get_peft_model
    from torch.amp import autocast

    from maia3.model_registry import resolve_checkpoint_path, resolve_model_spec
    from maia3.models import MAIA3Model
    from maia3.utils import seed_everything

    t_start = time.time()
    volume.reload()

    # Check checkpoint cache first
    out_dir = Path(RESULTS_DIR) / model_alias
    out_dir.mkdir(parents=True, exist_ok=True)
    ckpt_json_path = out_dir / f"{player_id}.json"
    if ckpt_json_path.exists() and not force and not pilot_epoch_trace:
        cached = json.loads(ckpt_json_path.read_text(encoding="utf-8"))
        cached_prefixes = [int(k) for k in cached.get("by_prefix", {}).keys()]
        if (
            cached.get("schedule_version") == SCHEDULE_VERSION
            and cached.get("lora_100k_epochs") == lora_100k_epochs
            and all(p in cached_prefixes for p in prefixes)
        ):
            return cached

    seed_everything(42)
    device = torch.device("cuda:0")
    torch.set_float32_matmul_precision("high")

    # ---- Load packed player tensors straight onto GPU ----
    t_load = time.time()
    packed = torch.load(Path(PACKED_DIR) / f"{player_id}.pt", map_location="cpu", weights_only=False)
    raw_elo = int(packed["player_elo"])
    elo_clamped = max(600, min(2600, raw_elo))

    tr = packed["train"]
    te = packed["test"]
    n_train_total = int(tr["labels"].numel())
    n_test = int(te["labels"].numel())

    # Move compact tensors to GPU VRAM (~25 MB total!)
    tr_squares = tr["squares"].to(device)               # (N_tr, 64) uint8
    tr_legal = tr["legal_padded"].to(device)            # (N_tr, L_tr) int16
    tr_labels = tr["labels"].to(device, dtype=torch.long)  # (N_tr,) long

    te_squares = te["squares"].to(device)               # (2048, 64) uint8
    te_legal = te["legal_padded"].to(device)            # (2048, L_te) int16
    te_labels = te["labels"].to(device, dtype=torch.long)  # (2048,) long
    te_plies = te["plies"].numpy()                      # (2048,) int16

    tr_book_idx = tr["book_indices"].numpy()
    tr_book_keys = tr["book_keys"]
    tr_labels_cpu = tr["labels"].numpy()

    te_book_idx = te["book_indices"].numpy()
    te_book_keys = te["book_keys"]
    te_book_map: dict[int, str] = {int(idx): key for idx, key in zip(te_book_idx, te_book_keys)}

    piece_codes = torch.arange(1, 13, device=device, dtype=torch.uint8).view(1, 1, 12)

    def decode_tokens(sq_batch: torch.Tensor, dtype: torch.dtype = torch.bfloat16) -> torch.Tensor:
        return (sq_batch.unsqueeze(-1) == piece_codes).to(dtype).repeat(1, 1, 8)

    def decode_mask(leg_batch: torch.Tensor) -> torch.Tensor:
        bsz = leg_batch.size(0)
        mask = torch.zeros((bsz, NUM_MOVES + 1), dtype=torch.bool, device=device)
        mask.scatter_(1, leg_batch.long(), True)
        return mask[:, :NUM_MOVES]

    # Precompute full test legal masks once (2048 x 4352 = 8.9 MB)
    te_masks = decode_mask(te_legal)
    load_sec = time.time() - t_load

    # ---- Load Maia-3 base model ----
    spec = resolve_model_spec(model_alias)
    cfg = SimpleNamespace(**spec.config)
    ckpt_path = resolve_checkpoint_path(spec, cache_dir=f"{CACHE_MOUNT}/hf")

    def load_maia3_state() -> dict[str, torch.Tensor]:
        ckpt = torch.load(ckpt_path, map_location=device, weights_only=True)
        sd = ckpt["model_state_dict"] if isinstance(ckpt, dict) and "model_state_dict" in ckpt else ckpt
        return {k.replace("smolgen", "gab"): v for k, v in sd.items()}

    state_dict = load_maia3_state()
    base_model = MAIA3Model(cfg).to(device)
    base_model.load_state_dict(state_dict, strict=False)
    base_model.to(torch.bfloat16)
    base_model.eval()
    for p in base_model.parameters():
        p.requires_grad_(False)

    # Precompute rank7/rank8 indices for PersonalEmb forward
    rank7_indices = [chess.square(file, 6) for file in range(8)]
    rank8_indices = [chess.square(file, 7) for file in range(8)]
    inv_sqrt_head = 1.0 / math.sqrt(cfg.head_hid_dim)
    sqrt_head = math.sqrt(cfg.head_hid_dim)

    def forward_with_custom_self_emb(
        model: MAIA3Model,
        tokens_bf16: torch.Tensor,
        self_emb_vec: torch.Tensor,
        oppo_emb_vec: torch.Tensor,
    ) -> torch.Tensor:
        bsz = tokens_bf16.size(0)
        self_embs = self_emb_vec.to(tokens_bf16.dtype).view(1, 1, -1).expand(bsz, 64, -1)
        oppo_embs = oppo_emb_vec.to(tokens_bf16.dtype).view(1, 1, -1).expand(bsz, 64, -1)
        embs = torch.cat([tokens_bf16, self_embs, oppo_embs], dim=-1)
        x = model.token_projection(embs)
        if hasattr(model, "abs_pe"):
            x = model.abs_pe(x)
        x = model.transformer(x)

        sq_from = model.proj_sq_from(x[:, :64, :])
        sq_to = model.proj_sq_to(x[:, :64, :])
        scores_base = torch.einsum("bid,bjd->bij", sq_from, sq_to) * inv_sqrt_head
        scores_flat = scores_base.reshape(bsz, 64 * 64)

        rank8_features = sq_to[:, rank8_indices, :]
        promo_biases = model.promo_bias_proj(rank8_features) * sqrt_head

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

    with torch.no_grad():
        e_init = base_model.interpolate_elo(torch.tensor([elo_clamped], dtype=torch.long, device=device))[0].detach().float().clone()
        oppo_emb_fixed = e_init.to(torch.bfloat16)

    # ---- EloTwin Bayesian Opening Tree helpers ----
    def compute_bayesian_alpha(target_elo: int) -> float:
        t = max(0.0, min(1.0, (target_elo - 800.0) / 1400.0))
        return 4.5 - t * 2.5

    alpha_book = compute_bayesian_alpha(elo_clamped)

    def build_book_for_prefix(avail: int) -> dict[str, tuple[float, dict[int, float]]]:
        """Build opening tree strictly from train[:avail] positions with ply <= 30."""
        tree: dict[str, list[Any]] = {}
        for pos_i, key in zip(tr_book_idx, tr_book_keys):
            if pos_i >= avail:
                break
            m_idx = int(tr_labels_cpu[pos_i])
            node = tree.get(key)
            if node is None:
                tree[key] = [1.0, {m_idx: 1.0}]
            else:
                node[0] += 1.0
                counts = node[1]
                counts[m_idx] = counts.get(m_idx, 0.0) + 1.0
        return {k: (v[0], v[1]) for k, v in tree.items()}

    # ---- Exact test evaluation (with & without Bayesian Opening Tree) ----
    te_ply_le30 = torch.from_numpy(te_plies <= 30).to(device)
    te_ply_gt30 = ~te_ply_le30

    def summarize_buckets(
        masked_logits: torch.Tensor,
        labels: torch.Tensor,
    ) -> dict[str, dict[str, float | int]]:
        """Exact Maia4All metrics (top1, top3, exact cross-entropy NLL & perplexity)."""
        out: dict[str, dict[str, float | int]] = {}
        top3 = torch.topk(masked_logits, k=3, dim=-1).indices
        is_t1 = top3[:, 0] == labels
        is_t3 = (top3 == labels.unsqueeze(1)).any(dim=1)
        losses = F.cross_entropy(masked_logits, labels, reduction="none").double()

        for name, sel in (
            ("overall", None),
            ("ply_11_30", te_ply_le30),
            ("ply_31_plus", te_ply_gt30),
        ):
            if sel is None:
                n = int(labels.numel())
                c1 = int(is_t1.sum().item())
                c3 = int(is_t3.sum().item())
                nll = float(losses.sum().item())
            else:
                n = int(sel.sum().item())
                c1 = int(is_t1[sel].sum().item())
                c3 = int(is_t3[sel].sum().item())
                nll = float(losses[sel].sum().item())
            out[name] = {
                "positions": n,
                "top1": c1 / n if n else 0.0,
                "top3": c3 / n if n else 0.0,
                "nll": nll,
                "perplexity": math.exp(nll / n) if n else 0.0,
            }
        return out

    def eval_test_logits(logits_fn, batch_size: int = 512) -> torch.Tensor:
        all_masked = torch.empty((n_test, NUM_MOVES), dtype=torch.float32, device=device)
        with torch.inference_mode():
            for s in range(0, n_test, batch_size):
                e = min(n_test, s + batch_size)
                tok = decode_tokens(te_squares[s:e], torch.bfloat16)
                elos = torch.full((e - s,), elo_clamped, dtype=torch.long, device=device)
                with autocast("cuda", dtype=torch.bfloat16):
                    logits = logits_fn(tok, elos)
                all_masked[s:e] = logits.float().masked_fill(~te_masks[s:e], float("-inf"))
        return all_masked

    def apply_book_to_logits(
        masked_logits: torch.Tensor,
        book: dict[str, tuple[float, dict[int, float]]],
    ) -> tuple[dict[str, dict[str, float | int]], dict[str, float]]:
        """Blend neural softmax probabilities with Bayesian Opening Tree on matched ply<=30 positions."""
        probs_cpu = torch.softmax(masked_logits, dim=-1).cpu()
        masks_cpu = te_masks.cpu()
        labels_cpu = te_labels.cpu().numpy()

        # Start from raw log-probs & probs, override only book-matched rows
        hits = 0
        # Compute stats directly on CPU for matched rows, reuse raw for unmatched
        blended_probs = probs_cpu.clone()
        for j, key in te_book_map.items():
            node = book.get(key)
            if node is None or node[0] < 0.25:
                continue
            hits += 1
            n_w, counts = node
            row = blended_probs[j]
            row.mul_(alpha_book / (n_w + alpha_book))
            inv_denom = 1.0 / (n_w + alpha_book)
            legal_row = masks_cpu[j]
            for m_idx, cnt in counts.items():
                if legal_row[m_idx]:
                    row[m_idx] += cnt * inv_denom
            # Re-normalize over legal moves in case of rare hash/en-passant discrepancy
            row_sum = float(row.sum().item())
            if row_sum > 0:
                row.div_(row_sum)

        # Convert blended_probs to exact log-space masked logits for identical metric computation
        blended_log = torch.where(
            masks_cpu,
            torch.log(blended_probs.clamp_min(1e-12)),
            torch.full_like(blended_probs, float("-inf")),
        ).to(device)
        metrics = summarize_buckets(blended_log, te_labels)
        ply_le30_n = int(te_ply_le30.sum().item())
        hit_info = {
            "hits": hits,
            "hit_rate_overall": hits / n_test,
            "hit_rate_ply_11_30": hits / max(1, ply_le30_n),
        }
        return metrics, hit_info

    # =========================================================================
    # 1) ONE-TIME STOCK PASS: test evaluation + cached exact ref_probs on train
    # =========================================================================
    t_ref = time.time()
    stock_fn = lambda tok, elos: base_model(tok, elos, elos)[0]
    stock_test_logits = eval_test_logits(stock_fn)
    stock_metrics = summarize_buckets(stock_test_logits, te_labels)

    # Cache exact Stock probabilities at legal moves for all train[:max_prefix] positions
    max_avail = min(max(prefixes), n_train_total)
    L_tr = int(tr_legal.shape[1])
    ref_legal_probs = torch.empty((max_avail, L_tr), dtype=torch.float16, device=device)
    ref_entropies = torch.empty((max_avail,), dtype=torch.float32, device=device)
    ref_losses = torch.empty((max_avail,), dtype=torch.float32, device=device)

    with torch.inference_mode():
        ref_bs = 1024
        for s in range(0, max_avail, ref_bs):
            e = min(max_avail, s + ref_bs)
            tok = decode_tokens(tr_squares[s:e], torch.bfloat16)
            leg_idx = tr_legal[s:e].long()
            mask = decode_mask(tr_legal[s:e])
            elos = torch.full((e - s,), elo_clamped, dtype=torch.long, device=device)
            with autocast("cuda", dtype=torch.bfloat16):
                logits = base_model(tok, elos, elos)[0]
            masked = logits.float().masked_fill(~mask, float("-inf"))
            ref_losses[s:e] = F.cross_entropy(masked, tr_labels[s:e], reduction="none")
            probs = torch.softmax(masked, dim=-1)
            probs_pad = F.pad(probs, (0, 1), value=0.0)
            p_leg = probs_pad.gather(1, leg_idx)  # (B, L_tr), 0 at padding
            ref_legal_probs[s:e] = p_leg.to(torch.float16)
            # Exact entropy H(p_stock) = -sum p log p
            ref_entropies[s:e] = -(p_leg * torch.log(p_leg.clamp_min(1e-12))).sum(dim=-1)

    ref_pass_sec = time.time() - t_ref

    # ---- Build reusable LoRA model once (reset adapter weights per M prefix) ----
    lora_base = MAIA3Model(cfg).to(device)
    lora_base.load_state_dict(state_dict, strict=False)
    lora_base.to(torch.bfloat16)
    lora_base.eval()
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
    # Keep LoRA adapter parameters in fp32 for accurate AdamW updates under bf16 autocast
    lora_params: list[nn.Parameter] = []
    for name, p in lora_model.named_parameters():
        if p.requires_grad:
            p.data = p.data.float()
            lora_params.append(p)
    lora_trainable_params = sum(p.numel() for p in lora_params)

    def reset_lora_weights() -> None:
        for module in lora_model.modules():
            if hasattr(module, "lora_A") and hasattr(module, "lora_B"):
                for adapter_name in module.lora_A:
                    nn.init.kaiming_uniform_(module.lora_A[adapter_name].weight, a=math.sqrt(5))
                    nn.init.zeros_(module.lora_B[adapter_name].weight)

    def eval_val_nll(logits_fn, val_start: int, val_end: int, batch_size: int = 512) -> float:
        total_nll = 0.0
        n_v = val_end - val_start
        with torch.inference_mode():
            for s in range(val_start, val_end, batch_size):
                e = min(val_end, s + batch_size)
                tok = decode_tokens(tr_squares[s:e], torch.bfloat16)
                mask = decode_mask(tr_legal[s:e])
                elos = torch.full((e - s,), elo_clamped, dtype=torch.long, device=device)
                with autocast("cuda", dtype=torch.bfloat16):
                    logits = logits_fn(tok, elos)
                masked = logits.float().masked_fill(~mask, float("-inf"))
                total_nll += float(F.cross_entropy(masked, tr_labels[s:e], reduction="sum").item())
        return total_nll / max(1, n_v)

    # Hyperparameter schedule per M (calibrated from 11-player pilot for full convergence & cost)
    # On 79m, cap PersonalEmb (128 floats) at <=100 Adam steps so full 5-regime 110-player sweep stays ~$12.50.
    if model_alias == "79m":
        EMB_SCHEDULE = {
            800: {"epochs": 12, "bs": 512, "eval_every": 3, "lr": 0.012, "max_steps": None},
            2000: {"epochs": 10, "bs": 512, "eval_every": 2, "lr": 0.012, "max_steps": None},
            8000: {"epochs": 4, "bs": 512, "eval_every": 2, "lr": 0.02, "max_steps": None},
            20000: {"epochs": 2, "bs": 512, "eval_every": 1, "lr": 0.02, "max_steps": None},
            100000: {"epochs": 1, "bs": 512, "eval_every": 1, "lr": 0.02, "max_steps": 100},
        }
    else:
        EMB_SCHEDULE = {
            800: {"epochs": 12, "bs": 512, "eval_every": 3, "lr": 0.012, "max_steps": None},
            2000: {"epochs": 10, "bs": 512, "eval_every": 2, "lr": 0.012, "max_steps": None},
            8000: {"epochs": 6, "bs": 512, "eval_every": 2, "lr": 0.015, "max_steps": None},
            20000: {"epochs": 3, "bs": 512, "eval_every": 1, "lr": 0.015, "max_steps": None},
            100000: {"epochs": 1, "bs": 512, "eval_every": 1, "lr": 0.015, "max_steps": None},
        }
    LORA_SCHEDULE = {
        800: {"epochs": 8, "bs": 256, "eval_every": 2, "lr": 3e-4},
        2000: {"epochs": 6, "bs": 256, "eval_every": 2, "lr": 3e-4},
        8000: {"epochs": 5, "bs": 256, "eval_every": 1, "lr": 3e-4},
        20000: {"epochs": 3, "bs": 256, "eval_every": 1, "lr": 3e-4},
        100000: {"epochs": lora_100k_epochs, "bs": 256, "eval_every": 1, "lr": 3e-4},
    }
    BETA_KL = 0.20

    by_prefix: dict[str, Any] = {}

    for prefix in prefixes:
        avail = min(prefix, n_train_total)
        val_n = min(2048, max(120, int(round(avail * 0.10))))
        fit_n = avail - val_n
        val_start, val_end = fit_n, avail

        # Opening tree built strictly on train[:avail]
        book = build_book_for_prefix(avail)
        stock_book_metrics, book_hit_info = apply_book_to_logits(stock_test_logits, book)

        # Exact Stock val_nll from cached ref_losses (free!)
        stock_val_nll = float(ref_losses[val_start:val_end].mean().item())

        # =====================================================================
        # 2) PERSONAL EMBEDDING (128-dim self_elo vector, frozen backbone)
        # =====================================================================
        t_emb = time.time()
        es = EMB_SCHEDULE[prefix]
        seed_everything(42 + prefix)
        self_emb = nn.Parameter(e_init.clone())
        emb_opt = torch.optim.Adam([self_emb], lr=es["lr"])
        best_emb = e_init.clone()
        best_emb_val = stock_val_nll
        best_emb_ep = 0

        emb_bs = es["bs"]
        emb_max_steps = es.get("max_steps")
        emb_eval_half = prefix >= 100000
        emb_steps_per_ep = math.ceil(fit_n / emb_bs)
        if emb_max_steps is not None:
            emb_steps_per_ep = min(emb_steps_per_ep, emb_max_steps)
        emb_half_step = max(1, emb_steps_per_ep // 2)
        for ep in range(1, es["epochs"] + 1):
            perm = torch.randperm(fit_n, device=device)
            for emb_step, s in enumerate(range(0, fit_n, emb_bs), start=1):
                if emb_max_steps is not None and emb_step > emb_max_steps:
                    break
                idx = perm[s : s + emb_bs]
                tok = decode_tokens(tr_squares[idx], torch.bfloat16)
                mask = decode_mask(tr_legal[idx])
                lbl = tr_labels[idx]

                emb_opt.zero_grad(set_to_none=True)
                with autocast("cuda", dtype=torch.bfloat16):
                    logits = forward_with_custom_self_emb(base_model, tok, self_emb, oppo_emb_fixed)
                masked = logits.float().masked_fill(~mask, float("-inf"))
                loss = F.cross_entropy(masked, lbl) + 1e-3 * (self_emb - e_init).square().sum()
                loss.backward()
                emb_opt.step()

                if emb_eval_half and emb_step == emb_half_step:
                    cur_val = eval_val_nll(
                        lambda t, _e: forward_with_custom_self_emb(base_model, t, self_emb, oppo_emb_fixed),
                        val_start,
                        val_end,
                    )
                    if cur_val < best_emb_val:
                        best_emb_val = cur_val
                        best_emb = self_emb.detach().clone()
                        best_emb_ep = ep - 0.5

            if ep % es["eval_every"] == 0 or ep == es["epochs"]:
                cur_val = eval_val_nll(
                    lambda t, _e: forward_with_custom_self_emb(base_model, t, self_emb, oppo_emb_fixed),
                    val_start,
                    val_end,
                )
                if cur_val < best_emb_val:
                    best_emb_val = cur_val
                    best_emb = self_emb.detach().clone()
                    best_emb_ep = ep

        emb_sec = time.time() - t_emb
        emb_test_logits = eval_test_logits(
            lambda t, _e: forward_with_custom_self_emb(base_model, t, best_emb, oppo_emb_fixed)
        )
        emb_metrics = summarize_buckets(emb_test_logits, te_labels)
        emb_book_metrics, _ = apply_book_to_logits(emb_test_logits, book)

        # =====================================================================
        # 3) KL-REGULARIZED LoRA r=8 (using cached exact Stock ref_legal_probs)
        # =====================================================================
        t_lora = time.time()
        ls = LORA_SCHEDULE[prefix]
        seed_everything(1042 + prefix)
        reset_lora_weights()

        lora_bs = ls["bs"]
        lora_epochs = ls["epochs"]
        total_steps = max(1, lora_epochs * math.ceil(fit_n / lora_bs))
        lora_opt = torch.optim.AdamW(lora_params, lr=ls["lr"], weight_decay=0.01)
        scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(lora_opt, T_max=total_steps)

        best_lora_state = {k: v.detach().cpu().clone() for k, v in lora_model.state_dict().items() if "lora_" in k}
        best_lora_val = stock_val_nll
        best_lora_ep = 0.0
        epoch_trace: list[dict[str, Any]] = []

        # Sanity check: at step 0, KL divergence against cached Stock ref_probs must be ~0
        if prefix == prefixes[0]:
            lora_model.eval()
            with torch.inference_mode():
                s_idx = torch.arange(min(64, fit_n), device=device)
                tok0 = decode_tokens(tr_squares[s_idx], torch.bfloat16)
                mask0 = decode_mask(tr_legal[s_idx])
                elos0 = torch.full((s_idx.numel(),), elo_clamped, dtype=torch.long, device=device)
                with autocast("cuda", dtype=torch.bfloat16):
                    lg0 = lora_model(tok0, elos0, elos0)[0]
                m0 = lg0.float().masked_fill(~mask0, float("-inf"))
                lp0 = F.pad(F.log_softmax(m0, dim=-1), (0, 1), value=0.0)
                g0 = lp0.gather(1, tr_legal[s_idx].long())
                rp0 = ref_legal_probs[s_idx].float()
                kl0 = float((-(rp0 * g0).sum(dim=-1) - ref_entropies[s_idx]).mean().item())
                assert abs(kl0) < 0.02, f"Expected ~0 KL at step 0, got {kl0}"

        # For M=100,000 also evaluate mid-epoch (0.5, 1.5, ...) to catch exact validation optimum
        eval_half = prefix >= 100000
        steps_per_ep = math.ceil(fit_n / lora_bs)
        half_step = max(1, steps_per_ep // 2)

        for ep in range(1, lora_epochs + 1):
            lora_model.train()
            perm = torch.randperm(fit_n, device=device)
            for step_in_ep, s in enumerate(range(0, fit_n, lora_bs), start=1):
                idx = perm[s : s + lora_bs]
                tok = decode_tokens(tr_squares[idx], torch.bfloat16)
                leg_idx = tr_legal[idx].long()
                mask = decode_mask(tr_legal[idx])
                lbl = tr_labels[idx]
                elos = torch.full((idx.numel(),), elo_clamped, dtype=torch.long, device=device)

                lora_opt.zero_grad(set_to_none=True)
                with autocast("cuda", dtype=torch.bfloat16):
                    logits = lora_model(tok, elos, elos)[0]
                masked = logits.float().masked_fill(~mask, float("-inf"))
                ce_loss = F.cross_entropy(masked, lbl)

                # Exact KL(p_stock || p_lora) = -H(p_stock) - sum_m p_stock(m) log p_lora(m)
                log_p_pad = F.pad(F.log_softmax(masked, dim=-1), (0, 1), value=0.0)
                gathered_log_p = log_p_pad.gather(1, leg_idx)
                ref_p = ref_legal_probs[idx].float()
                kl_loss = (-(ref_p * gathered_log_p).sum(dim=-1) - ref_entropies[idx]).mean()

                loss = ce_loss + BETA_KL * kl_loss
                loss.backward()
                torch.nn.utils.clip_grad_norm_(lora_params, 1.0)
                lora_opt.step()
                scheduler.step()

                if eval_half and step_in_ep == half_step:
                    lora_model.eval()
                    cur_val = eval_val_nll(lambda t, e: lora_model(t, e, e)[0], val_start, val_end)
                    if cur_val < best_lora_val:
                        best_lora_val = cur_val
                        best_lora_state = {
                            k: v.detach().cpu().clone() for k, v in lora_model.state_dict().items() if "lora_" in k
                        }
                        best_lora_ep = ep - 0.5
                    lora_model.train()

            if ep % ls["eval_every"] == 0 or ep == lora_epochs:
                lora_model.eval()
                cur_val = eval_val_nll(lambda t, e: lora_model(t, e, e)[0], val_start, val_end)
                if cur_val < best_lora_val:
                    best_lora_val = cur_val
                    best_lora_state = {
                        k: v.detach().cpu().clone() for k, v in lora_model.state_dict().items() if "lora_" in k
                    }
                    best_lora_ep = float(ep)
                if pilot_epoch_trace and prefix == 100000:
                    tr_lg = eval_test_logits(lambda t, e: lora_model(t, e, e)[0])
                    tr_m = summarize_buckets(tr_lg, te_labels)["overall"]
                    epoch_trace.append(
                        {
                            "epoch": ep,
                            "elapsed_sec": round(time.time() - t_lora, 1),
                            "val_ppl": round(math.exp(cur_val), 4),
                            "test_top1": round(float(tr_m["top1"]), 4),
                            "test_ppl": round(float(tr_m["perplexity"]), 4),
                        }
                    )

        lora_model.load_state_dict(best_lora_state, strict=False)
        lora_model.eval()
        lora_sec = time.time() - t_lora

        lora_test_logits = eval_test_logits(lambda t, e: lora_model(t, e, e)[0])
        lora_metrics = summarize_buckets(lora_test_logits, te_labels)
        lora_book_metrics, _ = apply_book_to_logits(lora_test_logits, book)

        by_prefix[str(prefix)] = {
            "avail_train": avail,
            "fit_n": fit_n,
            "val_n": val_n,
            "stock_val_ppl": round(math.exp(stock_val_nll), 4),
            "emb_best_val_ppl": round(math.exp(best_emb_val), 4),
            "emb_best_epoch": best_emb_ep,
            "emb_sec": round(emb_sec, 2),
            "lora_best_val_ppl": round(math.exp(best_lora_val), 4),
            "lora_best_epoch": best_lora_ep,
            "lora_sec": round(lora_sec, 2),
            "book_hits": book_hit_info,
            "stock_book": stock_book_metrics,
            "personal_emb": emb_metrics,
            "personal_emb_book": emb_book_metrics,
            "kl_lora": lora_metrics,
            "kl_lora_book": lora_book_metrics,
        }
        if epoch_trace:
            by_prefix[str(prefix)]["pilot_epoch_trace"] = epoch_trace

    total_sec = time.time() - t_start
    result = {
        "schedule_version": SCHEDULE_VERSION,
        "model": model_alias,
        "player_id": player_id,
        "player_elo": raw_elo,
        "elo_clamped": elo_clamped,
        "lora_100k_epochs": lora_100k_epochs,
        "train_total": n_train_total,
        "test_total": n_test,
        "lora_trainable_params": int(lora_trainable_params),
        "timings": {
            "load_sec": round(load_sec, 2),
            "ref_pass_sec": round(ref_pass_sec, 2),
            "total_sec": round(total_sec, 2),
        },
        "stock": stock_metrics,
        "by_prefix": by_prefix,
    }

    # Atomic checkpoint write to Modal Volume
    tmp = out_dir / f".{player_id}.json.tmp"
    tmp.write_text(json.dumps(result, indent=2), encoding="utf-8")
    tmp.rename(ckpt_json_path)
    volume.commit()

    p100 = by_prefix.get("100000", by_prefix[str(prefixes[-1])])
    print(
        f"[{model_alias} | {player_id} ({raw_elo})] {total_sec:.1f}s | "
        f"Stock={stock_metrics['overall']['top1']*100:.2f}%/{stock_metrics['overall']['perplexity']:.3f} | "
        f"Emb@100k={p100['personal_emb']['overall']['top1']*100:.2f}%/{p100['personal_emb']['overall']['perplexity']:.3f} | "
        f"LoRA@100k={p100['kl_lora']['overall']['top1']*100:.2f}%/{p100['kl_lora']['overall']['perplexity']:.3f} | "
        f"LoRA+Book={p100['kl_lora_book']['overall']['top1']*100:.2f}%/{p100['kl_lora_book']['overall']['perplexity']:.3f}",
        flush=True,
    )
    return result


def _macro(records: list[dict[str, Any]], getter) -> dict[str, float]:
    vals = [getter(r) for r in records]
    n = len(vals)
    return {
        "top1": round(sum(v["top1"] for v in vals) / n, 4),
        "top3": round(sum(v["top3"] for v in vals) / n, 4),
        "perplexity": round(sum(v["perplexity"] for v in vals) / n, 4),
    }


def _print_summary(model_alias: str, results: list[dict[str, Any]], prefixes: list[int], mode: str) -> None:
    n = len(results)
    mean_gpu_sec = sum(r["timings"]["total_sec"] for r in results) / n
    total_gpu_sec = sum(r["timings"]["total_sec"] for r in results)
    est_110_gpu_hrs = (mean_gpu_sec * 110) / 3600.0
    est_110_usd = est_110_gpu_hrs * L40S_USD_PER_HOUR

    print(f"\n================ MAIA-3 {model_alias.upper()} ({mode.upper()}, N={n} PLAYERS) ================")
    print(
        f"GPU time: mean={mean_gpu_sec:.1f}s/player, total={total_gpu_sec:.1f}s "
        f"(${total_gpu_sec/3600*L40S_USD_PER_HOUR:.2f} actual) | "
        f"Projected 110 players: {est_110_gpu_hrs:.2f} L40S-hrs (~${est_110_usd:.2f})"
    )

    # Table 1 view (M=20000, 8000, 2000, 800) + M=100000
    t1_ms = [m for m in (20000, 8000, 2000, 800, 100000) if m in prefixes]
    print("\n--- Overall Accuracy / Perplexity across M ---")
    header = f"{'Method':<22} | " + " | ".join(f"{'M='+f'{m:,}':>16}" for m in t1_ms)
    print(header)
    print("-" * len(header))
    stock_ov = _macro(results, lambda r: r["stock"]["overall"])
    print(
        f"{'Stock Maia-3':<22} | "
        + " | ".join(f"{stock_ov['top1']:.4f} / {stock_ov['perplexity']:.4f}" for _ in t1_ms)
    )
    for key, label in (
        ("stock_book", "Stock + Book"),
        ("personal_emb", "PersonalEmb"),
        ("personal_emb_book", "PersonalEmb + Book"),
        ("kl_lora", "KL-LoRA r=8"),
        ("kl_lora_book", "KL-LoRA r=8 + Book"),
    ):
        cells = []
        for m in t1_ms:
            agg = _macro(results, lambda r, k=key, ms=str(m): r["by_prefix"][ms][k]["overall"])
            cells.append(f"{agg['top1']:.4f} / {agg['perplexity']:.4f}")
        print(f"{label:<22} | " + " | ".join(cells))

    # Ply 31+ (pure middlegame/endgame, zero book overlap) at M=100,000
    if 100000 in prefixes:
        print("\n--- Pure Middlegame/Endgame (ply >= 31, zero Book) at M=100,000 ---")
        for label, getter in (
            ("Stock Maia-3", lambda r: r["stock"]["ply_31_plus"]),
            ("PersonalEmb@100k", lambda r: r["by_prefix"]["100000"]["personal_emb"]["ply_31_plus"]),
            ("KL-LoRA r=8@100k", lambda r: r["by_prefix"]["100000"]["kl_lora"]["ply_31_plus"]),
        ):
            agg = _macro(results, getter)
            print(f"  {label:<20}: top1={agg['top1']:.4f}  top3={agg['top3']:.4f}  ppl={agg['perplexity']:.4f}")

        # Table 2 Elo group breakdown at M=100,000
        groups = {
            "Skilled (<1600)": [r for r in results if r["player_elo"] < 1600],
            "Advanced (1600-1999)": [r for r in results if 1600 <= r["player_elo"] < 2000],
            "Master (>=2000)": [r for r in results if r["player_elo"] >= 2000],
            "Overall": results,
        }
        print("\n--- Table 2 Breakdown at M=100,000 ---")
        for key, label in (
            ("stock", "Stock Maia-3"),
            ("stock_book", "Stock + Book"),
            ("personal_emb", "PersonalEmb"),
            ("kl_lora", "KL-LoRA r=8"),
            ("kl_lora_book", "KL-LoRA r=8 + Book"),
        ):
            parts = []
            for gname, grecs in groups.items():
                if not grecs:
                    parts.append(f"{gname}: n/a")
                    continue
                if key == "stock":
                    agg = _macro(grecs, lambda r: r["stock"]["overall"])
                else:
                    agg = _macro(grecs, lambda r, k=key: r["by_prefix"]["100000"][k]["overall"])
                parts.append(f"{gname.split()[0]}={agg['top1']:.4f}/{agg['perplexity']:.4f}")
            print(f"  {label:<20} | " + " | ".join(parts))


@app.local_entrypoint()
def main(
    mode: str = "pilot",
    models: str = "23m,79m",
    lora_100k_epochs: int = 2,
    pilot_epoch_trace: bool = False,
    force: bool = False,
) -> None:
    t0 = time.time()
    model_list = [m.strip() for m in models.split(",") if m.strip()]
    prep = prepare_run.remote(model_list)
    all_players: list[str] = prep["players"]

    if mode == "pilot":
        # 11 players: 1 per Elo bin (unseen_0000, unseen_0010, ..., unseen_0100)
        selected_players = [all_players[i] for i in range(0, len(all_players), 10)]
    elif mode == "full":
        selected_players = all_players
    else:
        raise ValueError(f"Unsupported mode: {mode} (use 'pilot' or 'full')")

    repo_root = Path(__file__).resolve().parents[2]
    out_dir = repo_root / "benchmarks" / "maia4all-110" / "results"
    out_dir.mkdir(parents=True, exist_ok=True)

    for model_alias in model_list:
        tm = time.time()
        print(
            f"\nLaunching {len(selected_players)} jobs for Maia-3 {model_alias} "
            f"(mode={mode}, lora_100k_epochs={lora_100k_epochs})...",
            flush=True,
        )
        jobs = [
            (model_alias, pid, PREFIXES, lora_100k_epochs, pilot_epoch_trace, force)
            for pid in selected_players
        ]
        results = list(run_player_benchmark.starmap(jobs))
        order = {pid: i for i, pid in enumerate(all_players)}
        results.sort(key=lambda r: order[r["player_id"]])

        out_path = out_dir / f"maia3-{model_alias}-{mode}-results.json"
        payload = {
            "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "mode": mode,
            "model": model_alias,
            "num_players": len(results),
            "prefixes": PREFIXES,
            "lora_100k_epochs": lora_100k_epochs,
            "wall_seconds": round(time.time() - tm, 1),
            "players": results,
        }
        out_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
        print(f"Saved -> {out_path} (wall={time.time() - tm:.1f}s)")
        _print_summary(model_alias, results, PREFIXES, mode)

        if pilot_epoch_trace:
            print(f"\n--- Pilot M=100,000 Epoch Trace ({model_alias}) ---")
            for ep_idx in range(lora_100k_epochs):
                traces = [
                    r["by_prefix"]["100000"]["pilot_epoch_trace"][ep_idx]
                    for r in results
                    if "pilot_epoch_trace" in r["by_prefix"]["100000"]
                ]
                if traces:
                    avg_sec = sum(x["elapsed_sec"] for x in traces) / len(traces)
                    avg_vppl = sum(x["val_ppl"] for x in traces) / len(traces)
                    avg_t1 = sum(x["test_top1"] for x in traces) / len(traces)
                    avg_tppl = sum(x["test_ppl"] for x in traces) / len(traces)
                    print(
                        f"  Epoch {ep_idx + 1}: elapsed={avg_sec:.1f}s | "
                        f"val_ppl={avg_vppl:.4f} | test_top1={avg_t1:.4f} | test_ppl={avg_tppl:.4f}"
                    )

    print(f"\nDone! Total wall-clock: {time.time() - t0:.1f}s.")
