import { MAX_TEMPERATURE, MIN_TEMPERATURE } from "./assets";
import { clampElo } from "./elo";
import { normalizeProbMap } from "./opening-tree";
import type { BlunderProfile } from "./types";

export const LIVE_EVAL_DEPTH = 10;
export const LIVE_TOP_CANDIDATES = 8;
export const CALIBRATION_GAMES = 20;
export const MAX_CALIBRATION_SAMPLES = CALIBRATION_GAMES * 4;
export const MAX_MEASURED_ACPL = 10_000;
export const CALIBRATION_DEPTH = 8;
export const CALIBRATION_MIN_PLY = 17;
export const CALIBRATION_MAX_PLY = 60;
export const BLUNDER_CP_THRESHOLD = 200;
export const ENDGAME_MAX_PIECES = 7;
export const FORCED_MATE_MAX_MOVES = 3;
export const FORCED_MATE_MIN_ELO = 1200;
const WINNING_CP_CLAMP = 900;
const CP_EQUIV_WP_WEIGHT = 0.9;

export function cpToWinProb(cp: number): number {
  const clamped = Math.max(-4000, Math.min(4000, cp));
  return 1 / (1 + 10 ** (-clamped / 400));
}

function computeToleranceAndScale(
  blunderRate: number,
  targetElo: number,
): { wpTolerance: number; wpPenaltyScale: number; minRetention: number } {
  const clampedElo = clampElo(targetElo);
  const eloFactor = (2600 - clampedElo) / 2000; // 1.0 at 600, 0.0 at 2600
  const clampedRate = Math.max(0, Math.min(0.5, blunderRate));

  // Lower-Elo / higher-blunder players tolerate larger win-prob drops and keep
  // a higher retention floor so genuine human mistakes are not crushed, while
  // strong low-blunder players tightly suppress tactical refutations.
  const wpTolerance = Math.max(
    0.08,
    Math.min(0.55, 0.08 + eloFactor * 0.34 + clampedRate * 0.45),
  );
  const wpPenaltyScale = 0.07 + eloFactor * 0.24 + clampedRate * 0.3;
  const minRetention = Math.max(
    0.04,
    Math.min(0.65, 0.04 + eloFactor * 0.45 + clampedRate * 0.7),
  );

  return { wpTolerance, wpPenaltyScale, minRetention };
}

export function estimateInitialBlunderProfile(
  targetElo: number,
): BlunderProfile {
  const clampedElo = clampElo(targetElo);
  const eloNorm = (clampedElo - 600) / 2000; // 0 at 600, 1 at 2600
  const blunderRate = Math.max(0.02, Math.min(0.32, 0.3 - eloNorm * 0.27));
  const acpl = Math.round(135 - eloNorm * 110);
  const { wpTolerance, wpPenaltyScale, minRetention } =
    computeToleranceAndScale(blunderRate, clampedElo);

  return {
    blunderRate,
    acpl,
    wpTolerance,
    wpPenaltyScale,
    minRetention,
    sampleMoves: 0,
    isMeasured: false,
  };
}

export function summarizeBlunderCalibration(
  cpLosses: number[],
  targetElo: number,
): BlunderProfile {
  const valid = cpLosses.filter((v) => Number.isFinite(v) && v >= 0);
  if (valid.length === 0) {
    return estimateInitialBlunderProfile(targetElo);
  }

  const blunders = valid.filter((loss) => loss >= BLUNDER_CP_THRESHOLD).length;
  const blunderRate = blunders / valid.length;
  const acpl = Math.round(
    valid.reduce((sum, v) => sum + v, 0) / valid.length,
  );
  const { wpTolerance, wpPenaltyScale, minRetention } =
    computeToleranceAndScale(blunderRate, targetElo);

  return {
    blunderRate,
    acpl,
    wpTolerance,
    wpPenaltyScale,
    minRetention,
    sampleMoves: valid.length,
    isMeasured: true,
  };
}

