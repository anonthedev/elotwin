import { castlingSide } from "chessops/chess";
import { parseComment, parsePgn, startingPosition } from "chessops/pgn";
import { parseSan } from "chessops/san";
import { kingCastlesTo, makeUci } from "chessops/util";
import type {
  GameResult,
  NormalizedGame,
  PlayerColor,
  TimeClass,
} from "./types";

const ALLOWED_TIME_CLASSES = new Set<string>([
  "bullet",
  "blitz",
  "rapid",
  "classical",
]);

const CHESSCOM_DRAW_RESULTS = new Set<string>([
  "agreed",
  "repetition",
  "stalemate",
  "insufficient",
  "50move",
  "timevsinsufficient",
]);

export interface LichessNdjsonGame {
  id?: string;
  rated?: boolean;
  variant?: string;
  speed?: string;
  perf?: string;
  createdAt?: number;
  lastMoveAt?: number;
  status?: string;
  initialFen?: string;
  winner?: "white" | "black";
  clock?: {
    initial: number;
    increment: number;
  };
  clocks?: number[];
  players?: {
    white?: {
      user?: { id?: string; name?: string };
      rating?: number;
    };
    black?: {
      user?: { id?: string; name?: string };
      rating?: number;
    };
  };
  pgn?: string;
  moves?: string;
}

export interface ChesscomArchiveGame {
  url?: string;
  uuid?: string;
  pgn?: string;
  time_control?: string;
  end_time?: number;
  rated?: boolean;
  time_class?: string;
  rules?: string;
  initial_setup?: string;
  white?: {
    rating?: number;
    result?: string;
    username?: string;
  };
  black?: {
    rating?: number;
    result?: string;
    username?: string;
  };
}

export interface ParsedPgnMoves {
  movesUci: string[];
  clocksSeconds: number[] | null;
  timeControlHeader: string | null;
}

function isStandardVariantHeader(variantHeader: string | undefined): boolean {
  if (!variantHeader) return true;
  const normalized = variantHeader.trim().toLowerCase();
  return normalized === "standard" || normalized === "chess";
}

function toStandardUci(
  pos: Parameters<typeof castlingSide>[0],
  move: NonNullable<ReturnType<typeof parseSan>>,
): string {
  const side = castlingSide(pos, move);
  if (side) {
    const dest = kingCastlesTo(pos.turn, side);
    if ("from" in move) {
      return makeUci({ from: move.from, to: dest });
    }
  }
  return makeUci(move);
}

export function parseStandardPgn(pgn: string): ParsedPgnMoves | null {
  if (!pgn || !pgn.trim()) return null;

  const parsedGames = parsePgn(pgn);
  const game = parsedGames[0];
  if (!game) return null;

  if (!isStandardVariantHeader(game.headers.get("Variant"))) {
    return null;
  }

  const setupHeader = game.headers.get("SetUp");
  if (setupHeader === "1") {
    return null;
  }

  const posResult = startingPosition(game.headers);
  if (!posResult.isOk) return null;

  const pos = posResult.value;
  if (pos.rules !== "chess") return null;

  const movesUci: string[] = [];
  const rawClocks: Array<number | null> = [];
  let hasAnyClock = false;

  for (const node of game.moves.mainline()) {
    const move = parseSan(pos, node.san);
    if (!move) return null;

    movesUci.push(toStandardUci(pos, move));
    pos.play(move);

    let clockVal: number | null = null;
    if (node.comments) {
      for (const comment of node.comments) {
        const parsed = parseComment(comment);
        if (typeof parsed.clock === "number" && Number.isFinite(parsed.clock)) {
          clockVal = parsed.clock;
          hasAnyClock = true;
          break;
        }
      }
    }
    rawClocks.push(clockVal);
  }

  const allClocksPresent =
    hasAnyClock && rawClocks.every((value): value is number => value !== null);

  return {
    movesUci,
    clocksSeconds: allClocksPresent ? (rawClocks as number[]) : null,
    timeControlHeader: game.headers.get("TimeControl") ?? null,
  };
}

function normalizeTimeClass(raw: string | undefined): TimeClass | null {
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (!ALLOWED_TIME_CLASSES.has(lower)) return null;
  return lower as TimeClass;
}

function toFiniteIntOrNull(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.round(value);
}

function extractChesscomId(raw: ChesscomArchiveGame): string | null {
  if (typeof raw.url === "string" && raw.url.trim().length > 0) {
    const parts = raw.url.replace(/\/+$/, "").split("/");
    const tail = parts[parts.length - 1];
    if (tail) return tail;
  }
  if (typeof raw.uuid === "string" && raw.uuid.trim().length > 0) {
    return raw.uuid.trim();
  }
  return null;
}

