import { describe, expect, it } from "vitest";
import {
  buildInitialBatch,
  dedupeAndOrderGames,
  INITIAL_BATCH_CAP,
  isHardEligible,
  selectGamesByTier,
  TOTAL_GAME_CAP,
} from "../filter";
import type { NormalizedGame, Platform, TimeClass } from "../types";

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

function makeGame(
  overrides: Partial<NormalizedGame> & {
    id: string;
    platform?: Platform;
    timeClass?: TimeClass;
  },
): NormalizedGame {
  return {
    platform: overrides.platform ?? "lichess",
    id: overrides.id,
    playedAt: overrides.playedAt ?? NOW_MS - 1_000,
    timeControl: overrides.timeControl ?? "180+2",
    timeClass: overrides.timeClass ?? "blitz",
    rated: overrides.rated ?? true,
    playerColor: overrides.playerColor ?? "white",
    playerElo: overrides.playerElo ?? 1600,
    opponentElo: overrides.opponentElo ?? 1600,
    result: overrides.result ?? "win",
    movesUci: overrides.movesUci ?? TEN_MOVES,
    clocksSeconds: overrides.clocksSeconds ?? null,
  };
}

describe("filter", () => {
  it("excludes games older than 24 months and games with fewer than 10 plies", () => {
    const withinWindow = makeGame({
      id: "recent",
      playedAt: Date.UTC(2024, 11, 19, 0, 0, 0),
    });
    const tooOld = makeGame({
      id: "old",
      playedAt: Date.UTC(2024, 11, 17, 23, 59, 59),
    });
    const tooShort = makeGame({
      id: "short",
      movesUci: TEN_MOVES.slice(0, 9),
    });

    expect(isHardEligible(withinWindow, NOW_MS)).toBe(true);
    expect(isHardEligible(tooOld, NOW_MS)).toBe(false);
    expect(isHardEligible(tooShort, NOW_MS)).toBe(false);
  });

  it("selects only Tier 1 (rated blitz/rapid/classical) when at least 200 Tier 1 games qualify", () => {
    const tier1 = Array.from({ length: 205 }, (_, i) =>
      makeGame({
        id: `t1-${i}`,
        rated: true,
        timeClass: i % 3 === 0 ? "rapid" : i % 3 === 1 ? "classical" : "blitz",
        playedAt: NOW_MS - i * 1_000,
      }),
    );
    const casual = makeGame({ id: "casual-1", rated: false, timeClass: "blitz" });
    const bullet = makeGame({ id: "bullet-1", rated: true, timeClass: "bullet" });

    const result = selectGamesByTier([...tier1, casual, bullet], NOW_MS);

    expect(result.tier).toBe(1);
    expect(result.games).toHaveLength(205);
    expect(result.games.every((g) => g.rated && g.timeClass !== "bullet")).toBe(
      true,
    );
  });

  it("expands to Tier 2 (adds casual blitz/rapid/classical) when Tier 1 has fewer than 200 games", () => {
    const tier1 = Array.from({ length: 150 }, (_, i) =>
      makeGame({ id: `t1-${i}`, rated: true, timeClass: "blitz" }),
    );
    const tier2 = Array.from({ length: 70 }, (_, i) =>
      makeGame({ id: `t2-${i}`, rated: false, timeClass: "rapid" }),
    );
    const bullet = makeGame({ id: "b-1", rated: true, timeClass: "bullet" });

    const result = selectGamesByTier([...tier1, ...tier2, bullet], NOW_MS);

    expect(result.tier).toBe(2);
    expect(result.games).toHaveLength(220);
    expect(result.games.some((g) => g.timeClass === "bullet")).toBe(false);
  });

  it("expands to Tier 3 (adds rated bullet before casual bullet) when Tiers 1 and 2 have fewer than 200 games", () => {
    const tier1 = Array.from({ length: 80 }, (_, i) =>
      makeGame({ id: `t1-${i}`, rated: true, timeClass: "blitz" }),
    );
    const tier2 = Array.from({ length: 20 }, (_, i) =>
      makeGame({ id: `t2-${i}`, rated: false, timeClass: "rapid" }),
    );
    const ratedBullet = Array.from({ length: 110 }, (_, i) =>
      makeGame({ id: `rb-${i}`, rated: true, timeClass: "bullet" }),
    );
    const casualBullet = Array.from({ length: 30 }, (_, i) =>
      makeGame({ id: `cb-${i}`, rated: false, timeClass: "bullet" }),
    );

    const ratedOnlyBullet = selectGamesByTier(
      [...tier1, ...tier2, ...ratedBullet, ...casualBullet],
      NOW_MS,
    );
    expect(ratedOnlyBullet.tier).toBe(3);
    expect(ratedOnlyBullet.includeCasualBullet).toBe(false);
    expect(ratedOnlyBullet.games).toHaveLength(210);
    expect(
      ratedOnlyBullet.games.some((g) => !g.rated && g.timeClass === "bullet"),
    ).toBe(false);

    const withCasualBullet = selectGamesByTier(
      [...tier1, ...tier2, ...ratedBullet.slice(0, 50), ...casualBullet],
      NOW_MS,
    );
    expect(withCasualBullet.tier).toBe(3);
    expect(withCasualBullet.includeCasualBullet).toBe(true);
    expect(withCasualBullet.games).toHaveLength(180);
  });

  it("prioritizes Chess.com for the initial 200 games and fills remaining slots up to 200 from Lichess", () => {
    const chesscom = Array.from({ length: 140 }, (_, i) =>
      makeGame({
        platform: "chesscom",
        id: `cc-${i}`,
        playedAt: NOW_MS - i * 2_000,
      }),
    );
    const lichess = Array.from({ length: 180 }, (_, i) =>
      makeGame({
        platform: "lichess",
        id: `li-${i}`,
        playedAt: NOW_MS - i * 1_000,
      }),
    );

    const { initial, remaining } = buildInitialBatch(chesscom, lichess);

    expect(initial).toHaveLength(INITIAL_BATCH_CAP);
    expect(initial.slice(0, 140).every((g) => g.platform === "chesscom")).toBe(
      true,
    );
    expect(initial.slice(140).every((g) => g.platform === "lichess")).toBe(
      true,
    );
    expect(remaining).toHaveLength(120);
    expect(remaining.every((g) => g.platform === "lichess")).toBe(true);
  });

  it("deduplicates games by (platform, id), sorts newest-first, and enforces the 2,500 combined cap", () => {
    const games = Array.from({ length: 2600 }, (_, i) =>
      makeGame({
        platform: i % 2 === 0 ? "chesscom" : "lichess",
        id: `g-${i}`,
        playedAt: NOW_MS - (2600 - i) * 1_000,
      }),
    );
    // Add duplicate platform+id and same id on different platform.
    games.push(
      makeGame({ platform: "chesscom", id: "g-2598", playedAt: NOW_MS }),
    );
    games.push(
      makeGame({ platform: "lichess", id: "g-2598", playedAt: NOW_MS + 5_000 }),
    );

    const ordered = dedupeAndOrderGames(games, TOTAL_GAME_CAP);

    expect(ordered).toHaveLength(TOTAL_GAME_CAP);
    expect(ordered[0].platform).toBe("lichess");
    expect(ordered[0].id).toBe("g-2598");
    for (let i = 1; i < ordered.length; i += 1) {
      expect(ordered[i - 1].playedAt).toBeGreaterThanOrEqual(
        ordered[i].playedAt,
      );
    }
    const keys = new Set(ordered.map((g) => `${g.platform}:${g.id}`));
    expect(keys.size).toBe(TOTAL_GAME_CAP);
  });
});
