import { Chess } from "chessops/chess";
import { makeFen } from "chessops/fen";
import type { NormalizedGame, PlayerColor } from "@/lib/ingestion/types";
import { computeRecencyWeight } from "./elo";
import { moveToStandardUci, resolveLegalMoveFromUci, toFen4 } from "./position";
import type { OpeningNode, OpeningTree } from "./types";

export const MAX_OPENING_PLY = 30;
export const RECENCY_HALF_LIFE_DAYS = 180;
export const OPENING_WEIGHT_FLOOR = 0.25;
export const BAYESIAN_ALPHA = 3;
export const BAYESIAN_ALPHA_LOW_ELO = 4.5;
export const BAYESIAN_ALPHA_HIGH_ELO = 2.0;
export const MIN_TREE_WEIGHT = 0.25;
export const SESSION_REPEAT_DECAY = 0.35;

export function computeBayesianAlpha(targetElo?: number): number {
  if (targetElo === undefined || !Number.isFinite(targetElo)) {
    return BAYESIAN_ALPHA;
  }
  const t = Math.max(0, Math.min(1, (targetElo - 800) / 1400));
  return (
    BAYESIAN_ALPHA_LOW_ELO -
    t * (BAYESIAN_ALPHA_LOW_ELO - BAYESIAN_ALPHA_HIGH_ELO)
  );
}

export type SessionRepeatHistory = Record<string, number>;

export function sessionMoveKey(
  color: PlayerColor,
  fen4: string,
  moveUci: string,
): string {
  return `${color}|${fen4}|${moveUci}`;
}

export function recordSessionMove(
  history: SessionRepeatHistory,
  color: PlayerColor,
  fen4: string,
  moveUci: string,
): SessionRepeatHistory {
  const key = sessionMoveKey(color, fen4, moveUci);
  return {
    ...history,
    [key]: (history[key] ?? 0) + 1,
  };
}

export function computeOpeningGameWeights(
  games: NormalizedGame[],
  nowMs: number = Date.now(),
): number[] {
  if (games.length === 0) return [];

  const rawWeights = games.map((game) => {
    const decay = computeRecencyWeight(
      game.playedAt,
      nowMs,
      RECENCY_HALF_LIFE_DAYS,
    );
    return OPENING_WEIGHT_FLOOR + (1 - OPENING_WEIGHT_FLOOR) * decay;
  });

  const meanWeight =
    rawWeights.reduce((sum, w) => sum + w, 0) / rawWeights.length;
  if (meanWeight <= 0) {
    return games.map(() => 1);
  }

  return rawWeights.map((w) => w / meanWeight);
}

export function buildOpeningTree(
  games: NormalizedGame[],
  nowMs: number = Date.now(),
): OpeningTree {
  const white: Record<string, OpeningNode> = {};
  const black: Record<string, OpeningNode> = {};
  const normalizedWeights = computeOpeningGameWeights(games, nowMs);

  for (let gameIdx = 0; gameIdx < games.length; gameIdx += 1) {
    const game = games[gameIdx];
    const weight = normalizedWeights[gameIdx];
    if (weight <= 0) continue;

    const targetMap = game.playerColor === "white" ? white : black;
    const pos = Chess.default();
    const maxPlies = Math.min(game.movesUci.length, MAX_OPENING_PLY);

    for (let plyIdx = 0; plyIdx < maxPlies; plyIdx += 1) {
      const move = resolveLegalMoveFromUci(pos, game.movesUci[plyIdx]);
      if (!move) break;

      const standardUci = moveToStandardUci(pos, move);
      if (pos.turn === game.playerColor) {
        const fen4 = toFen4(makeFen(pos.toSetup()));
        let node = targetMap[fen4];
        if (!node) {
          node = { totalWeight: 0, moves: {} };
          targetMap[fen4] = node;
        }
        node.totalWeight += weight;
        node.moves[standardUci] = (node.moves[standardUci] ?? 0) + weight;
      }

      pos.play(move);
    }
  }

  return {
    white,
    black,
    whitePositions: Object.keys(white).length,
    blackPositions: Object.keys(black).length,
  };
}

export function applySessionAntiRepeat(
  node: OpeningNode | undefined,
  color: PlayerColor,
  fen4: string,
  sessionHistory: SessionRepeatHistory,
): OpeningNode | null {
  if (!node) return null;

  const adjustedMoves: Record<string, number> = {};
  let totalWeight = 0;

  for (const [uci, rawCount] of Object.entries(node.moves)) {
    const timesPlayed =
      sessionHistory[sessionMoveKey(color, fen4, uci)] ?? 0;
    const decayed = rawCount * SESSION_REPEAT_DECAY ** timesPlayed;
    if (decayed > 0) {
      adjustedMoves[uci] = decayed;
      totalWeight += decayed;
    }
  }

  if (totalWeight <= 0) return null;
  return { totalWeight, moves: adjustedMoves };
}

export interface BlendResult {
  usedOpeningTree: boolean;
  probabilities: Record<string, number>;
  openingProbabilities: Record<string, number> | null;
}

export function blendOpeningWithMaia(
  adjustedNode: OpeningNode | null,
  maiaProbs: Record<string, number>,
  ply: number,
  targetElo?: number,
): BlendResult {
  const normalizedMaia = normalizeProbMap(maiaProbs);

  if (
    ply > MAX_OPENING_PLY ||
    !adjustedNode ||
    adjustedNode.totalWeight < MIN_TREE_WEIGHT
  ) {
    return {
      usedOpeningTree: false,
      probabilities: normalizedMaia,
      openingProbabilities: null,
    };
  }

  const N = adjustedNode.totalWeight;
  const alpha = computeBayesianAlpha(targetElo);
  const blended: Record<string, number> = {};
  const openingProbs: Record<string, number> = {};

  for (const [uci, pMaia] of Object.entries(normalizedMaia)) {
    const count = adjustedNode.moves[uci] ?? 0;
    blended[uci] = (count + alpha * pMaia) / (N + alpha);
    openingProbs[uci] = count / N;
  }

  return {
    usedOpeningTree: true,
    probabilities: normalizeProbMap(blended),
    openingProbabilities: openingProbs,
  };
}

export function normalizeProbMap(
  probs: Record<string, number>,
): Record<string, number> {
  let sum = 0;
  for (const v of Object.values(probs)) {
    if (Number.isFinite(v) && v > 0) {
      sum += v;
    }
  }

  const entries = Object.entries(probs);
  if (entries.length === 0) return {};

  const out: Record<string, number> = {};
  if (sum <= 0) {
    const uniform = 1 / entries.length;
    for (const [uci] of entries) {
      out[uci] = uniform;
    }
    return out;
  }

  for (const [uci, v] of entries) {
    out[uci] = Number.isFinite(v) && v > 0 ? v / sum : 0;
  }
  return out;
}
