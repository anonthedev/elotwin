# Tech stack

## Application

- Framework: Next.js `16.5.3` (App Router, Turbopack, `cacheComponents: true`, `partialPrefetching: true`)
- UI runtime: React `19.3.1`, TypeScript `5`, Tailwind CSS `4.3.3` (`@tailwindcss/turbopack`), shadcn/ui (`radix-ui` / `lucide-react` / `class-variance-authority` / `clsx` / `tailwind-merge`)
- Package manager: `pnpm` (`pnpm@11.1.1`)
- Hosting: Vercel

## Chess and in-browser AI

- Rules and PGN parsing: `chessops`
- Board UI: `chessground`
- Client state: `zustand`
- Neural chess model: `maia3-js` and `onnxruntime-web` (`5m` Chessformer default, optional `23m` toggle) in Web Workers
- Tactical guardrail engine: `stockfish` lite single-threaded WASM (~1.8 MB, no COOP/COEP headers) in Web Workers

## Storage and caching

- Model and WASM asset hosting: Maia-3 ONNX weights default to Hugging Face Hub (`cemoss17/maia3-onnx`, overridable via `NEXT_PUBLIC_MODELS_BASE_URL` or `NEXT_PUBLIC_ASSETS_BASE_URL`); ONNX Runtime WASM and Stockfish lite WASM serve from local `public/engines/` (overridable via `NEXT_PUBLIC_ORT_WASM_BASE_URL` / `NEXT_PUBLIC_ASSETS_BASE_URL`), all cached in the browser Cache API (`elotwin-models-v1`)
- Metadata database: Supabase Postgres (`@supabase/supabase-js`, `twins` table)
- Opening tree blob storage: Supabase Storage (`opening-trees` bucket, gzipped `OpeningTree` JSON)
- Hot cache and rate limiting (later feature): Upstash Redis

## Source layout

- `src/app/` — App Router pages, layouts, and Route Handlers (`src/app/api/`)
- `src/components/` — Client and shared UI components
- `src/lib/<domain>/` — Pure domain logic, types, and upstream adapters
- `src/workers/` — Browser Web Workers

## Verification

- Automated tests: Vitest, run with `pnpm test` (`vitest run`)
- Manual proof surface: Desktop Chrome
