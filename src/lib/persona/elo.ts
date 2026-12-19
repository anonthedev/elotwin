import type { NormalizedGame, Platform } from "@/lib/ingestion/types";
import type { PlatformEloSummary } from "./types";

export const MIN_TARGET_ELO = 600;
export const MAX_TARGET_ELO = 2600;
export const DEFAULT_TARGET_ELO = 1500;
export const ELO_RECENCY_HALF_LIFE_DAYS = 180;

const MS_PER_DAY = 86_400_000;

// Piecewise Chess.com -> Lichess conversion anchors based on cross-platform
// rating distributions (Maia-3 is trained on Lichess Elo).
const CHESSCOM_TO_LICHESS_ANCHORS: ReadonlyArray<readonly [number, number]> = [
  [400, 800],
  [600, 975],
  [800, 1150],
  [1000, 1325],
  [1200, 1500],
  [1400, 1675],
  [1600, 1850],
  [1800, 2025],
  [2000, 2175],
  [2200, 2300],
  [2400, 2450],
  [2600, 2600],
];

export function clampElo(elo: number): number {
  return Math.max(MIN_TARGET_ELO, Math.min(MAX_TARGET_ELO, Math.round(elo)));
}

export function convertToLichessScale(elo: number, platform: Platform): number {
  if (platform === "lichess") {
    return clampElo(elo);
  }

  const anchors = CHESSCOM_TO_LICHESS_ANCHORS;
  if (elo <= anchors[0][0]) {
    const slope =
      (anchors[1][1] - anchors[0][1]) / (anchors[1][0] - anchors[0][0]);
    return clampElo(anchors[0][1] + (elo - anchors[0][0]) * slope);
  }

  const last = anchors[anchors.length - 1];
  if (elo >= last[0]) {
    return clampElo(elo);
  }

  for (let i = 0; i < anchors.length - 1; i += 1) {
    const [x0, y0] = anchors[i];
    const [x1, y1] = anchors[i + 1];
    if (elo >= x0 && elo <= x1) {
      const t = (elo - x0) / (x1 - x0);
      return clampElo(y0 + t * (y1 - y0));
    }
  }

  return clampElo(elo);
}

export function computeRecencyWeight(
  playedAt: number,
  nowMs: number,
  halfLifeDays: number = ELO_RECENCY_HALF_LIFE_DAYS,
): number {
  const ageDays = Math.max(0, (nowMs - playedAt) / MS_PER_DAY);
  return 0.5 ** (ageDays / halfLifeDays);
}

function weightedMedian(
  samples: Array<{ value: number; weight: number }>,
): number | null {
  if (samples.length === 0) return null;

  const sorted = [...samples].sort((a, b) => a.value - b.value);
  const totalWeight = sorted.reduce((sum, s) => sum + s.weight, 0);
  const halfWeight = totalWeight / 2;
  let cumulative = 0;

  for (const sample of sorted) {
    cumulative += sample.weight;
    if (cumulative >= halfWeight) {
      return Math.round(sample.value);
    }
  }

  return Math.round(sorted[sorted.length - 1].value);
}

export function computePlatformElos(
  games: NormalizedGame[],
  nowMs: number = Date.now(),
): PlatformEloSummary {
  const chesscomSamples: Array<{ value: number; weight: number }> = [];
  const lichessSamples: Array<{ value: number; weight: number }> = [];

  for (const game of games) {
    if (game.playerElo === null || !Number.isFinite(game.playerElo)) continue;
    const weight = computeRecencyWeight(game.playedAt, nowMs);
    if (weight <= 0) continue;

    if (game.platform === "chesscom") {
      chesscomSamples.push({ value: game.playerElo, weight });
    } else {
      lichessSamples.push({ value: game.playerElo, weight });
    }
  }

  return {
    chesscom: weightedMedian(chesscomSamples),
    lichess: weightedMedian(lichessSamples),
  };
}

export function computeTargetElo(
  games: NormalizedGame[],
  nowMs: number = Date.now(),
): number {
  const weightedSamples: Array<{ value: number; weight: number }> = [];

  for (const game of games) {
    if (game.playerElo === null || !Number.isFinite(game.playerElo)) continue;
    const elo = convertToLichessScale(game.playerElo, game.platform);
    const weight = computeRecencyWeight(game.playedAt, nowMs);
    if (weight > 0) {
      weightedSamples.push({ value: elo, weight });
    }
  }

  const median = weightedMedian(weightedSamples);
  if (median === null) {
    return DEFAULT_TARGET_ELO;
  }

  return clampElo(median);
}
