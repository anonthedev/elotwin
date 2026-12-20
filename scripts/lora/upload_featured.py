"""Create Storage buckets and upload the LoRA ONNX plus featured adapters."""

from __future__ import annotations

import json
import os
from pathlib import Path

from supabase import create_client


def load_env_local() -> None:
    path = Path(".env.local")
    if not path.exists():
        return
    for raw in path.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        os.environ.setdefault(key, value)


def ensure_bucket(client, bucket_id: str, public: bool) -> None:
    existing = {bucket.id for bucket in client.storage.list_buckets()}
    if bucket_id in existing:
        return
    client.storage.create_bucket(bucket_id, options={"public": public})


def main() -> None:
    load_env_local()
    url = os.environ.get("SUPABASE_URL") or os.environ.get("NEXT_PUBLIC_SUPABASE_URL")
    key = os.environ.get("SUPABASE_SECRET_KEY") or os.environ.get(
        "SUPABASE_SERVICE_ROLE_KEY"
    )
    if not url or not key:
        raise SystemExit("Supabase URL and secret key are required.")

    client = create_client(url, key)
    ensure_bucket(client, "lora-adapters", public=False)
    ensure_bucket(client, "maia-models", public=True)

    onnx_path = Path("public/models/maia3_23m_lora.onnx")
    if not onnx_path.exists():
        raise SystemExit(f"Missing {onnx_path}")
    onnx_bytes = onnx_path.read_bytes()
    client.storage.from_("maia-models").upload(
        "maia3_23m_lora.onnx",
        onnx_bytes,
        {"content-type": "application/octet-stream", "upsert": "true"},
    )
    print(f"uploaded {onnx_path} ({len(onnx_bytes)} bytes)")

    adapters_dir = Path(".cache/lora/adapters")
    uploaded = 0
    for meta_path in sorted(adapters_dir.glob("*.json")):
        if meta_path.name == "summary.json":
            continue
        meta = json.loads(meta_path.read_text())
        adapter_path = meta_path.with_suffix(".elora")
        if meta.get("usedStock") or not adapter_path.exists():
            print(f"skip {meta.get('displayName')} (stock fallback)")
            continue
        twin_key = meta["twinKey"]
        safe = "".join(
            ch if ch.isalnum() or ch in "-_" else "_" for ch in twin_key.lower()
        ).strip("_") or "twin"
        storage_path = f"{safe}.elora"
        client.storage.from_("lora-adapters").upload(
            storage_path,
            adapter_path.read_bytes(),
            {"content-type": "application/octet-stream", "upsert": "true"},
        )
        uploaded += 1
        print(f"uploaded {meta.get('displayName')} -> {storage_path}")
    print(f"uploaded {uploaded} adapters")


if __name__ == "__main__":
    main()
