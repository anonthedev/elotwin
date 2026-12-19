import { type ChesscomFetchOptions, streamChesscomGames } from "./chesscom";
import { PlatformRequestError } from "./errors";
import {
  buildInitialBatch,
  dedupeAndOrderGames,
  gameMatchesTier,
  getLookbackCutoffMs,
  INITIAL_BATCH_CAP,
  MIN_REQUIRED_GAMES,
  type SelectionTier,
  selectGamesByTier,
  TOTAL_GAME_CAP,
} from "./filter";
import { type LichessFetchOptions, streamLichessGames } from "./lichess";
import {
  allTimeFallbackNoticeMessage,
  EMPTY_INPUT_ERROR,
  notEnoughGamesMessage,
  otherPlatform,
  partialFailureWarningMessage,
} from "./messages";
import type {
  IngestionRequest,
  IngestionStreamEvent,
  NormalizedGame,
  Platform,
  PlatformWarning,
} from "./types";

const STREAM_BATCH_SIZE = 100;

export interface IngestionServiceOptions {
  nowMs?: number;
  signal?: AbortSignal;
  lichessOptions?: LichessFetchOptions;
  chesscomOptions?: ChesscomFetchOptions;
  streamChesscom?: typeof streamChesscomGames;
  streamLichess?: typeof streamLichessGames;
}

interface PlatformCursor {
  platform: Platform;
  iterator: AsyncGenerator<NormalizedGame[], void, void> | null;
  done: boolean;
  opened: boolean;
  failed: PlatformRequestError | null;
  buffer: NormalizedGame[];
  allFetched: NormalizedGame[];
  open: () => AsyncGenerator<NormalizedGame[], void, void>;
}

function createCursor(
  platform: Platform,
  open: () => AsyncGenerator<NormalizedGame[], void, void>,
): PlatformCursor {
  return {
    platform,
    iterator: null,
    done: false,
    opened: false,
    failed: null,
    buffer: [],
    allFetched: [],
    open,
  };
}

async function pullNextBatch(cursor: PlatformCursor): Promise<boolean> {
  if (cursor.done) return false;
  if (!cursor.opened) {
    cursor.iterator = cursor.open();
    cursor.opened = true;
  }
  if (!cursor.iterator) {
    cursor.done = true;
    return false;
  }

  try {
    const next = await cursor.iterator.next();
    if (next.done) {
      cursor.done = true;
      return false;
    }
    if (next.value.length > 0) {
      cursor.allFetched.push(...next.value);
      cursor.buffer.push(...next.value);
    }
    return true;
  } catch (err) {
    cursor.done = true;
    cursor.failed =
      err instanceof PlatformRequestError
        ? err
        : new PlatformRequestError(cursor.platform, "upstream_error", err);
    return false;
  }
}

