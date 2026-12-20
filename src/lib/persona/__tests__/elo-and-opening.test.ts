import { describe, expect, it } from "vitest";
import type { NormalizedGame } from "@/lib/ingestion/types";
import {
  computePlatformElos,
  computeTargetElo,
  convertToLichessScale,
} from "../elo";
import { formatTargetEloDisplay } from "../messages";
import {
  applySessionAntiRepeat,
  blendOpeningWithMaia,
  buildOpeningTree,
  computeBayesianAlpha,
  recordSessionMove,
  SESSION_REPEAT_DECAY,
} from "../opening-tree";

const NOW_MS = Date.UTC(2026, 11, 18, 0, 0, 0);
const DAY_MS = 86_400_000;

function makeGame(overrides: Partial<NormalizedGame> = {}): NormalizedGame {
  return {
    platform: overrides.platform ?? "lichess",
    id: overrides.id ?? "g1",
    playedAt: overrides.playedAt ?? NOW_MS,
    timeControl: overrides.timeControl ?? "180+2",
    timeClass: overrides.timeClass ?? "blitz",
    rated: overrides.rated ?? true,
    playerColor: overrides.playerColor ?? "white",
    playerElo: overrides.playerElo ?? 1600,
    opponentElo: overrides.opponentElo ?? 1600,
    result: overrides.result ?? "win",
    movesUci: overrides.movesUci ?? [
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
    clocksSeconds: overrides.clocksSeconds ?? null,
  };
}

describe("target Elo and opening tree", () => {
  it("converts Chess.com ratings to Maia-3 Lichess Elo scale, computes target Elo from the last 25 rated games, and clamps to 600-2600", () => {
    expect(convertToLichessScale(1200, "chesscom")).toBe(1500);
    expect(convertToLichessScale(1500, "lichess")).toBe(1500);
    expect(convertToLichessScale(3000, "lichess")).toBe(2600);
    expect(convertToLichessScale(100, "lichess")).toBe(600);

    const games: NormalizedGame[] = [
      ...Array.from({ length: 30 }, (_, i) =>
        makeGame({
          id: `old-${i}`,
          platform: "lichess",
          playerElo: 2200,
          playedAt: NOW_MS - (40 + i) * DAY_MS,
        }),
      ),
      ...Array.from({ length: 25 }, (_, i) =>
        makeGame({
          id: `new-${i}`,
          platform: "chesscom",
          playerElo: 1200,
          playedAt: NOW_MS - i * DAY_MS,
        }),
      ),
      makeGame({
        id: "casual-recent",
        platform: "lichess",
        playerElo: 900,
        rated: false,
        playedAt: NOW_MS,
      }),
    ];
    expect(computeTargetElo(games, NOW_MS)).toBe(1500);
    expect(computePlatformElos(games, NOW_MS)).toEqual({
      chesscom: 1200,
      lichess: null,
    });

    // Clamping bounds check.
    expect(
      computeTargetElo([makeGame({ id: "low", playerElo: 250 })], NOW_MS),
    ).toBe(600);
    expect(
      computeTargetElo([makeGame({ id: "high", playerElo: 3100 })], NOW_MS),
    ).toBe(2600);

    // Raw platform Elo summary & display formatting.
    const chesscomOnly = [
      makeGame({ id: "c1", platform: "chesscom", playerElo: 520 }),
    ];
    expect(
      formatTargetEloDisplay(
        computeTargetElo(chesscomOnly, NOW_MS),
        computePlatformElos(chesscomOnly, NOW_MS),
      ),
    ).toBe("520 Chess.com (905 Lichess / Maia scale)");
    expect(
      formatTargetEloDisplay(1500, { chesscom: null, lichess: 1500 }),
    ).toBe("1500 Lichess");
    expect(
      formatTargetEloDisplay(1650, { chesscom: 1300, lichess: 1700 }),
    ).toBe("1300 Chess.com / 1700 Lichess (1650 Maia scale)");
  });

  it("builds separate white and black opening trees up to ply 30 keyed by 4-field FEN (merging transpositions) with mean-normalized floored 180-day recency weights", () => {
    // Two move orders reaching the exact same 4-field FEN after 1. d4 d5 2. c4 e6 vs 1. c4 e6 2. d4 d5.
    const orderA = [
      "d2d4",
      "d7d5",
      "c2c4",
      "e7e6",
      "b1c3",
      "g8f6",
      "c1g5",
      "f8e7",
      "e2e3",
      "e8g8",
      "g1f3",
      "b8d7",
      "a1c1",
      "c7c6",
      "f1d3",
      "d5c4",
      "d3c4",
      "f6d5",
      "g5e7",
      "d8e7",
      "e1g1", // ply 21 (index 20) - recorded because MAX_OPENING_PLY=30
      "d5c3",
      "c1c3",
      "e6e5",
      "d4e5",
      "d7e5",
      "f3e5",
      "e7e5",
      "c4b3",
      "c8e6",
      "f2f4", // ply 31 (index 30) - beyond MAX_OPENING_PLY=30!
      "e5f6",
    ];
    const orderB = [
      "c2c4",
      "e7e6",
      "d2d4",
      "d7d5",
      "b1c3",
      "g8f6",
      "c1g5",
      "f8e7",
      "e2e3",
      "e8g8",
    ];

    const games: NormalizedGame[] = [
      makeGame({ id: "a", playerColor: "white", movesUci: orderA, playedAt: NOW_MS }),
      makeGame({
        id: "b",
        playerColor: "white",
        movesUci: orderB,
        playedAt: NOW_MS - 180 * DAY_MS, // weight = 0.5
      }),
      makeGame({ id: "blk", playerColor: "black", movesUci: orderB, playedAt: NOW_MS }),
    ];

    const tree = buildOpeningTree(games, NOW_MS);

    // Transposed position after 1.d4 d5 2.c4 e6 (White to move, ply 4).
    // Raw weights: game a = 1.0, game b (180d) = 0.25 + 0.75 * 0.5 = 0.625, game blk = 1.0.
    // Mean raw weight across 3 games = (1 + 0.625 + 1) / 3 = 0.875.
    // Normalized weights: a = 1/0.875, b = 0.625/0.875 -> sum = 1.625 / 0.875.
    const transposedFen4 =
      "rnbqkbnr/ppp2ppp/4p3/3p4/2PP4/8/PP2PPPP/RNBQKBNR w KQkq -";
    const whiteNode = tree.white[transposedFen4];
    expect(whiteNode).toBeDefined();
    expect(whiteNode.moves.b1c3).toBeCloseTo(1.625 / 0.875, 5);
    expect(whiteNode.totalWeight).toBeCloseTo(1.625 / 0.875, 5);

    // Older all-time games (e.g. 4 years old) keep effective total weight equal to game count (~1.0 each) instead of collapsing below 1.
    const allOldGames = Array.from({ length: 10 }, (_, i) =>
      makeGame({
        id: `old-${i}`,
        playerColor: "white",
        movesUci: orderB,
        playedAt: NOW_MS - 1400 * DAY_MS,
      }),
    );
    const oldTree = buildOpeningTree(allOldGames, NOW_MS);
    expect(oldTree.white[transposedFen4].totalWeight).toBeCloseTo(10, 4);

    // Black tree stays strictly separate from White tree.
    expect(tree.black[transposedFen4]).toBeUndefined();
    expect(tree.blackPositions).toBeGreaterThan(0);

    // Ply 21 move (e1g1) IS recorded, while ply 31 move (f2f4) is NOT recorded because max ply is 30 (indices 0..29).
    const allWhiteMoves = Object.values(tree.white).flatMap((n) =>
      Object.keys(n.moves),
    );
    expect(allWhiteMoves).toContain("e1g1");
    expect(allWhiteMoves).not.toContain("f2f4");
  });

  it("applies Elo-adaptive Bayesian smoothing when ply <= 30 and N >= 0.25, and returns unblended Maia-3 probabilities when ply > 30 or N < 0.25", () => {
    const maiaProbs = { e2e4: 0.4, d2d4: 0.6 };
    const node = { totalWeight: 10, moves: { e2e4: 8, d2d4: 2 } };

    // Elo-adaptive prior: 4.5 at <=800 -> 2.0 at >=2200, default 3 when omitted.
    expect(computeBayesianAlpha()).toBe(3);
    expect(computeBayesianAlpha(800)).toBeCloseTo(4.5, 6);
    expect(computeBayesianAlpha(2200)).toBeCloseTo(2.0, 6);
    expect(computeBayesianAlpha(1500)).toBeCloseTo(3.25, 6);

    // Default alpha = 3: (8 + 3*0.4) / 13 = 9.2/13, (2 + 3*0.6) / 13 = 3.8/13.
    const blended = blendOpeningWithMaia(node, maiaProbs, 4);
    expect(blended.usedOpeningTree).toBe(true);
    expect(blended.probabilities.e2e4).toBeCloseTo(9.2 / 13, 6);
    expect(blended.probabilities.d2d4).toBeCloseTo(3.8 / 13, 6);

    // High-Elo alpha = 2: (8 + 2*0.4) / 12 = 8.8/12.
    const highEloBlended = blendOpeningWithMaia(node, maiaProbs, 25, 2400);
    expect(highEloBlended.usedOpeningTree).toBe(true);
    expect(highEloBlended.probabilities.e2e4).toBeCloseTo(8.8 / 12, 6);

    // Ply > 30 -> unblended Maia.
    const deep = blendOpeningWithMaia(node, maiaProbs, 31, 2400);
    expect(deep.usedOpeningTree).toBe(false);
    expect(deep.probabilities.e2e4).toBeCloseTo(0.4, 6);
    expect(deep.probabilities.d2d4).toBeCloseTo(0.6, 6);

    // N < 0.25 -> unblended Maia.
    const sparse = blendOpeningWithMaia(
      { totalWeight: 0.2, moves: { e2e4: 0.2 } },
      maiaProbs,
      2,
    );
    expect(sparse.usedOpeningTree).toBe(false);
    expect(sparse.probabilities.e2e4).toBeCloseTo(0.4, 6);
  });

  it("applies 0.35^timesPlayed session anti-repeat decay per (color, fen4, moveUci) and restores full weights after session reset", () => {
    const fen4 = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -";
    const node = { totalWeight: 15, moves: { e2e4: 10, d2d4: 5 } };

    let history = {};
    history = recordSessionMove(history, "white", fen4, "e2e4");
    const afterOnce = applySessionAntiRepeat(node, "white", fen4, history);
    expect(afterOnce?.moves.e2e4).toBeCloseTo(10 * SESSION_REPEAT_DECAY, 6);
    expect(afterOnce?.moves.d2d4).toBeCloseTo(5, 6);

    history = recordSessionMove(history, "white", fen4, "e2e4");
    const afterTwice = applySessionAntiRepeat(node, "white", fen4, history);
    expect(afterTwice?.moves.e2e4).toBeCloseTo(
      10 * SESSION_REPEAT_DECAY ** 2,
      6,
    );

    // Reset session history restores original weights.
    const afterReset = applySessionAntiRepeat(node, "white", fen4, {});
    expect(afterReset?.moves.e2e4).toBeCloseTo(10, 6);
    expect(afterReset?.totalWeight).toBeCloseTo(15, 6);
  });
});
