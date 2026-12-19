# 03 Playable board

Adds an interactive timed chess game against a loaded player twin on `/play`, linking from `/` via a **Play twin** button once at least 100 qualifying games load. Reuses feature `01` ingestion and feature `02` persona engine controls, summary, and move generation. Leaves feature `01` lookup rules and feature `02`'s barebones harness on `/` intact, and leaves out takebacks, untimed play, persistent server storage, and offline handling. Depends on features `01` and `02`.

## Entry and routing

| Condition | Result |
| --- | --- |
| At least 100 qualifying games load on `/` | Shows a **Play twin** button linking to `/play?chesscom=<u1>&lichess=<u2>` (including only the submitted non-empty username parameters). |
| User navigates from `/` to `/play` via **Play twin** | Reuses the already loaded games in client state without re-fetching and keeps receiving any remaining background stream batches. |
| User opens or reloads `/play?chesscom=<u1>&lichess=<u2>` with no games in client state | Automatically fetches the twin via feature `01`, showing loading progress, partial-failure warnings, or platform errors on `/play`. |
| User opens `/play` with no username query parameters and no games in client state | Redirects to `/`. |

## Pre-game setup on `/play`

Games do not auto-start on `/play`.

| | |
| --- | --- |
| Side selector label | **Play as** |
| Side selector options | `White` (default), `Black`, `Random` |
| Time control label | **Time control** |
| Time control options | `3+2`, `5+0`, `10+0`, `15+10`, `30+0` |
| Time control default | `5+0` |
| Time control stored key | `elotwin:time-control` |
| Start button label | **Start game** |

| Condition | Result |
| --- | --- |
| Games or Maia-3 engine are still loading | Disables **Start game**. |
| Maia-3 fails to load | Displays `Could not load the Maia-3 engine. Move generation is unavailable.` and keeps **Start game** disabled. |
| Stockfish fails to load while Maia-3 loads | Displays feature `02`'s Stockfish warning and allows **Start game**. |
| User clicks **Start game** | Resolves `Random` to `White` or `Black`, initializes both clocks to the selected base time, orients the board to the player's side, and begins the game (if the player is `Black`, the twin immediately begins its first move). |

## Toggles and preferences

| | |
| --- | --- |
| Label | **Simulate think time** |
| Default | On (`true`) |
| Stored key | `elotwin:simulate-think-time` |

| | |
| --- | --- |
| Label | **Sound** |
| Default | On (`true`) |
| Stored key | `elotwin:sound` |

| Condition | Result |
| --- | --- |
| **Simulate think time** is on | The twin waits for its sampled `thinkDelayMs` (`1000`–`4000` ms) while its countdown clock ticks before playing the move. |
| **Simulate think time** is off | The twin plays as soon as engine inference completes. |
| **Sound** is on | Plays synthesized Web Audio sounds for normal move, capture, check, castle, promotion, and game end. |
| **Sound** is off | Plays no audio. |
| Stored toggle or time-control values are missing or invalid | Falls back to `5+0`, `true`, and `true`. |

## Playing a game on `/play`

- Board displays legal destinations for the player's pieces on the player's turn, highlights the last move and king in check, and blocks player moves while the twin is thinking, while reviewing a past move, or after the game ends.
- Moving a pawn to the last rank opens a promotion picker with **Queen**, **Rook**, **Bishop**, and **Knight**; selecting a piece completes the move and dismissing cancels it.
- Both countdown clocks start after White plays move 1, tick down for the side to move, and add the time-control increment when that side completes a move.
- Takebacks are not offered.
- Move history renders numbered SAN moves (`1. e4 e5 ...`). Clicking any ply or pressing Left/Right arrow keys previews that board position read-only; returning to the latest ply (or playing/receiving a move) returns to the live board.
- An always-visible twin panel beside the board displays **Target Elo**, **Blunder rate**, **Style profile**, **Engine model** (`5m`/`23m`), **Temperature** (`0.2`–`1.5`), and after each twin move shows the chosen move, source (`Opening + Maia`, `Maia + Guardrail`, or `Endgame Stockfish`), think time, and top candidate probabilities.

| Control | Behavior |
| --- | --- |
| **Flip board** | Toggles board orientation between `White` and `Black` at the bottom without changing who plays which side. |
| **Resign** | Enabled during an active game; ends the game as a loss for the player (`Resignation`). |
| **New game** | Cancels any in-flight twin move and returns to pre-game setup on `/play`. |
| **Copy PGN** | Copies the game's PGN (with standard headers and SAN moves) to the clipboard and briefly displays `Copied!`. |

## Game endings

| Condition | Result |
| --- | --- |
| Checkmate | Ends the game (`1-0` or `0-1`, `Checkmate`). |
| Stalemate | Ends the game (`1/2-1/2`, `Stalemate`). |
| Threefold repetition (same 4-field FEN reached 3 times) | Ends the game (`1/2-1/2`, `Threefold repetition`). |
| 50-move rule (100 half-moves without pawn move or capture) | Ends the game (`1/2-1/2`, `50-move rule`). |
| Insufficient material | Ends the game (`1/2-1/2`, `Insufficient material`). |
| Player clicks **Resign** | Ends the game (`0-1` if player is White, `1-0` if player is Black, `Resignation`). |
| Either side's clock reaches `0:00` | Stops clocks and ends the game in favor of the opponent (`Time out`). |

When a game ends, a result banner displays the outcome and reason along with **Rematch** (starts a new game with the same sides and time control) and **Switch sides** (swaps player and twin colors and starts a new game).

## Offline, accounts, and access

| State | Result |
| --- | --- |
| Signed-out visitor | Full access to `/play` and all game controls. |
| Offline browser | Out of this feature; deferred to a later feature. |

## Out of this feature

- Takebacks and draw offers.
- Untimed games and custom time controls outside `3+2`, `5+0`, `10+0`, `15+10`, `30+0`.
- Persistent game history, database storage, and hot caching.
- Offline detection and offline playback.
- Accuracy benchmark tool.
