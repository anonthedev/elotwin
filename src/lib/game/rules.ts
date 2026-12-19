import { castlingSide, Chess } from "chessops/chess";
import { chessgroundDests } from "chessops/compat";
import { makeFen, parseFen } from "chessops/fen";
import { makeSanAndPlay } from "chessops/san";
import { opposite, parseSquare, squareRank } from "chessops/util";
import type { PlayerColor } from "@/lib/ingestion/types";
import {
  moveToStandardUci,
  resolveLegalMoveFromUci,
  STARTPOS_FEN,
  toFen4,
} from "@/lib/persona/position";
import type {
  GameOutcome,
  LiveChessState,
  MoveRecord,
  PromotionRole,
  SoundKind,
  TimeControlId,
} from "./types";

const PROMOTION_CHAR: Record<PromotionRole, string> = {
  queen: "q",
  rook: "r",
  bishop: "b",
  knight: "n",
};

export function createInitialGameState(): LiveChessState {
  const pos = Chess.default();
  const fen = makeFen(pos.toSetup());
  const fen4 = toFen4(fen);

  return {
    fen,
    fen4,
    turn: pos.turn,
    ply: 0,
    halfmoves: pos.halfmoves,
    inCheck: pos.isCheck(),
    dests: chessgroundDests(pos) as Map<string, string[]>,
    fen4Counts: { [fen4]: 1 },
    moves: [],
    outcome: null,
  };
}

export function createGameStateFromUciMoves(
  uciMoves: ReadonlyArray<string>,
): { state: LiveChessState; valid: boolean } {
  if (uciMoves.length === 0) {
    return { state: createInitialGameState(), valid: true };
  }

  let state = createInitialGameState();
  for (const uci of uciMoves) {
    const next = applyGameMove(state, uci);
    if (!next) {
      return { state: createInitialGameState(), valid: false };
    }
    state = next;
  }

  if (state.outcome !== null) {
    return { state: createInitialGameState(), valid: false };
  }

  return { state, valid: true };
}

export function detectGameOutcome(
  pos: Chess,
  fen4Counts: Record<string, number>,
): GameOutcome | null {
  if (pos.isCheckmate()) {
    const winner = opposite(pos.turn);
    return {
      result: winner === "white" ? "1-0" : "0-1",
      winner,
      reason: "Checkmate",
    };
  }

  if (pos.isStalemate()) {
    return {
      result: "1/2-1/2",
      winner: null,
      reason: "Stalemate",
    };
  }

  const fen4 = toFen4(makeFen(pos.toSetup()));
  if ((fen4Counts[fen4] ?? 0) >= 3) {
    return {
      result: "1/2-1/2",
      winner: null,
      reason: "Threefold repetition",
    };
  }

  if (pos.halfmoves >= 100) {
    return {
      result: "1/2-1/2",
      winner: null,
      reason: "50-move rule",
    };
  }

  if (pos.isInsufficientMaterial()) {
    return {
      result: "1/2-1/2",
      winner: null,
      reason: "Insufficient material",
    };
  }

  return null;
}

export function isPromotionMove(fen: string, from: string, to: string): boolean {
  const setupRes = parseFen(fen);
  if (!setupRes.isOk) return false;
  const posRes = Chess.fromSetup(setupRes.value);
  if (!posRes.isOk) return false;
  const pos = posRes.value;

  const fromSq = parseSquare(from);
  const toSq = parseSquare(to);
  if (fromSq === undefined || toSq === undefined) return false;

  const piece = pos.board.get(fromSq);
  if (!piece || piece.role !== "pawn" || piece.color !== pos.turn) {
    return false;
  }

  const targetRank = squareRank(toSq);
  if (targetRank !== 0 && targetRank !== 7) return false;

  const testMove = resolveLegalMoveFromUci(pos, `${from}${to}q`);
  return testMove !== null;
}

export function buildMoveUci(
  from: string,
  to: string,
  promotion?: PromotionRole,
): string {
  return promotion ? `${from}${to}${PROMOTION_CHAR[promotion]}` : `${from}${to}`;
}

export function applyGameMove(
  state: LiveChessState,
  uci: string,
): LiveChessState | null {
  if (state.outcome) return null;

  const setupRes = parseFen(state.fen);
  if (!setupRes.isOk) return null;
  const posRes = Chess.fromSetup(setupRes.value);
  if (!posRes.isOk) return null;
  const pos = posRes.value;

  const move = resolveLegalMoveFromUci(pos, uci);
  if (!move || !("from" in move)) return null;

  const movingPiece = pos.board.get(move.from);
  const capturedPiece = pos.board.get(move.to);
  const isCapture =
    capturedPiece !== undefined ||
    (movingPiece?.role === "pawn" && move.to === pos.epSquare);
  const isCastle = castlingSide(pos, move) !== undefined;
  const isPromotion = Boolean(move.promotion);
  const standardUci = moveToStandardUci(pos, move);
  const from = standardUci.slice(0, 2);
  const to = standardUci.slice(2, 4);

  const san = makeSanAndPlay(pos, move);
  const nextFen = makeFen(pos.toSetup());
  const nextFen4 = toFen4(nextFen);
  const nextFen4Counts: Record<string, number> = {
    ...state.fen4Counts,
    [nextFen4]: (state.fen4Counts[nextFen4] ?? 0) + 1,
  };
  const nextInCheck = pos.isCheck();
  const nextOutcome = detectGameOutcome(pos, nextFen4Counts);

  const record: MoveRecord = {
    ply: state.ply + 1,
    uci: standardUci,
    san,
    fen: nextFen,
    fen4: nextFen4,
    from,
    to,
    isCapture,
    isCheck: nextInCheck,
    isCastle,
    isPromotion,
  };

  return {
    fen: nextFen,
    fen4: nextFen4,
    turn: pos.turn,
    ply: state.ply + 1,
    halfmoves: pos.halfmoves,
    inCheck: nextInCheck,
    dests: nextOutcome
      ? new Map()
      : (chessgroundDests(pos) as Map<string, string[]>),
    fen4Counts: nextFen4Counts,
    moves: [...state.moves, record],
    outcome: nextOutcome,
  };
}

