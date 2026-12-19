# 07 Post-game review and opening prep

Adds on-demand in-browser Stockfish post-game review on `/play` and a dedicated `/prep` route with an opponent Repertoire Explorer, Book Drill sparring mode, bundled ECO opening names, and **Play from here** handoff back to `/play`. Reuses feature `01` ingestion and errors, feature `02` opening tree and Stockfish Web Worker, feature `03` `/play` board, move history, and PGN export, feature `05` Editorial UI and recent twins, and feature `06` cached twin lookup. Leaves feature `04` CLI benchmark, database schema and Storage format, game-ending rules, and anonymous access without user login unchanged. Depends on features `01`, `02`, `03`, `05`, and `06`.

## Post-game review on `/play`

| | |
| --- | --- |
| Review trigger button | **Review game** |
| Cancel button (while analyzing) | **Cancel review** |
| Exit button (while viewing review) | **Exit review** |
| Analysis depth | Stockfish `depth 12` per ply |
| Persistence | Ephemeral (current finished game in memory only) |

| Condition | Result |
| --- | --- |
| Game ends with at least `1` move played and Stockfish is ready | Displays **Review game** in the game-over banner beside **Rematch** and **Switch sides**. |
| Game ends with `0` moves played | Hides **Review game**. |
| Stockfish failed to load | Disables **Review game** and displays `Stockfish is required for post-game review.` |
| User clicks **Review game** for an unanalyzed finished game | Runs Stockfish `depth 12` analysis across every ply in the game, showing `Analyzing move <current> of <total>...` and **Cancel review**. |
| User clicks **Cancel review** | Aborts the in-progress analysis and returns to the game-over banner without partial scores. |
| Analysis completes | Enters review view on `/play`, displaying the **Review summary** card, vertical evaluation bar, clickable evaluation graph, move classification badges in move history, and a best-move arrow on the board for the selected ply. |
| User clicks **Exit review** | Exits review view back to the game-over banner while keeping the completed analysis cached in memory for that finished game so clicking **Review game** again reopens it immediately. |
| User clicks **Rematch**, **Switch sides**, or **New game** | Cancels any in-progress analysis and clears the ephemeral review state. |

### Move classification and accuracy

Each move is classified from the moving side's win-probability loss (`wpLoss`), where centipawn scores convert via `1 / (1 + 10^(-clamp(cp, -4000, 4000) / 400))` and mate scores map to `±(10000 - min(99, mateMoves) * 100)` centipawns:

