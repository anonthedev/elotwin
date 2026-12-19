# Vision

EloTwin is a chess web application where a user enters any Lichess or Chess.com username, or both, to play against an AI twin modeled on that player.

The app serves casual games against friends and serious opening and opponent preparation.

AI inference runs in the browser inside Web Workers with zero server GPU cost, combining a personal opening tree, Maia-3 ONNX inference, Stockfish lite WASM guardrails, style nudging, and simulated clock pacing.

Progressive game ingestion loads an initial batch of 200 qualifying games immediately so play begins quickly while remaining games stream in the background up to 2,500 games from the last 24 months.

Later stages add persistent caching and stale-while-revalidate delta sync, an automated accuracy benchmark CLI (`pnpm bench`), and optional on-demand GPU LoRA fine-tuning.
