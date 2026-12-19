# Validation

Tick a proof only after you have seen it. Then tick feature 07 on `specs/roadmap.md`.

Precondition: Features `01`, `02`, `03`, `05`, and `06` already work, `pnpm install` has completed, and the app builds cleanly with `pnpm build`.

## Automated

Run `pnpm test`.

- [x] Classifies moves across `Book`, `Best`, `Good`, `Inaccuracy`, `Mistake`, and `Blunder` using exact `wpLoss` boundaries and computes Lichess-style per-side accuracy percentages and classification counts.
- [x] Formats centipawn and forced-mate scores (`+1.4`, `-0.8`, `M3`, `-M2`, `0.0`) and maps scores to bounded evaluation-bar percentages.
- [x] Detects deepest matching ECO code and opening name for standard opening sequences and returns `null` for unclassified lines.
- [x] Extracts sorted twin book moves from `OpeningTree` with frequency shares, respects `MAX_OPENING_PLY` and `MIN_TREE_WEIGHT`, builds frequency-scaled board arrows, and selects `Mainline` vs `Weighted` drill responses deterministically with an injected RNG.
- [x] Persists and validates `elotwin:drill-reply-mode` with fallback to `Weighted` on missing or invalid values.
- [x] Parses `?moves=<uci-csv>` in `parsePlayQuery`, replays valid UCI opening lines into `LiveChessState`, rejects illegal move lists cleanly, and builds `/play?...&moves=...` and `/prep?...` URLs.
- [x] Initializes a timed game from a pre-loaded opening line in `useEloTwinStore`, keeps clocks unstarted until the first live move after `startGame`, and preserves the pre-loaded line across `rematch` / `switchSides` until cleared.

## On Desktop Chrome

Fill these in when you run it.

- Browser:
- OS:
- Date:

- [ ] Finishing a game with at least `1` move on `/play` displays **Review game**; clicking it shows live move-by-move analysis progress with **Cancel review**, and completing it shows White/Black accuracy %, classification counts, ECO opening name, vertical eval bar, clickable eval graph, move badges, and a best-move arrow on non-best moves.
- [ ] Clicking **Exit review** returns to the game-over banner and clicking **Review game** again reopens the completed review immediately without re-running Stockfish; clicking **Rematch** or **New game** clears the review state.
- [ ] Submitting a username on `/` via **Opening prep** navigates to `/prep?chesscom=...&lichess=...`, and clicking **Opening prep** from `/play` reuses the already loaded twin without re-fetching; opening `/prep` with no parameters redirects to `/`.
- [ ] In `/prep` **Explorer**, switching **Prep as** (`White` / `Black`) and stepping through moves updates the ECO opening name, lists the twin's opening-tree moves with `%` shares, draws top-3 frequency arrows on the board, and displays `Out of twin's opening book.` once past the twin's repertoire.
- [ ] In `/prep` **Book drill**, switching **Twin reply** (`Weighted` / `Mainline`) persists across reloads, playing moves produces live Stockfish eval bar + move badges + best-move arrow on mistakes/blunders, and leaving the twin's book or reaching move 10 shows **Line complete** with **Retry line** and **Play from here**.
- [ ] Clicking **Play from here** from `/prep` opens `/play?chesscom=...&lichess=...&moves=...` with the position pre-loaded, **Reset to start** clears it back to move 1, and clicking **Start game** starts a timed game from that opening line with clocks starting on the first live move.

## Record

Write which proofs failed, and any browser details, if any box above stays open.
