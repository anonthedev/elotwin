import { parseFen } from "chessops/fen";

export type CapturedPieceRole = "queen" | "rook" | "bishop" | "knight" | "pawn";

export interface MaterialSummary {
  capturedByWhite: CapturedPieceRole[];
  capturedByBlack: CapturedPieceRole[];
  whiteAdvantage: number;
  blackAdvantage: number;
}

const PIECE_ORDER: ReadonlyArray<CapturedPieceRole> = [
  "queen",
  "rook",
  "bishop",
  "knight",
  "pawn",
];

const STARTING_COUNTS: Record<CapturedPieceRole, number> = {
  queen: 1,
  rook: 2,
  bishop: 2,
  knight: 2,
  pawn: 8,
};

const PIECE_VALUES: Record<CapturedPieceRole, number> = {
  queen: 9,
  rook: 5,
  bishop: 3,
  knight: 3,
  pawn: 1,
};

export const CAPTURED_PIECE_GLYPHS: Record<
  "white" | "black",
  Record<CapturedPieceRole, string>
> = {
  white: {
    queen: "♕",
    rook: "♖",
    bishop: "♗",
    knight: "♘",
    pawn: "♙",
  },
  black: {
    queen: "♛",
    rook: "♜",
    bishop: "♝",
    knight: "♞",
    pawn: "♟",
  },
};

export function computeMaterialSummary(fen: string): MaterialSummary {
  const parsed = parseFen(fen);
  if (parsed.isErr) {
    return {
      capturedByWhite: [],
      capturedByBlack: [],
      whiteAdvantage: 0,
      blackAdvantage: 0,
    };
  }

  const board = parsed.value.board;
  const whiteCounts: Record<CapturedPieceRole, number> = {
    queen: 0,
    rook: 0,
    bishop: 0,
    knight: 0,
    pawn: 0,
  };
  const blackCounts: Record<CapturedPieceRole, number> = {
    queen: 0,
    rook: 0,
    bishop: 0,
    knight: 0,
    pawn: 0,
  };

  for (const sq of board.occupied) {
    const piece = board.get(sq);
    if (!piece || piece.role === "king") continue;
    if (piece.color === "white") {
      whiteCounts[piece.role] += 1;
    } else {
      blackCounts[piece.role] += 1;
    }
  }

  // Pieces captured by White are missing Black pieces (clamped at 0 if Black promoted).
  const capturedByWhite: CapturedPieceRole[] = [];
  const capturedByBlack: CapturedPieceRole[] = [];
  let whiteMaterial = 0;
  let blackMaterial = 0;

  for (const role of PIECE_ORDER) {
    const missingBlack = Math.max(0, STARTING_COUNTS[role] - blackCounts[role]);
    for (let i = 0; i < missingBlack; i += 1) {
      capturedByWhite.push(role);
    }

    const missingWhite = Math.max(0, STARTING_COUNTS[role] - whiteCounts[role]);
    for (let i = 0; i < missingWhite; i += 1) {
      capturedByBlack.push(role);
    }

    whiteMaterial += whiteCounts[role] * PIECE_VALUES[role];
    blackMaterial += blackCounts[role] * PIECE_VALUES[role];
  }

  const diff = whiteMaterial - blackMaterial;
  return {
    capturedByWhite,
    capturedByBlack,
    whiteAdvantage: diff > 0 ? diff : 0,
    blackAdvantage: diff < 0 ? -diff : 0,
  };
}