function mapChesscomResult(playerResult: string | undefined): GameResult | null {
  if (!playerResult) return null;
  const lower = playerResult.toLowerCase();
  if (lower === "win") return "win";
  if (CHESSCOM_DRAW_RESULTS.has(lower)) return "draw";
  return "loss";
}

export function normalizeLichessGame(
  raw: LichessNdjsonGame,
  targetUsername: string,
): NormalizedGame | null {
  if (!raw || typeof raw.id !== "string" || !raw.id) return null;
  if (raw.variant && raw.variant !== "standard") return null;
  if (raw.initialFen && raw.initialFen !== "startpos") return null;

  const timeClass = normalizeTimeClass(raw.speed ?? raw.perf);
  if (!timeClass) return null;

  const targetLower = targetUsername.trim().toLowerCase();
  const whiteId = (
    raw.players?.white?.user?.id ??
    raw.players?.white?.user?.name ??
    ""
  ).toLowerCase();
  const blackId = (
    raw.players?.black?.user?.id ??
    raw.players?.black?.user?.name ??
    ""
  ).toLowerCase();

  let playerColor: PlayerColor;
  if (whiteId === targetLower) {
    playerColor = "white";
  } else if (blackId === targetLower) {
    playerColor = "black";
  } else {
    return null;
  }

  const pgnSource =
    typeof raw.pgn === "string" && raw.pgn.trim().length > 0
      ? raw.pgn
      : typeof raw.moves === "string" && raw.moves.trim().length > 0
        ? raw.moves
        : null;
  if (!pgnSource) return null;

  const parsed = parseStandardPgn(pgnSource);
  if (!parsed) return null;

  let clocksSeconds = parsed.clocksSeconds;
  if (
    clocksSeconds === null &&
    Array.isArray(raw.clocks) &&
    raw.clocks.length === parsed.movesUci.length &&
    raw.clocks.every((c) => typeof c === "number" && Number.isFinite(c))
  ) {
    clocksSeconds = raw.clocks.map((centiseconds) => centiseconds / 100);
  }

  const playedAt =
    typeof raw.lastMoveAt === "number"
      ? raw.lastMoveAt
      : typeof raw.createdAt === "number"
        ? raw.createdAt
        : null;
  if (playedAt === null || !Number.isFinite(playedAt)) return null;

  const result: GameResult =
    raw.winner === playerColor
      ? "win"
      : raw.winner === undefined
        ? "draw"
        : "loss";

  const timeControl = raw.clock
    ? `${raw.clock.initial}+${raw.clock.increment}`
    : (parsed.timeControlHeader ?? "");

  const whiteElo = toFiniteIntOrNull(raw.players?.white?.rating);
  const blackElo = toFiniteIntOrNull(raw.players?.black?.rating);

  return {
    platform: "lichess",
    id: raw.id,
    playedAt,
    timeControl,
    timeClass,
    rated: Boolean(raw.rated),
    playerColor,
    playerElo: playerColor === "white" ? whiteElo : blackElo,
    opponentElo: playerColor === "white" ? blackElo : whiteElo,
    result,
    movesUci: parsed.movesUci,
    clocksSeconds,
  };
}

export function normalizeChesscomGame(
  raw: ChesscomArchiveGame,
  targetUsername: string,
): NormalizedGame | null {
  if (!raw) return null;
  if (raw.rules && raw.rules !== "chess") return null;

  const id = extractChesscomId(raw);
  if (!id) return null;

  const timeClass = normalizeTimeClass(raw.time_class);
  if (!timeClass) return null;

  const targetLower = targetUsername.trim().toLowerCase();
  const whiteUser = (raw.white?.username ?? "").toLowerCase();
  const blackUser = (raw.black?.username ?? "").toLowerCase();

  let playerColor: PlayerColor;
  if (whiteUser === targetLower) {
    playerColor = "white";
  } else if (blackUser === targetLower) {
    playerColor = "black";
  } else {
    return null;
  }

  if (typeof raw.pgn !== "string" || !raw.pgn.trim()) return null;
  const parsed = parseStandardPgn(raw.pgn);
  if (!parsed) return null;

  if (typeof raw.end_time !== "number" || !Number.isFinite(raw.end_time)) {
    return null;
  }

  const playerSide = playerColor === "white" ? raw.white : raw.black;
  const opponentSide = playerColor === "white" ? raw.black : raw.white;
  const result = mapChesscomResult(playerSide?.result);
  if (!result) return null;

  return {
    platform: "chesscom",
    id,
    playedAt: raw.end_time * 1000,
    timeControl: raw.time_control ?? parsed.timeControlHeader ?? "",
    timeClass,
    rated: Boolean(raw.rated),
    playerColor,
    playerElo: toFiniteIntOrNull(playerSide?.rating),
    opponentElo: toFiniteIntOrNull(opponentSide?.rating),
    result,
    movesUci: parsed.movesUci,
    clocksSeconds: parsed.clocksSeconds,
  };
}
