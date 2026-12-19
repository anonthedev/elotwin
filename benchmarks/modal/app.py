"""Reusable Modal GPU workspace for EloTwin benchmarks & Maia-3 personalization.

Provides:
- Persistent Volume `elotwin-bench-cache` mounted at `/cache` (HF weights,
  cached player datasets under `/cache/bench-players`, Maia4All unseen cohort,
  and saved benchmark/LoRA artifacts).
- Pre-baked PyTorch CUDA image with `CSSLab/maia3`, `CSSLab/maia4all`, `peft`,
  `python-chess`, `pyarrow`, `zstd`, and native `stockfish`.

Run smoke test:
    .cache/modal/.venv/bin/modal run benchmarks/modal/app.py
"""

from __future__ import annotations

import os
from pathlib import Path

import modal

APP_NAME = "elotwin-bench"
VOLUME_NAME = "elotwin-bench-cache"
CACHE_MOUNT = "/cache"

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
    gpu="L4",
    volumes={CACHE_MOUNT: volume},
    timeout=300,
)
def smoke_test() -> dict[str, object]:
    import shutil
    import subprocess
    import torch
    import maia3
    import maia4all
    import peft

    bench_dir = Path(CACHE_MOUNT) / "bench-players"
    cached_files = sorted(p.name for p in bench_dir.glob("*.json")) if bench_dir.exists() else []
    sf_path = shutil.which("stockfish") or "/usr/games/stockfish"
    sf_ok = Path(sf_path).exists()
    sf_version = ""
    if sf_ok:
        out = subprocess.run([sf_path], input="uci\nquit\n", text=True, capture_output=True, timeout=5)
        for line in out.stdout.splitlines():
            if line.startswith("id name "):
                sf_version = line.removeprefix("id name ").strip()
                break

    return {
        "torch": str(torch.__version__),
        "cuda_available": bool(torch.cuda.is_available()),
        "gpu_name": str(torch.cuda.get_device_name(0)) if torch.cuda.is_available() else "none",
        "vram_gb": round(torch.cuda.get_device_properties(0).total_memory / (1024**3), 1)
        if torch.cuda.is_available()
        else 0.0,
        "maia3_module": str(maia3.__file__),
        "maia4all_module": str(maia4all.__file__),
        "peft": str(peft.__version__),
        "stockfish": str(sf_version or ("missing" if not sf_ok else sf_path)),
        "cached_player_files": cached_files,
        "hf_home": str(os.environ.get("HF_HOME")),
    }


@app.local_entrypoint()
def main() -> None:
    info = smoke_test.remote()
    print("\n=== Modal EloTwin GPU Smoke Test ===")
    for k, v in info.items():
        print(f"  {k}: {v}")
