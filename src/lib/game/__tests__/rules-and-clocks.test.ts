import { Chess } from "chessops/chess";
import { parseFen } from "chessops/fen";
import { describe, expect, it } from "vitest";
import type { StorageLike } from "@/lib/persona/assets";
import {
  applyGameMove,
  buildGamePgn,
  buildMoveUci,
  buildPlayUrl,
  createInitialGameState,
  detectGameOutcome,
  isPromotionMove,
  parsePlayQuery,
} from "../rules";
import {
  DEFAULT_SIMULATE_THINK_TIME,
  DEFAULT_SOUND_ENABLED,
  DEFAULT_TIME_CONTROL,
  formatClockMs,
  parseTimeControlPreset,
  readStoredSimulateThinkTime,
  readStoredSoundEnabled,
  readStoredTimeControl,
  SIMULATE_THINK_STORAGE_KEY,
  SOUND_STORAGE_KEY,
  TIME_CONTROL_STORAGE_KEY,
  writeStoredSimulateThinkTime,
  writeStoredSoundEnabled,
  writeStoredTimeControl,
} from "../time-controls";
import type { LiveChessState } from "../types";

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe("time controls, preferences, chess rules, endings, PGN, and play URLs", () => {
  it("parses all 5 time-control presets into exact base and increment milliseconds and formats clock strings accurately", () => {
    expect(parseTimeControlPreset("3+2")).toEqual({
      baseMs: 180_000,
      incrementMs: 2_000,
    });
    expect(parseTimeControlPreset("5+0")).toEqual({
      baseMs: 300_000,
      incrementMs: 0,
    });
    expect(parseTimeControlPreset("10+0")).toEqual({
      baseMs: 600_000,
      incrementMs: 0,
    });
    expect(parseTimeControlPreset("15+10")).toEqual({
      baseMs: 900_000,
      incrementMs: 10_000,
    });
    expect(parseTimeControlPreset("30+0")).toEqual({
      baseMs: 1_800_000,
      incrementMs: 0,
    });

    expect(formatClockMs(300_000)).toBe("5:00");
    expect(formatClockMs(65_000)).toBe("1:05");
    expect(formatClockMs(9_450)).toBe("0:09.4");
    expect(formatClockMs(0)).toBe("0:00.0");
    expect(formatClockMs(-500)).toBe("0:00.0");
  });

  it("reads and persists elotwin:time-control, elotwin:simulate-think-time, and elotwin:sound with safe fallback defaults", () => {
    const storage = makeMemoryStorage();
    expect(readStoredTimeControl(storage)).toBe(DEFAULT_TIME_CONTROL);
    expect(readStoredSimulateThinkTime(storage)).toBe(
      DEFAULT_SIMULATE_THINK_TIME,
    );
    expect(readStoredSoundEnabled(storage)).toBe(DEFAULT_SOUND_ENABLED);

    writeStoredTimeControl("30+0", storage);
    writeStoredSimulateThinkTime(false, storage);
    writeStoredSoundEnabled(false, storage);

    expect(storage.getItem(TIME_CONTROL_STORAGE_KEY)).toBe("30+0");
    expect(storage.getItem(SIMULATE_THINK_STORAGE_KEY)).toBe("false");
    expect(storage.getItem(SOUND_STORAGE_KEY)).toBe("false");

    expect(readStoredTimeControl(storage)).toBe("30+0");
    expect(readStoredSimulateThinkTime(storage)).toBe(false);
    expect(readStoredSoundEnabled(storage)).toBe(false);

    // Invalid stored values fall back cleanly.
    storage.setItem(TIME_CONTROL_STORAGE_KEY, "untimed");
    storage.setItem(SIMULATE_THINK_STORAGE_KEY, "maybe");
    storage.setItem(SOUND_STORAGE_KEY, "loud");
    expect(readStoredTimeControl(storage)).toBe("5+0");
    expect(readStoredSimulateThinkTime(storage)).toBe(true);
    expect(readStoredSoundEnabled(storage)).toBe(true);
  });

  it("applies legal moves, produces SAN and standard UCI, updates legal destinations, and rejects illegal moves", () => {
    const initial = createInitialGameState();
    expect(initial.dests.get("e2")).toContain("e4");

    const afterE4 = applyGameMove(initial, "e2e4");
    expect(afterE4).not.toBeNull();
    expect(afterE4?.moves[0].san).toBe("e4");
    expect(afterE4?.moves[0].uci).toBe("e2e4");
    expect(afterE4?.turn).toBe("black");
    expect(afterE4?.dests.get("e7")).toContain("e5");

    // Illegal move rejected.
    expect(applyGameMove(afterE4!, "e7e1")).toBeNull();
  });

  it("detects pawn promotion moves and applies chosen promotion pieces (queen, rook, bishop, knight)", () => {
    const promoFen = "7k/P7/8/8/8/8/8/4K3 w - - 0 1";
    expect(isPromotionMove(promoFen, "a7", "a8")).toBe(true);
    expect(isPromotionMove(promoFen, "e1", "e2")).toBe(false);

    for (const [role, expectedSanSuffix] of [
      ["queen", "=Q+"],
      ["rook", "=R+"],
      ["bishop", "=B"],
      ["knight", "=N"],
    ] as const) {
      const state: LiveChessState = {
        fen: promoFen,
        fen4: "7k/P7/8/8/8/8/8/4K3 w - -",
        turn: "white",
        ply: 0,
        halfmoves: 0,
        inCheck: false,
        dests: new Map(),
        fen4Counts: { "7k/P7/8/8/8/8/8/4K3 w - -": 1 },
        moves: [],
        outcome: null,
      };
      const next = applyGameMove(state, buildMoveUci("a7", "a8", role));
      expect(next).not.toBeNull();
      expect(next?.moves[0].isPromotion).toBe(true);
      expect(next?.moves[0].san).toBe(`a8${expectedSanSuffix}`);
    }
  });

  it("detects checkmate, stalemate, threefold repetition, 50-move rule, and insufficient material", () => {
    // Fool's mate -> Checkmate (0-1).
    let state = createInitialGameState();
    for (const uci of ["f2f3", "e7e5", "g2g4", "d8h4"]) {
      state = applyGameMove(state, uci)!;
    }
    expect(state.outcome).toEqual({
      result: "0-1",
      winner: "black",
      reason: "Checkmate",
    });

    // Stalemate.
    const stalematePos = Chess.fromSetup(
      parseFen("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1").unwrap(),
    ).unwrap();
    expect(detectGameOutcome(stalematePos, {})).toEqual({
      result: "1/2-1/2",
      winner: null,
      reason: "Stalemate",
    });

    // Threefold repetition.
    let rep = createInitialGameState();
    for (const uci of [
      "g1f3",
      "g8f6",
      "f3g1",
      "f6g8",
      "g1f3",
      "g8f6",
      "f3g1",
      "f6g8",
    ]) {
      rep = applyGameMove(rep, uci)!;
    }
    expect(rep.outcome).toEqual({
      result: "1/2-1/2",
      winner: null,
      reason: "Threefold repetition",
    });

    // 50-move rule (halfmoves >= 100).
    const fiftyPos = Chess.fromSetup(
      parseFen("4k3/8/8/8/8/8/R7/4K3 w - - 100 60").unwrap(),
    ).unwrap();
    expect(detectGameOutcome(fiftyPos, {})).toEqual({
      result: "1/2-1/2",
      winner: null,
      reason: "50-move rule",
    });

    // Insufficient material (K+N vs K).
    const insuffPos = Chess.fromSetup(
      parseFen("4k3/8/8/8/8/8/4N3/4K3 w - - 0 1").unwrap(),
    ).unwrap();
    expect(detectGameOutcome(insuffPos, {})).toEqual({
      result: "1/2-1/2",
      winner: null,
      reason: "Insufficient material",
    });
  });

  it("generates valid PGN with standard headers and numbered SAN moves", () => {
    let state = createInitialGameState();
    for (const uci of ["e2e4", "e7e5", "g1f3", "b8c6"]) {
      state = applyGameMove(state, uci)!;
    }

    const pgn = buildGamePgn(state.moves, {
      white: "You",
      black: "Magnus Twin",
      timeControl: "5+0",
      result: "*",
      date: new Date(Date.UTC(2026, 11, 18)),
    });

    expect(pgn).toContain('[Event "EloTwin Game"]');
    expect(pgn).toContain('[Date "2026.12.18"]');
    expect(pgn).toContain('[White "You"]');
    expect(pgn).toContain('[Black "Magnus Twin"]');
    expect(pgn).toContain('[TimeControl "5+0"]');
    expect(pgn).toContain('[Result "*"]');
    expect(pgn.endsWith("1. e4 e5 2. Nf3 Nc6 *")).toBe(true);
  });

  it("builds /play query URLs omitting blank usernames and detects empty /play query for redirect", () => {
    expect(buildPlayUrl("anonthedev", "")).toBe("/play?chesscom=anonthedev");
    expect(buildPlayUrl("", "DrNykterstein")).toBe(
      "/play?lichess=DrNykterstein",
    );
    expect(buildPlayUrl("alice", "bob")).toBe("/play?chesscom=alice&lichess=bob");
    expect(buildPlayUrl("  ", "")).toBe("/play");

    expect(parsePlayQuery(new URLSearchParams(""))).toEqual({
      chesscomUsername: "",
      lichessUsername: "",
      hasAnyUsername: false,
      movesUci: [],
      hasMovesParam: false,
    });
    expect(parsePlayQuery(new URLSearchParams("chesscom=alice"))).toEqual({
      chesscomUsername: "alice",
      lichessUsername: "",
      hasAnyUsername: true,
      movesUci: [],
      hasMovesParam: false,
    });
  });
});
