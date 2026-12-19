import { mapHttpStatusToErrorCode, PlatformRequestError } from "./errors";
import { getLookbackCutoffMs, isHardEligible } from "./filter";
import { type ChesscomArchiveGame, normalizeChesscomGame } from "./normalize";
import type { NormalizedGame } from "./types";

const CHESSCOM_BASE_URL = "https://api.chess.com/pub/player";
export const DEFAULT_CHESSCOM_USER_AGENT = "EloTwin/0.1";
const ARCHIVE_TIMEOUT_MS = 10_000;

export interface ChesscomFetchOptions {
  nowMs?: number;
  userAgent?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  ignoreLookback?: boolean;
  untilMs?: number;
  sinceMs?: number;
}

export function buildChesscomHeaders(
  options: ChesscomFetchOptions = {},
): Record<string, string> {
  const configured =
    options.userAgent !== undefined
      ? options.userAgent
      : process.env.CHESSCOM_USER_AGENT;
  const userAgent =
    configured && configured.trim().length > 0
      ? configured.trim()
      : DEFAULT_CHESSCOM_USER_AGENT;

  return {
    "User-Agent": userAgent,
    Accept: "application/json",
  };
}

export function isArchiveWithinLookback(
  archiveUrl: string,
  nowMs: number = Date.now(),
): boolean {
  const match = archiveUrl.match(/\/(\d{4})\/(\d{2})\/?$/);
  if (!match) return true;

  const archiveYear = Number.parseInt(match[1], 10);
  const archiveMonth = Number.parseInt(match[2], 10); // 1-12
  const cutoffDate = new Date(getLookbackCutoffMs(nowMs));
  const cutoffYear = cutoffDate.getUTCFullYear();
  const cutoffMonth = cutoffDate.getUTCMonth() + 1; // 1-12

  if (archiveYear !== cutoffYear) {
    return archiveYear > cutoffYear;
  }
  return archiveMonth >= cutoffMonth;
}

export function isArchiveAtOrAfterCutoff(
  archiveUrl: string,
  cutoffMs: number,
): boolean {
  const match = archiveUrl.match(/\/(\d{4})\/(\d{2})\/?$/);
  if (!match) return true;

  const archiveYear = Number.parseInt(match[1], 10);
  const archiveMonth = Number.parseInt(match[2], 10); // 1-12
  const cutoffDate = new Date(cutoffMs);
  const cutoffYear = cutoffDate.getUTCFullYear();
  const cutoffMonth = cutoffDate.getUTCMonth() + 1; // 1-12

  if (archiveYear !== cutoffYear) {
    return archiveYear > cutoffYear;
  }
  return archiveMonth >= cutoffMonth;
}

export function isArchiveAtOrBeforeCutoff(
  archiveUrl: string,
  cutoffMs: number,
): boolean {
  const match = archiveUrl.match(/\/(\d{4})\/(\d{2})\/?$/);
  if (!match) return true;

  const archiveYear = Number.parseInt(match[1], 10);
  const archiveMonth = Number.parseInt(match[2], 10); // 1-12
  const cutoffDate = new Date(cutoffMs);
  const cutoffYear = cutoffDate.getUTCFullYear();
  const cutoffMonth = cutoffDate.getUTCMonth() + 1; // 1-12

  if (archiveYear !== cutoffYear) {
    return archiveYear < cutoffYear;
  }
  return archiveMonth <= cutoffMonth;
}

