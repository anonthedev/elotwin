import { streamChesscomGames } from "@/lib/ingestion/chesscom";
import { dedupeAndOrderGames, TOTAL_GAME_CAP } from "@/lib/ingestion/filter";
import { streamLichessGames } from "@/lib/ingestion/lichess";
import type { NormalizedGame } from "@/lib/ingestion/types";
import { extractClockProfile } from "@/lib/persona/clock";
import {
  computePlatformElos,
  computeTargetElo,
  ELO_RECENT_RATED_GAMES,
  selectRecentRatedGames,
} from "@/lib/persona/elo";
import { recalibrateBlunderForElo } from "@/lib/persona/guardrail";
import {
  extractStyleProfile,
  formatStyleSummary,
} from "@/lib/persona/style";
import type { OpeningTree, PersonaProfile } from "@/lib/persona/types";
import { mergeOpeningTreeDelta } from "./opening-tree-codec";
import {
  acquireSyncLock,
  releaseSyncLock,
  saveTwinSnapshot,
  type TwinRow,
} from "./twin-repository";

const DELTA_MAX_NEW_GAMES = 500;

async function fetchDeltaGamesSince(
  chesscomUsername: string,
  lichessUsername: string,
  lastGameAtMs: number,
  nowMs: number,
): Promise<NormalizedGame[]> {
  const collected: NormalizedGame[] = [];
  const sinceMs = lastGameAtMs + 1;

  if (chesscomUsername) {
    try {
      for await (const batch of streamChesscomGames(chesscomUsername, {
        nowMs,
        sinceMs,
      })) {
        for (const game of batch) {
          if (game.playedAt > lastGameAtMs) {
            collected.push(game);
          }
        }
        if (collected.length >= DELTA_MAX_NEW_GAMES) break;
      }
    } catch (err) {
      console.warn(
        `[EloTwin] Chess.com delta sync skipped for ${chesscomUsername}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  if (lichessUsername) {
    try {
      for await (const batch of streamLichessGames(lichessUsername, {
        nowMs,
        sinceMs,
        maxGames: DELTA_MAX_NEW_GAMES,
      })) {
        for (const game of batch) {
          if (game.playedAt > lastGameAtMs) {
            collected.push(game);
          }
        }
        if (collected.length >= DELTA_MAX_NEW_GAMES) break;
      }
    } catch (err) {
      console.warn(
        `[EloTwin] Lichess delta sync skipped for ${lichessUsername}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  return dedupeAndOrderGames(collected).slice(0, DELTA_MAX_NEW_GAMES);
}

/**
 * Background stale-while-revalidate delta sync.
 * Acquires a 5-minute sync lock, fetches games strictly newer than `last_game_at`,
 * decays and merges the cached OpeningTree, blends updated Elo/style metadata,
 * and saves back to Postgres + Storage.
 */
export async function runTwinDeltaSync(
  row: TwinRow,
  existingTree: OpeningTree,
  nowMs: number = Date.now(),
): Promise<{ updated: boolean; newGames: number }> {
  const locked = await acquireSyncLock(row.twin_key, nowMs);
  if (!locked) {
    return { updated: false, newGames: 0 };
  }

  try {
    const chesscom = row.chesscom_username ?? "";
    const lichess = row.lichess_username ?? "";
    const lastGameAtMs = Date.parse(row.last_game_at);
    const previousSyncedAtMs = Date.parse(row.synced_at);

    const newGames = await fetchDeltaGamesSince(
      chesscom,
      lichess,
      Number.isFinite(lastGameAtMs) ? lastGameAtMs : 0,
      nowMs,
    );

    const mergedTree = mergeOpeningTreeDelta(
      existingTree,
      newGames,
      Number.isFinite(previousSyncedAtMs) ? previousSyncedAtMs : nowMs,
      nowMs,
    );

    let nextTargetElo = row.target_elo;
    let nextPlatformElos = row.platform_elos;
    let nextStyle = row.style_profile;
    let nextClock = row.clock_profile;
    let nextLastGameAtMs = Number.isFinite(lastGameAtMs) ? lastGameAtMs : nowMs;
    const nextGameCount = Math.min(
      TOTAL_GAME_CAP,
      row.game_count + newGames.length,
    );

    if (newGames.length > 0) {
      const newestPlayedAt = newGames.reduce(
        (max, g) => Math.max(max, g.playedAt),
        nextLastGameAtMs,
      );
      nextLastGameAtMs = newestPlayedAt;

      const ratedNewGames = selectRecentRatedGames(newGames);
      if (ratedNewGames.length > 0) {
        const eloBlendWeight = Math.min(
          1,
          ratedNewGames.length / ELO_RECENT_RATED_GAMES,
        );
        const deltaTargetElo = computeTargetElo(ratedNewGames, nowMs);
        const deltaPlatformElos = computePlatformElos(ratedNewGames, nowMs);
        nextTargetElo = Math.round(
          row.target_elo * (1 - eloBlendWeight) +
            deltaTargetElo * eloBlendWeight,
        );
        nextPlatformElos = {
          chesscom: deltaPlatformElos.chesscom ?? row.platform_elos.chesscom,
          lichess: deltaPlatformElos.lichess ?? row.platform_elos.lichess,
        };
      }

      if (newGames.length >= 20) {
        const blendWeight = Math.min(
          0.5,
          newGames.length / Math.max(1, row.game_count + newGames.length),
        );
        const deltaStyle = extractStyleProfile(newGames);
        const lerp = (a: number, b: number) =>
          a * (1 - blendWeight) + b * blendWeight;
        const aggression = lerp(
          row.style_profile.aggression,
          deltaStyle.aggression,
        );
        const queenTradeRate = lerp(
          row.style_profile.queenTradeRate,
          deltaStyle.queenTradeRate,
        );
        const castlingSide = {
          kingside: lerp(
            row.style_profile.castlingSide.kingside,
            deltaStyle.castlingSide.kingside,
          ),
          queenside: lerp(
            row.style_profile.castlingSide.queenside,
            deltaStyle.castlingSide.queenside,
          ),
          uncastled: lerp(
            row.style_profile.castlingSide.uncastled,
            deltaStyle.castlingSide.uncastled,
          ),
        };
        const castlingTiming = {
          early: lerp(
            row.style_profile.castlingTiming.early,
            deltaStyle.castlingTiming.early,
          ),
          late: lerp(
            row.style_profile.castlingTiming.late,
            deltaStyle.castlingTiming.late,
          ),
        };
        nextStyle = {
          aggression,
          queenTradeRate,
          castlingSide,
          castlingTiming,
          summary: formatStyleSummary(
            aggression,
            queenTradeRate,
            castlingSide,
            castlingTiming,
          ),
        };

        const deltaClock = extractClockProfile(newGames);
        if (deltaClock.hasClockData) {
          nextClock = deltaClock;
        }
      }
    }

    const updatedProfile: PersonaProfile = {
      targetElo: nextTargetElo,
      platformElos: nextPlatformElos,
      gameCount: nextGameCount,
      openingTree: mergedTree,
      style: nextStyle,
      blunder: recalibrateBlunderForElo(row.blunder_profile, nextTargetElo),
      clock: nextClock,
    };

    const saved = await saveTwinSnapshot({
      chesscomUsername: chesscom,
      lichessUsername: lichess,
      displayName: row.display_name,
      profile: updatedProfile,
      lastGameAtMs: nextLastGameAtMs,
      nowMs,
    });

    return { updated: saved, newGames: newGames.length };
  } finally {
    await releaseSyncLock(row.twin_key);
  }
}
