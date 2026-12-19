import type { PlayerColor } from "@/lib/ingestion/types";
import type { MaiaModelVariant } from "@/lib/persona/types";

export interface BenchPlayerSpec {
  label: string;
  chesscomUsername?: string;
  lichessUsername?: string;
}

export type BenchDeviceOption = "auto" | "cuda" | "cpu";
export type ActiveBenchDevice = "cuda" | "cpu";

export interface BenchCliOptions {
  players: BenchPlayerSpec[];
  model: MaiaModelVariant;
  device: BenchDeviceOption;
  maxGames: number;
  sfPositions: number;
  useStockfish: boolean;
  refresh: boolean;
  json: boolean;
}

export type EvalPhase = "opening" | "middlegame";

export interface EvalPosition {
  fen: string;
  fen4: string;
  ply: number;
  pieceCount: number;
  turn: PlayerColor;
  priorMovesUci: string[];
  priorFens: string[];
  actualUci: string;
  phase: EvalPhase;
}

export interface PhaseMetrics {
  positions: number;
  top1: number;
  top3: number;
  perplexity: number;
}

export interface VariantPhaseReport {
  opening: PhaseMetrics;
  middlegame: PhaseMetrics;
  overall: PhaseMetrics;
}

export interface StockfishSampleComparison {
  stockMaia: PhaseMetrics;
  openingStyle: PhaseMetrics;
  fullEloTwin: PhaseMetrics;
}

export interface PlayerBenchReport {
  label: string;
  targetElo: number;
  trainGames: number;
  testGames: number;
  blunderRate: number;
  stockMaia: VariantPhaseReport;
  openingStyle: VariantPhaseReport;
  fullEloTwin: VariantPhaseReport | null;
  sfSampledPositions: number;
  sfSample?: StockfishSampleComparison | null;
}

export interface BenchReport {
  model: MaiaModelVariant;
  device?: ActiveBenchDevice;
  useStockfish: boolean;
  maxGames: number;
  players: PlayerBenchReport[];
  aggregate: {
    stockMaia: VariantPhaseReport;
    openingStyle: VariantPhaseReport;
    fullEloTwin: VariantPhaseReport | null;
    sfSample?: StockfishSampleComparison | null;
  };
}
