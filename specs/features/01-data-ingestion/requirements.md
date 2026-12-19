# 01 Data ingestion

Fetches public games for a Lichess username, a Chess.com username, or both (starting with the last 24 months and expanding to all-time games if fewer than 100 qualify), filters and normalizes them into a platform-independent game list, and displays barebones loading progress, warnings, errors, and a development-only output preview on `/`. Leaves out the persona engine, opening tree, chess board UI, persistent storage, caching, and offline handling. Depends on no earlier feature.

## Game lookup on `/`

| | |
| --- | --- |
| Route | `/` |
| Input 1 label | **Lichess username** |
| Input 1 default | Empty |
| Input 2 label | **Chess.com username** |
| Input 2 default | Empty |
| Submit button label | **Load games** |
| Submit button while initial batch loads | **Loading...** (disabled) |

| Condition | Result |
| --- | --- |
| Both inputs are empty after trimming whitespace | Displays `Enter a Lichess or Chess.com username.` and sends no request. |
| Only one username is entered | Fetches qualifying games from that platform. |
| Both usernames are entered | Fetches qualifying games from both platforms, prioritizing Chess.com for the initial 200 games and filling any remaining initial slots from Lichess. |
| Initial batch finishes with 100 or more combined qualifying games and more remain | Enables **Load games** and displays `Loaded <N> games (syncing more...)` as remaining games stream in up to 2,500 combined games. |
| All qualifying games finish loading with 100 or more combined games | Displays `Loaded <N> games`. |
| All-time lookback fallback succeeds after fewer than 100 qualifying games were found in the last 24 months | Displays notice `Fewer than 100 qualifying games found in the last 24 months (found <N>). Including older games.` alongside the loaded games. |
| All qualifying games finish loading with fewer than 100 combined games | Displays `Not enough games yet (found <N> of 100 required).` and does not fall back to a generic player model. |
| A single provided account returns not found (HTTP 404) | Displays `Account not found on <Platform>.` |
| A single provided account hits a rate limit (HTTP 429) | Displays `<Platform> rate limit reached. Try again in a moment.` |
| A single provided account fails due to an upstream error (HTTP 5xx, timeout, or malformed payload) | Displays `Could not reach <Platform>. Try again.` |
| One of two provided accounts fails while the other succeeds | Displays warning `Could not load <Platform> (<reason>). Continuing with <OtherPlatform>.` and continues loading from the surviving account. |
| One of two provided accounts fails and the surviving account finishes with fewer than 100 qualifying games | Displays the warning and `Not enough games yet (found <N> of 100 required).` |
| Both provided accounts fail | Displays both platform errors and loads no games. |
| User submits a new lookup while a previous lookup is streaming | Cancels the previous stream and starts the new lookup. |

`<Platform>` and `<OtherPlatform>` render as `Lichess` or `Chess.com`.

## Development-only normalized output preview

| Condition | Result |
| --- | --- |
| App runs in a non-production environment and at least 100 qualifying games load | Displays the normalized game output preview on `/`. |
| App runs in production | Omits the normalized game output preview on `/`. |

## Game selection and filtering

- Lookback window: games played within the last 24 months from the request timestamp.
- All-time lookback fallback: when the 24-month window finishes with fewer than `100` combined qualifying games across Tiers 1–3, ingestion expands to all-time games (newest-first, up to the `2500` combined cap) under the same hard exclusions and Tier 1–3 priority rules.
- Initial synchronous batch cap: `200` qualifying games.
- Background stream cap: `2500` combined qualifying games across provided accounts, ordered newest-first.
- Minimum required count: `100` combined qualifying games across provided accounts (evaluated after the all-time lookback fallback if the 24-month window has fewer than `100`).
- Excluded unconditionally: chess variants (non-standard rules), `ultrabullet`, `correspondence`, `daily`, and games with fewer than `10` plies (5 full moves).
- Deduplication: games sharing the same `platform` and `id` appear at most once.

| Tier | Trigger | Included games |
| --- | --- | --- |
| Tier 1 | Always evaluated first | Rated `blitz`, `rapid`, and `classical` games. |
| Tier 2 | Tier 1 yields fewer than `200` qualifying games | Adds casual `blitz`, `rapid`, and `classical` games. |
| Tier 3 | Tiers 1 and 2 yield fewer than `200` qualifying games | Adds `bullet` games, rated before casual. |

Fallback tiers apply consistently across the initial batch and background stream so a lookup that expands into Tier 2 or Tier 3 continues streaming those tiers up to the `2500` combined cap.

## Normalized game record

Every qualifying game is transformed into a normalized record and raw PGN text is discarded.

| Field | Value |
| --- | --- |
| `platform` | `lichess` or `chesscom` |
| `id` | Platform-unique game identifier |
| `playedAt` | UTC timestamp (milliseconds since epoch) |
| `timeControl` | Raw time control string (for example `180+2`) |
| `timeClass` | `bullet`, `blitz`, `rapid`, or `classical` |
| `rated` | Boolean |
| `playerColor` | `white` or `black` |
| `playerElo` | Integer rating of the target player, or `null` if unavailable |
| `opponentElo` | Integer rating of the opponent, or `null` if unavailable |
| `result` | `win`, `loss`, or `draw` from the target player's perspective |
| `movesUci` | Ordered list of UCI move strings (at least 10 entries) |
| `clocksSeconds` | Ordered list of remaining clock times in seconds per ply parsed from `[%clk]` tags, or `null` when clocks are absent |

## Offline, accounts, and access

| State | Result |
| --- | --- |
| Signed-out visitor | Full access to public game lookup; no Lichess or Chess.com user login is required. |
| Server Lichess token configured | Server proxy authenticates Lichess requests with the server token for higher export throughput. |
| Server Lichess token absent | Server proxy sends unauthenticated public requests to Lichess. |
| Private or closed account | Treated as not found if upstream returns HTTP 404, or zero qualifying games if upstream returns an empty game list. |
| Offline browser | Out of this feature; deferred to a later feature. |

## Out of this feature

- Opening tree construction, Bayesian smoothing, Maia-3 ONNX inference, Stockfish WASM guardrails, style nudging, and simulated clock pacing.
- Interactive chess board and playable game UI.
- Persistent storage, hot caching, stale-while-revalidate delta sync, and cleanup cron jobs.
- Offline detection and offline caching.
- Accuracy benchmark tool.
