import type { NormalizedGame, Platform } from "@/lib/ingestion/types";
import type { PlatformEloSummary } from "./types";

export const MIN_TARGET_ELO = 600;
export const MAX_TARGET_ELO = 2600;
export const DEFAULT_TARGET_ELO = 1500;
export const ELO_RECENCY_HALF_LIFE_DAYS = 180;
export const ELO_RECENT_RATED_GAMES = 25;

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

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return Math.round(sorted[mid]);
  }
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function isRatedEloGame(game: NormalizedGame): boolean {
  return (
    game.rated &&
    game.playerElo !== null &&
    Number.isFinite(game.playerElo)
  );
}

export function selectRecentRatedGames(
  games: NormalizedGame[],
  limit: number = ELO_RECENT_RATED_GAMES,
): NormalizedGame[] {
  return games
    .filter(isRatedEloGame)
    .sort((a, b) => {
      if (b.playedAt !== a.playedAt) return b.playedAt - a.playedAt;
      return a.id.localeCompare(b.id);
    })
    .slice(0, limit);
}

export function computePlatformElos(
  games: NormalizedGame[],
  _nowMs: number = Date.now(),
): PlatformEloSummary {
  const recent = selectRecentRatedGames(games);
  const chesscom: number[] = [];
  const lichess: number[] = [];

  for (const game of recent) {
    if (game.playerElo === null) continue;
    if (game.platform === "chesscom") {
      chesscom.push(game.playerElo);
    } else {
      lichess.push(game.playerElo);
    }
  }

  return {
    chesscom: median(chesscom),
    lichess: median(lichess),
  };
}

export function computeTargetElo(
  games: NormalizedGame[],
  _nowMs: number = Date.now(),
): number {
  const converted = selectRecentRatedGames(games).map((game) =>
    convertToLichessScale(game.playerElo as number, game.platform),
  );
  const value = median(converted);
  if (value === null) {
    return DEFAULT_TARGET_ELO;
  }
  return clampElo(value);
}
