"""Export a LoRA-aware Maia-3 23m ONNX graph.

The published Hugging Face ONNX files bake frozen weights and accept only
tokens / Elo inputs. This export keeps the same backbone weights and adds one
input per LoRA A/B tensor so a featured-player adapter can be applied at
runtime without rewriting the ONNX file.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import numpy as np
import torch
import torch.nn as nn

from common import (
    ALPHA,
    RANK,
    LoraLinear,
    find_transformer_layers,
    load_maia3_23m,
    replace_linear,
    replace_rms_norms,
)


class LoraExportModel(nn.Module):
    def __init__(self, base: nn.Module, tensor_names: list[str]) -> None:
        super().__init__()
        self.base = base
        self.tensor_names = tensor_names
        self.scale = ALPHA / RANK
        self.lora_modules: dict[str, LoraLinear] = {}
        self._wrap()

    def _wrap(self) -> None:
        self.lora_modules["token_projection"] = replace_linear(
            self.base, "token_projection", self.scale
        )
        for idx, layer in enumerate(find_transformer_layers(self.base)):
            self.lora_modules[f"transformer.layers.{idx}.linear1"] = replace_linear(
                layer, "linear1", self.scale
            )
            self.lora_modules[f"transformer.layers.{idx}.linear2"] = replace_linear(
                layer, "linear2", self.scale
            )
        self.lora_modules["proj_sq_from"] = replace_linear(
            self.base, "proj_sq_from", self.scale
        )
        self.lora_modules["proj_sq_to"] = replace_linear(
            self.base, "proj_sq_to", self.scale
        )

        expected = []
        for module_name in self.lora_modules:
            expected.append(f"{module_name}.lora_A")
            expected.append(f"{module_name}.lora_B")
        if expected != self.tensor_names:
            raise RuntimeError(
                "LoRA tensor name order mismatch:\n"
                f"  wrapped={expected}\n"
                f"  requested={self.tensor_names}"
            )

    def forward(self, tokens, self_elo, oppo_elo, *lora_tensors):
        feeds = dict(zip(self.tensor_names, lora_tensors, strict=True))
        for module_name, module in self.lora_modules.items():
            module.lora_a = feeds[f"{module_name}.lora_A"]
            module.lora_b = feeds[f"{module_name}.lora_B"]
        outputs = self.base(tokens, self_elo, oppo_elo)
        if isinstance(outputs, tuple):
            return outputs[0], outputs[1]
        return outputs


def default_tensor_names(model: LoraExportModel) -> list[str]:
    names: list[str] = []
    for module_name, module in model.lora_modules.items():
        in_features = module.base.in_features
        out_features = module.base.out_features
        names.append(f"{module_name}.lora_A")
        names.append(f"{module_name}.lora_B")
        module.lora_a = torch.zeros(RANK, in_features)
        module.lora_b = torch.zeros(out_features, RANK)
    return names


def dummy_lora_inputs(model: LoraExportModel) -> list[torch.Tensor]:
    tensors: list[torch.Tensor] = []
    for module in model.lora_modules.values():
        tensors.append(torch.zeros(RANK, module.base.in_features))
        tensors.append(torch.zeros(module.base.out_features, RANK))
    return tensors


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--out",
        default="public/models/maia3_23m_lora.onnx",
    )
    parser.add_argument("--cache-dir", default=".cache/lora/hf")
    args = parser.parse_args()

    device = torch.device("cpu")
    base, _cfg = load_maia3_23m(device, args.cache_dir)
    replace_rms_norms(base)
    base.eval()
    for param in base.parameters():
        param.requires_grad_(False)

    tmp_names: list[str] = []
    layers = find_transformer_layers(base)
    module_names = ["token_projection"]
    for idx in range(len(layers)):
        module_names.append(f"transformer.layers.{idx}.linear1")
        module_names.append(f"transformer.layers.{idx}.linear2")
    module_names.extend(["proj_sq_from", "proj_sq_to"])
    for module_name in module_names:
        tmp_names.append(f"{module_name}.lora_A")
        tmp_names.append(f"{module_name}.lora_B")

    export_model = LoraExportModel(base, tmp_names)
    export_model.eval()

    tokens = torch.zeros(1, 64, 96, dtype=torch.float32)
    self_elo = torch.tensor([1500], dtype=torch.int64)
    oppo_elo = torch.tensor([1500], dtype=torch.int64)
    lora_inputs = dummy_lora_inputs(export_model)
    input_names = ["tokens", "self_elo", "oppo_elo", *tmp_names]
    output_names = ["logits_move", "logits_value"]

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    with torch.inference_mode():
        torch.onnx.export(
            export_model,
            (tokens, self_elo, oppo_elo, *lora_inputs),
            str(out_path),
            input_names=input_names,
            output_names=output_names,
            dynamic_axes={
                "tokens": {0: "batch"},
                "self_elo": {0: "batch"},
                "oppo_elo": {0: "batch"},
                "logits_move": {0: "batch"},
                "logits_value": {0: "batch"},
            },
            opset_version=18,
            dynamo=False,
        )

    print(f"wrote fp32 {out_path} ({out_path.stat().st_size} bytes)")
    print("inputs:", ", ".join(input_names))

    # Zero-adapter smoke check against the stock PyTorch model.
    import onnx
    import onnxruntime as ort
    from onnxruntime.transformers.float16 import convert_float_to_float16

    stock, _ = load_maia3_23m(device, args.cache_dir)
    stock.eval()
    with torch.inference_mode():
        stock_move, stock_value = stock(tokens, self_elo, oppo_elo)[:2]
    session = ort.InferenceSession(str(out_path), providers=["CPUExecutionProvider"])
    feeds = {
        "tokens": tokens.numpy(),
        "self_elo": self_elo.numpy(),
        "oppo_elo": oppo_elo.numpy(),
    }
    for name, tensor in zip(tmp_names, lora_inputs, strict=True):
        feeds[name] = tensor.numpy().astype(np.float32)
    ort_move, ort_value = session.run(["logits_move", "logits_value"], feeds)
    move_delta = float(np.max(np.abs(ort_move - stock_move.numpy())))
    value_delta = float(np.max(np.abs(ort_value - stock_value.numpy())))
    print(f"zero-adapter max |onnx-stock| move={move_delta:.6f} value={value_delta:.6f}")
    if move_delta > 1e-3 or value_delta > 1e-3:
        raise SystemExit("LoRA ONNX zero-adapter outputs diverged from stock Maia-3.")

    fp16_model = convert_float_to_float16(onnx.load(str(out_path)), keep_io_types=True)
    onnx.save(fp16_model, str(out_path))
    print(f"wrote fp16 {out_path} ({out_path.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
