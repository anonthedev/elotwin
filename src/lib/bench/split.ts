import { Chess } from "chessops/chess";
import { makeFen } from "chessops/fen";
import type { NormalizedGame } from "@/lib/ingestion/types";
import {
  moveToStandardUci,
  resolveLegalMoveFromUci,
  toFen4,
} from "@/lib/persona/position";
import type { EvalPosition } from "./types";

export const BENCH_OPENING_MAX_PLY = 20;

export interface ChronologicalSplit {
  trainGames: NormalizedGame[];
  testGames: NormalizedGame[];
  splitNowMs: number;
}

export function splitChronological(
  games: NormalizedGame[],
  options: { maxGames?: number; trainRatio?: number } = {},
): ChronologicalSplit {
  const maxGames = options.maxGames ?? 1000;
  const trainRatio = options.trainRatio ?? 0.8;

  // Sort oldest -> newest, then keep the most recent `maxGames`.
  const sorted = [...games].sort((a, b) => {
    if (a.playedAt !== b.playedAt) return a.playedAt - b.playedAt;
    return a.id.localeCompare(b.id);
  });

  const capped =
    sorted.length > maxGames ? sorted.slice(sorted.length - maxGames) : sorted;

  const trainCount = Math.max(
    1,
    Math.min(capped.length - 1, Math.floor(capped.length * trainRatio)),
  );

  const trainGames = capped.slice(0, trainCount);
  const testGames = capped.slice(trainCount);
  const splitNowMs =
    trainGames.length > 0
      ? trainGames[trainGames.length - 1].playedAt
      : Date.now();

  return { trainGames, testGames, splitNowMs };
}

export function extractEvalPositions(games: NormalizedGame[]): EvalPosition[] {
  const positions: EvalPosition[] = [];

  for (const game of games) {
    const pos = Chess.default();
    const priorMovesUci: string[] = [];
    const seenFens: string[] = [];

    for (let plyIdx = 0; plyIdx < game.movesUci.length; plyIdx += 1) {
      const move = resolveLegalMoveFromUci(pos, game.movesUci[plyIdx]);
      if (!move) break;

      const actualUci = moveToStandardUci(pos, move);
      const fen = makeFen(pos.toSetup());
      const fen4 = toFen4(fen);
      const ply = plyIdx + 1;

      if (pos.turn === game.playerColor) {
        positions.push({
          fen,
          fen4,
          ply,
          pieceCount: pos.board.occupied.size(),
          turn: pos.turn,
          priorMovesUci: [...priorMovesUci],
          priorFens: seenFens.slice(-7),
          actualUci,
          phase: ply <= BENCH_OPENING_MAX_PLY ? "opening" : "middlegame",
        });
      }

      seenFens.push(fen);
      priorMovesUci.push(actualUci);
      pos.play(move);
    }
  }

  return positions;
}

export function selectEvenlySpacedIndices(
  total: number,
  limit: number,
): number[] {
  if (total <= 0 || limit <= 0) return [];
  if (limit >= total) {
    return Array.from({ length: total }, (_, i) => i);
  }

  const indices: number[] = [];
  const step = total / limit;
  for (let i = 0; i < limit; i += 1) {
    const idx = Math.min(total - 1, Math.floor(i * step));
    if (indices.length === 0 || indices[indices.length - 1] !== idx) {
      indices.push(idx);
    }
  }
  return indices;
}
