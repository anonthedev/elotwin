import { castlingSide, Chess } from "chessops/chess";
import { parseFen } from "chessops/fen";
import { squareRank } from "chessops/util";
import type { NormalizedGame } from "@/lib/ingestion/types";
import { normalizeProbMap } from "./opening-tree";
import { resolveLegalMoveFromUci } from "./position";
import type { StyleProfile } from "./types";

export const STYLE_NUDGE_LIMIT = 0.08;
export const EARLY_CASTLING_MAX_PLY = 16;

const BASELINE_AGGRESSION = 0.34;
const BASELINE_QUEEN_TRADE = 0.23;
const BASELINE_KINGSIDE = 0.63;
const BASELINE_QUEENSIDE = 0.13;
const BASELINE_EARLY_CASTLE = 0.38;

function isPawnIntoEnemyHalf(
  role: string | undefined,
  toRank: number,
  turn: "white" | "black",
): boolean {
  if (role !== "pawn") return false;
  return turn === "white" ? toRank >= 4 : toRank <= 3;
}

export function extractStyleProfile(games: NormalizedGame[]): StyleProfile {
  let playerMoves = 0;
  let aggressiveMoves = 0;

  let queenEligibleGames = 0;
  let queenTradeGames = 0;

  let castlingGames = 0;
  let kingsideCount = 0;
  let queensideCount = 0;
  let uncastledCount = 0;
  let earlyCastleCount = 0;
  let lateCastleCount = 0;

  for (const game of games) {
    const pos = Chess.default();
    let playerCastledSide: "h" | "a" | null = null;
    let playerCastledPly: number | null = null;
    let playerInitiatedQueenTrade = false;
    let hadBothQueens = true;

    for (let plyIdx = 0; plyIdx < game.movesUci.length; plyIdx += 1) {
      const move = resolveLegalMoveFromUci(pos, game.movesUci[plyIdx]);
      if (!move || !("from" in move)) break;

      const isPlayerTurn = pos.turn === game.playerColor;
      const movingPiece = pos.board.get(move.from);
      const capturedPiece = pos.board.get(move.to);
      const castle = castlingSide(pos, move);

      if (isPlayerTurn) {
        playerMoves += 1;

        const toRank = squareRank(move.to);
        const isCapture =
          capturedPiece !== undefined ||
          (movingPiece?.role === "pawn" && move.to === pos.epSquare);
        const isSharpPawnAdvance = isPawnIntoEnemyHalf(
          movingPiece?.role,
          toRank,
          pos.turn,
        );

        if (castle && playerCastledSide === null) {
          playerCastledSide = castle;
          playerCastledPly = plyIdx + 1;
        }

        if (
          hadBothQueens &&
          movingPiece?.role === "queen" &&
          capturedPiece?.role === "queen"
        ) {
          playerInitiatedQueenTrade = true;
        }

        pos.play(move);
        const isCheck = pos.isCheck();

        if (isCheck || isCapture || isSharpPawnAdvance) {
          aggressiveMoves += 1;
        }
      } else {
        pos.play(move);
      }

      if (
        hadBothQueens &&
        (pos.board.pieces("white", "queen").isEmpty() ||
          pos.board.pieces("black", "queen").isEmpty())
      ) {
        hadBothQueens = false;
      }
    }

    if (game.movesUci.length > 0) {
      queenEligibleGames += 1;
      if (playerInitiatedQueenTrade) queenTradeGames += 1;

      castlingGames += 1;
      if (playerCastledSide === "h") {
        kingsideCount += 1;
      } else if (playerCastledSide === "a") {
        queensideCount += 1;
      } else {
        uncastledCount += 1;
      }

      if (playerCastledPly !== null) {
        if (playerCastledPly <= EARLY_CASTLING_MAX_PLY) {
          earlyCastleCount += 1;
        } else {
          lateCastleCount += 1;
        }
      }
    }
  }

  const aggression =
    playerMoves > 0 ? aggressiveMoves / playerMoves : BASELINE_AGGRESSION;
  const queenTradeRate =
    queenEligibleGames > 0
      ? queenTradeGames / queenEligibleGames
      : BASELINE_QUEEN_TRADE;

  const castlingSideShares =
    castlingGames > 0
      ? {
          kingside: kingsideCount / castlingGames,
          queenside: queensideCount / castlingGames,
          uncastled: uncastledCount / castlingGames,
        }
      : {
          kingside: BASELINE_KINGSIDE,
          queenside: BASELINE_QUEENSIDE,
          uncastled: 1 - BASELINE_KINGSIDE - BASELINE_QUEENSIDE,
        };

  const totalCastled = earlyCastleCount + lateCastleCount;
  const castlingTiming =
    totalCastled > 0
      ? {
          early: earlyCastleCount / totalCastled,
          late: lateCastleCount / totalCastled,
        }
      : { early: BASELINE_EARLY_CASTLE, late: 1 - BASELINE_EARLY_CASTLE };

  const style: StyleProfile = {
    aggression,
    queenTradeRate,
    castlingSide: castlingSideShares,
    castlingTiming,
    summary: formatStyleSummary(
      aggression,
      queenTradeRate,
      castlingSideShares,
      castlingTiming,
    ),
  };

  return style;
}