| Classification | Rule |
| --- | --- |
| `Book` | Ply `<= 20` and either the resulting position matches the bundled ECO opening dataset or (on the twin's side) the move exists in the twin's opening tree at a position with weighted game count `>= 0.25`. |
| `Best` | Not `Book`, and either played UCI equals Stockfish's top move or `wpLoss <= 0.01`. |
| `Good` | Not `Book`, and `0.01 < wpLoss <= 0.05`. |
| `Inaccuracy` | Not `Book`, and `0.05 < wpLoss <= 0.10`. |
| `Mistake` | Not `Book`, and `0.10 < wpLoss <= 0.20`. |
| `Blunder` | Not `Book`, and `wpLoss > 0.20`. |

- Per-move accuracy is `100` for `Book` moves and `clamp(103.1668 * exp(-0.04354 * (wpLoss * 100)) - 3.1669, 0, 100)` for non-book moves.
- Each side's accuracy percentage is the arithmetic mean of that side's move accuracies, formatted to `1` decimal place (for example `84.2%`), or `—` when that side played `0` moves.
- The **Review summary** card displays White and Black accuracy percentages, counts of `Book`, `Best`, `Good`, `Inaccuracy`, `Mistake`, and `Blunder` for each side, and the deepest matching ECO opening name (or `Unclassified opening` when none matches).
- The vertical evaluation bar reflects the selected ply's Stockfish score from White's perspective (`+1.4`, `-0.8`, `M3`, `-M2`, or `0.0`), flipping orientation with the board.
- The clickable evaluation graph plots White's advantage clamped to `±6.0` pawns across all plies with markers on `Mistake` and `Blunder` moves; clicking any point jumps the board to that ply.
- Selecting any ply whose move is not `Book` and not `Best` draws Stockfish's recommended best-move arrow on the board and shows the best move in SAN beside the played move.

## Opening prep route (`/prep`) and navigation

| | |
| --- | --- |
| Home secondary button label | **Opening prep** |
| `/play` header link label | **Opening prep** |
| `/prep` header back link label | **Back to play** |
| Mode tabs | **Explorer** (default), **Book drill** |
| Side selector label | **Prep as** (`White` default, `Black`) |

| Condition | Result |
| --- | --- |
| User submits one or both non-empty usernames on `/` via **Opening prep** | Navigates to `/prep?chesscom=<u1>&lichess=<u2>` (including only non-empty submitted parameters). |
| User clicks **Opening prep** on `/` with both inputs empty | Displays `Enter a Lichess or Chess.com username.` inline and stays on `/`. |
| User clicks **Opening prep** on `/play` | Navigates to `/prep?chesscom=<u1>&lichess=<u2>` while reusing the already loaded twin in client state without re-fetching. |
| User opens or reloads `/prep?chesscom=<u1>&lichess=<u2>` with no matching twin in client state | Automatically loads the twin via feature `06` cached lookup (falling back to feature `01` live stream on miss) and displays loading status, warnings, or errors. |
| User opens `/prep` with no username query parameters and no loaded twin in client state | Redirects to `/`. |

## Repertoire Explorer on `/prep`

| Control | Behavior |
| --- | --- |
| **Prep as** (`White` / `Black`) | Sets the user's side and orients the board to that side while preserving the current explored line. |
| Board moves | Allows playing any legal move for the side to move up to ply `30` (including pawn promotion picker) to inspect responses. |
| Twin book move list | When it is the opponent twin's turn (opposite of **Prep as**) and within ply `30`, lists the twin's recorded opening-tree moves sorted by frequency descending (`SAN`, frequency `%`, and weighted game count) and draws up to `3` board arrows weighted by share. Clicking any row plays that move. |
| **Step back** / **Step forward** | Steps backward or forward through the explored move sequence (also supported via Left/Right arrow keys). |
| **Reset line** | Returns the Explorer board to the starting position. |
| **Flip board** | Toggles visual board orientation without changing **Prep as**. |
| **Play from here** | Enabled when at least `1` move is on the board and the position is not game-over; navigates to `/play?chesscom=<u1>&lichess=<u2>&moves=<uci-csv>`. |

- Displays the deepest matching ECO code and opening name for the current explored position (for example `C65 Ruy Lopez: Berlin Defense`), or `Starting position` at ply `0`, or `Unclassified opening` when no ECO line matches.
- When it is the twin's turn and the twin's opening tree has no recorded position with weighted game count `>= 0.25` (or ply exceeds `30`), displays `Out of twin's opening book.` in the repertoire panel.

## Book Drill on `/prep`

| | |
| --- | --- |
| Reply mode label | **Twin reply** |
| Reply mode options | `Weighted` (default), `Mainline` |
| Reply mode stored key | `elotwin:drill-reply-mode` |
| Start button label | **Start drill** |
| Restart button label | **Retry line** |
| Max drill depth | Ply `20` (10 full moves) |

| Condition | Result |
| --- | --- |
| User clicks **Start drill** | Resets to the starting position, orients the board to **Prep as**, and starts sparring (if **Prep as** is `Black`, the twin plays move 1 from its White opening tree after `350 ms`). |
| **Twin reply** is `Weighted` | Samples the twin's response from the twin's opening tree for that side proportional to move weight. |
| **Twin reply** is `Mainline` | Plays the highest-weight move from the twin's opening tree for that side. |
| User plays a legal move during an active drill and Stockfish is ready | Evaluates the user's move at `depth 12`, updates the vertical eval bar, shows a classification badge (`Book`, `Best`, `Good`, `Inaccuracy`, `Mistake`, `Blunder`) in the drill move log, and draws the best-move arrow on `Inaccuracy`, `Mistake`, or `Blunder`. |
| Stockfish failed to load | Runs Book Drill normally with feature `02`'s Stockfish warning and omits live eval bar and move classification badges. |
| After a user move, ply `< 20` and the twin's opening tree has a recorded position with weighted game count `>= 0.25` | Twin plays its book response after `350 ms` and waits for the user's next move. |
| After a user move, the twin has no recorded book position with weighted game count `>= 0.25`, ply reaches `20`, or the position ends the game | Completes the drill and displays **Line complete** with the completion reason (`Out of twin's book`, `Reached move 10`, or the game-ending reason), detected ECO opening name, user move feedback summary, **Retry line**, and **Play from here**. |
| Stored `elotwin:drill-reply-mode` is missing or invalid | Falls back to `Weighted`. |

## Pre-loaded opening lines on `/play`

| Condition | Result |
| --- | --- |
| `/play` opens with a valid `?moves=<uci-csv>` query parameter | Replays the UCI moves from the starting position into pre-game setup, displays a **Starting position** indicator with the ECO opening name and ply count plus a **Reset to start** button. |
| `?moves=<uci-csv>` contains an illegal or malformed UCI move | Ignores the invalid move list, resets setup to the standard starting position, and displays `Starting position reset because the move list was invalid.` |
| User clicks **Reset to start** | Resets the pre-game board to the standard starting position and removes `moves` from the `/play` URL. |
| User clicks **Start game** with a pre-loaded opening line | Starts the timed game from that position while preserving the opening moves in move history and PGN export; countdown clocks start on the first live move played after **Start game** (if it is the twin's turn immediately, the twin begins its move right away). |
| User clicks **Rematch** or **Switch sides** after a game started from a pre-loaded line | Restarts from that same pre-loaded opening line (until the user clicks **New game** and **Reset to start**). |

## Offline, accounts, and access

| State | Result |
| --- | --- |
| Signed-out visitor | Full access to post-game review on `/play`, `/prep` Explorer and Book Drill, and **Play from here** handoff with no login required. |
| Offline browser | Out of this feature; deferred to client-side IndexedDB / offline support. |

## Out of this feature

- Persistent saved game history or cloud storage of completed games and reviews.
- Server-side Stockfish analysis or multi-threaded WASM (`SharedArrayBuffer` / COOP/COEP).
- Custom user repertoire editing, PGN repertoire import, or spaced-repetition scheduling.
- Live Stockfish eval bar or blunder hints during active timed games on `/play`.
- Modal LoRA fine-tuned twin integration.
