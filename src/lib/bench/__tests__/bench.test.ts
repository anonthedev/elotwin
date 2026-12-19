import { describe, expect, it } from "vitest";
import type { NormalizedGame } from "@/lib/ingestion/types";
import {
  DEFAULT_BENCH_ROSTER,
  formatBenchTable,
  macroAverageVariants,
  parseBenchCliArgs,
  scoreMoveDistribution,
  VariantMetricsAccumulator,
} from "../metrics";
import {
  extractEvalPositions,
  selectEvenlySpacedIndices,
  splitChronological,
} from "../split";
import type { BenchReport } from "../types";

const BASE_TS = Date.UTC(2025, 0, 1);

const TWENTY_TWO_MOVES = [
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
  "f1e1",
  "b7b5",
  "a4b3",
  "d7d6",
  "c2c3",
  "e8g8",
  "h2h3",
  "c6b8",
  "d2d4",
  "b8d7",
  "b1d2", // ply 21 (middlegame)
  "c8b7", // ply 22 (middlegame)
];

function makeGame(index: number, playedAt: number): NormalizedGame {
  return {
    platform: "lichess",
    id: `g-${index}`,
    playedAt,
    timeControl: "180+2",
    timeClass: "blitz",
    rated: true,
    playerColor: "white",
    playerElo: 1600,
    opponentElo: 1600,
    result: "win",
    movesUci: TWENTY_TWO_MOVES,
    clocksSeconds: null,
  };
}

