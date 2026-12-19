import type { NormalizedGame, TimeClass } from "./types";

export const INITIAL_BATCH_CAP = 200;
export const TOTAL_GAME_CAP = 2500;
export const MIN_REQUIRED_GAMES = 100;
export const MIN_PLIES = 10;
export const LOOKBACK_MONTHS = 24;

const ALLOWED_TIME_CLASSES = new Set<TimeClass>([
  "bullet",
  "blitz",
  "rapid",
  "classical",
]);

export type SelectionTier = 1 | 2 | 3;

export interface TierSelectionResult {
  tier: SelectionTier;
  includeCasualBullet: boolean;
  games: NormalizedGame[];
}

export interface EligibilityOptions {
  ignoreLookback?: boolean;
}

export interface InitialBatchSplit {
  initial: NormalizedGame[];
  remaining: NormalizedGame[];
}

export function getLookbackCutoffMs(nowMs: number = Date.now()): number {
  const date = new Date(nowMs);
  return Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth() - LOOKBACK_MONTHS,
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds(),
    date.getUTCMilliseconds(),
  );
}

export function isWithinLookback(
  playedAt: number,
  nowMs: number = Date.now(),
): boolean {
  return playedAt >= getLookbackCutoffMs(nowMs);
}

export function isHardEligible(
  game: NormalizedGame,
  nowMs: number = Date.now(),
  options: EligibilityOptions = {},
): boolean {
  if (game.movesUci.length < MIN_PLIES) return false;
  if (!ALLOWED_TIME_CLASSES.has(game.timeClass)) return false;
  if (!options.ignoreLookback && !isWithinLookback(game.playedAt, nowMs)) {
    return false;
  }
  return true;
}

export function dedupeAndOrderGames(
  games: NormalizedGame[],
  cap: number = TOTAL_GAME_CAP,
): NormalizedGame[] {
  const seen = new Set<string>();
  const unique: NormalizedGame[] = [];

  for (const game of games) {
    const key = `${game.platform}:${game.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(game);
  }

  unique.sort((a, b) => {
    if (b.playedAt !== a.playedAt) return b.playedAt - a.playedAt;
    return a.id.localeCompare(b.id);
  });

  return cap >= 0 ? unique.slice(0, cap) : unique;
}

export function gameMatchesTier(
  game: NormalizedGame,
  tier: SelectionTier,
  includeCasualBullet: boolean,
): boolean {
  if (game.timeClass !== "bullet") {
    if (tier === 1) return game.rated;
    return true;
  }

  if (tier < 3) return false;
  return game.rated || includeCasualBullet;
}

export function selectGamesByTier(
  games: NormalizedGame[],
  nowMs: number = Date.now(),
  options: EligibilityOptions = {},
): TierSelectionResult {
  const eligible = dedupeAndOrderGames(
    games.filter((game) => isHardEligible(game, nowMs, options)),
    -1,
  );

  const tier1 = eligible.filter(
    (game) => game.rated && game.timeClass !== "bullet",
  );
  if (tier1.length >= INITIAL_BATCH_CAP) {
    return {
      tier: 1,
      includeCasualBullet: false,
      games: tier1.slice(0, TOTAL_GAME_CAP),
    };
  }

  const tier2Extra = eligible.filter(
    (game) => !game.rated && game.timeClass !== "bullet",
  );
  const tier1And2 = dedupeAndOrderGames([...tier1, ...tier2Extra], -1);
  if (tier1And2.length >= INITIAL_BATCH_CAP) {
    return {
      tier: 2,
      includeCasualBullet: false,
      games: tier1And2.slice(0, TOTAL_GAME_CAP),
    };
  }

  const ratedBullet = eligible.filter(
    (game) => game.rated && game.timeClass === "bullet",
  );
  const withRatedBullet = dedupeAndOrderGames(
    [...tier1And2, ...ratedBullet],
    -1,
  );
  if (withRatedBullet.length >= INITIAL_BATCH_CAP) {
    return {
      tier: 3,
      includeCasualBullet: false,
      games: withRatedBullet.slice(0, TOTAL_GAME_CAP),
    };
  }

  const casualBullet = eligible.filter(
    (game) => !game.rated && game.timeClass === "bullet",
  );
  const allCombined = dedupeAndOrderGames(
    [...withRatedBullet, ...casualBullet],
    TOTAL_GAME_CAP,
  );

  return {
    tier: 3,
    includeCasualBullet: true,
    games: allCombined,
  };
}

export function buildInitialBatch(
  chesscomGames: NormalizedGame[],
  lichessGames: NormalizedGame[],
): InitialBatchSplit {
  const orderedChesscom = dedupeAndOrderGames(chesscomGames, TOTAL_GAME_CAP);
  const orderedLichess = dedupeAndOrderGames(lichessGames, TOTAL_GAME_CAP);

  const chesscomInitial = orderedChesscom.slice(0, INITIAL_BATCH_CAP);
  const neededFromLichess = INITIAL_BATCH_CAP - chesscomInitial.length;
  const lichessInitial =
    neededFromLichess > 0 ? orderedLichess.slice(0, neededFromLichess) : [];

  const initial = [...chesscomInitial, ...lichessInitial];
  const remainingCap = Math.max(0, TOTAL_GAME_CAP - initial.length);
  const remaining = dedupeAndOrderGames(
    [
      ...orderedChesscom.slice(chesscomInitial.length),
      ...orderedLichess.slice(lichessInitial.length),
    ],
    remainingCap,
  );

  return { initial, remaining };
}
