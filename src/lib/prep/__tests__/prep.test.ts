import { Chess } from "chessops/chess";
import { makeFen } from "chessops/fen";
import { describe, expect, it } from "vitest";
import { MAX_OPENING_PLY, MIN_TREE_WEIGHT } from "@/lib/persona/opening-tree";
import {
  resolveLegalMoveFromUci,
  STARTPOS_FEN,
  toFen4,
} from "@/lib/persona/position";
import type { OpeningNode, OpeningTree } from "@/lib/persona/types";
import {
  BUNDLED_ECO_LINES,
  formatOpeningLabel,
  isBookPosition,
  lookupOpeningByFen4,
  lookupOpeningByMoves,
} from "@/lib/prep/eco";
import {
  buildBookArrows,
  buildPrepUrl,
  DRILL_MAX_PLY,
  DRILL_REPLY_MODE_KEY,
  getTwinBookMoves,
  pickTwinDrillMove,
  readStoredDrillReplyMode,
  writeStoredDrillReplyMode,
  type RepertoireMoveEntry,
} from "@/lib/prep/repertoire";

const NAJDORF = [
  "e2e4",
  "c7c5",
  "g1f3",
  "d7d6",
  "d2d4",
  "c5d4",
  "f3d4",
  "g8f6",
  "b1c3",
  "a7a6",
];
const BERLIN = ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "g8f6"];
const FRENCH = ["e2e4", "e7e6"];
const QUEENS_GAMBIT = ["d2d4", "d7d5", "c2c4"];
const QGD = ["d2d4", "d7d5", "c2c4", "e7e6"];
const ITALIAN = ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4"];
const GIUOCO = [...ITALIAN, "f8c5"];
const UNCLASSIFIED = ["a2a3", "h7h6", "h2h3", "a7a6"];

function fen4After(uciMoves: readonly string[]): string[] {
  const pos = Chess.default();
  const fen4s: string[] = [];
  for (const uci of uciMoves) {
    const move = resolveLegalMoveFromUci(pos, uci);
    if (!move) throw new Error(`illegal uci ${uci}`);
    pos.play(move);
    fen4s.push(toFen4(makeFen(pos.toSetup())));
  }
  return fen4s;
}

function treeFor(
  color: "white" | "black",
  fen4: string,
  node: OpeningNode,
): OpeningTree {
  return {
    white: color === "white" ? { [fen4]: node } : {},
    black: color === "black" ? { [fen4]: node } : {},
    whitePositions: color === "white" ? 1 : 0,
    blackPositions: color === "black" ? 1 : 0,
  };
}

function entry(
  overrides: Partial<RepertoireMoveEntry> & Pick<RepertoireMoveEntry, "uci" | "weight">,
): RepertoireMoveEntry {
  const from = overrides.uci.slice(0, 2);
  const to = overrides.uci.slice(2, 4);
  return {
    san: overrides.san ?? overrides.uci,
    from,
    to,
    share: overrides.share ?? 0,
    fenAfter: overrides.fenAfter ?? STARTPOS_FEN,
    fen4After: overrides.fen4After ?? toFen4(STARTPOS_FEN),
    ecoName: overrides.ecoName ?? null,
    ...overrides,
  };
}

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

