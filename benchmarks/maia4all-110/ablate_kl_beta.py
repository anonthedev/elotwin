"""Controlled ablation of forward-KL regularization weight (beta_kl) on Maia-3 23m.

Evaluates beta_kl in {0.0, 0.05, 0.2, 0.5, 1.0} across M in {800, 2000, 20000, 100000}
on the 11 stratified pilot players (1 per Elo bin: unseen_0000, unseen_0010, ..., unseen_0100).

For every (player, M, beta_kl), evaluates BOTH:
  - val_selected : chronological val-selected checkpoint (with Stock epoch=0 fallback)
  - final_epoch  : raw final-epoch checkpoint (NO early stopping, NO Stock fallback)

This cleanly isolates:
  1. Whether KL regularization helps over plain LoRA (beta_kl = 0.0)
  2. How much of the "never worse than stock" property comes from KL vs. early stopping
  3. Whether an adaptive beta_kl(M) schedule (higher at low M, lower at high M) beats fixed 0.20

Usage:
    pnpm modal run benchmarks/maia4all-110/ablate_kl_beta.py
"""

from __future__ import annotations

import json
import math
import time
from pathlib import Path
from typing import Any

import modal

APP_NAME = "elotwin-kl-beta-ablation"
VOLUME_NAME = "elotwin-bench-cache"
CACHE_MOUNT = "/cache"
UNSEEN_DIR = f"{CACHE_MOUNT}/maia4all-unseen"
PACKED_DIR = f"{CACHE_MOUNT}/maia4all-unseen-packed"
ABLATION_DIR = f"{CACHE_MOUNT}/maia4all-110-results/kl_ablation_v1"

PREFIXES = [800, 2000, 20000, 100000]
BETAS = [0.0, 0.05, 0.2, 0.5, 1.0]
NUM_MOVES = 4352
L4_USD_PER_HOUR = 0.80

app = modal.App(APP_NAME)
volume = modal.Volume.from_name(VOLUME_NAME, create_if_missing=True)

# Identical image spec to bench_maia4all_110.py for instant Modal layer cache reuse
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
def list_pilot_players() -> list[str]:
    volume.reload()
    manifest = json.loads((Path(UNSEEN_DIR) / "manifest.json").read_text(encoding="utf-8"))
    all_players = [str(p) for p in manifest["players"]]
    return [all_players[i] for i in range(0, len(all_players), 10)]


