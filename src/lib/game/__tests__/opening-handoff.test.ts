import { beforeEach, describe, expect, it } from "vitest";
import { useEloTwinStore } from "../store";
import {
  buildPlayUrlWithMoves,
  createGameStateFromUciMoves,
  createInitialGameState,
  parsePlayQuery,
} from "../rules";

const ITALIAN_PREFIX = ["e2e4", "e7e5", "g1f3"] as const;
const FOOLS_MATE = ["f2f3", "e7e5", "g2g4", "d8h4"] as const;

describe("pre-loaded opening handoff", () => {
  it("parses a comma-separated moves query and treats missing or blank moves as absent", () => {
    expect(
      parsePlayQuery(
        new URLSearchParams("chesscom=alice&lichess=bob&moves=e2e4,e7e5,g1f3"),
      ),
    ).toEqual({
      chesscomUsername: "alice",
      lichessUsername: "bob",
      hasAnyUsername: true,
      movesUci: ["e2e4", "e7e5", "g1f3"],
      hasMovesParam: true,
    });

    expect(
      parsePlayQuery(new URLSearchParams("moves=e2e4, e7e5 ,g1f3")),
    ).toMatchObject({
      movesUci: ["e2e4", "e7e5", "g1f3"],
      hasMovesParam: true,
      hasAnyUsername: false,
    });

    expect(parsePlayQuery(new URLSearchParams("chesscom=alice"))).toMatchObject({
      chesscomUsername: "alice",
      movesUci: [],
      hasMovesParam: false,
    });
    expect(parsePlayQuery(new URLSearchParams("moves="))).toMatchObject({
      movesUci: [],
      hasMovesParam: false,
    });
    expect(parsePlayQuery(new URLSearchParams("moves=   "))).toMatchObject({
      movesUci: [],
      hasMovesParam: false,
    });
  });

  it("builds /play URLs with usernames and a comma-separated moves list", () => {
    expect(buildPlayUrlWithMoves("alice", "bob", ["e2e4", "e7e5", "g1f3"])).toBe(
      "/play?chesscom=alice&lichess=bob&moves=e2e4,e7e5,g1f3",
    );
    expect(buildPlayUrlWithMoves("anonthedev", "", ["e2e4", "e7e5"])).toBe(
      "/play?chesscom=anonthedev&moves=e2e4,e7e5",
    );
    expect(buildPlayUrlWithMoves("", "DrNykterstein", ["e2e4"])).toBe(
      "/play?lichess=DrNykterstein&moves=e2e4",
    );
    expect(buildPlayUrlWithMoves("alice", "bob")).toBe(
      "/play?chesscom=alice&lichess=bob",
    );
    expect(buildPlayUrlWithMoves("alice", "bob", [])).toBe(
      "/play?chesscom=alice&lichess=bob",
    );
    expect(buildPlayUrlWithMoves(undefined, undefined, ["e2e4"])).toBe(
      "/play?moves=e2e4",
    );
    expect(buildPlayUrlWithMoves("  ", "", [])).toBe("/play");
  });

  it("replays a legal opening and rejects illegal or already-finished lines", () => {
    const initial = createInitialGameState();

    const empty = createGameStateFromUciMoves([]);
    expect(empty.valid).toBe(true);
    expect(empty.state.ply).toBe(0);
    expect(empty.state.fen).toBe(initial.fen);

    const opening = createGameStateFromUciMoves(ITALIAN_PREFIX);
    expect(opening.valid).toBe(true);
    expect(opening.state.outcome).toBeNull();
    expect(opening.state.ply).toBe(3);
    expect(opening.state.turn).toBe("black");
    expect(opening.state.moves.map((move) => move.uci)).toEqual([
      ...ITALIAN_PREFIX,
    ]);
    expect(opening.state.moves.map((move) => move.san)).toEqual([
      "e4",
      "e5",
      "Nf3",
    ]);

    const illegal = createGameStateFromUciMoves(["e2e4", "e2e4"]);
    expect(illegal.valid).toBe(false);
    expect(illegal.state.fen).toBe(initial.fen);
    expect(illegal.state.ply).toBe(0);
    expect(illegal.state.moves).toEqual([]);
    expect(illegal.state.outcome).toBeNull();

    const mated = createGameStateFromUciMoves(FOOLS_MATE);
    expect(mated.valid).toBe(false);
    expect(mated.state.fen).toBe(initial.fen);
    expect(mated.state.ply).toBe(0);
    expect(mated.state.outcome).toBeNull();
  });
});

