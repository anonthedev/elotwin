import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/ingestion/route";
import {
  buildChesscomHeaders,
  DEFAULT_CHESSCOM_USER_AGENT,
  isArchiveAtOrBeforeCutoff,
  streamChesscomGames,
} from "../chesscom";
import { PlatformRequestError } from "../errors";
import { getLookbackCutoffMs } from "../filter";
import { buildLichessRequest, streamLichessGames } from "../lichess";
import {
  allTimeFallbackNoticeMessage,
  EMPTY_INPUT_ERROR,
  notEnoughGamesMessage,
  partialFailureWarningMessage,
  platformErrorMessage,
} from "../messages";
import { runIngestionStream } from "../service";
import type { IngestionStreamEvent, NormalizedGame, Platform } from "../types";

const NOW_MS = Date.UTC(2026, 11, 18, 0, 0, 0);
const TEN_MOVES = [
  "e2e4",
  "e7e5",
  "g1f3",
  "b8c6",
  "f1b5",
  "a7a6",
  "b5a4",
  "g8f6",
  "e1g1",
  "f8e7",
];

function makeNormalizedGames(
  platform: Platform,
  count: number,
  startOffsetMs = 0,
): NormalizedGame[] {
  return Array.from({ length: count }, (_, i) => ({
    platform,
    id: `${platform}-${i}`,
    playedAt: NOW_MS - startOffsetMs - i * 1_000,
    timeControl: "180+2",
    timeClass: "blitz",
    rated: true,
    playerColor: "white",
    playerElo: 1700,
    opponentElo: 1700,
    result: "win",
    movesUci: TEN_MOVES,
    clocksSeconds: null,
  }));
}

async function collectEvents(
  gen: AsyncGenerator<IngestionStreamEvent, void, void>,
): Promise<IngestionStreamEvent[]> {
  const events: IngestionStreamEvent[] = [];
  for await (const event of gen) {
    events.push(event);
  }
  return events;
}