@app.function(
    image=image,
    gpu="L4",
    volumes={CACHE_MOUNT: volume},
    timeout=1800,
    max_containers=11,
)
def run_player_kl_ablation(
    player_id: str,
    model_alias: str = "23m",
    prefixes: list[int] = PREFIXES,
    betas: list[float] = BETAS,
    force: bool = False,
) -> dict[str, Any]:
    import random
    from types import SimpleNamespace

    import numpy as np
    import torch
    import torch.nn as nn
    import torch.nn.functional as F
    from maia3.model_registry import resolve_checkpoint_path, resolve_model_spec
    from maia3.models import MAIA3Model
    from peft import LoraConfig, get_peft_model
    from torch.amp import autocast

    t_start = time.time()
    volume.reload()

    out_dir = Path(ABLATION_DIR) / model_alias
    out_dir.mkdir(parents=True, exist_ok=True)
    ckpt_path_json = out_dir / f"{player_id}.json"
    if not force and ckpt_path_json.exists():
        cached = json.loads(ckpt_path_json.read_text(encoding="utf-8"))
        if cached.get("betas") == betas and cached.get("prefixes") == prefixes:
            print(f"[CACHE HIT] {model_alias} {player_id}", flush=True)
            return cached

    device = torch.device("cuda")
    torch.backends.cuda.matmul.allow_tf32 = True
    torch.backends.cudnn.allow_tf32 = True

    def seed_everything(seed: int) -> None:
        random.seed(seed)
        np.random.seed(seed)
        torch.manual_seed(seed)
        torch.cuda.manual_seed_all(seed)

    packed = torch.load(Path(PACKED_DIR) / f"{player_id}.pt", map_location="cpu", weights_only=False)
    raw_elo = int(packed["player_elo"])
    elo_clamped = max(600, min(2600, raw_elo))

    tr = packed["train"]
    te = packed["test"]
    tr_squares = tr["squares"].to(device, non_blocking=True)
    tr_labels = tr["labels"].to(device, dtype=torch.long, non_blocking=True)
    tr_legal = tr["legal_padded"].to(device, non_blocking=True)

    te_squares = te["squares"].to(device, non_blocking=True)
    te_labels = te["labels"].to(device, dtype=torch.long, non_blocking=True)
    te_legal = te["legal_padded"].to(device, non_blocking=True)
    te_plies = te["plies"].to(device, dtype=torch.long, non_blocking=True)

    n_train_total = int(tr_labels.shape[0])
    n_test = int(te_labels.shape[0])
    piece_codes = torch.arange(1, 13, device=device, dtype=torch.uint8).view(1, 1, 12)

    def decode_tokens(sq_batch: torch.Tensor, dtype: torch.dtype = torch.bfloat16) -> torch.Tensor:
        return (sq_batch.unsqueeze(-1) == piece_codes).to(dtype).repeat(1, 1, 8)

    def decode_mask(leg_batch: torch.Tensor) -> torch.Tensor:
        bsz = leg_batch.size(0)
        mask = torch.zeros((bsz, NUM_MOVES + 1), dtype=torch.bool, device=device)
        mask.scatter_(1, leg_batch.long(), True)
        return mask[:, :NUM_MOVES]

    te_masks = decode_mask(te_legal)

    spec = resolve_model_spec(model_alias)
    cfg = SimpleNamespace(**spec.config)
    ckpt_path = resolve_checkpoint_path(spec, cache_dir=f"{CACHE_MOUNT}/hf")
    raw_ckpt = torch.load(ckpt_path, map_location=device, weights_only=True)
    sd = raw_ckpt["model_state_dict"] if isinstance(raw_ckpt, dict) and "model_state_dict" in raw_ckpt else raw_ckpt
    state_dict = {k.replace("smolgen", "gab"): v for k, v in sd.items()}

    base_model = MAIA3Model(cfg).to(device)
    base_model.load_state_dict(state_dict, strict=False)
    base_model.to(torch.bfloat16)
    base_model.eval()
    for p in base_model.parameters():
        p.requires_grad_(False)

    def summarize_buckets(masked_logits: torch.Tensor) -> dict[str, dict[str, float | int]]:
        nll = F.cross_entropy(masked_logits, te_labels, reduction="none")
        top3_idx = masked_logits.topk(3, dim=-1).indices
        top1_hit = (top3_idx[:, 0] == te_labels).float()
        top3_hit = (top3_idx == te_labels.unsqueeze(1)).any(dim=1).float()
        out: dict[str, dict[str, float | int]] = {}
        for name, cond in (
            ("overall", torch.ones(n_test, dtype=torch.bool, device=device)),
            ("ply_11_30", te_plies <= 30),
            ("ply_31_plus", te_plies >= 31),
        ):
            cnt = int(cond.sum().item())
            mean_nll = float(nll[cond].mean().item())
            out[name] = {
                "positions": cnt,
                "top1": float(top1_hit[cond].mean().item()),
                "top3": float(top3_hit[cond].mean().item()),
                "perplexity": float(math.exp(mean_nll)),
            }
        return out

    def eval_test_logits(model_fn, batch_size: int = 512) -> torch.Tensor:
        all_masked = torch.empty((n_test, NUM_MOVES), dtype=torch.float32, device=device)
        with torch.inference_mode():
            for s in range(0, n_test, batch_size):
                e = min(n_test, s + batch_size)
                tok = decode_tokens(te_squares[s:e], torch.bfloat16)
                elos = torch.full((e - s,), elo_clamped, dtype=torch.long, device=device)
                with autocast("cuda", dtype=torch.bfloat16):
                    logits = model_fn(tok, elos)
                all_masked[s:e] = logits.float().masked_fill(~te_masks[s:e], float("-inf"))
        return all_masked

    # 1) One-time Stock pass + exact cached ref_legal_probs on train[:max_avail]
    stock_test_logits = eval_test_logits(lambda t, e: base_model(t, e, e)[0])
    stock_metrics = summarize_buckets(stock_test_logits)

    max_avail = min(max(prefixes), n_train_total)
    L_tr = int(tr_legal.shape[1])
    ref_legal_probs = torch.empty((max_avail, L_tr), dtype=torch.float16, device=device)
    ref_entropies = torch.empty((max_avail,), dtype=torch.float32, device=device)
    ref_losses = torch.empty((max_avail,), dtype=torch.float32, device=device)

    with torch.inference_mode():
        for s in range(0, max_avail, 512):
            e = min(max_avail, s + 512)
            tok = decode_tokens(tr_squares[s:e], torch.bfloat16)
            leg_idx = tr_legal[s:e].long()
            mask = decode_mask(tr_legal[s:e])
            elos = torch.full((e - s,), elo_clamped, dtype=torch.long, device=device)
            with autocast("cuda", dtype=torch.bfloat16):
                logits = base_model(tok, elos, elos)[0]
            masked = logits.float().masked_fill(~mask, float("-inf"))
            ref_losses[s:e] = F.cross_entropy(masked, tr_labels[s:e], reduction="none")
            log_p = F.log_softmax(masked, dim=-1)
            probs = log_p.exp()
            p_pad = F.pad(probs, (0, 1), value=0.0)
            lp_pad = F.pad(log_p, (0, 1), value=0.0)
            gp = p_pad.gather(1, leg_idx)
            glp = lp_pad.gather(1, leg_idx)
            ref_legal_probs[s:e] = gp.to(torch.float16)
            ref_entropies[s:e] = -(gp * glp).sum(dim=-1)

    # Free base_model before building LoRA model
    del base_model
    torch.cuda.empty_cache()

    lora_base = MAIA3Model(cfg).to(device)
    lora_base.load_state_dict(state_dict, strict=False)
    lora_base.to(torch.bfloat16)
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
    for _, p in lora_model.named_parameters():
        if p.requires_grad:
            p.data = p.data.float()
            lora_params.append(p)

    def reset_lora_weights() -> None:
        for module in lora_model.modules():
            if hasattr(module, "lora_A") and hasattr(module, "lora_B"):
                for adapter_name in module.lora_A:
                    nn.init.kaiming_uniform_(module.lora_A[adapter_name].weight, a=math.sqrt(5))
                    nn.init.zeros_(module.lora_B[adapter_name].weight)

    def eval_val_nll_and_kl(val_start: int, val_end: int, batch_size: int = 512) -> tuple[float, float]:
        total_nll = 0.0
        total_kl = 0.0
        n_v = val_end - val_start
        with torch.inference_mode():
            for s in range(val_start, val_end, batch_size):
                e = min(val_end, s + batch_size)
                tok = decode_tokens(tr_squares[s:e], torch.bfloat16)
                leg_idx = tr_legal[s:e].long()
                mask = decode_mask(tr_legal[s:e])
                elos = torch.full((e - s,), elo_clamped, dtype=torch.long, device=device)
                with autocast("cuda", dtype=torch.bfloat16):
                    logits = lora_model(tok, elos, elos)[0]
                masked = logits.float().masked_fill(~mask, float("-inf"))
                total_nll += float(F.cross_entropy(masked, tr_labels[s:e], reduction="sum").item())
                lp_pad = F.pad(F.log_softmax(masked, dim=-1), (0, 1), value=0.0)
                glp = lp_pad.gather(1, leg_idx)
                rp = ref_legal_probs[s:e].float()
                total_kl += float((-(rp * glp).sum(dim=-1) - ref_entropies[s:e]).sum().item())
        return total_nll / max(1, n_v), total_kl / max(1, n_v)

    LORA_SCHEDULE = {
        800: {"epochs": 8, "bs": 256, "eval_every": 2, "lr": 3e-4},
        2000: {"epochs": 6, "bs": 256, "eval_every": 2, "lr": 3e-4},
        20000: {"epochs": 3, "bs": 256, "eval_every": 1, "lr": 3e-4},
        100000: {"epochs": 2, "bs": 256, "eval_every": 1, "lr": 3e-4},
    }

    by_prefix: dict[str, Any] = {}
    for prefix in prefixes:
        avail = min(prefix, n_train_total)
        val_n = min(2048, max(120, int(round(avail * 0.10))))
        fit_n = avail - val_n
        val_start, val_end = fit_n, avail
        stock_val_nll = float(ref_losses[val_start:val_end].mean().item())

        ls = LORA_SCHEDULE[prefix]
        lora_bs = ls["bs"]
        lora_epochs = ls["epochs"]
        eval_half = prefix >= 100000
        steps_per_ep = math.ceil(fit_n / lora_bs)
        half_step = max(1, steps_per_ep // 2)

        by_beta: dict[str, Any] = {}
        for beta in betas:
            tb = time.time()
            seed_everything(1042 + prefix)
            reset_lora_weights()

            total_steps = max(1, lora_epochs * steps_per_ep)
            opt = torch.optim.AdamW(lora_params, lr=ls["lr"], weight_decay=0.01)
            sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=total_steps)

            best_state = {k: v.detach().cpu().clone() for k, v in lora_model.state_dict().items() if "lora_" in k}
            best_val = stock_val_nll
            best_ep = 0.0
            best_val_kl = 0.0
            final_val_nll = stock_val_nll
            final_val_kl = 0.0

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

                    opt.zero_grad(set_to_none=True)
                    with autocast("cuda", dtype=torch.bfloat16):
                        logits = lora_model(tok, elos, elos)[0]
                    masked = logits.float().masked_fill(~mask, float("-inf"))
                    ce_loss = F.cross_entropy(masked, lbl)

                    if beta > 0.0:
                        lp_pad = F.pad(F.log_softmax(masked, dim=-1), (0, 1), value=0.0)
                        glp = lp_pad.gather(1, leg_idx)
                        rp = ref_legal_probs[idx].float()
                        kl_loss = (-(rp * glp).sum(dim=-1) - ref_entropies[idx]).mean()
                        loss = ce_loss + beta * kl_loss
                    else:
                        loss = ce_loss

                    loss.backward()
                    torch.nn.utils.clip_grad_norm_(lora_params, 1.0)
                    opt.step()
                    sched.step()

                    if eval_half and step_in_ep == half_step:
                        lora_model.eval()
                        cur_val, cur_kl = eval_val_nll_and_kl(val_start, val_end)
                        if cur_val < best_val:
                            best_val = cur_val
                            best_val_kl = cur_kl
                            best_ep = ep - 0.5
                            best_state = {
                                k: v.detach().cpu().clone() for k, v in lora_model.state_dict().items() if "lora_" in k
                            }
                        lora_model.train()

                if ep % ls["eval_every"] == 0 or ep == lora_epochs:
                    lora_model.eval()
                    cur_val, cur_kl = eval_val_nll_and_kl(val_start, val_end)
                    final_val_nll, final_val_kl = cur_val, cur_kl
                    if cur_val < best_val:
                        best_val = cur_val
                        best_val_kl = cur_kl
                        best_ep = float(ep)
                        best_state = {
                            k: v.detach().cpu().clone() for k, v in lora_model.state_dict().items() if "lora_" in k
                        }

            # Evaluate FINAL epoch (no early stopping, no Stock fallback)
            lora_model.eval()
            final_logits = eval_test_logits(lambda t, e: lora_model(t, e, e)[0])
            final_metrics = summarize_buckets(final_logits)

            # Evaluate VAL-SELECTED checkpoint (with Stock epoch=0 fallback)
            if best_ep == float(lora_epochs):
                val_metrics = final_metrics
            elif best_ep == 0.0:
                val_metrics = stock_metrics
            else:
                lora_model.load_state_dict(best_state, strict=False)
                lora_model.eval()
                val_logits = eval_test_logits(lambda t, e: lora_model(t, e, e)[0])
                val_metrics = summarize_buckets(val_logits)

            by_beta[str(beta)] = {
                "beta": beta,
                "sec": round(time.time() - tb, 2),
                "best_epoch": best_ep,
                "fell_back_to_stock": best_ep == 0.0,
                "best_val_ppl": round(math.exp(best_val), 4),
                "final_val_ppl": round(math.exp(final_val_nll), 4),
                "best_val_kl": round(best_val_kl, 4),
                "final_val_kl": round(final_val_kl, 4),
                "val_selected": val_metrics,
                "final_epoch": final_metrics,
            }

        by_prefix[str(prefix)] = {
            "avail_train": avail,
            "fit_n": fit_n,
            "val_n": val_n,
            "stock_val_ppl": round(math.exp(stock_val_nll), 4),
            "by_beta": by_beta,
        }

    total_sec = round(time.time() - t_start, 2)
    result = {
        "model": model_alias,
        "player_id": player_id,
        "player_elo": raw_elo,
        "prefixes": prefixes,
        "betas": betas,
        "total_sec": total_sec,
        "stock": stock_metrics,
        "by_prefix": by_prefix,
    }
    tmp = out_dir / f".{player_id}.json.tmp"
    tmp.write_text(json.dumps(result, indent=2), encoding="utf-8")
    tmp.rename(ckpt_path_json)
    volume.commit()

    b0 = by_prefix["100000"]["by_beta"]["0.0"]["val_selected"]["overall"]
    b02 = by_prefix["100000"]["by_beta"]["0.2"]["val_selected"]["overall"]
    b0_800 = by_prefix["800"]["by_beta"]["0.0"]["final_epoch"]["overall"]
    b02_800 = by_prefix["800"]["by_beta"]["0.2"]["final_epoch"]["overall"]
    print(
        f"[{player_id} ({raw_elo})] {total_sec:.1f}s | "
        f"M=800 final: b0={b0_800['top1']*100:.2f}%/{b0_800['perplexity']:.3f} vs b0.2={b02_800['top1']*100:.2f}%/{b02_800['perplexity']:.3f} | "
        f"M=100k val: b0={b0['top1']*100:.2f}%/{b0['perplexity']:.3f} vs b0.2={b02['top1']*100:.2f}%/{b02['perplexity']:.3f}",
        flush=True,
    )
    return result


