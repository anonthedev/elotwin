# 05 Product UI and play polish

Upgrades `/` and `/play` to a cohesive shadcn/ui interface that sends submitted lookups directly to `/play`, adds featured and recent twins on `/`, shows live captured pieces and material advantage on `/play`, adds a collapsible toggle for twin candidate probabilities, and auto-defaults new visitors to `23m` when WebGPU is available. Reuses feature `01` ingestion rules and error messages, feature `02` persona engine controls and inference, and feature `03` game rules, clocks, promotion picker, sounds, and PGN export. Leaves feature `04` CLI benchmark, server API routes, and game-ending rules unchanged. Depends on features `01`, `02`, and `03`.

## Design system and theme

- All interactive controls, cards, inputs, badges, switches, sliders, and alerts on `/` and `/play` use shadcn/ui primitives styled with semantic theme tokens.
- Theme follows system light and dark preference (`prefers-color-scheme`) with no manual theme switch.

## Home (`/`) entry flow

| | |
| --- | --- |
| Primary submit button label | **Play twin** |
| Empty input validation error | `Enter a Lichess or Chess.com username.` |
| Dev-only inline load button | **Load on page (dev)** |

| Condition | Result |
| --- | --- |
| User submits one or both non-empty usernames on `/` | Navigates directly to `/play?chesscom=<u1>&lichess=<u2>` (including only submitted non-empty parameters) where feature `01` ingestion starts automatically. |
| User submits with both username inputs empty | Displays `Enter a Lichess or Chess.com username.` inline and stays on `/`. |
| Production environment (`NODE_ENV === "production"`) | Hides the inline position-lookup engine harness and normalized game preview on `/`. |
| Development environment (`NODE_ENV !== "production"`) | Keeps **Load on page (dev)** on `/` to load games inline and display feature `02`'s engine harness and feature `01`'s normalized game preview. |

## Featured twins on `/`

Displays a **Featured twins** section on `/` with 4 one-click cards:

| Label | Platform | Target route |
| --- | --- | --- |
| **Hikaru** | `Chess.com` | `/play?chesscom=Hikaru` |
| **GothamChess** | `Chess.com` | `/play?chesscom=GothamChess` |
| **EricRosen** | `Lichess` | `/play?lichess=EricRosen` |
| **thibault** | `Lichess` | `/play?lichess=thibault` |

- Clicking any featured card navigates directly to its target `/play` URL.

## Recent twins on `/`

| | |
| --- | --- |
| Section label | **Recent twins** |
| Stored key | `elotwin:recent-twins` |
| Maximum stored items | `6` |

| Condition | Result |
| --- | --- |
| A twin loads at least `100` qualifying games on `/play` | Upserts that twin at the front of `elotwin:recent-twins` (deduplicated case-insensitively by `(chesscomUsername, lichessUsername)`), recording display name, platform username(s), Target Elo label, loaded game count, and timestamp, trimmed to at most `6` entries. |
| `elotwin:recent-twins` has at least `1` valid entry | Renders **Recent twins** on `/` ordered most-recent first; each card navigates to `/play?...` on click and provides a **Remove** button that deletes only that entry. |
| `elotwin:recent-twins` is empty, missing, or contains invalid JSON | Hides **Recent twins** on `/` without throwing. |

## Default Maia-3 model selection

| | |
| --- | --- |
| Stored key | `elotwin:maia-model` |
| Default with WebGPU adapter | `23m` |
| Default without WebGPU adapter | `5m` |

| Condition | Result |
| --- | --- |
| `elotwin:maia-model` has a stored valid value (`5m` or `23m`) | Uses the stored model regardless of WebGPU support. |
| `elotwin:maia-model` is missing or invalid and the browser exposes a usable WebGPU adapter | Selects `23m` automatically without overwriting user preference until the user explicitly switches models. |
| `elotwin:maia-model` is missing or invalid and WebGPU is unavailable | Selects `5m`. |
| User changes **Engine model** manually | Persists the chosen variant in `elotwin:maia-model`. |

## Captured pieces and material balance on `/play`

- Both player strips above and below the board display the pieces captured by that side (computed from the currently viewed board position, including when stepping through move history).
- Material values are Pawn `1`, Knight `3`, Bishop `3`, Rook `5`, and Queen `9`; promotions are reflected by comparing current board pieces against standard starting material (only showing captured opponent pieces and net positive material lead such as `+3` on the side ahead).
- Equal material hides the numeric lead badge.
- Flipping the board keeps each side's captured pieces and material lead attached to that side's strip and clock.

## Collapsible twin candidate probabilities on `/play`

| | |
| --- | --- |
| Toggle label (when visible) | **Hide probabilities** |
| Toggle label (when collapsed) | **Show probabilities** |
| Default | Visible (`true`) |
| Stored key | `elotwin:show-probabilities` |

| Condition | Result |
| --- | --- |
| `elotwin:show-probabilities` is `true`, missing, or invalid | Displays the chosen move, source badge, think time, and top candidate probabilities table in the twin panel. |
| User clicks **Hide probabilities** | Hides the candidate probabilities table (while keeping Target Elo, Blunder rate, Style profile, and engine controls visible) and stores `false` in `elotwin:show-probabilities`. |
| User clicks **Show probabilities** | Restores the candidate probabilities table and stores `true` in `elotwin:show-probabilities`. |

## Offline, accounts, and access

| State | Result |
| --- | --- |
| Signed-out visitor | Full access to `/`, featured twins, local recent twins, and `/play`. |
| Offline browser | Out of this feature; deferred to persistent caching and offline support. |

## Out of this feature

- Manual light/dark theme toggle.
- Live opening name / ECO detection on `/play`.
- Database, Redis, or IndexedDB game caching and delta sync.
- Post-game Stockfish review or opening prep drill mode.
- Modal LoRA fine-tuned twin integration.
