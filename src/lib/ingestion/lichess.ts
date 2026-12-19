import { mapHttpStatusToErrorCode, PlatformRequestError } from "./errors";
import { getLookbackCutoffMs, isHardEligible } from "./filter";
import { type LichessNdjsonGame, normalizeLichessGame } from "./normalize";
import type { NormalizedGame } from "./types";

const LICHESS_BASE_URL = "https://lichess.org/api/games/user";
const LICHESS_MAX_FETCH = 3500;
const LICHESS_YIELD_BATCH_SIZE = 50;

export interface LichessFetchOptions {
  nowMs?: number;
  token?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  maxGames?: number;
  ignoreLookback?: boolean;
  untilMs?: number;
  sinceMs?: number;
}

export function buildLichessRequest(
  username: string,
  options: LichessFetchOptions = {},
): { url: string; headers: Record<string, string> } {
  const nowMs = options.nowMs ?? Date.now();
  const maxGames = options.maxGames ?? LICHESS_MAX_FETCH;

  const params = new URLSearchParams({
    perfType: "blitz,rapid,classical,bullet",
    pgnInJson: "true",
    clocks: "true",
    sort: "dateDesc",
    max: String(maxGames),
  });

  if (options.sinceMs !== undefined) {
    params.set("since", String(Math.floor(options.sinceMs)));
  } else if (options.ignoreLookback) {
    if (options.untilMs !== undefined) {
      params.set("until", String(options.untilMs));
    }
  } else {
    params.set("since", String(getLookbackCutoffMs(nowMs)));
  }

  const url = `${LICHESS_BASE_URL}/${encodeURIComponent(username.trim())}?${params.toString()}`;
  const headers: Record<string, string> = {
    Accept: "application/x-ndjson",
  };

  const token =
    options.token !== undefined ? options.token : process.env.LICHESS_TOKEN;
  if (token && token.trim().length > 0) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }

  return { url, headers };
}

export async function* streamLichessGames(
  username: string,
  options: LichessFetchOptions = {},
): AsyncGenerator<NormalizedGame[], void, void> {
  const nowMs = options.nowMs ?? Date.now();
  const fetchImpl = options.fetchImpl ?? fetch;
  const { url, headers } = buildLichessRequest(username, options);

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers,
      signal: options.signal,
    });
  } catch (err) {
    if (options.signal?.aborted) return;
    throw new PlatformRequestError("lichess", "upstream_error", err);
  }

  if (!response.ok) {
    throw new PlatformRequestError(
      "lichess",
      mapHttpStatusToErrorCode(response.status),
    );
  }

  const ignoreLookback = Boolean(options.ignoreLookback);

  if (!response.body) {
    const text = await response.text();
    const games = parseNdjsonLines(
      text.split(/\r?\n/),
      username,
      nowMs,
      ignoreLookback,
    );
    if (games.length > 0) {
      yield games;
    }
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let pending: NormalizedGame[] = [];

  try {
    while (true) {
      if (options.signal?.aborted) return;
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";

      const parsed = parseNdjsonLines(lines, username, nowMs, ignoreLookback);
      if (parsed.length > 0) {
        pending.push(...parsed);
        if (pending.length >= LICHESS_YIELD_BATCH_SIZE) {
          yield pending;
          pending = [];
        }
      }
    }

    buffer += decoder.decode();
    if (buffer.trim().length > 0) {
      const tail = parseNdjsonLines([buffer], username, nowMs, ignoreLookback);
      pending.push(...tail);
    }

    if (pending.length > 0) {
      yield pending;
    }
  } catch (err) {
    if (options.signal?.aborted) return;
    if (err instanceof PlatformRequestError) throw err;
    throw new PlatformRequestError("lichess", "upstream_error", err);
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore lock release error on already closed streams.
    }
  }
}

function parseNdjsonLines(
  lines: string[],
  username: string,
  nowMs: number,
  ignoreLookback: boolean,
): NormalizedGame[] {
  const games: NormalizedGame[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    let parsed: LichessNdjsonGame;
    try {
      parsed = JSON.parse(line) as LichessNdjsonGame;
    } catch (err) {
      throw new PlatformRequestError("lichess", "upstream_error", err);
    }

    const normalized = normalizeLichessGame(parsed, username);
    if (normalized && isHardEligible(normalized, nowMs, { ignoreLookback })) {
      games.push(normalized);
    }
  }

  return games;
}
