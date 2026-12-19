import { describe, expect, it } from "vitest";
import { cpToWinProb } from "@/lib/persona/guardrail";
import { MIN_TREE_WEIGHT } from "@/lib/persona/opening-tree";
import { STARTPOS_FEN } from "@/lib/persona/position";
import type { OpeningTree } from "@/lib/persona/types";
import {
  BOOK_MAX_PLY,
  REVIEW_DEPTH,
  buildGameReviewSummary,
  classifyMove,
  computeMoveAccuracy,
  computeWpLoss,
  evalToBarPercent,
  formatAccuracy,
  formatEvalScore,
  isBookMove,
  mateToCentipawns,
  uciToSan,
} from "../analysis";
import type { MoveClassification, PlyEvalInput } from "../types";

const CASTLING_FEN = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1";
const PROMOTION_FEN = "8/P7/8/8/8/8/7k/4K3 w - - 0 1";

function makeTree(): OpeningTree {
  return {
    white: {
      "book-fen4": {
        totalWeight: 1.5,
        moves: { e2e4: 1.1, d2d4: 0.4 },
      },
      "thin-fen4": {
        totalWeight: MIN_TREE_WEIGHT - 0.01,
        moves: { e2e4: 0.2 },
      },
      "edge-fen4": {
        totalWeight: MIN_TREE_WEIGHT,
        moves: { c2c4: 0.01, b1c3: 0 },
      },
    },
    black: {
      "book-fen4": {
        totalWeight: 2,
        moves: { e7e5: 1.4 },
      },
    },
    whitePositions: 3,
    blackPositions: 1,
  };
}

function makePly(
  overrides: Partial<PlyEvalInput> &
    Pick<PlyEvalInput, "ply" | "uci" | "moverColor">,
): PlyEvalInput {
  return {
    san: overrides.san ?? overrides.uci,
    fenBefore: overrides.fenBefore ?? "fen-before",
    fenAfter: overrides.fenAfter ?? "fen-after",
    fen4Before: overrides.fen4Before ?? "fen4-before",
    fen4After: overrides.fen4After ?? "fen4-after",
    bestMoveUci: overrides.bestMoveUci ?? null,
    bestMoveSan: overrides.bestMoveSan ?? null,
    bestScoreCpBefore: overrides.bestScoreCpBefore ?? 0,
    playedScoreCpBefore: overrides.playedScoreCpBefore ?? 0,
    forcedMateInBefore: overrides.forcedMateInBefore ?? null,
    evalCpWhiteAfter: overrides.evalCpWhiteAfter ?? 0,
    mateInWhiteAfter: overrides.mateInWhiteAfter ?? null,
    ...overrides,
  };
}

