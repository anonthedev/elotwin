# Plan

Adds `/play` with an interactive `chessground` board, `chessops` rules/SAN/PGN engine, timed clocks, Web Audio sound effects, and a shared `zustand` store bridging loaded twin games between `/` and `/play`. Reuses `src/lib/ingestion/` (`POST /api/ingestion`), `src/lib/persona/` (`buildPersonaProfile`, `PersonaEngineController`, `formatTargetEloDisplay`), and `src/components/IngestionForm.tsx`. Leaves feature `01` ingestion rules, feature `02` persona engine logic, and `next.config.ts` flags unchanged. Installs `chessground` and `zustand`.

## Pure game engine, clocks, PGN, preferences, and audio

- `src/lib/game/types.ts` — Defines `TimeControlId` (`"3+2" | "5+0" | "10+0" | "15+10" | "30+0"`), `PlayAsChoice` (`"white" | "black" | "random"`), `PromotionRole` (`"queen" | "rook" | "bishop" | "knight"`), `GamePhaseStatus` (`"setup" | "playing" | "ended"`), `GameOutcome` (`{ result: "1-0" | "0-1" | "1/2-1/2"; winner: "white" | "black" | null; reason: "Checkmate" | "Stalemate" | "Threefold repetition" | "50-move rule" | "Insufficient material" | "Resignation" | "Time out" }`), `MoveRecord` (`ply`, `uci`, `san`, `fen`, `fen4`, `from`, `to`, `isCapture`, `isCheck`, `isCastle`, `isPromotion`), and `SoundKind`.
- `src/lib/game/time-controls.ts` — Presets (`3+2`, `5+0`, `10+0`, `15+10`, `30+0`), `DEFAULT_TIME_CONTROL = "5+0"`, `parseTimeControlPreset(id)` returning `{ baseMs, incrementMs }`, `formatClockMs(ms)` (`MM:SS` or `0:0X.d` under 10 seconds), and `localStorage` helpers for `elotwin:time-control`, `elotwin:simulate-think-time` (default `true`), and `elotwin:sound` (default `true`).
- `src/lib/game/rules.ts` — Pure `chessops` rules wrapper:
  - `createInitialGameState()` and `applyPlayerOrTwinMove(state, uci)` computing SAN (`makeSanAndPlay`), standard UCI, `fen`, `fen4`, `chessgroundDests` map, check state, capture/castle/promotion flags, and repetition counts by `fen4`.
  - `isPromotionMove(fen, from, to)` detecting pawn promotion before executing a move.
  - `detectGameOutcome(pos, fen4Counts)` checking checkmate, stalemate, threefold repetition (`count >= 3`), 50-move rule (`pos.halfmoves >= 100`), and insufficient material (`pos.isInsufficientMaterial()`).
  - `buildGamePgn(moves, headers)` generating standard PGN text with `White`, `Black`, `TimeControl`, `Result`, and numbered SAN moves.
  - `buildPlayUrl(chesscomUsername, lichessUsername)` and `parsePlayQuery(searchParams)` constructing and validating `/play?chesscom=...&lichess=...`.
- `src/lib/game/sound.ts` — Pure browser Web Audio API synthesizer playing short distinct tones for `move`, `capture`, `check`, `castle`, `promotion`, and `gameEnd` (no-op when muted or when `AudioContext` is unavailable).
- `src/lib/game/store.ts` — Shared `zustand` store holding the active twin's loaded usernames (`chesscomUsername`, `lichessUsername`), streamed `NormalizedGame[]`, ingestion status/warnings/errors, and active game state so `/` → `/play` navigation preserves loaded games without re-fetching.

## Interactive board and `/play` route

- `src/components/ChessBoard.tsx` — Client Component wrapping `chessground` (importing `chessground/assets/chessground.base.css`, `chessground/assets/chessground.brown.css`, `chessground/assets/chessground.cburnett.css`), syncing `fen`, `orientation`, `turnColor`, `lastMove`, `check`, `movable.dests`, and `viewOnly` (during twin turn, history preview, or game over), and invoking `onMoveAttempt(from, to)`.
- `src/components/PlayView.tsx` — Client Component for `/play`:
  - Redirects to `/` when neither URL username params nor loaded games exist.
  - Auto-streams via `POST /api/ingestion` when opened directly at `/play?chesscom=...&lichess=...` with empty store state.
  - Renders pre-game setup (**Play as**, **Time control**, **Start game**), live `ChessBoard`, White/Black countdown clocks (starting after White's move 1, ticking at 100ms intervals, adding increment on move, flagging at `0:00`), pawn promotion modal (**Queen**, **Rook**, **Bishop**, **Knight**), **Simulate think time** and **Sound** toggles, **Flip board**, **Resign**, **New game**, **Copy PGN** (`Copied!`), clickable SAN move history + Left/Right arrow navigation, end-of-game banner (**Rematch**, **Switch sides**), and the always-visible twin summary + **Engine model** + **Temperature** + top candidate probabilities panel.
  - Coordinates `PersonaEngineController` in the browser, waiting `thinkDelayMs` while the twin's clock runs when **Simulate think time** is on (and cancelling timers/stale moves on resign, timeout, or **New game**).
- `src/app/play/page.tsx` — App Router page rendering `<PlayView />` inside `<Suspense>` (reading URL search params on the client cleanly with Next.js 16 `cacheComponents: true`).
- `src/components/IngestionForm.tsx` — Syncs loaded games and usernames into the shared `zustand` store and renders the **Play twin** link to `/play?chesscom=...&lichess=...` once `>= 100` games load, leaving feature `01` ingestion and feature `02` harness intact.

## Tests

Unit tests live under `src/lib/game/__tests__/` and run via `pnpm test` (`vitest run`):

- Parses all 5 time-control presets (`3+2`, `5+0`, `10+0`, `15+10`, `30+0`) into exact base and increment milliseconds and formats clock strings accurately.
- Reads and persists `elotwin:time-control` (default `"5+0"`), `elotwin:simulate-think-time` (default `true`), and `elotwin:sound` (default `true`), falling back to defaults on invalid stored values.
- Applies legal moves, produces SAN and standard UCI, updates legal destinations, and rejects illegal moves.
- Detects pawn promotion moves and applies chosen promotion pieces (`queen`, `rook`, `bishop`, `knight`).
- Detects checkmate, stalemate, threefold repetition (4-field FEN count `>= 3`), 50-move rule (`halfmoves >= 100`), and insufficient material.
- Generates valid PGN with standard headers and numbered SAN moves.
- Builds `/play` query URLs omitting blank usernames and identifies when `/play` has no usernames to redirect to `/`.
- Starts countdown clocks only after White's first move, applies increments on move completion, and detects timeout when either clock reaches `0`.
- Preserves loaded twin games in the Zustand store across route transitions and resets game state cleanly on **New game**, **Rematch**, **Resign**, and **Switch sides**.

Desktop Chrome proofs (not unit tests) cover `chessground` drag-and-drop and click-to-move interaction, promotion picker UI, `/` → `/play` seamless state handoff and direct `/play?chesscom=...` reload auto-fetching, `/play` redirect to `/` when empty, live countdown ticking and timeout flagging, **Simulate think time** delay vs. instant twin moves, audible Web Audio sounds and mute toggle, SAN history click/arrow review, **Flip board**, **Resign**, **Copy PGN**, **Rematch** / **Switch sides**, and the always-visible twin insight + top candidate probabilities panel.
