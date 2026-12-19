# EloTwin

Play against an AI chess twin modeled on any Lichess or Chess.com player's openings, rating, and style.

This repository holds both the product and the research that feeds it. They share one history so the live engine, the opening tree, and the paper numbers stay aligned.

## Layout

| Path | Role |
| --- | --- |
| `src/` | Next.js app, persona engine, ingestion, and product UI |
| `scripts/` | Product CLIs: `pnpm bench` and `pnpm seed:featured` |
| `specs/` | Product vision, roadmap, and feature specs |
| `supabase/` | Postgres and Storage migrations |
| `paper/` | LoRA personalization write-up |
| `benchmarks/` | GPU training, Maia4All protocol runs, ablations, and reports |

Product code lives in TypeScript. Research training and evaluation live in Python under `benchmarks/` and run on Modal. `pnpm bench` stays with the product because it imports the same ingestion and persona modules the app uses.

Local caches, downloaded games, ONNX/WASM binaries, `.env.local`, and LaTeX intermediates stay out of git. Vercel builds the Next.js app from the repo root and ignores `paper/`, `benchmarks/`, and `specs/` on upload.

## Product

```bash
pnpm install
cp .env.example .env.local
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000). The app runs without Supabase: lookup streams games live and featured twins fall back to the built-in roster.

Useful commands:

```bash
pnpm test
pnpm bench
pnpm seed:featured
pnpm build
```

Maia-3 ONNX weights load from Hugging Face by default. For local Stockfish and ONNX Runtime WASM, place the binaries in `public/engines/` or set `NEXT_PUBLIC_ASSETS_BASE_URL`.

## Research

Paper source is in `paper/`. Compile with a normal LaTeX toolchain from that directory.

Benchmark entry points:

- `benchmarks/modal/` — Modal GPU workspace and Maia-3 adaptation runs
- `benchmarks/maia4all-110/` — 110-player unseen cohort, Maia-2 LoRA check, KL ablation
- `benchmarks/fullgame-55/` — full-game cohort with opening plies intact
- `benchmarks/baseline/` — five-player product baseline from `pnpm bench`

GPU jobs expect the Modal CLI. This repo wraps the local Modal install created under `.cache/modal/`:

```bash
pnpm modal run benchmarks/modal/app.py
```

Keep Python training dependencies out of `package.json`. The Modal image in `benchmarks/modal/app.py` installs PyTorch, PEFT, Maia-3, and Maia4All.
