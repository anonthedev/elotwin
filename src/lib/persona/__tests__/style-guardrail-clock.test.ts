import { describe, expect, it } from "vitest";
import type { NormalizedGame } from "@/lib/ingestion/types";
import {
  extractClockProfile,
  MAX_THINK_MS,
  MIN_THINK_MS,
  sampleThinkDelayMs,
} from "../clock";
import {
  applySoftFilter,
  cpToWinProb,
  eloToSkillLevel,
  estimateInitialBlunderProfile,
  recalibrateBlunderForElo,
  sampleWithTemperature,
  shouldUseEndgameTakeover,
  summarizeBlunderCalibration,
} from "../guardrail";
import { STARTPOS_FEN } from "../position";
import { applyStyleNudge, extractStyleProfile, STYLE_NUDGE_LIMIT } from "../style";

const NOW_MS = Date.UTC(2026, 11, 18, 0, 0, 0);

function makeGame(overrides: Partial<NormalizedGame> = {}): NormalizedGame {
  return {
    platform: "lichess",
    id: overrides.id ?? "g1",
    playedAt: NOW_MS,
    timeControl: overrides.timeControl ?? "180+2",
    timeClass: "blitz",
    rated: true,
    playerColor: overrides.playerColor ?? "white",
    playerElo: 1600,
    opponentElo: 1600,
    result: "win",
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

describe("style, guardrail, and clock pacing", () => {
  it("extracts sharp aggression, queen-trade rate, castling side, and castling timing (<= ply 16 vs > ply 16) and clamps style candidate nudges to 0.92x-1.08x", () => {
    const earlyKingsideWithQueenTrade = makeGame({
      id: "g1",
      movesUci: [
        "d2d4",
        "d7d5",
        "c2c4",
        "d5c4",
        "g1f3",
        "g8f6",
        "e2e3",
        "e7e6",
        "f1c4",
        "f8e7",
        "e1g1", // ply 11 (early <= 16, kingside)
        "e8g8",
        "d1d8", // queen trade initiated by white (not legal here, so use a real queen trade line below)
      ].slice(0, 12),
    });

    // Real legal queen trade line (Scandinavian/Queen exchange on d1/d8):
    const queenTradeGame = makeGame({
      id: "g2",
      movesUci: [
        "d2d4",
        "d7d5",
        "d1d3",
        "d8d6",
        "c1f4",
        "e7e5",
        "d4e5",
        "d6b4",
        "b1c3",
        "b4b2",
        "a1b1",
        "b2a3",
        "c3b5",
        "a3d3",
        "c2d3",
        "b8a6",
        "g1f3",
        "f8b4",
        "b5c3",
        "e8c8",
      ],
    });

    // Legal direct QxQ initiated by White: 1. e4 d5 2. exd5 Qxd5 3. Nc3 Qe5+ 4. Qe2 Qxe2+ (black takes),
    // or 1. d4 d5 2. e4 dxe4 3. Nc3 Nf6 4. f3 exf3 5. Qxf3 Qxd4 6. Be3 Qg4 7. Qxg4 (white Q takes black Q!)
    const whiteQueenTradeAndLongCastle = makeGame({
      id: "g3",
      movesUci: [
        "d2d4",
        "d7d5",
        "e2e4",
        "d5e4",
        "b1c3",
        "g8f6",
        "f2f3",
        "e4f3",
        "d1f3",
        "d8d4",
        "c1e3",
        "d4g4",
        "f3g4", // White initiates QxQ!
        "c8g4",
        "g1f3",
        "b8c6",
        "e1c1", // ply 17 (late > 16, queenside!)
        "e8c8",
      ],
    });

    const profile = extractStyleProfile([
      earlyKingsideWithQueenTrade,
      queenTradeGame,
      whiteQueenTradeAndLongCastle,
    ]);

    expect(profile.aggression).toBeGreaterThan(0);
    expect(profile.aggression).toBeLessThanOrEqual(1);
    expect(profile.queenTradeRate).toBeCloseTo(1 / 3, 5);
    expect(profile.castlingSide.kingside).toBeCloseTo(1 / 3, 5);
    expect(profile.castlingSide.queenside).toBeCloseTo(1 / 3, 5);
    expect(profile.castlingSide.uncastled).toBeCloseTo(1 / 3, 5);
    expect(profile.castlingTiming.early).toBeCloseTo(0.5, 5);
    expect(profile.castlingTiming.late).toBeCloseTo(0.5, 5);

    const extremeStyle = {
      aggression: 1,
      queenTradeRate: 1,
      castlingSide: { kingside: 1, queenside: 0, uncastled: 0 },
      castlingTiming: { early: 1, late: 0 },
      summary: "Extreme",
    };

    const nudged = applyStyleNudge(
      STARTPOS_FEN,
      0,
      { e2e4: 0.5, a2a3: 0.5 },
      extremeStyle,
    );
    for (const mult of Object.values(nudged.multipliers)) {
      expect(mult).toBeGreaterThanOrEqual(1 - STYLE_NUDGE_LIMIT);
      expect(mult).toBeLessThanOrEqual(1 + STYLE_NUDGE_LIMIT);
    }
    expect(
      Object.values(nudged.probabilities).reduce((a, b) => a + b, 0),
    ).toBeCloseTo(1, 6);
  });

  it("computes measured blunder rate (cpLoss >= 200) and ACPL from calibration evaluations and starts from Elo-estimated defaults", () => {
    const initial = estimateInitialBlunderProfile(1800);
    expect(initial.isMeasured).toBe(false);
    expect(initial.sampleMoves).toBe(0);

    const measured = summarizeBlunderCalibration([0, 25, 190, 200, 450], 1800);
    expect(measured.isMeasured).toBe(true);
    expect(measured.sampleMoves).toBe(5);
    expect(measured.blunderRate).toBeCloseTo(2 / 5, 6);
    expect(measured.acpl).toBe(Math.round((0 + 25 + 190 + 200 + 450) / 5));

    // Recalibrating a measured profile for a higher targetElo tightens guardrail tolerances
    // while keeping the measured blunderRate/acpl/sampleMoves intact.
    const recalibrated = recalibrateBlunderForElo(measured, 2200);
    expect(recalibrated.isMeasured).toBe(true);
    expect(recalibrated.blunderRate).toBe(measured.blunderRate);
    expect(recalibrated.acpl).toBe(measured.acpl);
    expect(recalibrated.sampleMoves).toBe(measured.sampleMoves);
    expect(recalibrated.wpTolerance).toBeLessThan(measured.wpTolerance);
    expect(recalibrated.minRetention).toBeLessThan(measured.minRetention);

    // Unmeasured profiles regenerate from the new Elo estimate.
    const recalibratedInitial = recalibrateBlunderForElo(initial, 2200);
    expect(recalibratedInitial).toEqual(estimateInitialBlunderProfile(2200));
  });

  it("soft-filters candidate probabilities using win-probability loss above calibrated wpTolerance with a minRetention floor, without forcing missed tactics or collapsing to 100%", () => {
    expect(cpToWinProb(0)).toBeCloseTo(0.5, 5);
    expect(cpToWinProb(400)).toBeCloseTo(1 / 1.1, 5);

    const strongProfile = summarizeBlunderCalibration(
      [10, 20, 15, 30, 5],
      2000,
    );

    // Strong player: catastrophic blunder (0 -> -470) is heavily down-weighted.
    const filtered = applySoftFilter(
      { e2e4: 0.5, h2h4: 0.5 },
      { e2e4: 20, h2h4: -470 },
      30,
      strongProfile,
    );
    expect(filtered.allExceededTolerance).toBe(false);
    expect(filtered.probabilities.e2e4).toBeGreaterThan(0.85);
    expect(filtered.probabilities.h2h4).toBeLessThan(0.15);

    // Low-Elo twin (~902 Lichess, 14% blunder rate): missed sharp tactic (+900 vs +250)
    // stays within wpTolerance so a 2% engine tactic does NOT override a 98% human move.
    const beginnerProfile = summarizeBlunderCalibration(
      [10, 20, 30, 50, 80, 100, 300],
      902,
    );
    const sharpTactic = applySoftFilter(
      { d8f6: 0.98, h4f2: 0.02 },
      { d8f6: 250, h4f2: 900 },
      900,
      beginnerProfile,
    );
    expect(sharpTactic.probabilities.d8f6).toBeCloseTo(0.98, 4);
    expect(sharpTactic.probabilities.h4f2).toBeCloseTo(0.02, 4);

    // Low-Elo twin still guards catastrophic blunder (0 -> -800, wpLoss ~0.49 > wpTolerance)
    // while keeping probability floored by minRetention.
    const catastrophic = applySoftFilter(
      { e2e4: 0.5, f2f3: 0.5 },
      { e2e4: 0, f2f3: -800 },
      0,
      beginnerProfile,
    );
    expect(catastrophic.probabilities.e2e4).toBeGreaterThan(
      catastrophic.probabilities.f2f3,
    );
    expect(catastrophic.probabilities.f2f3).toBeGreaterThan(0.2);

    // Strong/club twin in an already-winning position (+767 vs +547, missing a free piece):
    // despite sigmoid win-prob saturation (~0.029 raw wpLoss), the capped cp backstop still
    // down-weights the blunder while leaving natural +2251 -> +849 simplifications untouched.
    const clubProfile = summarizeBlunderCalibration(
      [10, 20, 30, 40, 50, 60, 70, 250],
      1964,
    );
    const winningBlunder = applySoftFilter(
      { h6g5: 0.5, c5d4: 0.5 },
      { h6g5: 767, c5d4: 547 },
      767,
      clubProfile,
    );
    expect(winningBlunder.probabilities.h6g5).toBeGreaterThan(
      winningBlunder.probabilities.c5d4,
    );

    const humanSimplification = applySoftFilter(
      { d7f7: 0.4, c6c2: 0.6 },
      { d7f7: 2251, c6c2: 849 },
      2251,
      clubProfile,
    );
    expect(humanSimplification.probabilities.c6c2).toBeCloseTo(0.6, 4);

    // All candidates exceed tolerance -> favors least-bad Maia candidate without 100% deterministic collapse.
    const allBlunders = applySoftFilter(
      { a2a4: 0.7, h2h4: 0.3 },
      { a2a4: -600, h2h4: -250 },
      50,
      strongProfile,
    );
    expect(allBlunders.allExceededTolerance).toBe(true);
    expect(allBlunders.fallbackUci).toBe("h2h4");
    expect(allBlunders.probabilities.h2h4).toBeGreaterThan(0.3);
    expect(allBlunders.probabilities.a2a4).toBeGreaterThan(0);
  });

  it("triggers endgame takeover at <= 7 pieces or forced mate in <= 3 moves, maps target Elo to Skill Level 1-20, and enforces forced mate for Elo >= 1200", () => {
    expect(shouldUseEndgameTakeover(7, null, 1500)).toEqual({
      takeover: true,
      enforceForcedMate: false,
    });
    expect(shouldUseEndgameTakeover(8, null, 1500)).toEqual({
      takeover: false,
      enforceForcedMate: false,
    });
    expect(shouldUseEndgameTakeover(16, 2, 1500)).toEqual({
      takeover: true,
      enforceForcedMate: true,
    });
    expect(shouldUseEndgameTakeover(16, 2, 1000)).toEqual({
      takeover: true,
      enforceForcedMate: false,
    });
    expect(shouldUseEndgameTakeover(16, 4, 1800)).toEqual({
      takeover: false,
      enforceForcedMate: false,
    });

    expect(eloToSkillLevel(600)).toBe(1);
    expect(eloToSkillLevel(1500)).toBe(9);
    expect(eloToSkillLevel(2600)).toBe(20);
  });

  it("samples candidate moves using temperature-scaled probabilities (P_i^(1/T)) across the 0.2-1.5 range", () => {
    const base = { e2e4: 0.7, d2d4: 0.3 };

    const lowTemp = sampleWithTemperature(base, 0.2, () => 0.5);
    const highTemp = sampleWithTemperature(base, 1.5, () => 0.5);

    // Lower temperature sharpens probability toward the top move; higher temperature flattens it.
    expect(lowTemp.scaledProbabilities.e2e4).toBeGreaterThan(0.95);
    expect(highTemp.scaledProbabilities.e2e4).toBeLessThan(0.7);
    expect(highTemp.scaledProbabilities.e2e4).toBeGreaterThan(0.5);
  });

  it("extracts per-phase think times from clocksSeconds, maps them with +-20% jitter clamped to [1000, 4000] ms, and falls back to phase defaults when clocksSeconds is null", () => {
    const clockedGame = makeGame({
      timeControl: "180+2",
      playerColor: "white",
      clocksSeconds: [
        180, 180, // ply 1-2 (think = 180 - 180 + 2 = 2s)
        177, 179, // ply 3-4 (white think = 180 - 177 + 2 = 5s)
        174, 176, // ply 5-6 (white think = 177 - 174 + 2 = 5s)
        171, 173,
        168, 170,
      ],
    });

    const profile = extractClockProfile([clockedGame]);
    expect(profile.hasClockData).toBe(true);
    expect(profile.mediansSeconds.opening).toBe(5);
    expect(profile.mediansSeconds.middlegame).toBeNull();

    const minJitterDelay = sampleThinkDelayMs(profile, 4, () => 0);
    const maxJitterDelay = sampleThinkDelayMs(profile, 4, () => 1);
    expect(minJitterDelay).toBeGreaterThanOrEqual(MIN_THINK_MS);
    expect(maxJitterDelay).toBeLessThanOrEqual(MAX_THINK_MS);
    expect(maxJitterDelay).toBeGreaterThan(minJitterDelay);

    // Null clocks fallback to exact phase ranges.
    const nullProfile = extractClockProfile([makeGame({ clocksSeconds: null })]);
    expect(nullProfile.hasClockData).toBe(false);
    expect(sampleThinkDelayMs(nullProfile, 4, () => 0)).toBe(1000);
    expect(sampleThinkDelayMs(nullProfile, 4, () => 1)).toBe(1500);
    expect(sampleThinkDelayMs(nullProfile, 24, () => 0)).toBe(1500);
    expect(sampleThinkDelayMs(nullProfile, 24, () => 1)).toBe(2800);
    expect(sampleThinkDelayMs(nullProfile, 70, () => 0)).toBe(1200);
    expect(sampleThinkDelayMs(nullProfile, 70, () => 1)).toBe(2200);
  });
});
