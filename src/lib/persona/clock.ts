import type { NormalizedGame } from "@/lib/ingestion/types";
import type { ClockProfile } from "./types";

export const MIN_THINK_MS = 1000;
export const MAX_THINK_MS = 4000;
export const JITTER_RATIO = 0.2;
export const OPENING_MAX_PLY = 16;
export const MIDDLEGAME_MAX_PLY = 60;

export const NULL_CLOCK_FALLBACKS = {
  opening: [1000, 1500] as const,
  middlegame: [1500, 2800] as const,
  endgame: [1200, 2200] as const,
};

export type GamePhase = "opening" | "middlegame" | "endgame";

export function phaseForPly(ply: number): GamePhase {
  if (ply <= OPENING_MAX_PLY) return "opening";
  if (ply <= MIDDLEGAME_MAX_PLY) return "middlegame";
  return "endgame";
}

export function parseTimeControlSeconds(timeControl: string): {
  baseSeconds: number | null;
  incrementSeconds: number;
} {
  const trimmed = timeControl.trim();
  if (!trimmed) {
    return { baseSeconds: null, incrementSeconds: 0 };
  }

  const [basePart, incPart] = trimmed.split("+");
  const base = Number.parseFloat(basePart);
  const inc = incPart !== undefined ? Number.parseFloat(incPart) : 0;

  return {
    baseSeconds: Number.isFinite(base) && base >= 0 ? base : null,
    incrementSeconds: Number.isFinite(inc) && inc >= 0 ? inc : 0,
  };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

export function extractClockProfile(games: NormalizedGame[]): ClockProfile {
  const opening: number[] = [];
  const middlegame: number[] = [];
  const endgame: number[] = [];

  for (const game of games) {
    if (!game.clocksSeconds || game.clocksSeconds.length === 0) continue;

    const { baseSeconds, incrementSeconds } = parseTimeControlSeconds(
      game.timeControl,
    );
    const targetParity = game.playerColor === "white" ? 0 : 1;

    for (let idx = targetParity; idx < game.clocksSeconds.length; idx += 2) {
      const currClock = game.clocksSeconds[idx];
      if (!Number.isFinite(currClock)) continue;

      const prevClock =
        idx >= 2 ? game.clocksSeconds[idx - 2] : baseSeconds;
      if (prevClock === null || !Number.isFinite(prevClock)) continue;

      const thinkSec = Math.max(0, prevClock - currClock + incrementSeconds);
      const ply = idx + 1;
      const phase = phaseForPly(ply);

      if (phase === "opening") {
        opening.push(thinkSec);
      } else if (phase === "middlegame") {
        middlegame.push(thinkSec);
      } else {
        endgame.push(thinkSec);
      }
    }
  }

  const mediansSeconds = {
    opening: median(opening),
    middlegame: median(middlegame),
    endgame: median(endgame),
  };

  return {
    mediansSeconds,
    hasClockData:
      mediansSeconds.opening !== null ||
      mediansSeconds.middlegame !== null ||
      mediansSeconds.endgame !== null,
  };
}

export function clampThinkDelayMs(ms: number): number {
  return Math.max(MIN_THINK_MS, Math.min(MAX_THINK_MS, Math.round(ms)));
}

function mapMedianSecondsToBaseMs(medianSeconds: number): number {
  // Smoothly maps 0s..30s real think medians into ~1100ms..3600ms playable delay.
  const clamped = Math.max(0, Math.min(30, medianSeconds));
  const normalized = Math.log1p(clamped) / Math.log1p(30);
  return 1100 + normalized * 2500;
}

export function sampleThinkDelayMs(
  clockProfile: ClockProfile,
  ply: number,
  rng: () => number = Math.random,
): number {
  const phase = phaseForPly(Math.max(1, ply));
  const phaseMedian = clockProfile.mediansSeconds[phase];

  if (phaseMedian === null) {
    const [minFallback, maxFallback] = NULL_CLOCK_FALLBACKS[phase];
    const roll = Math.max(0, Math.min(1, rng()));
    return clampThinkDelayMs(minFallback + roll * (maxFallback - minFallback));
  }

  const baseMs = mapMedianSecondsToBaseMs(phaseMedian);
  const jitterFactor = 1 + (Math.max(0, Math.min(1, rng())) * 2 - 1) * JITTER_RATIO;
  return clampThinkDelayMs(baseMs * jitterFactor);
}