describe("adapters and ingestion service", () => {
  const originalLichessToken = process.env.LICHESS_TOKEN;
  const originalChesscomUa = process.env.CHESSCOM_USER_AGENT;

  afterEach(() => {
    if (originalLichessToken === undefined) {
      delete process.env.LICHESS_TOKEN;
    } else {
      process.env.LICHESS_TOKEN = originalLichessToken;
    }
    if (originalChesscomUa === undefined) {
      delete process.env.CHESSCOM_USER_AGENT;
    } else {
      process.env.CHESSCOM_USER_AGENT = originalChesscomUa;
    }
    vi.restoreAllMocks();
  });

  it("attaches Authorization: Bearer to Lichess requests when LICHESS_TOKEN is set and omits it when unset", () => {
    process.env.LICHESS_TOKEN = "lip_secret_token";
    const withToken = buildLichessRequest("DrNykterstein", { nowMs: NOW_MS });
    expect(withToken.headers.Authorization).toBe("Bearer lip_secret_token");
    expect(withToken.headers.Accept).toBe("application/x-ndjson");

    delete process.env.LICHESS_TOKEN;
    const withoutToken = buildLichessRequest("DrNykterstein", {
      nowMs: NOW_MS,
    });
    expect(withoutToken.headers.Authorization).toBeUndefined();
  });

  it("sends User-Agent from CHESSCOM_USER_AGENT (or EloTwin/0.1 when unset) on Chess.com requests", () => {
    process.env.CHESSCOM_USER_AGENT = "EloTwin/0.1 opss59332@gmail.com";
    const configured = buildChesscomHeaders();
    expect(configured["User-Agent"]).toBe("EloTwin/0.1 opss59332@gmail.com");

    delete process.env.CHESSCOM_USER_AGENT;
    const fallback = buildChesscomHeaders();
    expect(fallback["User-Agent"]).toBe(DEFAULT_CHESSCOM_USER_AGENT);
  });

  it("maps HTTP 404, 429, and 5xx responses from Lichess and Chess.com to exact error messages and partial dual-account warnings", async () => {
    for (const [status, expectedCode] of [
      [404, "not_found"],
      [429, "rate_limited"],
      [503, "upstream_error"],
    ] as const) {
      const mockFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("", { status }));

      await expect(
        streamLichessGames("ghost", {
          fetchImpl: mockFetch,
          nowMs: NOW_MS,
        }).next(),
      ).rejects.toMatchObject({
        platform: "lichess",
        code: expectedCode,
        message: platformErrorMessage("lichess", expectedCode),
      });

      await expect(
        streamChesscomGames("ghost", {
          fetchImpl: mockFetch,
          nowMs: NOW_MS,
        }).next(),
      ).rejects.toMatchObject({
        platform: "chesscom",
        code: expectedCode,
        message: platformErrorMessage("chesscom", expectedCode),
      });
    }

    expect(platformErrorMessage("lichess", "not_found")).toBe(
      "Account not found on Lichess.",
    );
    expect(platformErrorMessage("chesscom", "rate_limited")).toBe(
      "Chess.com rate limit reached. Try again in a moment.",
    );
    expect(platformErrorMessage("lichess", "upstream_error")).toBe(
      "Could not reach Lichess. Try again.",
    );
    expect(partialFailureWarningMessage("chesscom", "not_found")).toBe(
      "Could not load Chess.com (account not found). Continuing with Lichess.",
    );
    expect(partialFailureWarningMessage("lichess", "rate_limited")).toBe(
      "Could not load Lichess (rate limit reached). Continuing with Chess.com.",
    );
  });

  it("expands from the 24-month window to all-time games when fewer than 100 qualify in the last 24 months, and rejects only if all-time games remain under 100", async () => {
    const cutoffMs = getLookbackCutoffMs(NOW_MS);
    const threeYearsAgoOffset = 3 * 365 * 24 * 60 * 60 * 1_000;

    // Lichess URL switches from since= to until= on all-time fallback.
    const normalReq = buildLichessRequest("alice", { nowMs: NOW_MS });
    expect(normalReq.url).toContain(`since=${cutoffMs}`);
    expect(normalReq.url).not.toContain("until=");
    const allTimeReq = buildLichessRequest("alice", {
      nowMs: NOW_MS,
      ignoreLookback: true,
      untilMs: cutoffMs,
    });
    expect(allTimeReq.url).not.toContain("since=");
    expect(allTimeReq.url).toContain(`until=${cutoffMs}`);

    // Chess.com archive cutoff selects boundary and older archives.
    expect(
      isArchiveAtOrBeforeCutoff(
        "https://api.chess.com/pub/player/alice/games/2024/12",
        cutoffMs,
      ),
    ).toBe(true);
    expect(
      isArchiveAtOrBeforeCutoff(
        "https://api.chess.com/pub/player/alice/games/2023/05",
        cutoffMs,
      ),
    ).toBe(true);
    expect(
      isArchiveAtOrBeforeCutoff(
        "https://api.chess.com/pub/player/alice/games/2025/01",
        cutoffMs,
      ),
    ).toBe(false);

    // Case 1: 40 recent games (< 100) + 90 older all-time games -> succeeds with 130 games.
    const expandedEvents = await collectEvents(
      runIngestionStream(
        { lichessUsername: "alice", chesscomUsername: "alice" },
        {
          nowMs: NOW_MS,
          streamChesscom: async function* (_user, opts) {
            if (opts?.ignoreLookback) {
              yield makeNormalizedGames("chesscom", 50, threeYearsAgoOffset).map(
                (g, i) => ({ ...g, id: `cc-old-${i}` }),
              );
            } else {
              yield makeNormalizedGames("chesscom", 20);
            }
          },
          streamLichess: async function* (_user, opts) {
            if (opts?.ignoreLookback) {
              yield makeNormalizedGames("lichess", 40, threeYearsAgoOffset).map(
                (g, i) => ({ ...g, id: `li-old-${i}` }),
              );
            } else {
              yield makeNormalizedGames("lichess", 20);
            }
          },
        },
      ),
    );

    expect(expandedEvents[0]).toEqual({
      type: "notice",
      message: allTimeFallbackNoticeMessage(40),
    });
    expect(expandedEvents[1]).toMatchObject({
      type: "initial",
      totalLoaded: 130,
      hasMore: false,
    });
    expect(expandedEvents[2]).toEqual({ type: "done", totalLoaded: 130 });

    // Case 2: Even after all-time fallback, total combined games = 85 (< 100) -> exact error.
    const stillTooFewEvents = await collectEvents(
      runIngestionStream(
        { lichessUsername: "alice", chesscomUsername: "alice" },
        {
          nowMs: NOW_MS,
          streamChesscom: async function* (_user, opts) {
            if (opts?.ignoreLookback) {
              yield makeNormalizedGames("chesscom", 10, threeYearsAgoOffset).map(
                (g, i) => ({ ...g, id: `cc-old-${i}` }),
              );
            } else {
              yield makeNormalizedGames("chesscom", 30);
            }
          },
          streamLichess: async function* (_user, opts) {
            if (opts?.ignoreLookback) {
              yield makeNormalizedGames("lichess", 15, threeYearsAgoOffset).map(
                (g, i) => ({ ...g, id: `li-old-${i}` }),
              );
            } else {
              yield makeNormalizedGames("lichess", 30);
            }
          },
        },
      ),
    );

    expect(stillTooFewEvents).toEqual([
      {
        type: "error",
        errors: [notEnoughGamesMessage(85)],
      },
    ]);
    expect(notEnoughGamesMessage(85)).toBe(
      "Not enough games yet (found 85 of 100 required).",
    );
  });

  it("continues streaming from the surviving platform with a warning when one of two accounts fails, and errors if the surviving platform finishes under 100 games", async () => {
    // Surviving platform has >= 100 games -> warning + initial + done.
    const successEvents = await collectEvents(
      runIngestionStream(
        { lichessUsername: "alice", chesscomUsername: "missing_user" },
        {
          nowMs: NOW_MS,
          streamChesscom: async function* () {
            throw new PlatformRequestError("chesscom", "not_found");
          },
          streamLichess: async function* () {
            yield makeNormalizedGames("lichess", 130);
          },
        },
      ),
    );

    expect(successEvents[0]).toEqual({
      type: "warning",
      warning: {
        platform: "chesscom",
        otherPlatform: "lichess",
        code: "not_found",
        message:
          "Could not load Chess.com (account not found). Continuing with Lichess.",
      },
    });
    expect(successEvents[1]).toMatchObject({
      type: "initial",
      totalLoaded: 130,
      hasMore: false,
    });
    expect(successEvents[2]).toEqual({ type: "done", totalLoaded: 130 });

    // Surviving platform has < 100 games even all-time -> warning + not enough games error.
    const underMinEvents = await collectEvents(
      runIngestionStream(
        { lichessUsername: "missing_user", chesscomUsername: "small_user" },
        {
          nowMs: NOW_MS,
          streamChesscom: async function* (_user, opts) {
            if (!opts?.ignoreLookback) {
              yield makeNormalizedGames("chesscom", 60);
            }
          },
          streamLichess: async function* () {
            throw new PlatformRequestError("lichess", "not_found");
          },
        },
      ),
    );

    expect(underMinEvents).toEqual([
      {
        type: "warning",
        warning: {
          platform: "lichess",
          otherPlatform: "chesscom",
          code: "not_found",
          message:
            "Could not load Lichess (account not found). Continuing with Chess.com.",
        },
      },
      {
        type: "error",
        errors: ["Not enough games yet (found 60 of 100 required)."],
      },
    ]);

    // Both platforms fail -> both errors and no warning.
    const bothFailEvents = await collectEvents(
      runIngestionStream(
        { lichessUsername: "missing_li", chesscomUsername: "missing_cc" },
        {
          nowMs: NOW_MS,
          streamChesscom: async function* () {
            throw new PlatformRequestError("chesscom", "not_found");
          },
          streamLichess: async function* () {
            throw new PlatformRequestError("lichess", "rate_limited");
          },
        },
      ),
    );

    expect(bothFailEvents).toEqual([
      {
        type: "error",
        errors: [
          "Account not found on Chess.com.",
          "Lichess rate limit reached. Try again in a moment.",
        ],
      },
    ]);
  });

  it("streams initial 200 Chess.com-first (filling shortfalls from Lichess) and caps combined background batches at 2,500 newest-first", async () => {
    // Case 1: Chess.com has only 150 total games -> Lichess fills 50 initial + streams up to 2,500.
    const shortfallEvents = await collectEvents(
      runIngestionStream(
        { lichessUsername: "alice_li", chesscomUsername: "alice_cc" },
        {
          nowMs: NOW_MS,
          streamChesscom: async function* () {
            yield makeNormalizedGames("chesscom", 150, 0);
          },
          streamLichess: async function* () {
            yield makeNormalizedGames("lichess", 2600, 100_000);
          },
        },
      ),
    );

    const shortfallInitial = shortfallEvents.find((e) => e.type === "initial");
    expect(shortfallInitial).toBeDefined();
    if (shortfallInitial?.type === "initial") {
      expect(shortfallInitial.games).toHaveLength(200);
      expect(
        shortfallInitial.games
          .slice(0, 150)
          .every((g) => g.platform === "chesscom"),
      ).toBe(true);
      expect(
        shortfallInitial.games.slice(150).every((g) => g.platform === "lichess"),
      ).toBe(true);
      expect(shortfallInitial.hasMore).toBe(true);
    }

    const shortfallBatchGames = shortfallEvents
      .filter((e) => e.type === "batch")
      .flatMap((e) => (e.type === "batch" ? e.games : []));
    expect(shortfallEvents[shortfallEvents.length - 1]).toEqual({
      type: "done",
      totalLoaded: 2500,
    });
    expect(200 + shortfallBatchGames.length).toBe(2500);

    // Case 2: Both platforms have > 1,000 games -> initial 200 all Chess.com, Phase 2 merges both newest-first up to 2,500.
    const bothLargeEvents = await collectEvents(
      runIngestionStream(
        { lichessUsername: "alice_li", chesscomUsername: "alice_cc" },
        {
          nowMs: NOW_MS,
          streamChesscom: async function* () {
            yield makeNormalizedGames("chesscom", 150, 0);
            yield makeNormalizedGames("chesscom", 1400, 200_000).map((g, i) => ({
              ...g,
              id: `chesscom-extra-${i}`,
            }));
          },
          streamLichess: async function* () {
            yield makeNormalizedGames("lichess", 1300, 100_000);
          },
        },
      ),
    );

    const bothInitial = bothLargeEvents.find((e) => e.type === "initial");
    expect(bothInitial?.type).toBe("initial");
    if (bothInitial?.type === "initial") {
      expect(bothInitial.games).toHaveLength(200);
      expect(bothInitial.games.every((g) => g.platform === "chesscom")).toBe(
        true,
      );
    }
    const bothBatchGames = bothLargeEvents
      .filter((e) => e.type === "batch")
      .flatMap((e) => (e.type === "batch" ? e.games : []));
    expect(bothBatchGames.some((g) => g.platform === "lichess")).toBe(true);
    expect(bothLargeEvents[bothLargeEvents.length - 1]).toEqual({
      type: "done",
      totalLoaded: 2500,
    });
    expect(200 + bothBatchGames.length).toBe(2500);
  });

  it("returns the empty-input error when both usernames are blank or whitespace", async () => {
    const events = await collectEvents(
      runIngestionStream({ lichessUsername: "   ", chesscomUsername: "" }),
    );
    expect(events).toEqual([{ type: "error", errors: [EMPTY_INPUT_ERROR] }]);

    const req = new Request("http://localhost:3000/api/ingestion", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lichessUsername: "  ", chesscomUsername: "" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      type: "error",
      errors: [EMPTY_INPUT_ERROR],
    });
  });
});
