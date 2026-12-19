import type { PlayerColor } from "@/lib/ingestion/types";

export type MoveClassification =
  | "book"
  | "best"
  | "good"
  | "inaccuracy"
  | "mistake"
  | "blunder";

export interface DetectedOpening {
  eco: string;
  name: string;
  ply: number;
}

export interface PlyEvalInput {
  ply: number;
  uci: string;
  san: string;
  fenBefore: string;
  fenAfter: string;
  fen4Before: string;
  fen4After: string;
  moverColor: PlayerColor;
  bestMoveUci: string | null;
  bestMoveSan: string | null;
  bestScoreCpBefore: number;
  playedScoreCpBefore: number;
  forcedMateInBefore: number | null;
  evalCpWhiteAfter: number;
  mateInWhiteAfter: number | null;
}

export interface AnalyzedMove {
  ply: number;
  uci: string;
  san: string;
  moverColor: PlayerColor;
  classification: MoveClassification;
  wpLoss: number;
  cpLoss: number;
  accuracy: number;
  bestMoveUci: string | null;
  bestMoveSan: string | null;
  evalCpWhiteAfter: number;
  mateInWhiteAfter: number | null;
  evalLabel: string;
}

export interface ClassificationCounts {
  book: number;
  best: number;
  good: number;
  inaccuracy: number;
  mistake: number;
  blunder: number;
}

export interface SideReviewSummary {
  accuracy: number | null;
  moveCount: number;
  counts: ClassificationCounts;
}

export interface GameReviewResult {
  moves: AnalyzedMove[];
  white: SideReviewSummary;
  black: SideReviewSummary;
  opening: DetectedOpening | null;
}