export async function* streamChesscomGames(
  username: string,
  options: ChesscomFetchOptions = {},
): AsyncGenerator<NormalizedGame[], void, void> {
  const nowMs = options.nowMs ?? Date.now();
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers = buildChesscomHeaders(options);
  const archivesUrl = `${CHESSCOM_BASE_URL}/${encodeURIComponent(username.trim().toLowerCase())}/games/archives`;

  let archivesRes: Response;
  try {
    archivesRes = await fetchImpl(archivesUrl, {
      method: "GET",
      headers,
      signal: options.signal,
    });
  } catch (err) {
    if (options.signal?.aborted) return;
    throw new PlatformRequestError("chesscom", "upstream_error", err);
  }

  if (!archivesRes.ok) {
    throw new PlatformRequestError(
      "chesscom",
      mapHttpStatusToErrorCode(archivesRes.status),
    );
  }

  let archivesPayload: { archives?: unknown };
  try {
    archivesPayload = (await archivesRes.json()) as { archives?: unknown };
  } catch (err) {
    throw new PlatformRequestError("chesscom", "upstream_error", err);
  }

  if (!Array.isArray(archivesPayload.archives)) {
    throw new PlatformRequestError("chesscom", "upstream_error");
  }

  const ignoreLookback = Boolean(options.ignoreLookback);
  const targetArchives = archivesPayload.archives
    .filter((entry): entry is string => typeof entry === "string")
    .filter((url) => {
      if (options.sinceMs !== undefined) {
        return isArchiveAtOrAfterCutoff(url, options.sinceMs);
      }
      if (ignoreLookback) {
        return options.untilMs !== undefined
          ? isArchiveAtOrBeforeCutoff(url, options.untilMs)
          : true;
      }
      return isArchiveWithinLookback(url, nowMs);
    })
    .reverse();

  let succeededArchives = 0;
  let lastArchiveError: PlatformRequestError | null = null;

  for (const archiveUrl of targetArchives) {
    if (options.signal?.aborted) return;

    let monthPayload: { games?: unknown } | null = null;
    let archiveErr: PlatformRequestError | null = null;

    // Retry once on transient network/socket close (e.g. uncached current-month timeout).
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (options.signal?.aborted) return;

      const timeoutSignal = AbortSignal.timeout(ARCHIVE_TIMEOUT_MS);
      const signal = options.signal
        ? AbortSignal.any([options.signal, timeoutSignal])
        : timeoutSignal;

      let monthRes: Response;
      try {
        monthRes = await fetchImpl(archiveUrl, {
          method: "GET",
          headers,
          signal,
        });
      } catch (err) {
        if (options.signal?.aborted) return;
        archiveErr = new PlatformRequestError("chesscom", "upstream_error", err);
        if (timeoutSignal.aborted) break;
        continue;
      }

      if (!monthRes.ok) {
        const code = mapHttpStatusToErrorCode(monthRes.status);
        archiveErr = new PlatformRequestError("chesscom", code);
        if (code === "not_found" || code === "rate_limited") {
          throw archiveErr;
        }
        continue;
      }

      try {
        monthPayload = (await monthRes.json()) as { games?: unknown };
        archiveErr = null;
        break;
      } catch (err) {
        if (options.signal?.aborted) return;
        archiveErr = new PlatformRequestError("chesscom", "upstream_error", err);
      }
    }

    if (archiveErr || !monthPayload) {
      lastArchiveError =
        archiveErr ?? new PlatformRequestError("chesscom", "upstream_error");
      // Skip a single flaky/timed-out month if more archives remain.
      continue;
    }

    if (!Array.isArray(monthPayload.games)) {
      lastArchiveError = new PlatformRequestError("chesscom", "upstream_error");
      continue;
    }

    succeededArchives += 1;

    const normalized: NormalizedGame[] = [];
    for (const rawGame of monthPayload.games as ChesscomArchiveGame[]) {
      const game = normalizeChesscomGame(rawGame, username);
      if (!game) continue;
      if (!isHardEligible(game, nowMs, { ignoreLookback })) continue;
      if (
        ignoreLookback &&
        options.untilMs !== undefined &&
        game.playedAt >= options.untilMs
      ) {
        continue;
      }
      normalized.push(game);
    }

    if (normalized.length > 0) {
      normalized.sort((a, b) => b.playedAt - a.playedAt);
      yield normalized;
    }
  }

  if (succeededArchives === 0 && lastArchiveError) {
    throw lastArchiveError;
  }
}
