import type { PlatformEloSummary } from "./types";

export const MAIA_LOAD_ERROR =
  "Could not load the Maia-3 engine. Move generation is unavailable.";

export const STOCKFISH_LOAD_WARNING =
  "Stockfish failed to load. The twin will still play, but may not replicate the player accurately enough.";

export const INVALID_POSITION_ERROR =
  "Enter a valid FEN or UCI move sequence.";

export const BLUNDER_ESTIMATING_LABEL = "Estimating...";

export function formatBlunderRate(blunderRate: number): string {
  const pct = Math.max(0, Math.min(100, Math.round(blunderRate * 100)));
  return `${pct}%`;
}

export function formatThinkDelay(delayMs: number): string {
  return `${Math.round(delayMs)} ms`;
}

export function formatTargetEloDisplay(
  targetElo: number,
  platformElos: PlatformEloSummary,
): string {
  const { chesscom, lichess } = platformElos;

  if (chesscom !== null && lichess !== null) {
    return `${chesscom} Chess.com / ${lichess} Lichess (${targetElo} Maia scale)`;
  }
  if (chesscom !== null) {
    return `${chesscom} Chess.com (${targetElo} Lichess / Maia scale)`;
  }
  if (lichess !== null) {
    return lichess === targetElo
      ? `${lichess} Lichess`
      : `${lichess} Lichess (${targetElo} Maia scale)`;
  }
  return `${targetElo} (default Maia scale)`;
}