describe("post-game review analysis", () => {
  it("maps mate distances to the same centipawn scale as the Stockfish worker", () => {
    expect(REVIEW_DEPTH).toBe(12);
    expect(BOOK_MAX_PLY).toBe(20);
    expect(mateToCentipawns(1)).toBe(9900);
    expect(mateToCentipawns(3)).toBe(9700);
    expect(mateToCentipawns(99)).toBe(100);
    expect(mateToCentipawns(120)).toBe(100);
    expect(mateToCentipawns(-1)).toBe(-9900);
    expect(mateToCentipawns(-3)).toBe(-9700);
    expect(mateToCentipawns(-99)).toBe(-100);
    expect(mateToCentipawns(-120)).toBe(-100);
    expect(mateToCentipawns(0)).toBe(-10_000);
  });

  it("computes mover win-probability loss and never returns a negative loss", () => {
    expect(computeWpLoss(30, 30)).toBe(0);
    expect(computeWpLoss(80, 20)).toBe(cpToWinProb(80) - cpToWinProb(20));
    expect(computeWpLoss(20, 80)).toBe(0);
    expect(computeWpLoss(0, -4000)).toBeGreaterThan(0.49);
    expect(computeWpLoss(5000, -5000)).toBeCloseTo(
      cpToWinProb(4000) - cpToWinProb(-4000),
      12,
    );
  });

  it("classifies exact wpLoss boundaries, with book and best-move overrides", () => {
    const boundaries: Array<[number, MoveClassification]> = [
      [0, "best"],
      [0.01, "best"],
      [0.01 + 1e-9, "good"],
      [0.05, "good"],
      [0.05 + 1e-9, "inaccuracy"],
      [0.1, "inaccuracy"],
      [0.1 + 1e-9, "mistake"],
      [0.2, "mistake"],
      [0.2 + 1e-9, "blunder"],
      [1, "blunder"],
    ];

    for (const [wpLoss, classification] of boundaries) {
      expect(
        classifyMove({
          uci: "a2a3",
          bestMoveUci: "b1c3",
          wpLoss,
          isBook: false,
        }),
      ).toBe(classification);
    }

    expect(
      classifyMove({
        uci: "e2e4",
        bestMoveUci: "e2e4",
        wpLoss: 0.5,
        isBook: false,
      }),
    ).toBe("best");
    expect(
      classifyMove({
        uci: "e2e4",
        bestMoveUci: null,
        wpLoss: 0.5,
        isBook: false,
      }),
    ).toBe("blunder");
    expect(
      classifyMove({
        uci: "e2e4",
        bestMoveUci: "e2e4",
        wpLoss: 0,
        isBook: true,
      }),
    ).toBe("book");
    expect(
      classifyMove({
        uci: "h2h4",
        bestMoveUci: "e2e4",
        wpLoss: 0.5,
        isBook: true,
      }),
    ).toBe("book");
  });

  it("treats ECO and twin-tree moves as book only through ply 20", () => {
    const tree = makeTree();
    const eco = (fen4: string) => fen4 === "eco-after";

    expect(
      isBookMove({
        ply: 20,
        uci: "e2e4",
        fen4Before: "unused",
        fen4After: "eco-after",
        moverColor: "white",
        isEcoBookFen4: eco,
      }),
    ).toBe(true);
    expect(
      isBookMove({
        ply: 21,
        uci: "e2e4",
        fen4Before: "unused",
        fen4After: "eco-after",
        moverColor: "white",
        openingTree: tree,
        twinColor: "white",
        isEcoBookFen4: eco,
      }),
    ).toBe(false);

    expect(
      isBookMove({
        ply: BOOK_MAX_PLY,
        uci: "e2e4",
        fen4Before: "book-fen4",
        fen4After: "not-eco",
        moverColor: "white",
        openingTree: tree,
        twinColor: "white",
      }),
    ).toBe(true);
    expect(
      isBookMove({
        ply: BOOK_MAX_PLY + 1,
        uci: "e2e4",
        fen4Before: "book-fen4",
        fen4After: "not-eco",
        moverColor: "white",
        openingTree: tree,
        twinColor: "white",
      }),
    ).toBe(false);

    expect(
      isBookMove({
        ply: 4,
        uci: "e7e5",
        fen4Before: "book-fen4",
        fen4After: "not-eco",
        moverColor: "black",
        openingTree: tree,
        twinColor: "black",
      }),
    ).toBe(true);
    expect(
      isBookMove({
        ply: 4,
        uci: "e2e4",
        fen4Before: "book-fen4",
        fen4After: "not-eco",
        moverColor: "white",
        openingTree: tree,
        twinColor: "black",
      }),
    ).toBe(false);
    expect(
      isBookMove({
        ply: 2,
        uci: "e2e4",
        fen4Before: "thin-fen4",
        fen4After: "not-eco",
        moverColor: "white",
        openingTree: tree,
        twinColor: "white",
      }),
    ).toBe(false);
    expect(
      isBookMove({
        ply: 2,
        uci: "c2c4",
        fen4Before: "edge-fen4",
        fen4After: "not-eco",
        moverColor: "white",
        openingTree: tree,
        twinColor: "white",
      }),
    ).toBe(true);
    expect(
      isBookMove({
        ply: 2,
        uci: "b1c3",
        fen4Before: "edge-fen4",
        fen4After: "not-eco",
        moverColor: "white",
        openingTree: tree,
        twinColor: "white",
      }),
    ).toBe(false);
    expect(
      isBookMove({
        ply: 2,
        uci: "a2a3",
        fen4Before: "book-fen4",
        fen4After: "not-eco",
        moverColor: "white",
        openingTree: tree,
        twinColor: "white",
      }),
    ).toBe(false);
    expect(
      isBookMove({
        ply: 2,
        uci: "e2e4",
        fen4Before: "eco-after",
        fen4After: "somewhere-else",
        moverColor: "white",
        isEcoBookFen4: eco,
      }),
    ).toBe(false);
  });

  it("uses the Lichess accuracy curve and forces book moves to 100", () => {
    expect(computeMoveAccuracy(0, "best")).toBe(99.9999);
    expect(computeMoveAccuracy(0.01, "best")).toBeCloseTo(95.60440189029825, 10);
    expect(computeMoveAccuracy(0.05, "good")).toBeCloseTo(79.81704006344074, 10);
    expect(computeMoveAccuracy(0.1, "inaccuracy")).toBeCloseTo(
      63.582619307109724,
      10,
    );
    expect(computeMoveAccuracy(0.2, "mistake")).toBeCloseTo(
      40.020427005686074,
      10,
    );
    expect(computeMoveAccuracy(1, "blunder")).toBe(0);
    expect(computeMoveAccuracy(1, "book")).toBe(100);
    expect(computeMoveAccuracy(0, "book")).toBe(100);

    for (const wpLoss of [0, 0.01, 0.05, 0.2, 0.5, 1, 2]) {
      const accuracy = computeMoveAccuracy(wpLoss, "blunder");
      expect(accuracy).toBeGreaterThanOrEqual(0);
      expect(accuracy).toBeLessThanOrEqual(100);
    }
  });

  it("formats side accuracy, including an em dash when a side played nothing", () => {
    expect(formatAccuracy(null)).toBe("—");
    expect(formatAccuracy(100)).toBe("100.0%");
    expect(formatAccuracy(84.2)).toBe("84.2%");
    expect(formatAccuracy(0)).toBe("0.0%");
  });

  it("formats centipawn and mate scores from White's perspective", () => {
    expect(formatEvalScore(140, null)).toBe("+1.4");
    expect(formatEvalScore(-80, null)).toBe("-0.8");
    expect(formatEvalScore(0, 3)).toBe("M3");
    expect(formatEvalScore(900, -2)).toBe("-M2");
    expect(formatEvalScore(0, null)).toBe("0.0");
    expect(formatEvalScore(4, null)).toBe("0.0");
    expect(formatEvalScore(-4, 0)).toBe("0.0");
    expect(formatEvalScore(50, null)).toBe("+0.5");
  });

  it("maps evaluations to a bounded, monotonic White bar percentage", () => {
    expect(evalToBarPercent(0, null)).toBe(50);
    expect(evalToBarPercent(0, 0)).toBe(50);
    expect(evalToBarPercent(140, null)).toBeCloseTo(cpToWinProb(140) * 100, 10);
    expect(evalToBarPercent(-80, null)).toBeCloseTo(cpToWinProb(-80) * 100, 10);
    expect(evalToBarPercent(4000, null)).toBe(98);
    expect(evalToBarPercent(-4000, null)).toBe(2);
    expect(evalToBarPercent(10_000, null)).toBe(98);
    expect(evalToBarPercent(-10_000, null)).toBe(2);
    expect(evalToBarPercent(-200, 3)).toBe(100);
    expect(evalToBarPercent(200, -1)).toBe(0);

    let previous = -1;
    for (let cp = -2000; cp <= 2000; cp += 25) {
      const percent = evalToBarPercent(cp, null);
      expect(percent).toBeGreaterThanOrEqual(2);
      expect(percent).toBeLessThanOrEqual(98);
      expect(percent).toBeGreaterThanOrEqual(previous);
      previous = percent;
    }

    expect(evalToBarPercent(2000, null)).toBeGreaterThan(
      evalToBarPercent(0, null),
    );
    expect(evalToBarPercent(0, null)).toBeGreaterThan(
      evalToBarPercent(-2000, null),
    );
  });

  it("converts legal UCI moves to SAN and rejects illegal ones", () => {
    expect(uciToSan(STARTPOS_FEN, "e2e4")).toBe("e4");
    expect(uciToSan(STARTPOS_FEN, "g1f3")).toBe("Nf3");
    expect(uciToSan(CASTLING_FEN, "e1g1")).toBe("O-O");
    expect(uciToSan(CASTLING_FEN, "e1c1")).toBe("O-O-O");
    expect(uciToSan(PROMOTION_FEN, "a7a8q")).toBe("a8=Q");
    expect(uciToSan(PROMOTION_FEN, "a7a8n")).toBe("a8=N");
    expect(uciToSan(STARTPOS_FEN, "e2e5")).toBeNull();
    expect(uciToSan(STARTPOS_FEN, "e1g1")).toBeNull();
    expect(uciToSan(STARTPOS_FEN, "not-a-move")).toBeNull();
    expect(uciToSan("not a fen", "e2e4")).toBeNull();
  });

  it("aggregates an all-book game to 100.0% and leaves an unplayed side blank", () => {
    const ecoAfter = new Set(["after-1", "after-2"]);
    const result = buildGameReviewSummary({
      plyInputs: [
        makePly({
          ply: 1,
          uci: "e2e4",
          san: "e4",
          moverColor: "white",
          fen4After: "after-1",
          bestScoreCpBefore: 40,
          playedScoreCpBefore: -300,
          evalCpWhiteAfter: 35,
        }),
        makePly({
          ply: 2,
          uci: "e7e5",
          san: "e5",
          moverColor: "black",
          fen4After: "after-2",
          bestScoreCpBefore: 20,
          playedScoreCpBefore: -180,
          evalCpWhiteAfter: 28,
        }),
      ],
      isEcoBookFen4: (fen4) => ecoAfter.has(fen4),
      opening: { eco: "C65", name: "Ruy Lopez: Berlin Defense", ply: 2 },
    });

    expect(result.moves.map((move) => move.classification)).toEqual([
      "book",
      "book",
    ]);
    expect(result.moves.every((move) => move.accuracy === 100)).toBe(true);
    expect(result.white).toEqual({
      accuracy: 100,
      moveCount: 1,
      counts: {
        book: 1,
        best: 0,
        good: 0,
        inaccuracy: 0,
        mistake: 0,
        blunder: 0,
      },
    });
    expect(result.black.accuracy).toBe(100);
    expect(result.black.moveCount).toBe(1);
    expect(formatAccuracy(result.white.accuracy)).toBe("100.0%");
    expect(formatAccuracy(result.black.accuracy)).toBe("100.0%");
    expect(result.opening).toEqual({
      eco: "C65",
      name: "Ruy Lopez: Berlin Defense",
      ply: 2,
    });

    const whiteOnly = buildGameReviewSummary({
      plyInputs: [
        makePly({
          ply: 1,
          uci: "e2e4",
          moverColor: "white",
          fen4After: "after-1",
        }),
      ],
      isEcoBookFen4: (fen4) => fen4 === "after-1",
    });
    expect(whiteOnly.black.accuracy).toBeNull();
    expect(whiteOnly.black.moveCount).toBe(0);
    expect(whiteOnly.black.counts).toEqual({
      book: 0,
      best: 0,
      good: 0,
      inaccuracy: 0,
      mistake: 0,
      blunder: 0,
    });
    expect(formatAccuracy(whiteOnly.black.accuracy)).toBe("—");
    expect(whiteOnly.opening).toBeNull();
  });

  it("aggregates mixed classifications, losses, and a rounded side accuracy", () => {
    const tree = makeTree();
    const result = buildGameReviewSummary({
      plyInputs: [
        makePly({
          ply: 1,
          uci: "e2e4",
          san: "e4",
          moverColor: "white",
          fen4Before: "book-fen4",
          bestMoveUci: "d2d4",
          bestMoveSan: "d4",
          bestScoreCpBefore: 0,
          playedScoreCpBefore: -241,
          evalCpWhiteAfter: 30,
        }),
        makePly({
          ply: 2,
          uci: "e7e5",
          san: "e5",
          moverColor: "black",
          bestMoveUci: "e7e5",
          bestMoveSan: "e5",
          bestScoreCpBefore: 12,
          playedScoreCpBefore: 40,
          evalCpWhiteAfter: -15,
        }),
        makePly({
          ply: 3,
          uci: "g1f3",
          san: "Nf3",
          moverColor: "white",
          bestMoveUci: "b1c3",
          bestMoveSan: "Nc3",
          bestScoreCpBefore: 0,
          playedScoreCpBefore: -14,
          evalCpWhiteAfter: 18,
        }),
        makePly({
          ply: 4,
          uci: "b8c6",
          san: "Nc6",
          moverColor: "black",
          bestMoveUci: "g8f6",
          bestMoveSan: "Nf6",
          bestScoreCpBefore: 0,
          playedScoreCpBefore: -56,
          evalCpWhiteAfter: 55,
        }),
        makePly({
          ply: 5,
          uci: "f1c4",
          san: "Bc4",
          moverColor: "white",
          bestMoveUci: "f1b5",
          bestMoveSan: "Bb5",
          bestScoreCpBefore: 0,
          playedScoreCpBefore: -108,
          evalCpWhiteAfter: 140,
          mateInWhiteAfter: null,
        }),
        makePly({
          ply: 21,
          uci: "a7a6",
          san: "a6",
          moverColor: "black",
          fen4Before: "book-fen4",
          fen4After: "eco-after",
          bestMoveUci: "d7d5",
          bestMoveSan: "d5",
          bestScoreCpBefore: 80,
          playedScoreCpBefore: -200,
          evalCpWhiteAfter: 0,
          mateInWhiteAfter: -2,
        }),
      ],
      openingTree: tree,
      twinColor: "white",
      isEcoBookFen4: (fen4) => fen4 === "eco-after",
    });

    expect(result.moves.map((move) => move.classification)).toEqual([
      "book",
      "best",
      "good",
      "inaccuracy",
      "mistake",
      "blunder",
    ]);

    const [book, best, good, inaccuracy, mistake, blunder] = result.moves;
    expect(book.accuracy).toBe(100);
    expect(book.cpLoss).toBe(241);
    expect(book.wpLoss).toBeGreaterThan(0.2);
    expect(best.cpLoss).toBe(0);
    expect(best.wpLoss).toBe(0);
    expect(best.accuracy).toBeCloseTo(99.9999, 4);
    expect(good.cpLoss).toBe(14);
    expect(good.wpLoss).toBeGreaterThan(0.01);
    expect(good.wpLoss).toBeLessThanOrEqual(0.05);
    expect(inaccuracy.cpLoss).toBe(56);
    expect(inaccuracy.evalLabel).toBe("+0.6");
    expect(mistake.cpLoss).toBe(108);
    expect(mistake.evalLabel).toBe("+1.4");
    expect(blunder.classification).toBe("blunder");
    expect(blunder.cpLoss).toBe(280);
    expect(blunder.evalLabel).toBe("-M2");
    expect(blunder.accuracy).toBeLessThan(40);

    const whiteMean =
      (book.accuracy + good.accuracy + mistake.accuracy) / 3;
    const blackMean =
      (best.accuracy + inaccuracy.accuracy + blunder.accuracy) / 3;
    expect(result.white).toEqual({
      accuracy: Math.round(whiteMean * 10) / 10,
      moveCount: 3,
      counts: {
        book: 1,
        best: 0,
        good: 1,
        inaccuracy: 0,
        mistake: 1,
        blunder: 0,
      },
    });
    expect(result.black).toEqual({
      accuracy: Math.round(blackMean * 10) / 10,
      moveCount: 3,
      counts: {
        book: 0,
        best: 1,
        good: 0,
        inaccuracy: 1,
        mistake: 0,
        blunder: 1,
      },
    });
    expect(result.white.accuracy).not.toBeNull();
    expect(formatAccuracy(result.white.accuracy)).toMatch(/^\d+\.\d%$/);
    expect(formatAccuracy(result.black.accuracy)).toMatch(/^\d+\.\d%$/);
    expect(result.opening).toBeNull();
  });
});
