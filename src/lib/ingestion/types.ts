export type Platform = "lichess" | "chesscom";

export type TimeClass = "bullet" | "blitz" | "rapid" | "classical";

export type GameResult = "win" | "loss" | "draw";

export type PlayerColor = "white" | "black";

export type PlatformErrorCode =
  | "not_found"
  | "rate_limited"
  | "upstream_error";

export interface NormalizedGame {
  platform: Platform;
  id: string;
  playedAt: number;
  timeControl: string;
  timeClass: TimeClass;
  rated: boolean;
  playerColor: PlayerColor;
  playerElo: number | null;
  opponentElo: number | null;
  result: GameResult;
  movesUci: string[];
  clocksSeconds: number[] | null;
}

export interface PlatformFailure {
  platform: Platform;
  code: PlatformErrorCode;
  message: string;
}

export interface PlatformWarning {
  platform: Platform;
  otherPlatform: Platform;
  code: PlatformErrorCode;
  message: string;
}

export interface IngestionRequest {
  lichessUsername?: string;
  chesscomUsername?: string;
}

export type IngestionStreamEvent =
  | {
      type: "warning";
      warning: PlatformWarning;
    }
  | {
      type: "notice";
      message: string;
    }
  | {
      type: "initial";
      games: NormalizedGame[];
      totalLoaded: number;
      hasMore: boolean;
    }
  | {
      type: "batch";
      games: NormalizedGame[];
      totalLoaded: number;
    }
  | {
      type: "error";
      errors: string[];
    }
  | {
      type: "done";
      totalLoaded: number;
    };
