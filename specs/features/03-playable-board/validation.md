# Validation

Tick a proof only after you have seen it. Then tick feature 03 on `specs/roadmap.md`.

Precondition: Features `01` and `02` already work, `pnpm install` has completed, `pnpm dev` and `pnpm build && pnpm start` run locally, and Maia-3 + Stockfish assets are available.

## Automated

Run `pnpm test`.

- [x] Parses all 5 time-control presets (`3+2`, `5+0`, `10+0`, `15+10`, `30+0`) into exact base and increment milliseconds and formats clock strings accurately.
- [x] Reads and persists `elotwin:time-control` (default `"5+0"`), `elotwin:simulate-think-time` (default `true`), and `elotwin:sound` (default `true`), falling back to defaults on invalid stored values.
- [x] Applies legal moves, produces SAN and standard UCI, updates legal destinations, and rejects illegal moves.
- [x] Detects pawn promotion moves and applies chosen promotion pieces (`queen`, `rook`, `bishop`, `knight`).
- [x] Detects checkmate, stalemate, threefold repetition (4-field FEN count `>= 3`), 50-move rule (`halfmoves >= 100`), and insufficient material.
- [x] Generates valid PGN with standard headers and numbered SAN moves.
- [x] Builds `/play` query URLs omitting blank usernames and identifies when `/play` has no usernames to redirect to `/`.
- [x] Starts countdown clocks only after White's first move, applies increments on move completion, and detects timeout when either clock reaches `0`.
- [x] Preserves loaded twin games in the Zustand store across route transitions and resets game state cleanly on **New game**, **Rematch**, **Resign**, and **Switch sides**.

## In desktop Chrome

Fill these in when you run it.

- Chrome version:
- OS:
- Date:

- [ ] Loading a valid account (`>= 100` games) on `/` displays **Play twin**; clicking it opens `/play?chesscom=<u1>` (or `lichess=<u2>`) without re-fetching games.
- [ ] Opening `/play` directly with no username query parameters and no loaded games redirects back to `/`.
- [ ] Reloading `/play?chesscom=<u1>` automatically fetches the twin and enables **Start game** once loaded.
- [ ] On `/play`, the game does not auto-start; **Play as** (`White`, `Black`, `Random`) and **Time control** (`3+2`, `5+0`, `10+0`, `15+10`, `30+0`, defaulting to `5+0`) are selectable before clicking **Start game**.
- [ ] Clicking **Start game** as `White` lets you drag or click legal moves on the `chessground` board, starts countdown clocks after move 1, triggers the twin's response, and updates the always-visible twin insight panel (move, source, think time, top candidate probabilities).
- [ ] Clicking **Start game** as `Black` orients the board for Black and triggers the twin's opening White move immediately.
- [ ] Toggling **Simulate think time** off makes the twin reply immediately after inference; toggling it on waits for `thinkDelayMs` while the twin's clock ticks down.
- [ ] Toggling **Sound** on plays Web Audio sounds for moves/captures/checks/castles/endings; toggling **Sound** off mutes all audio, and both toggles plus **Time control** persist in `localStorage` across reload.
- [ ] Promoting a pawn opens the **Queen** / **Rook** / **Bishop** / **Knight** picker and plays the chosen promotion.
- [ ] Clicking past moves in the SAN move list (or pressing Left/Right arrow keys) previews historical board positions read-only, and returning to the latest move resumes live play.
- [ ] **Flip board** flips orientation, **Copy PGN** copies valid PGN (`Copied!`), **Resign** ends the game with `Resignation`, and **Rematch** / **Switch sides** / **New game** start fresh games cleanly without takeback buttons present.

## Record

Write which proofs failed, and any browser/OS details, if any box above stays open.