@app.local_entrypoint()
def main(model: str = "23m", force: bool = False) -> None:
    t0 = time.time()
    players = list_pilot_players.remote()
    print(f"Running KL beta ablation on Maia-3 {model} across {len(players)} players, betas={BETAS}, M={PREFIXES}")

    jobs = [(pid, model, PREFIXES, BETAS, force) for pid in players]
    results = list(run_player_kl_ablation.starmap(jobs))
    results.sort(key=lambda r: r["player_elo"])

    total_gpu_s = sum(r["total_sec"] for r in results)
    usd = (total_gpu_s / 3600.0) * L4_USD_PER_HOUR

    out_path = Path(__file__).resolve().parent / "results" / f"maia3-{model}-kl-ablation-11p.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "model": model,
        "gpu": "L4",
        "num_players": len(results),
        "prefixes": PREFIXES,
        "betas": BETAS,
        "wall_seconds": round(time.time() - t0, 1),
        "gpu_seconds": round(total_gpu_s, 1),
        "est_usd": round(usd, 3),
        "players": results,
    }
    out_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")

    stock_t1 = sum(r["stock"]["overall"]["top1"] for r in results) / len(results)
    stock_ppl = sum(r["stock"]["overall"]["perplexity"] for r in results) / len(results)
    print(f"\nSaved -> {out_path}")
    print(f"Wall={time.time()-t0:.1f}s | GPU={total_gpu_s:.1f}s ({total_gpu_s/3600:.2f} L4-hrs, ~${usd:.2f})")
    print(f"Stock Maia-3 {model} (11 players): Top-1={stock_t1*100:.2f}%  Ppl={stock_ppl:.4f}\n")

    for mode_key, title in (("val_selected", "VAL-SELECTED (early stopping + Stock fallback)"), ("final_epoch", "FINAL EPOCH ONLY (NO early stopping, NO Stock fallback)")):
        print(f"=== {title} ===")
        hdr = f"{'beta_KL':<8} | " + " | ".join(f"{'M='+f'{m:,}':>17}" for m in PREFIXES)
        print(hdr)
        print("-" * len(hdr))
        for beta in BETAS:
            cells = []
            for m in PREFIXES:
                t1 = sum(r["by_prefix"][str(m)]["by_beta"][str(beta)][mode_key]["overall"]["top1"] for r in results) / len(results)
                ppl = sum(r["by_prefix"][str(m)]["by_beta"][str(beta)][mode_key]["overall"]["perplexity"] for r in results) / len(results)
                cells.append(f"{t1*100:6.2f}% / {ppl:6.4f}")
            print(f"{beta:<8.2f} | " + " | ".join(cells))
        print()

    print("=== STOCK FALLBACK COUNT (out of 11 players) & MEAN VAL KL DRIFT ===")
    hdr = f"{'beta_KL':<8} | " + " | ".join(f"{'M='+f'{m:,}':>17}" for m in PREFIXES)
    print(hdr)
    print("-" * len(hdr))
    for beta in BETAS:
        cells = []
        for m in PREFIXES:
            fb = sum(1 for r in results if r["by_prefix"][str(m)]["by_beta"][str(beta)]["fell_back_to_stock"])
            kl = sum(r["by_prefix"][str(m)]["by_beta"][str(beta)]["final_val_kl"] for r in results) / len(results)
            cells.append(f"fb={fb:2d}/11 kl={kl:.3f}")
        print(f"{beta:<8.2f} | " + " | ".join(cells))
