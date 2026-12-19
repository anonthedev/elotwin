import type { PlayerColor } from "@/lib/ingestion/types";

export type TimeControlId = "3+2" | "5+0" | "10+0" | "15+10" | "30+0";

export type PlayAsChoice = "white" | "black" | "random";

export type PromotionRole = "queen" | "rook" | "bishop" | "knight";

export type GamePhaseStatus = "setup" | "playing" | "ended";

export type GameOutcomeReason =
  | "Checkmate"
  | "Stalemate"
  | "Threefold repetition"
  | "50-move rule"
  | "Insufficient material"
  | "Resignation"
  | "Time out";

export interface GameOutcome {
  result: "1-0" | "0-1" | "1/2-1/2";
  winner: PlayerColor | null;
  reason: GameOutcomeReason;
}

export interface MoveRecord {
  ply: number;
  uci: string;
  san: string;
  fen: string;
  fen4: string;
  from: string;
  to: string;
  isCapture: boolean;
  isCheck: boolean;
  isCastle: boolean;
  isPromotion: boolean;
}

export interface LiveChessState {
  fen: string;
  fen4: string;
  turn: PlayerColor;
  ply: number;
  halfmoves: number;
  inCheck: boolean;
  dests: Map<string, string[]>;
  fen4Counts: Record<string, number>;
  moves: MoveRecord[];
  outcome: GameOutcome | null;
}

export type SoundKind =
  | "move"
  | "capture"
  | "check"
  | "castle"
  | "promotion"
  | "gameEnd";
