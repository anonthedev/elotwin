import { gunzipSync, gzipSync } from "node:zlib";
import { Chess } from "chessops/chess";
import { makeFen } from "chessops/fen";
import type { NormalizedGame } from "@/lib/ingestion/types";
import {
  computeOpeningGameWeights,
  MAX_OPENING_PLY,
  RECENCY_HALF_LIFE_DAYS,
} from "@/lib/persona/opening-tree";
import {
  moveToStandardUci,
  resolveLegalMoveFromUci,
  toFen4,
} from "@/lib/persona/position";
import type { OpeningNode, OpeningTree } from "@/lib/persona/types";

const MS_PER_DAY = 86_400_000;
const MIN_PRUNE_WEIGHT = 1e-4;

export function compressOpeningTree(tree: OpeningTree): Buffer {
  return gzipSync(Buffer.from(JSON.stringify(tree), "utf8"), { level: 6 });
}

export function decompressOpeningTree(bytes: Uint8Array | Buffer): OpeningTree {
  const json = gunzipSync(bytes).toString("utf8");
  const parsed = JSON.parse(json) as OpeningTree;
  return {
    white: parsed.white ?? {},
    black: parsed.black ?? {},
    whitePositions:
      typeof parsed.whitePositions === "number"
        ? parsed.whitePositions
        : Object.keys(parsed.white ?? {}).length,
    blackPositions:
      typeof parsed.blackPositions === "number"
        ? parsed.blackPositions
        : Object.keys(parsed.black ?? {}).length,
  };
}

function decayColorMap(
  nodes: Record<string, OpeningNode>,
  decayFactor: number,
): Record<string, OpeningNode> {
  const result: Record<string, OpeningNode> = {};
  for (const [fen4, node] of Object.entries(nodes)) {
    const nextMoves: Record<string, number> = {};
    let totalWeight = 0;
    for (const [uci, weight] of Object.entries(node.moves)) {
      const decayed = weight * decayFactor;
      if (decayed >= MIN_PRUNE_WEIGHT) {
        nextMoves[uci] = decayed;
        totalWeight += decayed;
      }
    }
    if (totalWeight >= MIN_PRUNE_WEIGHT) {
      result[fen4] = { totalWeight, moves: nextMoves };
    }
  }
  return result;
}

/**
 * Incrementally updates a cached OpeningTree with newly fetched games by
 * decaying existing weights by elapsed time since previousSyncedAtMs (using
 * the same 180-day half-life as full builds) and adding the new games' plies
 * 1..MAX_OPENING_PLY.
 */
export function mergeOpeningTreeDelta(
  existingTree: OpeningTree,
  newGames: NormalizedGame[],
  previousSyncedAtMs: number,
  nowMs: number = Date.now(),
): OpeningTree {
  const elapsedDays = Math.max(0, (nowMs - previousSyncedAtMs) / MS_PER_DAY);
  const decayFactor = Math.pow(0.5, elapsedDays / RECENCY_HALF_LIFE_DAYS);

  const white = decayColorMap(existingTree.white, decayFactor);
  const black = decayColorMap(existingTree.black, decayFactor);

  if (newGames.length > 0) {
    const weights = computeOpeningGameWeights(newGames, nowMs);

    for (let g = 0; g < newGames.length; g += 1) {
      const game = newGames[g];
      const weight = weights[g] ?? 1;
      const pos = Chess.default();
      const targetColor = game.playerColor;
      const colorMap = targetColor === "white" ? white : black;

      const limit = Math.min(game.movesUci.length, MAX_OPENING_PLY);
      for (let ply = 0; ply < limit; ply += 1) {
        const rawUci = game.movesUci[ply];
        const move = resolveLegalMoveFromUci(pos, rawUci);
        if (!move) break;

        if (pos.turn === targetColor) {
          const fen4 = toFen4(makeFen(pos.toSetup()));
          const standardUci = moveToStandardUci(pos, move);
          let node = colorMap[fen4];
          if (!node) {
            node = { totalWeight: 0, moves: {} };
            colorMap[fen4] = node;
          }
          node.totalWeight += weight;
          node.moves[standardUci] = (node.moves[standardUci] ?? 0) + weight;
        }

        pos.play(move);
      }
    }
  }

  return {
    white,
    black,
    whitePositions: Object.keys(white).length,
    blackPositions: Object.keys(black).length,
  };
}
