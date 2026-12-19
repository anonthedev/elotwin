import { beforeEach, describe, expect, it } from "vitest";
import type { IngestionStreamEvent, NormalizedGame } from "@/lib/ingestion/types";
import { RATE_LIMIT_ERROR } from "@/lib/ingestion/messages";
import { useEloTwinStore } from "../store";

function makeSampleGames(count: number): NormalizedGame[] {
  return Array.from({ length: count }, (_, i) => ({
    platform: "chesscom",
    id: `cc-${i}`,
    playedAt: Date.UTC(2026, 11, 18) - i * 60_000,
    timeControl: "300",
    timeClass: "blitz",
    rated: true,
    playerColor: "white",
    playerElo: 1200,
    opponentElo: 1200,
    result: "win",
    movesUci: [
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
    ],
    clocksSeconds: null,
  }));
}

describe("Zustand EloTwin store (clocks, game lifecycle, and shared twin state)", () => {
  beforeEach(() => {
    useEloTwinStore.getState().resetStoreForTest();
  });

  it("starts countdown clocks only after White's first move, applies increments on move completion, and detects timeout at 0", () => {
    const store = useEloTwinStore.getState();
    store.startGame({ playAsChoice: "white", timeControl: "3+2" });

    // Before White's first move, ticking does not subtract time.
    expect(useEloTwinStore.getState().clocksStarted).toBe(false);
    expect(useEloTwinStore.getState().tickClock(5_000)).toBe(false);
    expect(useEloTwinStore.getState().clocksMs.white).toBe(180_000);

    // White plays move 1 -> clocks start ticking (now Black's turn).
    useEloTwinStore.getState().applyMove("e2e4");
    expect(useEloTwinStore.getState().clocksStarted).toBe(true);
    expect(useEloTwinStore.getState().chess.turn).toBe("black");

    // Black thinks 4 seconds, then replies -> gets +2s increment.
    expect(useEloTwinStore.getState().tickClock(4_000)).toBe(false);
    expect(useEloTwinStore.getState().clocksMs.black).toBe(176_000);
    useEloTwinStore.getState().applyMove("e7e5");
    expect(useEloTwinStore.getState().clocksMs.black).toBe(178_000);

    // White's clock flags when ticking past 0.
    expect(useEloTwinStore.getState().tickClock(185_000)).toBe(true);
    const ended = useEloTwinStore.getState();
    expect(ended.clocksMs.white).toBe(0);
    expect(ended.phase).toBe("ended");
    expect(ended.chess.outcome).toEqual({
      result: "0-1",
      winner: "black",
      reason: "Time out",
    });
  });

  it("preserves loaded twin games across route transitions and resets game state cleanly on New game, Rematch, Resign, and Switch sides", () => {
    const sampleGames = makeSampleGames(120);
    useEloTwinStore
      .getState()
      .setLoadedTwinForTest(
        { chesscomUsername: "Alice", lichessUsername: "" },
        sampleGames,
      );

    expect(useEloTwinStore.getState().matchesLoadedTwin("alice", "")).toBe(true);
    expect(useEloTwinStore.getState().games).toHaveLength(120);

    // Start game as White, make a move, then Resign.
    useEloTwinStore
      .getState()
      .startGame({ playAsChoice: "white", timeControl: "5+0" });
    useEloTwinStore.getState().applyMove("e2e4");
    useEloTwinStore.getState().resign();

    expect(useEloTwinStore.getState().phase).toBe("ended");
    expect(useEloTwinStore.getState().chess.outcome).toEqual({
      result: "0-1",
      winner: "black",
      reason: "Resignation",
    });

    // Rematch keeps same side & time control and resets board + clocks.
    useEloTwinStore.getState().rematch();
    expect(useEloTwinStore.getState().phase).toBe("playing");
    expect(useEloTwinStore.getState().playerColor).toBe("white");
    expect(useEloTwinStore.getState().chess.moves).toHaveLength(0);
    expect(useEloTwinStore.getState().clocksMs).toEqual({
      white: 300_000,
      black: 300_000,
    });

    // Switch sides flips playerColor to Black and orients board to Black.
    useEloTwinStore.getState().switchSides();
    expect(useEloTwinStore.getState().phase).toBe("playing");
    expect(useEloTwinStore.getState().playerColor).toBe("black");
    expect(useEloTwinStore.getState().boardOrientation).toBe("black");

    // New game returns to setup while preserving loaded twin games.
    useEloTwinStore.getState().newGameSetup();
    expect(useEloTwinStore.getState().phase).toBe("setup");
    expect(useEloTwinStore.getState().games).toHaveLength(120);
  });

  it("stops on a rate-limited cache lookup instead of opening a live ingestion", async () => {
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      return Response.json({ error: RATE_LIMIT_ERROR }, { status: 429 });
    };

    await useEloTwinStore.getState().startIngestion("thibault", "", fetchImpl);

    expect(useEloTwinStore.getState().errors).toEqual([RATE_LIMIT_ERROR]);
    expect(useEloTwinStore.getState().isInitialLoading).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("/api/twins?");
  });

  it("does not POST a client-built profile after a completed live stream", async () => {
    const calls: string[] = [];
    const games = makeSampleGames(100);
    const events: IngestionStreamEvent[] = [
      { type: "initial", games, totalLoaded: games.length, hasMore: false },
      { type: "done", totalLoaded: games.length },
    ];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.includes("/api/twins?")) {
        return Response.json({ hit: false, configured: false });
      }
      return new Response(events.map((event) => JSON.stringify(event)).join("\n"), {
        status: 200,
        headers: { "content-type": "application/x-ndjson" },
      });
    };

    await useEloTwinStore.getState().startIngestion("", "thibault", fetchImpl);

    expect(useEloTwinStore.getState().games).toHaveLength(100);
    expect(useEloTwinStore.getState().isSyncingMore).toBe(false);
    expect(calls.some((call) => call.startsWith("POST /api/twins"))).toBe(false);
    expect(calls.some((call) => call.includes("/api/ingestion"))).toBe(true);
  });

  it("retries GET /api/twins and loads from cache when /api/ingestion responds 409", async () => {
    const calls: string[] = [];
    let cacheLookupCount = 0;
    const mockProfile = {
      targetElo: 1800,
      platformElos: { chesscom: 1800, lichess: null },
      gameCount: 250,
      openingTree: { white: {}, black: {}, whitePositions: 0, blackPositions: 0 },
      style: {
        aggression: 0.5,
        queenTradeRate: 0.3,
        castlingSide: { kingside: 0.7, queenside: 0.2, uncastled: 0.1 },
        castlingTiming: { early: 0.6, late: 0.4 },
        summary: "Balanced",
      },
      blunder: {
        blunderRate: 0.08,
        acpl: 45,
        wpTolerance: 0.2,
        wpPenaltyScale: 0.15,
        minRetention: 0.15,
        sampleMoves: 40,
        isMeasured: true,
      },
      clock: {
        hasClockData: false,
        phaseMediansMs: { opening: 2000, middlegame: 3000, endgame: 2500 },
        phaseSpreadMs: { opening: 500, middlegame: 800, endgame: 600 },
      },
    };

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.includes("/api/twins?")) {
        cacheLookupCount += 1;
        if (cacheLookupCount === 1) {
          return Response.json({ hit: false, configured: true });
        }
        return Response.json({ hit: true, configured: true, profile: mockProfile });
      }
      return Response.json(
        { type: "error", errors: ["Already cached."] },
        { status: 409 },
      );
    };

    await useEloTwinStore.getState().startIngestion("", "Hikaru", fetchImpl);

    const state = useEloTwinStore.getState();
    expect(state.errors).toEqual([]);
    expect(state.loadedFromCache).toBe(true);
    expect(state.cachedProfile?.targetElo).toBe(1800);
    expect(calls).toEqual([
      "GET /api/twins?chesscom=Hikaru",
      "POST /api/ingestion",
      "GET /api/twins?chesscom=Hikaru",
    ]);
  });
});