describe("bundled ECO openings", () => {
  it("replays every bundled line with zero illegal moves and indexes each terminal", () => {
    expect(BUNDLED_ECO_LINES.length).toBeGreaterThanOrEqual(250);
    expect(BUNDLED_ECO_LINES.length).toBeLessThanOrEqual(450);

    const ecos = new Set<string>();
    const illegal: string[] = [];

    for (const line of BUNDLED_ECO_LINES) {
      expect(line.eco).toMatch(/^[A-E]\d{2}$/);
      expect(line.uci.length).toBeGreaterThan(0);
      expect(line.uci[0]).not.toBe("a2a3");
      ecos.add(line.eco[0]);

      const pos = Chess.default();
      for (const uci of line.uci) {
        const move = resolveLegalMoveFromUci(pos, uci);
        if (!move) {
          illegal.push(`${line.eco} ${line.name} @ ${uci}`);
          break;
        }
        pos.play(move);
      }
      if (illegal.length > 0 && illegal.at(-1)?.startsWith(`${line.eco} ${line.name}`)) {
        continue;
      }

      const fen4 = toFen4(makeFen(pos.toSetup()));
      expect(isBookPosition(fen4)).toBe(true);
      expect(lookupOpeningByMoves(line.uci)?.ply).toBe(line.uci.length);
    }

    expect(illegal).toEqual([]);
    expect([...ecos].sort()).toEqual(["A", "B", "C", "D", "E"]);
  });

  it("detects the deepest ECO name for standard openings and rejects unclassified lines", () => {
    expect(lookupOpeningByMoves(["e2e4", "c7c5"])).toEqual({
      eco: "B20",
      name: "Sicilian Defense",
      ply: 2,
    });
    expect(lookupOpeningByMoves(NAJDORF)).toEqual({
      eco: "B90",
      name: "Sicilian Defense: Najdorf Variation",
      ply: 10,
    });
    expect(lookupOpeningByMoves(BERLIN.slice(0, 5))).toEqual({
      eco: "C60",
      name: "Ruy Lopez",
      ply: 5,
    });
    expect(lookupOpeningByMoves(BERLIN)).toEqual({
      eco: "C65",
      name: "Ruy Lopez: Berlin Defense",
      ply: 6,
    });
    expect(lookupOpeningByMoves(FRENCH)).toEqual({
      eco: "C00",
      name: "French Defense",
      ply: 2,
    });
    expect(lookupOpeningByMoves(QUEENS_GAMBIT)).toEqual({
      eco: "D06",
      name: "Queen's Gambit",
      ply: 3,
    });
    expect(lookupOpeningByMoves(QGD)).toEqual({
      eco: "D30",
      name: "Queen's Gambit Declined",
      ply: 4,
    });
    expect(lookupOpeningByMoves(ITALIAN)).toEqual({
      eco: "C50",
      name: "Italian Game",
      ply: 5,
    });
    expect(lookupOpeningByMoves(GIUOCO)).toEqual({
      eco: "C50",
      name: "Italian Game: Giuoco Piano",
      ply: 6,
    });

    const najdorfFromRecords = fen4After(NAJDORF).map((fen4) => ({ fen4 }));
    expect(lookupOpeningByMoves(najdorfFromRecords)).toEqual(
      lookupOpeningByMoves(NAJDORF),
    );

    expect(lookupOpeningByMoves(UNCLASSIFIED)).toBeNull();
    expect(lookupOpeningByMoves([])).toBeNull();
    expect(lookupOpeningByFen4(toFen4(STARTPOS_FEN))).toBeNull();
    expect(isBookPosition(toFen4(STARTPOS_FEN))).toBe(false);
    expect(isBookPosition(fen4After(UNCLASSIFIED).at(-1) ?? "")).toBe(false);

    const berlin = lookupOpeningByMoves(BERLIN);
    expect(formatOpeningLabel(berlin)).toBe("C65 Ruy Lopez: Berlin Defense");
    expect(formatOpeningLabel(null, 0)).toBe("Starting position");
    expect(formatOpeningLabel(null, 4)).toBe("Unclassified opening");
    expect(formatOpeningLabel(null)).toBe("Unclassified opening");
    expect(formatOpeningLabel({ eco: "B20", name: "Sicilian Defense" }, 0)).toBe(
      "B20 Sicilian Defense",
    );
  });
});

