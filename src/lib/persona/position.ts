import { castlingSide, Chess, normalizeMove } from "chessops/chess";
import { makeFen, parseFen } from "chessops/fen";
import type { Move, Position } from "chessops";
import { kingCastlesTo, makeUci, parseUci } from "chessops/util";
import { INVALID_POSITION_ERROR } from "./messages";
import type { ParsedPosition } from "./types";

export const STARTPOS_FEN =
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export function toFen4(fullFen: string): string {
  return fullFen.trim().split(/\s+/).slice(0, 4).join(" ");
}

export function moveToStandardUci(pos: Position, move: Move): string {
  const side = castlingSide(pos, move);
  if (side && "from" in move) {
    return makeUci({ from: move.from, to: kingCastlesTo(pos.turn, side) });
  }
  return makeUci(move);
}

export function resolveLegalMoveFromUci(
  pos: Position,
  uci: string,
): Move | null {
  const parsed = parseUci(uci.trim().toLowerCase());
  if (!parsed) return null;

  const normalized = normalizeMove(pos, parsed);
  if (pos.isLegal(normalized)) {
    return normalized;
  }

  if (pos.isLegal(parsed)) {
    return parsed;
  }

  return null;
}

export function collectLegalMovesUci(pos: Position): string[] {
  const seen = new Set<string>();
  const moves: string[] = [];

  for (const [from, dests] of pos.allDests()) {
    const piece = pos.board.get(from);
    const isPawn = piece?.role === "pawn";

    for (const to of dests) {
      const toRank = Math.floor(to / 8);
      if (isPawn && (toRank === 0 || toRank === 7)) {
        for (const promotion of [
          "queen",
          "rook",
          "bishop",
          "knight",
        ] as const) {
          const uci = moveToStandardUci(pos, { from, to, promotion });
          if (!seen.has(uci)) {
            seen.add(uci);
            moves.push(uci);
          }
        }
      } else {
        const uci = moveToStandardUci(pos, { from, to });
        if (!seen.has(uci)) {
          seen.add(uci);
          moves.push(uci);
        }
      }
    }
  }

  return moves;
}

function buildParsedPosition(
  pos: Chess,
  ply: number,
  priorMovesUci: string[],
): ParsedPosition | null {
  const legalMovesUci = collectLegalMovesUci(pos);
  if (legalMovesUci.length === 0) {
    return null;
  }

  const fen = makeFen(pos.toSetup());
  return {
    fen,
    fen4: toFen4(fen),
    ply,
    pieceCount: pos.board.occupied.size(),
    turn: pos.turn,
    legalMovesUci,
    priorMovesUci,
  };
}

export type ParsePositionResult =
  | { ok: true; position: ParsedPosition }
  | { ok: false; error: string };

export function parsePositionInput(input: string): ParsePositionResult {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: INVALID_POSITION_ERROR };
  }

  // Try parsing as a FEN string first (contains "/" piece-placement separators).
  if (trimmed.includes("/")) {
    const setupRes = parseFen(trimmed);
    if (!setupRes.isOk) {
      return { ok: false, error: INVALID_POSITION_ERROR };
    }
    const posRes = Chess.fromSetup(setupRes.value);
    if (!posRes.isOk) {
      return { ok: false, error: INVALID_POSITION_ERROR };
    }
    const pos = posRes.value;
    const ply =
      Math.max(0, pos.fullmoves - 1) * 2 + (pos.turn === "black" ? 1 : 0);
    const parsed = buildParsedPosition(pos, ply, []);
    if (!parsed) {
      return { ok: false, error: INVALID_POSITION_ERROR };
    }
    return { ok: true, position: parsed };
  }

  // Otherwise parse as space-separated UCI moves from the starting position.
  const tokens = trimmed.split(/\s+/);
  const pos = Chess.default();
  const priorMovesUci: string[] = [];

  for (const token of tokens) {
    const move = resolveLegalMoveFromUci(pos, token);
    if (!move) {
      return { ok: false, error: INVALID_POSITION_ERROR };
    }
    priorMovesUci.push(moveToStandardUci(pos, move));
    pos.play(move);
  }

  const parsed = buildParsedPosition(pos, priorMovesUci.length, priorMovesUci);
  if (!parsed) {
    return { ok: false, error: INVALID_POSITION_ERROR };
  }
  return { ok: true, position: parsed };
}