describe("useEloTwinStore pre-loaded opening lines", () => {
  beforeEach(() => {
    useEloTwinStore.getState().resetStoreForTest();
  });

  it("starts from the pre-loaded position with clocks paused until the first live move", () => {
    const line = ["e2e4", "e7e5"];
    expect(useEloTwinStore.getState().setStartingMoves(line)).toBe(true);
    expect(useEloTwinStore.getState().phase).toBe("setup");
    expect(useEloTwinStore.getState().startingMovesUci).toEqual(line);
    expect(useEloTwinStore.getState().chess.ply).toBe(2);
    expect(useEloTwinStore.getState().chess.turn).toBe("white");
    expect(useEloTwinStore.getState().viewPly).toBeNull();

    line.push("g1f3");
    expect(useEloTwinStore.getState().startingMovesUci).toEqual([
      "e2e4",
      "e7e5",
    ]);

    useEloTwinStore
      .getState()
      .startGame({ playAsChoice: "white", timeControl: "3+2" });
    const started = useEloTwinStore.getState();
    expect(started.phase).toBe("playing");
    expect(started.clocksStarted).toBe(false);
    expect(started.chess.ply).toBe(2);
    expect(started.chess.moves.map((move) => move.uci)).toEqual([
      "e2e4",
      "e7e5",
    ]);
    expect(started.clocksMs).toEqual({ white: 180_000, black: 180_000 });

    expect(useEloTwinStore.getState().tickClock(5_000)).toBe(false);
    expect(useEloTwinStore.getState().clocksMs).toEqual({
      white: 180_000,
      black: 180_000,
    });

    const live = useEloTwinStore.getState().applyMove("g1f3");
    expect(live?.ended).toBe(false);
    expect(useEloTwinStore.getState().clocksStarted).toBe(true);
    expect(useEloTwinStore.getState().chess.ply).toBe(3);
    expect(useEloTwinStore.getState().chess.turn).toBe("black");
    expect(useEloTwinStore.getState().clocksMs).toEqual({
      white: 180_000,
      black: 180_000,
    });

    expect(useEloTwinStore.getState().tickClock(4_000)).toBe(false);
    expect(useEloTwinStore.getState().clocksMs.black).toBe(176_000);
    useEloTwinStore.getState().applyMove("b8c6");
    expect(useEloTwinStore.getState().clocksMs.black).toBe(178_000);
  });

  it("keeps the opening line across rematch and switch sides until it is cleared", () => {
    const line = ["e2e4", "e7e5", "g1f3"];
    expect(useEloTwinStore.getState().setStartingMoves([...line])).toBe(true);
    useEloTwinStore
      .getState()
      .startGame({ playAsChoice: "white", timeControl: "5+0" });
    useEloTwinStore.getState().applyMove("b8c6");

    useEloTwinStore.getState().rematch();
    const rematch = useEloTwinStore.getState();
    expect(rematch.phase).toBe("playing");
    expect(rematch.playerColor).toBe("white");
    expect(rematch.startingMovesUci).toEqual(line);
    expect(rematch.clocksStarted).toBe(false);
    expect(rematch.chess.ply).toBe(3);
    expect(rematch.chess.moves.map((move) => move.uci)).toEqual(line);
    expect(rematch.clocksMs).toEqual({ white: 300_000, black: 300_000 });

    useEloTwinStore.getState().switchSides();
    const swapped = useEloTwinStore.getState();
    expect(swapped.phase).toBe("playing");
    expect(swapped.playerColor).toBe("black");
    expect(swapped.boardOrientation).toBe("black");
    expect(swapped.startingMovesUci).toEqual(line);
    expect(swapped.clocksStarted).toBe(false);
    expect(swapped.chess.ply).toBe(3);

    useEloTwinStore.getState().newGameSetup();
    expect(useEloTwinStore.getState().phase).toBe("setup");
    expect(useEloTwinStore.getState().startingMovesUci).toEqual(line);
    expect(useEloTwinStore.getState().chess.ply).toBe(3);

    useEloTwinStore.getState().clearStartingMoves();
    const cleared = useEloTwinStore.getState();
    expect(cleared.startingMovesUci).toEqual([]);
    expect(cleared.phase).toBe("setup");
    expect(cleared.chess.ply).toBe(0);
    expect(cleared.chess.moves).toEqual([]);
    expect(cleared.chess.fen).toBe(createInitialGameState().fen);
    expect(cleared.viewPly).toBeNull();
  });

  it("rejects an illegal or finished move list and restores the standard start", () => {
    expect(useEloTwinStore.getState().setStartingMoves(["e2e4", "e7e5"])).toBe(
      true,
    );
    expect(useEloTwinStore.getState().chess.ply).toBe(2);

    expect(useEloTwinStore.getState().setStartingMoves(["e2e4", "e2e4"])).toBe(
      false,
    );
    expect(useEloTwinStore.getState().startingMovesUci).toEqual([]);
    expect(useEloTwinStore.getState().chess.ply).toBe(0);

    expect(useEloTwinStore.getState().setStartingMoves([...FOOLS_MATE])).toBe(
      false,
    );
    expect(useEloTwinStore.getState().startingMovesUci).toEqual([]);
    expect(useEloTwinStore.getState().chess.ply).toBe(0);
    expect(useEloTwinStore.getState().chess.outcome).toBeNull();
  });
});
