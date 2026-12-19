# Validation

Tick a proof only after you have seen it. Then tick feature 01 on `specs/roadmap.md`.

Precondition: `pnpm install` has completed, `pnpm dev` and `pnpm build && pnpm start` run locally, and the test machine has network access to `lichess.org` and `api.chess.com`.

## Automated

Run `pnpm test`.

- [x] Normalizes a valid Lichess NDJSON game into `NormalizedGame` with `movesUci`, `clocksSeconds`, player perspective fields, and no raw PGN.
- [x] Normalizes a valid Chess.com archive game into `NormalizedGame` with `movesUci`, `clocksSeconds`, player perspective fields, and no raw PGN.
- [x] Sets `clocksSeconds` to `null` when `[%clk]` annotations are absent.
- [x] Excludes variants (non-standard rules), `ultrabullet`, `correspondence`/`daily`, games older than 24 months, and games with fewer than 10 plies.
- [x] Selects only Tier 1 (rated `blitz`/`rapid`/`classical`) when at least 200 Tier 1 games qualify.
- [x] Expands to Tier 2 (adds casual `blitz`/`rapid`/`classical`) when Tier 1 has fewer than 200 games.
- [x] Expands to Tier 3 (adds rated `bullet` before casual `bullet`) when Tiers 1 and 2 have fewer than 200 games.
- [x] Prioritizes Chess.com for the initial 200 games and fills the remaining slots up to 200 from Lichess when both accounts are provided.
- [x] Deduplicates games by `(platform, id)`, sorts newest-first, and enforces the 2,500 combined cap.
- [x] Expands from the 24-month window to all-time games with the all-time lookback notice when fewer than 100 qualifying games exist in the last 24 months, and rejects with the exact `< 100` error copy only if all-time combined games remain under 100.
- [x] Attaches `Authorization: Bearer` to Lichess requests when `LICHESS_TOKEN` is set and omits it when unset.
- [x] Sends `User-Agent` from `CHESSCOM_USER_AGENT` (or `EloTwin/0.1` when unset) on Chess.com requests.
- [x] Maps HTTP 404, 429, and 5xx responses from Lichess and Chess.com to exact user-facing error messages and partial dual-account warnings.
- [x] Continues streaming from the surviving platform with a warning when one of two accounts fails, and errors if the surviving platform finishes under 100 games.
- [x] Returns the empty-input error when both usernames are blank or whitespace.

## In desktop Chrome

Fill these in when you run it.

- Chrome version:
- OS:
- Date:

- [ ] Opening `/` shows **Lichess username**, **Chess.com username**, and **Load games**.
- [ ] Clicking **Load games** with both inputs empty displays `Enter a Lichess or Chess.com username.` without sending a network request.
- [ ] Entering a valid active Chess.com username disables the button as **Loading...**, then displays `Loaded <N> games (syncing more...)`, then updates to `Loaded <N> games` (capped at `2500`).
- [ ] Entering a valid active Lichess username loads qualifying games and updates to `Loaded <N> games`.
- [ ] Entering both a valid Chess.com username and a valid Lichess username prioritizes Chess.com games in the initial 200 batch and streams combined games up to `2500`.
- [ ] Entering one valid active username and one nonexistent username shows `Could not load <Platform> (<reason>). Continuing with <OtherPlatform>.` and completes loading from the valid account.
- [ ] Entering a single nonexistent username shows `Account not found on <Platform>.`
- [ ] Entering a single valid username with fewer than 100 qualifying games shows `Not enough games yet (found <N> of 100 required).`
- [ ] Submitting a second lookup while the first is still streaming cancels the first stream and shows results for the second lookup only.
- [ ] Running `pnpm dev` shows the normalized game output preview on `/` after games load.
- [ ] Running `pnpm build && pnpm start` hides the normalized game output preview on `/` after games load.

## Record

Write which proofs failed, and any browser/OS details, if any box above stays open.
