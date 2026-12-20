import { afterEach, describe, expect, it } from "vitest";
import { GET as cleanupCronGet } from "@/app/api/cron/cleanup/route";
import type { NormalizedGame } from "@/lib/ingestion/types";
import { buildOpeningTree } from "@/lib/persona/opening-tree";
import { STARTPOS_FEN, toFen4 } from "@/lib/persona/position";
import {
  CURATED_FEATURED_ROSTER,
  type FeaturedTwinItem,
  filterFeaturedTwins,
} from "../featured-roster";
import {
  buildTwinKey,
  INACTIVE_CLEANUP_MS,
  isInactiveForCleanup,
  isStaleForDeltaSync,
  isSyncLocked,
  openingTreeStoragePath,
  SWR_COOLDOWN_MS,
  SYNC_LOCK_MS,
} from "../keys";
import {
  compressOpeningTree,
  decompressOpeningTree,
  mergeOpeningTreeDelta,
} from "../opening-tree-codec";

const BASE_NOW_MS = Date.UTC(2026, 11, 18, 12, 0, 0);

function makeGame(
  id: string,
  playedAt: number,
  movesUci: string[],
  playerColor: "white" | "black" = "white",
): NormalizedGame {
  return {
    platform: "lichess",
    id,
    playedAt,
    timeControl: "180+2",
    timeClass: "blitz",
    rated: true,
    playerColor,
    playerElo: 1800,
    opponentElo: 1800,
    result: "win",
    movesUci,
    clocksSeconds: null,
  };
}