function countTier1(games: NormalizedGame[]): number {
  const seen = new Set<string>();
  let count = 0;
  for (const game of games) {
    if (!game.rated || game.timeClass === "bullet") continue;
    const key = `${game.platform}:${game.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    count += 1;
  }
  return count;
}

function makeWarning(failed: PlatformRequestError): PlatformWarning {
  return {
    platform: failed.platform,
    otherPlatform: otherPlatform(failed.platform),
    code: failed.code,
    message: partialFailureWarningMessage(failed.platform, failed.code),
  };
}

async function closeCursor(cursor: PlatformCursor | null): Promise<void> {
  if (!cursor?.iterator) return;
  try {
    await cursor.iterator.return();
  } catch {
    // Ignore close errors.
  }
}

export async function* runIngestionStream(
  request: IngestionRequest,
  options: IngestionServiceOptions = {},
): AsyncGenerator<IngestionStreamEvent, void, void> {
  const lichessUsername = request.lichessUsername?.trim() ?? "";
  const chesscomUsername = request.chesscomUsername?.trim() ?? "";

  if (!lichessUsername && !chesscomUsername) {
    yield { type: "error", errors: [EMPTY_INPUT_ERROR] };
    return;
  }

  const nowMs = options.nowMs ?? Date.now();
  const lookbackCutoffMs = getLookbackCutoffMs(nowMs);
  const chesscomFn = options.streamChesscom ?? streamChesscomGames;
  const lichessFn = options.streamLichess ?? streamLichessGames;

  let chesscomCursor = chesscomUsername
    ? createCursor("chesscom", () =>
        chesscomFn(chesscomUsername, {
          nowMs,
          signal: options.signal,
          ...options.chesscomOptions,
        }),
      )
    : null;

  let lichessCursor = lichessUsername
    ? createCursor("lichess", () =>
        lichessFn(lichessUsername, {
          nowMs,
          signal: options.signal,
          ...options.lichessOptions,
        }),
      )
    : null;

  const isDual = Boolean(chesscomCursor && lichessCursor);
  const warnedPlatforms = new Set<Platform>();

  try {
    // Phase 1: prioritize Chess.com up to 200 Tier-1 games first.
    if (chesscomCursor) {
      while (
        !chesscomCursor.done &&
        !options.signal?.aborted &&
        countTier1(chesscomCursor.allFetched) < INITIAL_BATCH_CAP
      ) {
        await pullNextBatch(chesscomCursor);
      }
    }

    if (options.signal?.aborted) return;

    // If Lichess is provided and we don't yet have 200 Tier-1 games, pull Lichess now.
    if (
      lichessCursor &&
      countTier1(chesscomCursor?.allFetched ?? []) < INITIAL_BATCH_CAP
    ) {
      while (
        !lichessCursor.done &&
        !options.signal?.aborted &&
        countTier1([
          ...(chesscomCursor?.allFetched ?? []),
          ...lichessCursor.allFetched,
        ]) < INITIAL_BATCH_CAP
      ) {
        await pullNextBatch(lichessCursor);
      }
    }

    if (options.signal?.aborted) return;

    // Check total failure vs partial failure after Phase 1.
    const chesscomFailed = chesscomCursor?.failed ?? null;
    const lichessFailed = lichessCursor?.failed ?? null;

    if (isDual && chesscomFailed && lichessFailed) {
      yield {
        type: "error",
        errors: [chesscomFailed.message, lichessFailed.message],
      };
      return;
    }

    if (!isDual && chesscomFailed) {
      yield { type: "error", errors: [chesscomFailed.message] };
      return;
    }

    if (!isDual && lichessFailed) {
      yield { type: "error", errors: [lichessFailed.message] };
      return;
    }

    // Emit partial dual-account warning if one platform failed in Phase 1.
    if (isDual && chesscomFailed && !warnedPlatforms.has("chesscom")) {
      warnedPlatforms.add("chesscom");
      yield { type: "warning", warning: makeWarning(chesscomFailed) };
    }
    if (isDual && lichessFailed && !warnedPlatforms.has("lichess")) {
      warnedPlatforms.add("lichess");
      yield { type: "warning", warning: makeWarning(lichessFailed) };
    }

    let combinedFetched = [
      ...(chesscomCursor?.allFetched ?? []),
      ...(lichessCursor?.allFetched ?? []),
    ];
    let selection = selectGamesByTier(combinedFetched, nowMs);
    let anyStreamHasMore = Boolean(
      (chesscomCursor && !chesscomCursor.done) ||
        (lichessCursor && !lichessCursor.done),
    );

    // All-time lookback fallback when 24-month window finishes with < 100 qualifying games.
    let recentQualifyingCountForNotice: number | null = null;
    if (!anyStreamHasMore && selection.games.length < MIN_REQUIRED_GAMES) {
      recentQualifyingCountForNotice = selection.games.length;
      const priorChesscomGames = chesscomCursor?.allFetched ?? [];
      const priorLichessGames = lichessCursor?.allFetched ?? [];
      await Promise.all([
        closeCursor(chesscomCursor),
        closeCursor(lichessCursor),
      ]);

      chesscomCursor =
        chesscomUsername && !chesscomFailed
          ? createCursor("chesscom", () =>
              chesscomFn(chesscomUsername, {
                nowMs,
                signal: options.signal,
                ignoreLookback: true,
                untilMs: lookbackCutoffMs,
                ...options.chesscomOptions,
              }),
            )
          : null;
      if (chesscomCursor) {
        chesscomCursor.allFetched = [...priorChesscomGames];
      }

      lichessCursor =
        lichessUsername && !lichessFailed
          ? createCursor("lichess", () =>
              lichessFn(lichessUsername, {
                nowMs,
                signal: options.signal,
                ignoreLookback: true,
                untilMs: lookbackCutoffMs,
                ...options.lichessOptions,
              }),
            )
          : null;
      if (lichessCursor) {
        lichessCursor.allFetched = [...priorLichessGames];
      }

      if (chesscomCursor) {
        while (
          !chesscomCursor.done &&
          !options.signal?.aborted &&
          countTier1(chesscomCursor.allFetched) < INITIAL_BATCH_CAP
        ) {
          await pullNextBatch(chesscomCursor);
        }
      }

      if (options.signal?.aborted) return;

      if (
        lichessCursor &&
        countTier1(chesscomCursor?.allFetched ?? []) < INITIAL_BATCH_CAP
      ) {
        while (
          !lichessCursor.done &&
          !options.signal?.aborted &&
          countTier1([
            ...(chesscomCursor?.allFetched ?? []),
            ...lichessCursor.allFetched,
          ]) < INITIAL_BATCH_CAP
        ) {
          await pullNextBatch(lichessCursor);
        }
      }

      if (options.signal?.aborted) return;

      const allTimeChesscomFailed = chesscomCursor?.failed ?? null;
      const allTimeLichessFailed = lichessCursor?.failed ?? null;

      if (!isDual && allTimeChesscomFailed) {
        yield { type: "error", errors: [allTimeChesscomFailed.message] };
        return;
      }
      if (!isDual && allTimeLichessFailed) {
        yield { type: "error", errors: [allTimeLichessFailed.message] };
        return;
      }
      if (isDual && allTimeChesscomFailed && allTimeLichessFailed) {
        yield {
          type: "error",
          errors: [allTimeChesscomFailed.message, allTimeLichessFailed.message],
        };
        return;
      }

      if (
        isDual &&
        allTimeChesscomFailed &&
        !warnedPlatforms.has("chesscom")
      ) {
        warnedPlatforms.add("chesscom");
        yield {
          type: "warning",
          warning: makeWarning(allTimeChesscomFailed),
        };
      }
      if (isDual && allTimeLichessFailed && !warnedPlatforms.has("lichess")) {
        warnedPlatforms.add("lichess");
        yield {
          type: "warning",
          warning: makeWarning(allTimeLichessFailed),
        };
      }

      combinedFetched = [
        ...(chesscomCursor?.allFetched ?? priorChesscomGames),
        ...(lichessCursor?.allFetched ?? priorLichessGames),
      ];
      selection = selectGamesByTier(combinedFetched, nowMs, {
        ignoreLookback: true,
      });
      anyStreamHasMore = Boolean(
        (chesscomCursor && !chesscomCursor.done) ||
          (lichessCursor && !lichessCursor.done),
      );
    }

    const activeTier: SelectionTier = selection.tier;
    const includeCasualBullet = selection.includeCasualBullet;

    const chesscomSelected = selection.games.filter(
      (game) => game.platform === "chesscom",
    );
    const lichessSelected = selection.games.filter(
      (game) => game.platform === "lichess",
    );

    // If all streams (including all-time fallback) finished with < 100 games, reject.
    if (!anyStreamHasMore && selection.games.length < MIN_REQUIRED_GAMES) {
      yield {
        type: "error",
        errors: [notEnoughGamesMessage(selection.games.length)],
      };
      return;
    }

    if (recentQualifyingCountForNotice !== null) {
      yield {
        type: "notice",
        message: allTimeFallbackNoticeMessage(recentQualifyingCountForNotice),
      };
    }

    const { initial, remaining } = buildInitialBatch(
      chesscomSelected,
      lichessSelected,
    );

    const emittedIds = new Set<string>(
      initial.map((game) => `${game.platform}:${game.id}`),
    );
    let totalLoaded = initial.length;
    const hasMore =
      totalLoaded < TOTAL_GAME_CAP && (remaining.length > 0 || anyStreamHasMore);

    yield {
      type: "initial",
      games: initial,
      totalLoaded,
      hasMore,
    };

    if (!hasMore) {
      yield { type: "done", totalLoaded };
      return;
    }

    // Seed Phase 2 queues with un-emitted games already fetched in Phase 1.
    const chesscomQueue: NormalizedGame[] = dedupeAndOrderGames(
      remaining.filter((g) => g.platform === "chesscom"),
      -1,
    );
    const lichessQueue: NormalizedGame[] = dedupeAndOrderGames(
      remaining.filter((g) => g.platform === "lichess"),
      -1,
    );

    if (chesscomCursor) chesscomCursor.buffer = [];
    if (lichessCursor) lichessCursor.buffer = [];

    const refillQueue = async (
      cursor: PlatformCursor | null,
      queue: NormalizedGame[],
    ): Promise<PlatformWarning | null> => {
      if (!cursor || cursor.done || queue.length > 0) return null;

      while (!cursor.done && queue.length === 0 && !options.signal?.aborted) {
        await pullNextBatch(cursor);
        if (cursor.failed) {
          if (isDual && !warnedPlatforms.has(cursor.platform)) {
            warnedPlatforms.add(cursor.platform);
            return makeWarning(cursor.failed);
          }
          return null;
        }
        if (cursor.buffer.length > 0) {
          const matching = cursor.buffer.filter(
            (game) =>
              gameMatchesTier(game, activeTier, includeCasualBullet) &&
              !emittedIds.has(`${game.platform}:${game.id}`),
          );
          cursor.buffer = [];
          if (matching.length > 0) {
            matching.sort((a, b) => b.playedAt - a.playedAt);
            queue.push(...matching);
          }
        }
      }

      return null;
    };

    // Phase 2: 2-way newest-first merge up to TOTAL_GAME_CAP (2500).
    while (totalLoaded < TOTAL_GAME_CAP && !options.signal?.aborted) {
      const chesscomWarning = await refillQueue(chesscomCursor, chesscomQueue);
      if (chesscomWarning) {
        yield { type: "warning", warning: chesscomWarning };
      }

      const lichessWarning = await refillQueue(lichessCursor, lichessQueue);
      if (lichessWarning) {
        yield { type: "warning", warning: lichessWarning };
      }

      if (chesscomQueue.length === 0 && lichessQueue.length === 0) {
        break;
      }

      const batch: NormalizedGame[] = [];
      const targetBatchLimit = Math.min(
        STREAM_BATCH_SIZE,
        TOTAL_GAME_CAP - totalLoaded,
      );

      while (
        batch.length < targetBatchLimit &&
        (chesscomQueue.length > 0 || lichessQueue.length > 0)
      ) {
        // Ensure we refill if one side runs empty while the other still has items,
        // so newest-first ordering across platforms stays accurate.
        if (chesscomQueue.length === 0 && chesscomCursor && !chesscomCursor.done) {
          const w = await refillQueue(chesscomCursor, chesscomQueue);
          if (w) yield { type: "warning", warning: w };
        }
        if (lichessQueue.length === 0 && lichessCursor && !lichessCursor.done) {
          const w = await refillQueue(lichessCursor, lichessQueue);
          if (w) yield { type: "warning", warning: w };
        }

        const nextChesscom = chesscomQueue[0];
        const nextLichess = lichessQueue[0];

        let chosen: NormalizedGame | undefined;
        if (nextChesscom && nextLichess) {
          chosen =
            nextChesscom.playedAt >= nextLichess.playedAt
              ? chesscomQueue.shift()
              : lichessQueue.shift();
        } else if (nextChesscom) {
          chosen = chesscomQueue.shift();
        } else if (nextLichess) {
          chosen = lichessQueue.shift();
        }

        if (!chosen) break;

        const key = `${chosen.platform}:${chosen.id}`;
        if (emittedIds.has(key)) continue;
        emittedIds.add(key);
        batch.push(chosen);
      }

      if (batch.length > 0) {
        totalLoaded += batch.length;
        yield {
          type: "batch",
          games: batch,
          totalLoaded,
        };
      }
    }

    if (!options.signal?.aborted) {
      yield { type: "done", totalLoaded };
    }
  } finally {
    await Promise.all([closeCursor(chesscomCursor), closeCursor(lichessCursor)]);
  }
}
