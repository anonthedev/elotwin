# Validation

Tick a proof only after you have seen it. Then tick feature 05 on `specs/roadmap.md`.

Precondition: Features `01`, `02`, and `03` already work, `pnpm install` has completed, and the app builds cleanly with `pnpm build`.

## Automated

Run `pnpm test`.

- [x] Computes captured pieces and net material advantage accurately from starting position, mid-game captures, equal material, and pawn promotions without negative counts.
- [x] Reads, upserts (deduplicating case-insensitively and capping at 6 newest-first), and removes entries in `elotwin:recent-twins`, falling back cleanly to `[]` on missing or corrupted JSON.
- [x] Reads and writes `elotwin:show-probabilities` with default `true` and safe fallback on invalid values.
- [x] Resolves the default Maia-3 model to `23m` when WebGPU is available and no preference is stored, `5m` when WebGPU is unavailable, and honors explicit stored `5m` or `23m` preferences regardless of WebGPU.
- [x] Builds valid `/play` URLs for all 4 featured twin presets (`Hikaru`, `GothamChess`, `EricRosen`, `thibault`).

## On Desktop Chrome

Fill these in when you run it.

- Browser:
- OS:
- Date:

- [ ] Opening `/` shows the shadcn/ui lookup card, **Featured twins** (`Hikaru`, `GothamChess`, `EricRosen`, `thibault`), and no empty **Recent twins** section on a fresh profile.
- [ ] Submitting empty inputs on `/` displays `Enter a Lichess or Chess.com username.` without navigating.
- [ ] Submitting a valid username or clicking a featured preset on `/` navigates directly to `/play?...` and starts loading the twin automatically.
- [ ] In a production build (`pnpm build && pnpm start`), `/` hides the inline position-lookup harness and normalized game preview.
- [ ] On a fresh WebGPU-capable browser profile (no `elotwin:maia-model` stored), `/play` defaults **Engine model** to `23m` (`WebGPU`); switching manually to `5m` persists across reload.
- [ ] Playing captures on `/play` updates the captured pieces and net `+N` material lead on the correct side strip, updates when stepping back through move history, and stays attached to the right player when clicking **Flip board**.
- [ ] Clicking **Hide probabilities** hides the candidate probabilities table while keeping twin summary and controls visible, persists across reload, and **Show probabilities** restores it.
- [ ] Returning to `/` after loading a twin displays **Recent twins** with that twin at the top, clicking it re-opens `/play`, and clicking **Remove** deletes it.
- [ ] Switching OS light and dark appearance updates `/` and `/play` cleanly with readable contrast.

## Record

Write which proofs failed, and any browser/OS details, if any box above stays open.
