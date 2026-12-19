import { Chess } from "chessops/chess";
import { parseFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import type { PlayerColor } from "@/lib/ingestion/types";
import { cpToWinProb } from "@/lib/persona/guardrail";
import { MIN_TREE_WEIGHT } from "@/lib/persona/opening-tree";
import { resolveLegalMoveFromUci } from "@/lib/persona/position";
import type { OpeningTree } from "@/lib/persona/types";
import type {
  AnalyzedMove,
  ClassificationCounts,
  DetectedOpening,
  GameReviewResult,
  MoveClassification,
  PlyEvalInput,
  SideReviewSummary,
} from "./types";

export const REVIEW_DEPTH = 12;
export const BOOK_MAX_PLY = 20;

const LICHESS_ACCURACY_SCALE = 103.1668;
const LICHESS_ACCURACY_DECAY = 0.04354;
const LICHESS_ACCURACY_OFFSET = 3.1669;

export function mateToCentipawns(mateMoves: number): number {
  if (mateMoves > 0) {
    return 10_000 - Math.min(99, mateMoves) * 100;
  }
  return -10_000 + Math.min(99, Math.abs(mateMoves)) * 100;
}

export function computeWpLoss(
  bestScoreCp: number,
  playedScoreCp: number,
): number {
  return Math.max(0, cpToWinProb(bestScoreCp) - cpToWinProb(playedScoreCp));
}

export function isBookMove(params: {
  ply: number;
  uci: string;
  fen4Before: string;
  fen4After: string;
  moverColor: PlayerColor;
  openingTree?: OpeningTree | null;
  twinColor?: PlayerColor | null;
  isEcoBookFen4?: (fen4: string) => boolean;
}): boolean {
  if (params.ply > BOOK_MAX_PLY) return false;
  if (params.isEcoBookFen4?.(params.fen4After)) return true;

  const { openingTree, twinColor, moverColor } = params;
  if (!openingTree || twinColor !== moverColor) return false;

  const node = openingTree[moverColor][params.fen4Before];
  return (
    node !== undefined &&
    node.totalWeight >= MIN_TREE_WEIGHT &&
    (node.moves[params.uci] ?? 0) > 0
  );
}

export function classifyMove(params: {
  uci: string;
  bestMoveUci: string | null;
  wpLoss: number;
  isBook: boolean;
}): MoveClassification {
  if (params.isBook) return "book";
  if (
    (params.bestMoveUci !== null && params.uci === params.bestMoveUci) ||
    params.wpLoss <= 0.01
  ) {
    return "best";
  }
  if (params.wpLoss <= 0.05) return "good";
  if (params.wpLoss <= 0.1) return "inaccuracy";
  if (params.wpLoss <= 0.2) return "mistake";
  return "blunder";
}

export function computeMoveAccuracy(
  wpLoss: number,
  classification: MoveClassification,
): number {
  if (classification === "book") return 100;
  const raw =
    LICHESS_ACCURACY_SCALE *
      Math.exp(-LICHESS_ACCURACY_DECAY * (wpLoss * 100)) -
    LICHESS_ACCURACY_OFFSET;
  return Math.max(0, Math.min(100, raw));
}

export function formatAccuracy(accuracy: number | null): string {
  if (accuracy === null) return "—";
  return `${accuracy.toFixed(1)}%`;
}

export function formatEvalScore(
  evalCpWhite: number,
  mateInWhite: number | null,
): string {
  if (mateInWhite !== null && mateInWhite !== 0) {
    return mateInWhite > 0 ? `M${mateInWhite}` : `-M${Math.abs(mateInWhite)}`;
  }

  const pawns = evalCpWhite / 100;
  if (Math.abs(pawns) < 0.05) return "0.0";
  return `${pawns > 0 ? "+" : ""}${pawns.toFixed(1)}`;
}

export function evalToBarPercent(
  evalCpWhite: number,
  mateInWhite: number | null,
): number {
  if (mateInWhite !== null && mateInWhite !== 0) {
    return mateInWhite > 0 ? 100 : 0;
  }
  if (evalCpWhite === 0) return 50;
  return Math.min(98, Math.max(2, cpToWinProb(evalCpWhite) * 100));
}

export function uciToSan(fen: string, uci: string): string | null {
  const setup = parseFen(fen);
  if (!setup.isOk) return null;
  const position = Chess.fromSetup(setup.value);
  if (!position.isOk) return null;
  const move = resolveLegalMoveFromUci(position.value, uci);
  if (!move) return null;
  return makeSan(position.value, move);
}

function emptyCounts(): ClassificationCounts {
  return {
    book: 0,
    best: 0,
    good: 0,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
  };
}

function summarizeSide(
  moves: AnalyzedMove[],
  color: PlayerColor,
): SideReviewSummary {
  const sideMoves = moves.filter((move) => move.moverColor === color);
  const counts = emptyCounts();
  for (const move of sideMoves) {
    counts[move.classification] += 1;
  }

  if (sideMoves.length === 0) {
    return { accuracy: null, moveCount: 0, counts };
  }

  const mean =
    sideMoves.reduce((sum, move) => sum + move.accuracy, 0) / sideMoves.length;
  return {
    accuracy: Math.round(mean * 10) / 10,
    moveCount: sideMoves.length,
    counts,
  };
}

export function buildGameReviewSummary(params: {
  plyInputs: PlyEvalInput[];
  openingTree?: OpeningTree | null;
  twinColor?: PlayerColor | null;
  isEcoBookFen4?: (fen4: string) => boolean;
  opening?: DetectedOpening | null;
}): GameReviewResult {
  const moves = params.plyInputs.map((input): AnalyzedMove => {
    const wpLoss = computeWpLoss(
      input.bestScoreCpBefore,
      input.playedScoreCpBefore,
    );
    const cpLoss = Math.max(
      0,
      input.bestScoreCpBefore - input.playedScoreCpBefore,
    );
    const book = isBookMove({
      ply: input.ply,
      uci: input.uci,
      fen4Before: input.fen4Before,
      fen4After: input.fen4After,
      moverColor: input.moverColor,
      openingTree: params.openingTree,
      twinColor: params.twinColor,
      isEcoBookFen4: params.isEcoBookFen4,
    });
    const classification = classifyMove({
      uci: input.uci,
      bestMoveUci: input.bestMoveUci,
      wpLoss,
      isBook: book,
    });

    return {
      ply: input.ply,
      uci: input.uci,
      san: input.san,
      moverColor: input.moverColor,
      classification,
      wpLoss,
      cpLoss,
      accuracy: computeMoveAccuracy(wpLoss, classification),
      bestMoveUci: input.bestMoveUci,
      bestMoveSan: input.bestMoveSan,
      evalCpWhiteAfter: input.evalCpWhiteAfter,
      mateInWhiteAfter: input.mateInWhiteAfter,
      evalLabel: formatEvalScore(input.evalCpWhiteAfter, input.mateInWhiteAfter),
    };
  });

  return {
    moves,
    white: summarizeSide(moves, "white"),
    black: summarizeSide(moves, "black"),
    opening: params.opening ?? null,
  };
}
