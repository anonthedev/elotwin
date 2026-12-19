import { describe, expect, it } from "vitest";
import {
  type ChesscomArchiveGame,
  type LichessNdjsonGame,
  normalizeChesscomGame,
  normalizeLichessGame,
} from "../normalize";

const CLOCKED_PGN = `[Event "Rated Blitz game"]
[Site "https://lichess.org/abc12345"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]
[TimeControl "180+2"]

1. e4 {[%clk 0:03:00]} 1... e5 {[%clk 0:02:59]} 2. Nf3 {[%clk 0:02:58.5]} 2... Nc6 {[%clk 0:02:57]} 3. Bb5 {[%clk 0:02:56]} 3... a6 {[%clk 0:02:55]} 4. Ba4 {[%clk 0:02:54]} 4... Nf6 {[%clk 0:02:53]} 5. O-O {[%clk 0:02:52]} 5... Be7 {[%clk 0:02:51]} 1-0`;

const UNCLOCKED_PGN = `[Event "Live Chess"]
[White "Bob"]
[Black "Alice"]
[Result "0-1"]
[TimeControl "600"]

1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 0-1`;

describe("normalize", () => {
  it("normalizes a valid Lichess NDJSON game into NormalizedGame with movesUci, clocksSeconds, player perspective fields, and no raw PGN", () => {
    const raw: LichessNdjsonGame = {
      id: "abc12345",
      rated: true,
      variant: "standard",
      speed: "blitz",
      perf: "blitz",
      createdAt: 1_750_000_000_000,
      lastMoveAt: 1_750_000_120_000,
      winner: "white",
      clock: { initial: 180, increment: 2 },
      players: {
        white: { user: { id: "alice", name: "Alice" }, rating: 1825 },
        black: { user: { id: "bob", name: "Bob" }, rating: 1790 },
      },
      pgn: CLOCKED_PGN,
    };

    const result = normalizeLichessGame(raw, "ALICE");

    expect(result).toEqual({
      platform: "lichess",
      id: "abc12345",
      playedAt: 1_750_000_120_000,
      timeControl: "180+2",
      timeClass: "blitz",
      rated: true,
      playerColor: "white",
      playerElo: 1825,
      opponentElo: 1790,
      result: "win",
      movesUci: [
        "e2e4",
        "e7e5",
        "g1f3",
        "b8c6",
        "f1b5",
        "a7a6",
        "b5a4",
        "g8f6",
        "e1g1",
        "f8e7",
      ],
      clocksSeconds: [180, 179, 178.5, 177, 176, 175, 174, 173, 172, 171],
    });
    expect(result).not.toHaveProperty("pgn");
  });

  it("normalizes a valid Chess.com archive game into NormalizedGame with movesUci, clocksSeconds, player perspective fields, and no raw PGN", () => {
    const raw: ChesscomArchiveGame = {
      url: "https://www.chess.com/game/live/987654321",
      pgn: CLOCKED_PGN,
      time_control: "180+2",
      end_time: 1_750_000_500,
      rated: true,
      time_class: "blitz",
      rules: "chess",
      white: { username: "Alice", rating: 1550, result: "win" },
      black: { username: "Bob", rating: 1510, result: "resigned" },
    };

    const result = normalizeChesscomGame(raw, "bob");

    expect(result).toEqual({
      platform: "chesscom",
      id: "987654321",
      playedAt: 1_750_000_500_000,
      timeControl: "180+2",
      timeClass: "blitz",
      rated: true,
      playerColor: "black",
      playerElo: 1510,
      opponentElo: 1550,
      result: "loss",
      movesUci: [
        "e2e4",
        "e7e5",
        "g1f3",
        "b8c6",
        "f1b5",
        "a7a6",
        "b5a4",
        "g8f6",
        "e1g1",
        "f8e7",
      ],
      clocksSeconds: [180, 179, 178.5, 177, 176, 175, 174, 173, 172, 171],
    });
    expect(result).not.toHaveProperty("pgn");
  });

  it("sets clocksSeconds to null when [%clk] annotations are absent", () => {
    const raw: ChesscomArchiveGame = {
      url: "https://www.chess.com/game/live/111222",
      pgn: UNCLOCKED_PGN,
      time_control: "600",
      end_time: 1_750_000_900,
      rated: false,
      time_class: "rapid",
      rules: "chess",
      white: { username: "Bob", rating: 1400, result: "resigned" },
      black: { username: "Alice", rating: 1420, result: "win" },
    };

    const result = normalizeChesscomGame(raw, "Alice");

    expect(result).not.toBeNull();
    expect(result?.clocksSeconds).toBeNull();
    expect(result?.playerColor).toBe("black");
    expect(result?.result).toBe("win");
    expect(result?.movesUci[9]).toBe("e8g8");
  });

  it("excludes variants, ultrabullet, and correspondence/daily during normalization", () => {
    const chess960 = normalizeChesscomGame(
      {
        url: "https://www.chess.com/game/live/1",
        pgn: CLOCKED_PGN,
        time_control: "180+2",
        end_time: 1_750_000_500,
        rated: true,
        time_class: "blitz",
        rules: "chess960",
        white: { username: "Alice", rating: 1500, result: "win" },
        black: { username: "Bob", rating: 1500, result: "resigned" },
      },
      "Alice",
    );
    expect(chess960).toBeNull();

    const daily = normalizeChesscomGame(
      {
        url: "https://www.chess.com/game/daily/2",
        pgn: CLOCKED_PGN,
        time_control: "1/86400",
        end_time: 1_750_000_500,
        rated: true,
        time_class: "daily",
        rules: "chess",
        white: { username: "Alice", rating: 1500, result: "win" },
        black: { username: "Bob", rating: 1500, result: "resigned" },
      },
      "Alice",
    );
    expect(daily).toBeNull();

    const ultraBullet = normalizeLichessGame(
      {
        id: "ub1",
        rated: true,
        variant: "standard",
        speed: "ultraBullet",
        createdAt: 1_750_000_000_000,
        winner: "white",
        players: {
          white: { user: { id: "alice" }, rating: 1800 },
          black: { user: { id: "bob" }, rating: 1800 },
        },
        pgn: CLOCKED_PGN,
      },
      "alice",
    );
    expect(ultraBullet).toBeNull();

    const correspondence = normalizeLichessGame(
      {
        id: "corr1",
        rated: true,
        variant: "standard",
        speed: "correspondence",
        createdAt: 1_750_000_000_000,
        winner: "white",
        players: {
          white: { user: { id: "alice" }, rating: 1800 },
          black: { user: { id: "bob" }, rating: 1800 },
        },
        pgn: CLOCKED_PGN,
      },
      "alice",
    );
    expect(correspondence).toBeNull();

    const lichessVariant = normalizeLichessGame(
      {
        id: "var1",
        rated: true,
        variant: "antichess",
        speed: "blitz",
        createdAt: 1_750_000_000_000,
        winner: "white",
        players: {
          white: { user: { id: "alice" }, rating: 1800 },
          black: { user: { id: "bob" }, rating: 1800 },
        },
        pgn: CLOCKED_PGN,
      },
      "alice",
    );
    expect(lichessVariant).toBeNull();
  });
});