/**
 * Rebuild a client-submitted calibration using the server's guardrail formula.
 * Derived knobs (tolerance, penalty, retention) are never taken from the client.
 */
export function sanitizeMeasuredBlunderProfile(input: {
  blunderRate: number;
  acpl: number;
  sampleMoves: number;
  targetElo: number;
}): BlunderProfile | null {
  const { blunderRate, acpl, sampleMoves, targetElo } = input;
  if (!Number.isFinite(blunderRate) || blunderRate < 0 || blunderRate > 1) {
    return null;
  }
  if (!Number.isFinite(acpl) || acpl < 0 || acpl > MAX_MEASURED_ACPL) {
    return null;
  }
  if (
    !Number.isInteger(sampleMoves) ||
    sampleMoves < 1 ||
    sampleMoves > MAX_CALIBRATION_SAMPLES
  ) {
    return null;
  }
  if (!Number.isFinite(targetElo)) return null;

  const { wpTolerance, wpPenaltyScale, minRetention } =
    computeToleranceAndScale(blunderRate, targetElo);

  return {
    blunderRate,
    acpl: Math.round(acpl),
    wpTolerance,
    wpPenaltyScale,
    minRetention,
    sampleMoves,
    isMeasured: true,
  };
}

/**
 * Keep Elo-derived guardrail knobs in sync whenever a twin's targetElo changes.
 */
export function recalibrateBlunderForElo(
  blunder: BlunderProfile | null | undefined,
  targetElo: number,
): BlunderProfile {
  if (!blunder || !blunder.isMeasured) {
    return estimateInitialBlunderProfile(targetElo);
  }
  const resanitized = sanitizeMeasuredBlunderProfile({
    blunderRate: blunder.blunderRate,
    acpl: blunder.acpl,
    sampleMoves: blunder.sampleMoves,
    targetElo,
  });
  return resanitized ?? estimateInitialBlunderProfile(targetElo);
}

export interface SoftFilterResult {
  probabilities: Record<string, number>;
  cpLossByUci: Record<string, number>;
  wpLossByUci: Record<string, number>;
  allExceededTolerance: boolean;
  fallbackUci: string | null;
}

