"""Shared Maia-3 LoRA helpers for featured-twin training and ONNX export."""

from __future__ import annotations

import json
import math
import struct
from types import SimpleNamespace
from typing import Any

import numpy as np
import torch
import torch.nn as nn

MAGIC = b"ELOTLORA"
VERSION = 1
VARIANT = "23m"
RANK = 8
ALPHA = 16
TARGET_MODULES = (
    "token_projection",
    "linear1",
    "linear2",
    "proj_sq_from",
    "proj_sq_to",
)


def load_maia3_23m(device: torch.device, cache_dir: str) -> tuple[nn.Module, Any]:
    from maia3.model_registry import resolve_checkpoint_path, resolve_model_spec
    from maia3.models import MAIA3Model

    spec = resolve_model_spec(VARIANT)
    cfg = SimpleNamespace(**spec.config)
    ckpt_path = resolve_checkpoint_path(spec, cache_dir=cache_dir)
    model = MAIA3Model(cfg).to(device)
    ckpt = torch.load(ckpt_path, map_location=device, weights_only=True)
    state = (
        ckpt["model_state_dict"]
        if isinstance(ckpt, dict) and "model_state_dict" in ckpt
        else ckpt
    )
    renamed = {k.replace("smolgen", "gab"): v for k, v in state.items()}
    model.load_state_dict(renamed, strict=False)
    model.eval()
    return model, cfg


def canonical_lora_name(module_name: str, side: str) -> str:
    cleaned = module_name.replace("base_model.model.", "")
    return f"{cleaned}.lora_{side}"


def collect_lora_tensors(model: nn.Module) -> dict[str, torch.Tensor]:
    tensors: dict[str, torch.Tensor] = {}
    for name, module in model.named_modules():
        if not (hasattr(module, "lora_A") and hasattr(module, "lora_B")):
            continue
        if "default" not in module.lora_A:
            continue
        tensors[canonical_lora_name(name, "A")] = (
            module.lora_A["default"].weight.detach().cpu().contiguous()
        )
        tensors[canonical_lora_name(name, "B")] = (
            module.lora_B["default"].weight.detach().cpu().contiguous()
        )
    if not tensors:
        raise RuntimeError("No LoRA tensors found on the adapted model.")
    return tensors


def pack_adapter(tensors: dict[str, torch.Tensor]) -> bytes:
    header: dict[str, Any] = {
        "version": VERSION,
        "variant": VARIANT,
        "rank": RANK,
        "alpha": ALPHA,
        "tensors": [],
    }
    blobs: list[bytes] = []
    offset = 0
    for name in sorted(tensors):
        array = tensors[name].detach().cpu().to(torch.float16).numpy()
        raw = array.tobytes(order="C")
        header["tensors"].append(
            {
                "name": name,
                "shape": list(array.shape),
                "dtype": "float16",
                "offset": offset,
                "nbytes": len(raw),
            }
        )
        blobs.append(raw)
        offset += len(raw)
    header_bytes = json.dumps(header, separators=(",", ":")).encode("utf-8")
    return MAGIC + struct.pack("<I", len(header_bytes)) + header_bytes + b"".join(blobs)


def zero_lora_feeds(tensors: dict[str, torch.Tensor]) -> dict[str, np.ndarray]:
    feeds: dict[str, np.ndarray] = {}
    for name, tensor in tensors.items():
        feeds[name] = np.zeros(tuple(tensor.shape), dtype=np.float32)
    return feeds


class LoraLinear(nn.Module):
    """Frozen linear layer plus LoRA A/B supplied as forward inputs."""

    def __init__(self, base: nn.Linear, scale: float) -> None:
        super().__init__()
        self.base = base
        self.scale = scale

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.base(x) + self.scale * torch.nn.functional.linear(
            torch.nn.functional.linear(x, self.lora_a), self.lora_b
        )


def replace_linear(parent: nn.Module, child_name: str, scale: float) -> LoraLinear:
    child = getattr(parent, child_name)
    if not isinstance(child, nn.Linear):
        raise TypeError(f"{child_name} is not nn.Linear")
    wrapped = LoraLinear(child, scale)
    setattr(parent, child_name, wrapped)
    return wrapped


class ManualRMSNorm(nn.Module):
    """ONNX-exportable RMSNorm matching torch.nn.RMSNorm."""

    def __init__(self, weight: torch.Tensor, eps: float) -> None:
        super().__init__()
        self.weight = nn.Parameter(weight.detach().clone())
        self.eps = eps

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        rms = torch.sqrt(torch.mean(x * x, dim=-1, keepdim=True) + self.eps)
        return x / rms * self.weight


def replace_rms_norms(module: nn.Module) -> None:
    for name, child in list(module.named_children()):
        if isinstance(child, nn.RMSNorm):
            eps = (
                float(child.eps)
                if child.eps is not None
                else float(torch.finfo(torch.float32).eps)
            )
            setattr(module, name, ManualRMSNorm(child.weight, eps))
        else:
            replace_rms_norms(child)


def find_transformer_layers(model: nn.Module) -> list[nn.Module]:
    transformer = getattr(model, "transformer")
    for attr in ("layers", "block", "blocks"):
        layers = getattr(transformer, attr, None)
        if layers is not None:
            return list(layers)
    raise RuntimeError("Could not find transformer layers on Maia-3.")