export function formatStyleSummary(
  aggression: number,
  queenTradeRate: number,
  castlingSideShares: StyleProfile["castlingSide"],
  castlingTiming: StyleProfile["castlingTiming"],
): string {
  const aggPct = Math.round(aggression * 100);
  const qtPct = Math.round(queenTradeRate * 100);
  const ooPct = Math.round(castlingSideShares.kingside * 100);
  const oooPct = Math.round(castlingSideShares.queenside * 100);
  const earlyPct = Math.round(castlingTiming.early * 100);

  const aggLabel =
    aggression >= 0.36
      ? "Aggressive"
      : aggression <= 0.32
        ? "Positional"
        : "Balanced";

  return `${aggLabel} (${aggPct}%), Queen trades ${qtPct}%, O-O ${ooPct}% / O-O-O ${oooPct}%, Early castle ${earlyPct}%`;
}

export interface StyleNudgeResult {
  probabilities: Record<string, number>;
  multipliers: Record<string, number>;
}

export function applyStyleNudge(
  fen: string,
  ply: number,
  probabilities: Record<string, number>,
  style: StyleProfile,
): StyleNudgeResult {
  const setupRes = parseFen(fen);
  if (!setupRes.isOk) {
    return {
      probabilities: normalizeProbMap(probabilities),
      multipliers: Object.fromEntries(
        Object.keys(probabilities).map((u) => [u, 1]),
      ),
    };
  }
  const basePosRes = Chess.fromSetup(setupRes.value);
  if (!basePosRes.isOk) {
    return {
      probabilities: normalizeProbMap(probabilities),
      multipliers: Object.fromEntries(
        Object.keys(probabilities).map((u) => [u, 1]),
      ),
    };
  }

  const basePos = basePosRes.value;
  const multipliers: Record<string, number> = {};
  const nudged: Record<string, number> = {};

  const aggDelta = style.aggression - BASELINE_AGGRESSION;
  const qtDelta = style.queenTradeRate - BASELINE_QUEEN_TRADE;
  const kingsideDelta = style.castlingSide.kingside - BASELINE_KINGSIDE;
  const queensideDelta = style.castlingSide.queenside - BASELINE_QUEENSIDE;
  const earlyDelta = style.castlingTiming.early - BASELINE_EARLY_CASTLE;
  const nextPly = ply + 1;

  for (const [uci, prob] of Object.entries(probabilities)) {
    const move = resolveLegalMoveFromUci(basePos, uci);
    if (!move || !("from" in move)) {
      multipliers[uci] = 1;
      nudged[uci] = prob;
      continue;
    }

    const movingPiece = basePos.board.get(move.from);
    const capturedPiece = basePos.board.get(move.to);
    const castle = castlingSide(basePos, move);

    const nextPos = basePos.clone();
    nextPos.play(move);
    const isCheck = nextPos.isCheck();
    const isCapture =
      capturedPiece !== undefined ||
      (movingPiece?.role === "pawn" && move.to === basePos.epSquare);
    const isSharpPawnAdvance = isPawnIntoEnemyHalf(
      movingPiece?.role,
      squareRank(move.to),
      basePos.turn,
    );

    let delta = 0;

    if (isCheck || isCapture || isSharpPawnAdvance) {
      delta += aggDelta * 0.3;
    } else {
      delta -= aggDelta * 0.125;
    }

    if (movingPiece?.role === "queen" && capturedPiece?.role === "queen") {
      delta += qtDelta * 0.4;
    }

    if (castle === "h") {
      delta += kingsideDelta * 0.3;
      delta +=
        nextPly <= EARLY_CASTLING_MAX_PLY ? earlyDelta * 0.2 : -earlyDelta * 0.2;
    } else if (castle === "a") {
      delta += queensideDelta * 0.45;
      delta +=
        nextPly <= EARLY_CASTLING_MAX_PLY ? earlyDelta * 0.2 : -earlyDelta * 0.2;
    }

    const multiplier = Math.max(
      1 - STYLE_NUDGE_LIMIT,
      Math.min(1 + STYLE_NUDGE_LIMIT, 1 + delta),
    );
    multipliers[uci] = multiplier;
    nudged[uci] = prob * multiplier;
  }

  return {
    probabilities: normalizeProbMap(nudged),
    multipliers,
  };
}
