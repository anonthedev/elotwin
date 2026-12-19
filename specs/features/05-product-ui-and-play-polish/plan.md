# Plan

Installs shadcn/ui primitives (Tailwind CSS v4 CSS variables, `lucide-react`, `clsx`, `tailwind-merge`, `class-variance-authority`, and needed Radix UI packages) and upgrades `/` and `/play` to use them while keeping all decision logic (captured material calculation, recent twin storage, WebGPU default model resolution, and probability visibility storage) pure and unit-tested. Reuses feature `01` ingestion (`src/lib/ingestion/`), feature `02` persona engine (`src/lib/persona/`), and feature `03` game store and board (`src/lib/game/`, `src/components/ChessBoard.tsx`). Must not change `/api/ingestion`, `src/lib/bench/`, `scripts/bench.mts`, or chess rules/clock logic.

## Design system and shadcn/ui setup

- `components.json` — Standard shadcn/ui configuration for Next.js App Router + Tailwind CSS v4 (`src/components/ui`, `@/lib/utils`).
- `src/lib/utils.ts` — Exports `cn(...inputs)` combining `clsx` and `tailwind-merge`.
- `src/app/globals.css` — Adds shadcn/ui semantic CSS variables for light `:root` and `@media (prefers-color-scheme: dark)` (`--background`, `--foreground`, `--card`, `--card-foreground`, `--muted`, `--muted-foreground`, `--border`, `--input`, `--primary`, `--primary-foreground`, `--secondary`, `--secondary-foreground`, `--accent`, `--accent-foreground`, `--destructive`, `--ring`, `--radius`) mapped into `@theme inline`.
- `src/components/ui/` — Adds shadcn/ui primitives: `button.tsx`, `card.tsx`, `input.tsx`, `badge.tsx`, `label.tsx`, `switch.tsx`, `slider.tsx`, `separator.tsx`, `alert.tsx`, `select.tsx`.

## Pure UI helpers and storage

- `src/lib/game/featured-twins.ts` — Defines `FEATURED_TWINS` (`Hikaru` Chess.com, `GothamChess` Chess.com, `EricRosen` Lichess, `thibault` Lichess) and `featuredTwinHref(preset)`.
- `src/lib/game/recent-twins.ts` — Defines `RECENT_TWINS_STORAGE_KEY = "elotwin:recent-twins"`, `MAX_RECENT_TWINS = 6`, `RecentTwinEntry`, and pure functions `readRecentTwins(storage)`, `upsertRecentTwin(entry, storage)`, `removeRecentTwin(key, storage)`, and `recentTwinKey(chesscom, lichess)` (case-insensitive deduplication, newest-first ordering, safe JSON fallback).
- `src/lib/game/material.ts` — Pure FEN-based material analyzer `computeMaterialSummary(fen)` using `chessops` FEN parsing. Compares current piece counts against standard starting counts (`P:8, N:2, B:2, R:2, Q:1` per side) and piece values (`P=1, N=3, B=3, R=5, Q=9`) to return `{ capturedByWhite, capturedByBlack, whiteAdvantage, blackAdvantage }` (ordered Q, R, B, N, P, handling promoted pieces cleanly without negative counts).
- `src/lib/game/time-controls.ts` — Adds `SHOW_PROBABILITIES_STORAGE_KEY = "elotwin:show-probabilities"`, `DEFAULT_SHOW_PROBABILITIES = true`, `readStoredShowProbabilities(storage)`, and `writeStoredShowProbabilities(show, storage)`.
- `src/lib/persona/assets.ts` — Adds `hasStoredMaiaModel(storage)` and `resolveDefaultMaiaModel(hasWebGpu, storage)` returning stored preference when valid, else `"23m"` when `hasWebGpu` is `true` and `"5m"` when `false`. Adds browser helper `detectWebGpuAvailable()`.

## Home (`/`) and Play (`/play`) UI

- `src/app/page.tsx` & `src/components/IngestionForm.tsx` — Refactors `/` into a clean shadcn/ui landing & twin launcher:
  - Hero header + lookup `Card` with **Play twin** primary submit navigating via `router.push(buildPlayUrl(...))` and inline `EMPTY_INPUT_ERROR` validation when both fields are empty.
  - **Featured twins** 2x2 grid of clickable `Card` links (`Hikaru`, `GothamChess`, `EricRosen`, `thibault`) with platform `Badge`.
  - **Recent twins** grid hydrated from `elotwin:recent-twins` (hidden when empty) with Target Elo, game count, one-click launch, and per-item **Remove** `Button`.
  - Development-only (`showDebugOutput`) secondary **Load on page (dev)** `Button` preserving inline `PersonaHarness` and normalized game preview during local development only.
- `src/components/PlayView.tsx` — Upgrades `/play` layout and controls to shadcn/ui:
  - Auto-selects `23m` on first load when WebGPU is detected and `elotwin:maia-model` is unset (without persisting until user manually switches).
  - Records loaded twins (`>= 100` qualifying games) into `elotwin:recent-twins`.
  - Renders captured pieces and `+N` material lead badge beside both player/twin strips based on `getBoardFenAtViewPly(chess, viewPly)`, staying bound to the correct side when the board is flipped.
  - Adds **Hide probabilities** / **Show probabilities** toggle persisted via `elotwin:show-probabilities`, defaulting to visible.
  - Polishes responsive stacking on smaller viewports while preserving all feature `03` controls (**Play as**, **Time control**, **Start game**, **Simulate think time**, **Sound**, **Flip board**, **Resign**, **New game**, **Copy PGN**, **Rematch**, **Switch sides**, and SAN history preview).

## Tests

Unit tests live under `src/lib/game/__tests__/` and `src/lib/persona/__tests__/` and run via `pnpm test` (`vitest run`):

- Computes captured pieces and net material advantage accurately from starting position, mid-game captures, equal material, and pawn promotions without negative counts.
- Reads, upserts (deduplicating case-insensitively and capping at 6 newest-first), and removes entries in `elotwin:recent-twins`, falling back cleanly to `[]` on missing or corrupted JSON.
- Reads and writes `elotwin:show-probabilities` with default `true` and safe fallback on invalid values.
- Resolves the default Maia-3 model to `23m` when WebGPU is available and no preference is stored, `5m` when WebGPU is unavailable, and honors explicit stored `5m` or `23m` preferences regardless of WebGPU.
- Builds valid `/play` URLs for all 4 featured twin presets (`Hikaru`, `GothamChess`, `EricRosen`, `thibault`).

Manual proofs on Desktop Chrome (not unit tests) cover visual inspection in both system light and dark mode, direct `/` → `/play` launch, featured and recent twin cards, WebGPU auto-default to `23m`, live captured pieces + material badge through captures and board flips, and collapsing/restoring candidate probabilities.