export function applySoftFilter(
  candidates: Record<string, number>,
  evalCpByUci: Record<string, number>,
  bestScoreCp: number,
  blunderProfile: BlunderProfile,
): SoftFilterResult {
  const normalized = normalizeProbMap(candidates);
  const entries = Object.entries(normalized);
  if (entries.length === 0) {
    return {
      probabilities: {},
      cpLossByUci: {},
      wpLossByUci: {},
      allExceededTolerance: false,
      fallbackUci: null,
    };
  }

  const bestWp = cpToWinProb(bestScoreCp);
  const clampedBestCp = Math.max(
    -WINNING_CP_CLAMP,
    Math.min(WINNING_CP_CLAMP, bestScoreCp),
  );
  const cpLossByUci: Record<string, number> = {};
  const wpLossByUci: Record<string, number> = {};
  const evaluated: Array<{
    uci: string;
    prob: number;
    cpLoss: number;
    wpLoss: number;
  }> = [];

  for (const [uci, prob] of entries) {
    const score = evalCpByUci[uci];
    if (typeof score === "number" && Number.isFinite(score)) {
      const cpLoss = Math.max(0, bestScoreCp - score);
      const rawWpLoss = Math.max(0, bestWp - cpToWinProb(score));
      const clampedScoreCp = Math.max(
        -WINNING_CP_CLAMP,
        Math.min(WINNING_CP_CLAMP, score),
      );
      const clampedCpLoss = Math.max(0, clampedBestCp - clampedScoreCp);
      // In already-winning or losing positions, sigmoid win-prob saturates near
      // 0/1 and stops penalizing missed free pieces; backstop with a capped
      // equal-position equivalent loss so big tactical drops still register.
      const cpEquivWpLoss =
        (0.5 - cpToWinProb(-clampedCpLoss)) * CP_EQUIV_WP_WEIGHT;
      const wpLoss = Math.max(rawWpLoss, cpEquivWpLoss);
      cpLossByUci[uci] = cpLoss;
      wpLossByUci[uci] = wpLoss;
      evaluated.push({ uci, prob, cpLoss, wpLoss });
    }
  }

  if (evaluated.length === 0) {
    return {
      probabilities: normalized,
      cpLossByUci,
      wpLossByUci,
      allExceededTolerance: false,
      fallbackUci: null,
    };
  }

  const { wpTolerance, wpPenaltyScale, minRetention } = blunderProfile;
  const allExceededTolerance = evaluated.every((e) => e.wpLoss > wpTolerance);

  let fallbackUci: string | null = null;
  let baselineWpLoss = wpTolerance;

  if (allExceededTolerance) {
    evaluated.sort((a, b) => {
      if (a.wpLoss !== b.wpLoss) return a.wpLoss - b.wpLoss;
      return b.prob - a.prob;
    });
    fallbackUci = evaluated[0].uci;
    // Measure penalties relative to the least-bad Maia candidate so human
    // variety is preserved instead of collapsing deterministically to 100%.
    baselineWpLoss = evaluated[0].wpLoss;
  }

  const adjusted: Record<string, number> = {};
  for (const [uci, prob] of entries) {
    const wpLoss = wpLossByUci[uci];
    if (wpLoss === undefined || wpLoss <= baselineWpLoss) {
      adjusted[uci] = prob;
    } else {
      const excess = wpLoss - baselineWpLoss;
      const factor = Math.max(
        minRetention,
        Math.exp(-excess / Math.max(0.01, wpPenaltyScale)),
      );
      adjusted[uci] = prob * factor;
    }
  }

  return {
    probabilities: normalizeProbMap(adjusted),
    cpLossByUci,
    wpLossByUci,
    allExceededTolerance,
    fallbackUci,
  };
}

export interface EndgameTakeoverDecision {
  takeover: boolean;
  enforceForcedMate: boolean;
}

export function shouldUseEndgameTakeover(
  pieceCount: number,
  forcedMateIn: number | null,
  targetElo: number,
): EndgameTakeoverDecision {
  const isForcedMate =
    forcedMateIn !== null &&
    forcedMateIn > 0 &&
    forcedMateIn <= FORCED_MATE_MAX_MOVES;
  const isLowPieces = pieceCount <= ENDGAME_MAX_PIECES;

  if (!isLowPieces && !isForcedMate) {
    return { takeover: false, enforceForcedMate: false };
  }

  return {
    takeover: true,
    enforceForcedMate: isForcedMate && targetElo >= FORCED_MATE_MIN_ELO,
  };
}

export function eloToSkillLevel(targetElo: number): number {
  return Math.max(1, Math.min(20, Math.round((targetElo - 600) / 100)));
}

export function sampleWithTemperature(
  probabilities: Record<string, number>,
  temperature: number,
  rng: () => number = Math.random,
): { uci: string; scaledProbabilities: Record<string, number> } {
  const normalized = normalizeProbMap(probabilities);
  const entries = Object.entries(normalized).filter(([, p]) => p > 0);
  if (entries.length === 0) {
    throw new Error("Cannot sample from empty probability distribution.");
  }

  const clampedT = Math.max(
    MIN_TEMPERATURE,
    Math.min(MAX_TEMPERATURE, temperature),
  );

  const weighted: Record<string, number> = {};
  for (const [uci, p] of entries) {
    weighted[uci] = p ** (1 / clampedT);
  }
  const scaled = normalizeProbMap(weighted);

  const roll = Math.max(0, Math.min(0.999999999, rng()));
  let cumulative = 0;
  let chosen = entries[0][0];

  for (const [uci, p] of Object.entries(scaled)) {
    cumulative += p;
    if (roll <= cumulative) {
      chosen = uci;
      break;
    }
  }

  return { uci: chosen, scaledProbabilities: scaled };
}
