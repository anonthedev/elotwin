import { describe, expect, it } from "vitest";
import type { StorageLike } from "@/lib/persona/assets";
import { STARTPOS_FEN } from "@/lib/persona/position";
import { FEATURED_TWINS, featuredTwinHref } from "../featured-twins";
import { computeMaterialSummary } from "../material";
import {
  MAX_RECENT_TWINS,
  RECENT_TWINS_STORAGE_KEY,
  readRecentTwins,
  recentTwinKey,
  removeRecentTwin,
  upsertRecentTwin,
} from "../recent-twins";
import {
  DEFAULT_SHOW_PROBABILITIES,
  readStoredShowProbabilities,
  SHOW_PROBABILITIES_STORAGE_KEY,
  writeStoredShowProbabilities,
} from "../time-controls";

function makeMemoryStorage(): StorageLike {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
}

describe("Feature 05 UI helpers", () => {
  it("computes captured pieces and net material advantage accurately from starting position, mid-game captures, equal material, and pawn promotions without negative counts", () => {
    const start = computeMaterialSummary(STARTPOS_FEN);
    expect(start).toEqual({
      capturedByWhite: [],
      capturedByBlack: [],
      whiteAdvantage: 0,
      blackAdvantage: 0,
    });

    // White captured Black's queen and a pawn; Black captured White's knight (White ahead +7).
    const midGame = computeMaterialSummary(
      "rnb1kbnr/pppp1ppp/8/8/8/8/PPPPPPPP/R1BQKBNR w KQkq - 0 1",
    );
    expect(midGame.capturedByWhite).toEqual(["queen", "pawn"]);
    expect(midGame.capturedByBlack).toEqual(["knight"]);
    expect(midGame.whiteAdvantage).toBe(7);
    expect(midGame.blackAdvantage).toBe(0);

    // Equal traded queens -> no material advantage on either side.
    const equalTrades = computeMaterialSummary(
      "rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNB1KBNR w KQkq - 0 1",
    );
    expect(equalTrades.capturedByWhite).toEqual(["queen"]);
    expect(equalTrades.capturedByBlack).toEqual(["queen"]);
    expect(equalTrades.whiteAdvantage).toBe(0);
    expect(equalTrades.blackAdvantage).toBe(0);

    // White promoted a pawn to a second queen on e4 -> 2 white queens, 7 white pawns; no negative counts.
    const promoted = computeMaterialSummary(
      "rnbqkbnr/pppppppp/8/8/4Q3/8/PPPPPPP1/RNBQKBNR w KQkq - 0 1",
    );
    expect(promoted.capturedByBlack).toEqual(["pawn"]);
    expect(promoted.capturedByWhite).toEqual([]);
    expect(promoted.whiteAdvantage).toBe(8);
    expect(promoted.blackAdvantage).toBe(0);
  });

  it("reads, upserts (deduplicating case-insensitively and capping at 6 newest-first), and removes entries in elotwin:recent-twins, falling back cleanly to [] on missing or corrupted JSON", () => {
    const storage = makeMemoryStorage();
    expect(readRecentTwins(storage)).toEqual([]);

    // Corrupted JSON falls back safely.
    storage.setItem(RECENT_TWINS_STORAGE_KEY, "{not valid json");
    expect(readRecentTwins(storage)).toEqual([]);

    // Upsert 7 distinct players -> caps at 6 newest-first.
    for (let i = 1; i <= 7; i += 1) {
      upsertRecentTwin(
        {
          chesscomUsername: `Player${i}`,
          lichessUsername: "",
          displayName: `Player${i}`,
          targetEloDisplay: `${1000 + i * 100}`,
          gameCount: 150 + i,
          lastPlayedAt: i * 1000,
        },
        storage,
      );
    }

    const capped = readRecentTwins(storage);
    expect(capped).toHaveLength(MAX_RECENT_TWINS);
    expect(capped[0]?.displayName).toBe("Player7");
    expect(capped[5]?.displayName).toBe("Player2");

    // Re-upserting with different casing deduplicates and moves to front.
    upsertRecentTwin(
      {
        chesscomUsername: "player3",
        lichessUsername: "",
        displayName: "Player3",
        targetEloDisplay: "1350",
        gameCount: 220,
        lastPlayedAt: 99_000,
      },
      storage,
    );
    const deduped = readRecentTwins(storage);
    expect(deduped).toHaveLength(MAX_RECENT_TWINS);
    expect(deduped[0]?.key).toBe(recentTwinKey("Player3", ""));
    expect(deduped[0]?.gameCount).toBe(220);

    // Removing one entry deletes only that entry.
    const afterRemove = removeRecentTwin(recentTwinKey("Player3", ""), storage);
    expect(afterRemove).toHaveLength(5);
    expect(
      afterRemove.some((e) => e.key === recentTwinKey("Player3", "")),
    ).toBe(false);
  });

  it("reads and writes elotwin:show-probabilities with default true and safe fallback on invalid values", () => {
    const storage = makeMemoryStorage();
    expect(readStoredShowProbabilities(storage)).toBe(
      DEFAULT_SHOW_PROBABILITIES,
    );

    writeStoredShowProbabilities(false, storage);
    expect(storage.getItem(SHOW_PROBABILITIES_STORAGE_KEY)).toBe("false");
    expect(readStoredShowProbabilities(storage)).toBe(false);

    writeStoredShowProbabilities(true, storage);
    expect(storage.getItem(SHOW_PROBABILITIES_STORAGE_KEY)).toBe("true");
    expect(readStoredShowProbabilities(storage)).toBe(true);

    storage.setItem(SHOW_PROBABILITIES_STORAGE_KEY, "invalid-value");
    expect(readStoredShowProbabilities(storage)).toBe(true);
  });

  it("builds valid /play URLs for all 4 featured twin presets (Hikaru, GothamChess, EricRosen, thibault)", () => {
    expect(FEATURED_TWINS.map((p) => p.label)).toEqual([
      "Hikaru",
      "GothamChess",
      "EricRosen",
      "thibault",
    ]);
    expect(FEATURED_TWINS.map((p) => featuredTwinHref(p))).toEqual([
      "/play?chesscom=Hikaru",
      "/play?chesscom=GothamChess",
      "/play?lichess=EricRosen",
      "/play?lichess=thibault",
    ]);
  });
});