export function soundKindForMove(
  move: MoveRecord,
  outcome: GameOutcome | null,
): SoundKind {
  if (outcome) return "gameEnd";
  if (move.isCheck) return "check";
  if (move.isPromotion) return "promotion";
  if (move.isCastle) return "castle";
  if (move.isCapture) return "capture";
  return "move";
}

export function makeResignationOutcome(resigningSide: PlayerColor): GameOutcome {
  const winner = opposite(resigningSide);
  return {
    result: winner === "white" ? "1-0" : "0-1",
    winner,
    reason: "Resignation",
  };
}

export function makeTimeoutOutcome(flaggedSide: PlayerColor): GameOutcome {
  const winner = opposite(flaggedSide);
  return {
    result: winner === "white" ? "1-0" : "0-1",
    winner,
    reason: "Time out",
  };
}

export function buildGamePgn(
  moves: MoveRecord[],
  headers: {
    white: string;
    black: string;
    timeControl: TimeControlId;
    result: "1-0" | "0-1" | "1/2-1/2" | "*";
    date?: Date;
  },
): string {
  const d = headers.date ?? new Date();
  const dateStr = `${d.getUTCFullYear()}.${String(d.getUTCMonth() + 1).padStart(2, "0")}.${String(d.getUTCDate()).padStart(2, "0")}`;

  const headerLines = [
    `[Event "EloTwin Game"]`,
    `[Site "EloTwin"]`,
    `[Date "${dateStr}"]`,
    `[White "${headers.white}"]`,
    `[Black "${headers.black}"]`,
    `[TimeControl "${headers.timeControl}"]`,
    `[Result "${headers.result}"]`,
  ];

  const tokens: string[] = [];
  for (let i = 0; i < moves.length; i += 1) {
    if (i % 2 === 0) {
      tokens.push(`${Math.floor(i / 2) + 1}.`);
    }
    tokens.push(moves[i].san);
  }
  tokens.push(headers.result);

  return `${headerLines.join("\n")}\n\n${tokens.join(" ")}`;
}

export function buildPlayUrl(
  chesscomUsername?: string,
  lichessUsername?: string,
): string {
  const params = new URLSearchParams();
  const cc = chesscomUsername?.trim() ?? "";
  const li = lichessUsername?.trim() ?? "";
  if (cc) params.set("chesscom", cc);
  if (li) params.set("lichess", li);
  const qs = params.toString();
  return qs ? `/play?${qs}` : "/play";
}

export function buildPlayUrlWithMoves(
  chesscomUsername?: string,
  lichessUsername?: string,
  uciMoves?: ReadonlyArray<string>,
): string {
  const base = buildPlayUrl(chesscomUsername, lichessUsername);
  const moves = (uciMoves ?? [])
    .map((move) => move.trim())
    .filter((move) => move.length > 0);
  if (moves.length === 0) return base;
  const movesParam = `moves=${moves.join(",")}`;
  return base === "/play" ? `/play?${movesParam}` : `${base}&${movesParam}`;
}

export function parsePlayQuery(params: {
  get(name: string): string | null;
}): {
  chesscomUsername: string;
  lichessUsername: string;
  hasAnyUsername: boolean;
  movesUci: string[];
  hasMovesParam: boolean;
} {
  const chesscomUsername = params.get("chesscom")?.trim() ?? "";
  const lichessUsername = params.get("lichess")?.trim() ?? "";
  const movesParam = params.get("moves");
  const movesUci = (movesParam ?? "")
    .split(",")
    .map((move) => move.trim())
    .filter((move) => move.length > 0);
  return {
    chesscomUsername,
    lichessUsername,
    hasAnyUsername: Boolean(chesscomUsername || lichessUsername),
    movesUci,
    hasMovesParam: Boolean(movesParam?.trim()),
  };
}

export function getBoardFenAtViewPly(
  moves: MoveRecord[],
  viewPly: number | null,
): {
  fen: string;
  lastMove: [string, string] | undefined;
  inCheck: boolean;
} {
  if (moves.length === 0) {
    return { fen: STARTPOS_FEN, lastMove: undefined, inCheck: false };
  }

  const effectivePly =
    viewPly === null ? moves.length : Math.max(0, Math.min(moves.length, viewPly));
  if (effectivePly === 0) {
    return { fen: STARTPOS_FEN, lastMove: undefined, inCheck: false };
  }

  const record = moves[effectivePly - 1];
  return {
    fen: record.fen,
    lastMove: [record.from, record.to],
    inCheck: record.isCheck,
  };
}