describe("opening repertoire helpers", () => {
  const startFen4 = toFen4(STARTPOS_FEN);

  it("sorts twin book moves by weight, computes shares, and names the resulting opening", () => {
    const tree = treeFor("white", startFen4, {
      totalWeight: 5,
      moves: { e2e4: 3, d2d4: 1, c2c4: 1, e2e5: 4, a2a3: 0 },
    });

    const moves = getTwinBookMoves(tree, "white", startFen4, STARTPOS_FEN, 0);
    expect(moves.map((move) => move.uci)).toEqual(["e2e4", "c2c4", "d2d4"]);
    expect(moves.map((move) => move.san)).toEqual(["e4", "c4", "d4"]);
    expect(moves.map((move) => [move.from, move.to])).toEqual([
      ["e2", "e4"],
      ["c2", "c4"],
      ["d2", "d4"],
    ]);
    expect(moves.map((move) => move.weight)).toEqual([3, 1, 1]);
    expect(moves.map((move) => move.share)).toEqual([0.6, 0.2, 0.2]);
    expect(moves.map((move) => move.ecoName)).toEqual([
      "King's Pawn Game",
      "English Opening",
      "Queen's Pawn Game",
    ]);
    expect(moves.every((move) => move.fen4After === toFen4(move.fenAfter))).toBe(
      true,
    );
    expect(moves.reduce((sum, move) => sum + move.share, 0)).toBeCloseTo(1);

    const arrows = buildBookArrows(moves);
    expect(arrows).toEqual([
      { orig: "e2", dest: "e4", brush: "green", lineWidth: 9 },
      { orig: "c2", dest: "c4", brush: "blue", lineWidth: 6 },
      { orig: "d2", dest: "d4", brush: "blue", lineWidth: 6 },
    ]);
    expect(buildBookArrows(moves, 1)).toEqual([
      { orig: "e2", dest: "e4", brush: "green", lineWidth: 9 },
    ]);
    expect(buildBookArrows([])).toEqual([]);
  });

  it("respects the opening ply cap and minimum tree weight", () => {
    const heavy = treeFor("white", startFen4, {
      totalWeight: 2,
      moves: { e2e4: 2 },
    });
    expect(
      getTwinBookMoves(heavy, "white", startFen4, STARTPOS_FEN, MAX_OPENING_PLY - 1),
    ).toHaveLength(1);
    expect(
      getTwinBookMoves(heavy, "white", startFen4, STARTPOS_FEN, MAX_OPENING_PLY),
    ).toEqual([]);
    expect(getTwinBookMoves(null, "white", startFen4, STARTPOS_FEN, 0)).toEqual([]);
    expect(getTwinBookMoves(undefined, "black", startFen4, STARTPOS_FEN, 0)).toEqual(
      [],
    );
    expect(getTwinBookMoves(heavy, "black", startFen4, STARTPOS_FEN, 0)).toEqual([]);

    const light = treeFor("white", startFen4, {
      totalWeight: MIN_TREE_WEIGHT - 0.01,
      moves: { e2e4: MIN_TREE_WEIGHT - 0.01 },
    });
    const borderline = treeFor("white", startFen4, {
      totalWeight: MIN_TREE_WEIGHT,
      moves: { e2e4: MIN_TREE_WEIGHT },
    });
    expect(getTwinBookMoves(light, "white", startFen4, STARTPOS_FEN, 0)).toEqual([]);
    expect(
      getTwinBookMoves(borderline, "white", startFen4, STARTPOS_FEN, 0),
    ).toHaveLength(1);
  });

  it("picks mainline and weighted drill replies deterministically", () => {
    const moves = [
      entry({ uci: "g1f3", weight: 2, share: 2 / 12 }),
      entry({ uci: "b1c3", weight: 5, share: 5 / 12 }),
      entry({ uci: "a2a3", weight: 5, share: 5 / 12 }),
    ];
    const order = moves.map((move) => move.uci);

    expect(pickTwinDrillMove([], "mainline")).toBeNull();
    expect(pickTwinDrillMove(moves, "mainline")?.uci).toBe("a2a3");
    expect(pickTwinDrillMove(moves, "mainline", () => 0.99)?.uci).toBe("a2a3");
    expect(pickTwinDrillMove(moves, "weighted", () => 0)?.uci).toBe("a2a3");
    expect(pickTwinDrillMove(moves, "weighted", () => 0.4)?.uci).toBe("a2a3");
    expect(pickTwinDrillMove(moves, "weighted", () => 5 / 12)?.uci).toBe("b1c3");
    expect(pickTwinDrillMove(moves, "weighted", () => 0.9)?.uci).toBe("g1f3");
    expect(pickTwinDrillMove(moves, "weighted", () => 1)?.uci).toBe("g1f3");
    expect(moves.map((move) => move.uci)).toEqual(order);

    const fullShare = entry({ uci: "e2e4", weight: 1, share: 1 });
    expect(buildBookArrows([fullShare])[0]?.lineWidth).toBe(11);
    const emptyShare = entry({ uci: "e2e4", weight: 0, share: 0 });
    expect(buildBookArrows([emptyShare])[0]?.lineWidth).toBe(5);
  });

  it("persists the drill reply mode and builds prep urls", () => {
    expect(DRILL_MAX_PLY).toBe(20);
    expect(DRILL_REPLY_MODE_KEY).toBe("elotwin:drill-reply-mode");

    const storage = memoryStorage();
    expect(readStoredDrillReplyMode(storage)).toBe("weighted");
    expect(readStoredDrillReplyMode(null)).toBe("weighted");
    expect(readStoredDrillReplyMode()).toBe("weighted");

    storage.setItem(DRILL_REPLY_MODE_KEY, "nope");
    expect(readStoredDrillReplyMode(storage)).toBe("weighted");
    storage.setItem(DRILL_REPLY_MODE_KEY, "Weighted");
    expect(readStoredDrillReplyMode(storage)).toBe("weighted");

    writeStoredDrillReplyMode("mainline", storage);
    expect(storage.getItem(DRILL_REPLY_MODE_KEY)).toBe("mainline");
    expect(readStoredDrillReplyMode(storage)).toBe("mainline");
    writeStoredDrillReplyMode("weighted", storage);
    expect(readStoredDrillReplyMode(storage)).toBe("weighted");

    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readStoredDrillReplyMode(throwing)).toBe("weighted");
    expect(() => writeStoredDrillReplyMode("mainline", throwing)).not.toThrow();
    expect(() => writeStoredDrillReplyMode("weighted", null)).not.toThrow();

    expect(buildPrepUrl()).toBe("/prep");
    expect(buildPrepUrl("  ", "")).toBe("/prep");
    expect(buildPrepUrl("hikaru")).toBe("/prep?chesscom=hikaru");
    expect(buildPrepUrl(undefined, " DrNykterstein ")).toBe(
      "/prep?lichess=DrNykterstein",
    );
    expect(buildPrepUrl("hikaru", "magnus")).toBe(
      "/prep?chesscom=hikaru&lichess=magnus",
    );
    expect(buildPrepUrl("magnus carlsen", "a&b")).toBe(
      "/prep?chesscom=magnus%20carlsen&lichess=a%26b",
    );
  });
});