describe("Feature 06 persistent caching, gzip codec, delta merge, featured filters, and cron auth", () => {
  const origCronSecret = process.env.CRON_SECRET;
  const origSupabaseUrl = process.env.SUPABASE_URL;
  const origPublicSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const origSecretKey = process.env.SUPABASE_SECRET_KEY;
  const origServiceRole = process.env.SUPABASE_SERVICE_ROLE_KEY;

  afterEach(() => {
    const restore = (key: string, val: string | undefined) => {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    };
    restore("CRON_SECRET", origCronSecret);
    restore("SUPABASE_URL", origSupabaseUrl);
    restore("NEXT_PUBLIC_SUPABASE_URL", origPublicSupabaseUrl);
    restore("SUPABASE_SECRET_KEY", origSecretKey);
    restore("SUPABASE_SERVICE_ROLE_KEY", origServiceRole);
  });

  it("builds canonical case-insensitive twin keys and safe Storage object paths for Chess.com-only, Lichess-only, and dual-account twins", () => {
    const ccKey = buildTwinKey(" Hikaru ", "");
    const ccKeyLower = buildTwinKey("hikaru", null);
    expect(ccKey).toBe("c:hikaru|l:");
    expect(ccKey).toBe(ccKeyLower);
    expect(openingTreeStoragePath(ccKey)).toBe("c_hikaru_l.json.gz");

    const liKey = buildTwinKey("", "EricRosen");
    expect(liKey).toBe("c:|l:ericrosen");
    expect(openingTreeStoragePath(liKey)).toBe("c_l_ericrosen.json.gz");

    const dualKey = buildTwinKey("MagnusCarlsen", "DrNykterstein");
    expect(dualKey).toBe("c:magnuscarlsen|l:drnykterstein");
    expect(openingTreeStoragePath(dualKey)).toMatch(/^[a-z0-9_-]+\.json\.gz$/);
  });

  it("evaluates the 24-hour SWR staleness window, 5-minute sync lock, and 20-day non-featured inactive cleanup rule (never flagging featured twins for cleanup)", () => {
    // 24h SWR cooldown
    expect(isStaleForDeltaSync(BASE_NOW_MS - SWR_COOLDOWN_MS + 1000, BASE_NOW_MS)).toBe(false);
    expect(isStaleForDeltaSync(BASE_NOW_MS - SWR_COOLDOWN_MS, BASE_NOW_MS)).toBe(true);

    // 5m sync lock
    expect(isSyncLocked(null, BASE_NOW_MS)).toBe(false);
    expect(isSyncLocked(BASE_NOW_MS + SYNC_LOCK_MS, BASE_NOW_MS)).toBe(true);
    expect(isSyncLocked(BASE_NOW_MS - 1000, BASE_NOW_MS)).toBe(false);

    // 20d inactive cleanup (non-featured only)
    expect(
      isInactiveForCleanup(BASE_NOW_MS - INACTIVE_CLEANUP_MS + 1000, false, BASE_NOW_MS),
    ).toBe(false);
    expect(
      isInactiveForCleanup(BASE_NOW_MS - INACTIVE_CLEANUP_MS, false, BASE_NOW_MS),
    ).toBe(true);
    // Featured twins are never cleaned up even if untouched for a year.
    expect(
      isInactiveForCleanup(BASE_NOW_MS - 365 * 86_400_000, true, BASE_NOW_MS),
    ).toBe(false);
  });

  it("round-trips an OpeningTree through gzip compression and decompression without data loss", () => {
    const games = [
      makeGame("g1", BASE_NOW_MS - 86_400_000, ["e2e4", "e7e5", "g1f3", "b8c6"]),
      makeGame("g2", BASE_NOW_MS - 172_800_000, ["d2d4", "d7d5", "c2c4", "e7e6"]),
      makeGame(
        "g3",
        BASE_NOW_MS - 200_000_000,
        ["e2e4", "c7c5", "g1f3", "d7d6"],
        "black",
      ),
    ];
    const tree = buildOpeningTree(games, BASE_NOW_MS);
    const compressed = compressOpeningTree(tree);
    expect(compressed.byteLength).toBeGreaterThan(0);

    const restored = decompressOpeningTree(compressed);
    expect(restored).toEqual(tree);
  });

  it("decays existing OpeningTree weights by elapsed time and merges new delta games accurately while preserving transpositions and updating position counts", () => {
    const day0 = BASE_NOW_MS - 180 * 86_400_000; // exactly 1 half-life earlier
    const oldGames = [
      makeGame("old1", day0, ["e2e4", "e7e5", "g1f3", "b8c6"]),
    ];
    const initialTree = buildOpeningTree(oldGames, day0);
    const startFen4 = toFen4(STARTPOS_FEN);
    const initialE4Weight = initialTree.white[startFen4].moves["e2e4"];

    const newGames = [
      makeGame("new1", BASE_NOW_MS - 1000, ["d2d4", "d7d5", "c2c4", "e7e6"]),
    ];
    const merged = mergeOpeningTreeDelta(initialTree, newGames, day0, BASE_NOW_MS);

    // Existing e2e4 weight decayed by ~0.5 over 180 days.
    expect(merged.white[startFen4].moves["e2e4"]).toBeCloseTo(
      initialE4Weight * 0.5,
      3,
    );
    // New d2d4 move added to the exact same startpos transposition bucket.
    expect(merged.white[startFen4].moves["d2d4"]).toBeGreaterThan(0.9);
    // New ply-2 position after 1. d4 d5 added -> whitePositions increased.
    expect(merged.whitePositions).toBeGreaterThan(initialTree.whitePositions);
  });

  it("filters featured twins by search query, platform (All, Chess.com, Lichess), and rating tier (All, 2200+, 1600-2199, <1600), and verifies all curated seed entries have valid non-empty usernames", () => {
    expect(CURATED_FEATURED_ROSTER).toHaveLength(51);
    expect(
      CURATED_FEATURED_ROSTER.some(
        (entry) => entry.chesscomUsername === "archiexzzz",
      ),
    ).toBe(true);
    for (const entry of CURATED_FEATURED_ROSTER) {
      expect(entry.label.trim().length).toBeGreaterThan(0);
      expect(
        entry.chesscomUsername.trim().length > 0 ||
          entry.lichessUsername.trim().length > 0,
      ).toBe(true);
    }

    const items: FeaturedTwinItem[] = [
      {
        id: "1",
        label: "Hikaru",
        titleBadge: "GM",
        pieceGlyph: "♞",
        targetElo: 2600,
        eloHint: "2600+",
        platform: "chesscom",
        platformLabel: "Chess.com",
        chesscomUsername: "Hikaru",
        lichessUsername: "",
        tagline: "Speed chess",
        featuredRank: 1,
      },
      {
        id: "2",
        label: "thibault",
        titleBadge: "CLUB",
        pieceGlyph: "♔",
        targetElo: 1731,
        eloHint: "1731",
        platform: "lichess",
        platformLabel: "Lichess",
        chesscomUsername: "",
        lichessUsername: "thibault",
        tagline: "Lichess founder",
        featuredRank: 2,
      },
      {
        id: "3",
        label: "anonthedev",
        titleBadge: "CLUB",
        pieceGlyph: "♙",
        targetElo: 903,
        eloHint: "903",
        platform: "chesscom",
        platformLabel: "Chess.com",
        chesscomUsername: "anonthedev",
        lichessUsername: "",
        tagline: "Beginner sparring",
        featuredRank: 3,
      },
    ];

    expect(
      filterFeaturedTwins(items, { query: "", platform: "lichess", ratingTier: "all" })
        .map((i) => i.label),
    ).toEqual(["thibault"]);

    expect(
      filterFeaturedTwins(items, { query: "", platform: "all", ratingTier: "2200+" })
        .map((i) => i.label),
    ).toEqual(["Hikaru"]);

    expect(
      filterFeaturedTwins(items, {
        query: "",
        platform: "all",
        ratingTier: "1600-2199",
      }).map((i) => i.label),
    ).toEqual(["thibault"]);

    expect(
      filterFeaturedTwins(items, { query: "", platform: "all", ratingTier: "<1600" })
        .map((i) => i.label),
    ).toEqual(["anonthedev"]);

    expect(
      filterFeaturedTwins(items, {
        query: "founder",
        platform: "all",
        ratingTier: "all",
      }).map((i) => i.label),
    ).toEqual(["thibault"]);
  });

  it("rejects /api/cron/cleanup requests with missing or invalid CRON_SECRET (401) and returns skipped: true when Supabase env vars are unset", async () => {
    process.env.CRON_SECRET = "super-secret-cron-token";
    delete process.env.SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SECRET_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    const missingAuth = await cleanupCronGet(
      new Request("http://localhost/api/cron/cleanup"),
    );
    expect(missingAuth.status).toBe(401);

    const wrongAuth = await cleanupCronGet(
      new Request("http://localhost/api/cron/cleanup", {
        headers: { Authorization: "Bearer wrong-token" },
      }),
    );
    expect(wrongAuth.status).toBe(401);

    const validAuth = await cleanupCronGet(
      new Request("http://localhost/api/cron/cleanup", {
        headers: { Authorization: "Bearer super-secret-cron-token" },
      }),
    );
    expect(validAuth.status).toBe(200);
    const body = (await validAuth.json()) as {
      deleted: number;
      skipped: boolean;
    };
    expect(body).toEqual({ deleted: 0, skipped: true });
  });
});
