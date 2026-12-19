import type { PlayerColor } from "@/lib/ingestion/types";

export type MaiaModelVariant = "5m" | "23m";

export type MoveSource =
  | "Opening + Maia"
  | "Maia + Guardrail"
  | "Endgame Stockfish";

export interface OpeningNode {
  totalWeight: number;
  moves: Record<string, number>;
}

export interface OpeningTree {
  white: Record<string, OpeningNode>;
  black: Record<string, OpeningNode>;
  whitePositions: number;
  blackPositions: number;
}

export interface StyleProfile {
  aggression: number;
  queenTradeRate: number;
  castlingSide: {
    kingside: number;
    queenside: number;
    uncastled: number;
  };
  castlingTiming: {
    early: number;
    late: number;
  };
  summary: string;
}

export interface BlunderProfile {
  blunderRate: number;
  acpl: number;
  wpTolerance: number;
  wpPenaltyScale: number;
  minRetention: number;
  sampleMoves: number;
  isMeasured: boolean;
}

export interface ClockPhaseMedians {
  opening: number | null;
  middlegame: number | null;
  endgame: number | null;
}

export interface ClockProfile {
  mediansSeconds: ClockPhaseMedians;
  hasClockData: boolean;
}

export interface PlatformEloSummary {
  chesscom: number | null;
  lichess: number | null;
}

export interface PersonaProfile {
  targetElo: number;
  platformElos: PlatformEloSummary;
  gameCount: number;
  openingTree: OpeningTree;
  style: StyleProfile;
  blunder: BlunderProfile;
  clock: ClockProfile;
}

export interface CandidateScore {
  uci: string;
  probability: number;
  maiaProbability: number;
  openingProbability: number | null;
  cpLoss: number | null;
}

export interface MoveDecision {
  uci: string;
  source: MoveSource;
  thinkDelayMs: number;
  candidates: CandidateScore[];
}

export interface ParsedPosition {
  fen: string;
  fen4: string;
  ply: number;
  pieceCount: number;
  turn: PlayerColor;
  legalMovesUci: string[];
  priorMovesUci: string[];
}

export interface EngineAvailability {
  maiaReady: boolean;
  maiaError: string | null;
  stockfishReady: boolean;
  stockfishWarning: string | null;
}