describe("accuracy benchmark core", () => {
  it("splits games strictly chronologically (oldest 80% train, newest 20% test), enforces maxGames keeping newest, and anchors splitNowMs to latest train game", () => {
    // Provide 120 games in shuffled/reverse order.
    const games = Array.from({ length: 120 }, (_, i) =>
      makeGame(i, BASE_TS + (120 - i) * 1_000),
    );

    const split = splitChronological(games, { maxGames: 100, trainRatio: 0.8 });

    expect(split.trainGames).toHaveLength(80);
    expect(split.testGames).toHaveLength(20);
    // Kept the 100 most recent games (timestamps BASE_TS + 21_000 .. BASE_TS + 120_000).
    expect(split.trainGames[0].playedAt).toBe(BASE_TS + 21_000);
    expect(split.trainGames[79].playedAt).toBe(BASE_TS + 100_000);
    expect(split.testGames[0].playedAt).toBe(BASE_TS + 101_000);
    expect(split.testGames[19].playedAt).toBe(BASE_TS + 120_000);
    expect(split.splitNowMs).toBe(split.trainGames[79].playedAt);
  });

  it("extracts target-player EvalPosition records with 4-field FEN, ply, prior UCI history, actual UCI move, and opening vs middlegame phase tags", () => {
    const positions = extractEvalPositions([makeGame(1, BASE_TS)]);

    // White plays plies 1, 3, 5, ..., 21 -> 11 moves total (10 opening <= 20, 1 middlegame ply 21).
    expect(positions).toHaveLength(11);
    expect(positions[0]).toMatchObject({
      ply: 1,
      actualUci: "e2e4",
      priorMovesUci: [],
      phase: "opening",
      turn: "white",
      fen4: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -",
    });

    const lastPos = positions[positions.length - 1];
    expect(lastPos.ply).toBe(21);
    expect(lastPos.actualUci).toBe("b1d2");
    expect(lastPos.priorMovesUci).toHaveLength(20);
    expect(lastPos.phase).toBe("middlegame");
  });

  it("computes Top-1 accuracy, Top-3 accuracy, and perplexity across opening, middlegame, and overall buckets", () => {
    const hit = scoreMoveDistribution({ e2e4: 0.5, d2d4: 0.3, c2c4: 0.2 }, "e2e4");
    expect(hit.top1Hit).toBe(true);
    expect(hit.top3Hit).toBe(true);
    expect(hit.nll).toBeCloseTo(-Math.log(0.5), 6);

    const acc = new VariantMetricsAccumulator();
    acc.record("opening", { e2e4: 0.5, d2d4: 0.3, c2c4: 0.2 }, "e2e4"); // top1, p=0.5
    acc.record("opening", { e2e4: 0.5, d2d4: 0.25, c2c4: 0.25 }, "d2d4"); // top3 only, p=0.25
    acc.record("middlegame", { a2a3: 0.4, b2b3: 0.3, c2c3: 0.2, d2d3: 0.1 }, "d2d3"); // miss top3, p=0.1

    const report = acc.summarize();
    expect(report.opening.positions).toBe(2);
    expect(report.opening.top1).toBeCloseTo(0.5, 6);
    expect(report.opening.top3).toBeCloseTo(1.0, 6);
    expect(report.opening.perplexity).toBeCloseTo(
      Math.exp((-Math.log(0.5) - Math.log(0.25)) / 2),
      6,
    );

    expect(report.middlegame.positions).toBe(1);
    expect(report.middlegame.top1).toBe(0);
    expect(report.middlegame.top3).toBe(0);
    expect(report.middlegame.perplexity).toBeCloseTo(10, 5);

    expect(report.overall.positions).toBe(3);
  });

  it("selects deterministic evenly spaced indices for Stockfish sampling without duplicates", () => {
    expect(selectEvenlySpacedIndices(10, 4)).toEqual([0, 2, 5, 7]);
    expect(selectEvenlySpacedIndices(5, 10)).toEqual([0, 1, 2, 3, 4]);
    expect(selectEvenlySpacedIndices(10, 0)).toEqual([]);
  });

  it("parses CLI flags and formats the aligned benchmark summary table", () => {
    const defaults = parseBenchCliArgs([]);
    expect(defaults.players).toEqual(DEFAULT_BENCH_ROSTER);
    expect(defaults.model).toBe("5m");
    expect(defaults.device).toBe("auto");
    expect(defaults.maxGames).toBe(1000);
    expect(defaults.sfPositions).toBe(150);
    expect(defaults.useStockfish).toBe(true);
    expect(defaults.refresh).toBe(false);
    expect(defaults.json).toBe(false);

    const custom = parseBenchCliArgs([
      "--chesscom",
      "anonthedev",
      "--model",
      "23m",
      "--device",
      "cuda",
      "--max-games",
      "400",
      "--sf-positions",
      "50",
      "--no-stockfish",
      "--refresh",
      "--json",
    ]);
    expect(custom.players).toEqual([
      { label: "anonthedev (Chess.com)", chesscomUsername: "anonthedev" },
    ]);
    expect(custom.model).toBe("23m");
    expect(custom.device).toBe("cuda");
    expect(custom.maxGames).toBe(400);
    expect(custom.sfPositions).toBe(50);
    expect(custom.useStockfish).toBe(false);
    expect(custom.refresh).toBe(true);
    expect(custom.json).toBe(true);

    const variant = {
      opening: { positions: 100, top1: 0.5, top3: 0.8, perplexity: 3.1 },
      middlegame: { positions: 200, top1: 0.35, top3: 0.6, perplexity: 5.5 },
      overall: { positions: 300, top1: 0.4, top3: 0.67, perplexity: 4.6 },
    };
    const report: BenchReport = {
      model: "5m",
      device: "cuda",
      useStockfish: true,
      maxGames: 1000,
      players: [
        {
          label: "anonthedev (Chess.com)",
          targetElo: 902,
          trainGames: 250,
          testGames: 64,
          blunderRate: 0.14,
          stockMaia: variant,
          openingStyle: {
            ...variant,
            opening: { positions: 100, top1: 0.62, top3: 0.88, perplexity: 2.2 },
          },
          fullEloTwin: {
            ...variant,
            opening: { positions: 100, top1: 0.62, top3: 0.88, perplexity: 2.2 },
          },
          sfSampledPositions: 50,
          sfSample: {
            stockMaia: { positions: 50, top1: 0.5, top3: 0.8, perplexity: 3.4 },
            openingStyle: { positions: 50, top1: 0.5, top3: 0.8, perplexity: 3.4 },
            fullEloTwin: { positions: 50, top1: 0.56, top3: 0.82, perplexity: 3.2 },
          },
        },
      ],
      aggregate: {
        stockMaia: macroAverageVariants([variant]),
        openingStyle: macroAverageVariants([variant]),
        fullEloTwin: macroAverageVariants([variant]),
        sfSample: {
          stockMaia: { positions: 50, top1: 0.5, top3: 0.8, perplexity: 3.4 },
          openingStyle: { positions: 50, top1: 0.5, top3: 0.8, perplexity: 3.4 },
          fullEloTwin: { positions: 50, top1: 0.56, top3: 0.82, perplexity: 3.2 },
        },
      },
    };

    const table = formatBenchTable(report);
    expect(table).toContain("device=cuda");
    expect(table).toContain("anonthedev (Chess.com) [902]");
    expect(table).toContain("Opening (1-20)");
    expect(table).toContain("Move 11+ (21+)");
    expect(table).toContain("Move 11+ (SF sample)");
    expect(table).toContain("+12.0% / -0.90");
    expect(table).toContain("+6.0% / -0.20");
  });
});
