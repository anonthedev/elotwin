import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CachedTwinRecord } from "@/lib/cache/twin-repository";
import { resetRateLimitsForTests } from "@/lib/security/rate-limit";

const cachedTwin: CachedTwinRecord = {
  row: {
    twin_key: "c:hikaru|l:",
    chesscom_username: "hikaru",
    lichess_username: null,
    display_name: "Hikaru",
    target_elo: 3200,
    platform_elos: { chesscom: 3200, lichess: null },
    game_count: 2500,
    style_profile: {
      aggression: 0.5,
      queenTradeRate: 0.3,
      castlingSide: { kingside: 0.7, queenside: 0.2, uncastled: 0.1 },
      castlingTiming: { early: 0.6, late: 0.4 },
      summary: "Balanced",
    },
    clock_profile: {
      hasClockData: false,
      mediansSeconds: { opening: null, middlegame: null, endgame: null },
    },
    blunder_profile: {
      blunderRate: 0.04,
      acpl: 20,
      wpTolerance: 0.2,
      wpPenaltyScale: 0.15,
      minRetention: 0.15,
      sampleMoves: 40,
      isMeasured: true,
    },
    opening_tree_path: "c_hikaru_l.json.gz",
    is_featured: true,
    featured_rank: 1,
    featured_title: "GM",
    featured_tagline: null,
    featured_piece_glyph: "♞",
    play_count: 10,
    last_game_at: "2026-12-18T00:00:00.000Z",
    synced_at: "2026-12-19T00:00:00.000Z",
    last_accessed_at: "2026-12-19T00:00:00.000Z",
    sync_locked_until: null,
    created_at: "2026-12-18T00:00:00.000Z",
    updated_at: "2026-12-19T00:00:00.000Z",
  },
  profile: {
    targetElo: 3200,
    platformElos: { chesscom: 3200, lichess: null },
    gameCount: 2500,
    openingTree: { white: {}, black: {}, whitePositions: 0, blackPositions: 0 },
    style: {
      aggression: 0.5,
      queenTradeRate: 0.3,
      castlingSide: { kingside: 0.7, queenside: 0.2, uncastled: 0.1 },
      castlingTiming: { early: 0.6, late: 0.4 },
      summary: "Balanced",
    },
    blunder: {
      blunderRate: 0.04,
      acpl: 20,
      wpTolerance: 0.2,
      wpPenaltyScale: 0.15,
      minRetention: 0.15,
      sampleMoves: 40,
      isMeasured: true,
    },
    clock: {
      hasClockData: false,
      mediansSeconds: { opening: null, middlegame: null, endgame: null },
    },
  },
};

vi.mock("@/lib/cache/supabase", () => ({
  isSupabaseConfigured: () => true,
}));

vi.mock("@/lib/cache/twin-repository", () => ({
  getCachedTwin: async () => cachedTwin,
  touchTwinAccess: async () => {},
}));

vi.mock("@/lib/cache/lora-repository", () => ({
  hasLoraAdapter: async () => false,
}));

vi.mock("@/lib/cache/delta-sync", () => ({
  runTwinDeltaSync: async () => {},
}));

describe("GET /api/twins cache hits", () => {
  beforeEach(() => {
    resetRateLimitsForTests();
  });

  afterEach(() => {
    resetRateLimitsForTests();
  });

  it("returns parseable JSON even when the client accepts gzip", async () => {
    const { GET } = await import("../route");
    const response = await GET(
      new Request("http://localhost/api/twins?chesscom=Hikaru", {
        headers: {
          "accept-encoding": "gzip, deflate, br",
          "x-real-ip": "203.0.113.50",
        },
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-encoding")).toBeNull();
    const payload = (await response.json()) as {
      hit?: boolean;
      profile?: { targetElo?: number; gameCount?: number };
    };
    expect(payload.hit).toBe(true);
    expect(payload.profile?.targetElo).toBe(3200);
    expect(payload.profile?.gameCount).toBe(2500);
  });
});
