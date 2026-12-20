import { create } from "zustand";
import {
  EMPTY_INPUT_ERROR,
  INVALID_USERNAME_ERROR,
  RATE_LIMIT_ERROR,
} from "@/lib/ingestion/messages";
import type {
  IngestionStreamEvent,
  NormalizedGame,
  PlatformWarning,
  PlayerColor,
} from "@/lib/ingestion/types";
import type { MoveDecision, PersonaProfile } from "@/lib/persona/types";
import {
  applyGameMove,
  createGameStateFromUciMoves,
  createInitialGameState,
  makeResignationOutcome,
  makeTimeoutOutcome,
} from "./rules";
import { DEFAULT_TIME_CONTROL, parseTimeControlPreset } from "./time-controls";
import type {
  GamePhaseStatus,
  LiveChessState,
  MoveRecord,
  PlayAsChoice,
  TimeControlId,
} from "./types";

let activeAbortController: AbortController | null = null;

export interface TwinLookupIdentity {
  chesscomUsername: string;
  lichessUsername: string;
}

export interface EloTwinStoreState {
  // Twin ingestion state (shared across / and /play)
  chesscomUsername: string;
  lichessUsername: string;
  lookupId: number;
  isInitialLoading: boolean;
  isSyncingMore: boolean;
  games: NormalizedGame[];
  cachedProfile: PersonaProfile | null;
  loadedFromCache: boolean;
  loraAvailable: boolean;
  warnings: PlatformWarning[];
  notices: string[];
  errors: string[];

  // Playable game state on /play
  gameId: number;
  phase: GamePhaseStatus;
  playAsChoice: PlayAsChoice;
  playerColor: PlayerColor;
  boardOrientation: PlayerColor;
  timeControl: TimeControlId;
  clocksMs: { white: number; black: number };
  clocksStarted: boolean;
  chess: LiveChessState;
  startingMovesUci: string[];
  viewPly: number | null;
  lastTwinDecision: MoveDecision | null;

  // Ingestion actions
  startIngestion: (
    lichessUsername: string,
    chesscomUsername: string,
    fetchImpl?: typeof fetch,
  ) => Promise<void>;
  matchesLoadedTwin: (
    chesscomUsername: string,
    lichessUsername: string,
  ) => boolean;
  setLoadedTwinForTest: (
    identity: TwinLookupIdentity,
    games: NormalizedGame[],
  ) => void;

  // Game actions
  setPlayAsChoice: (choice: PlayAsChoice) => void;
  setTimeControl: (tc: TimeControlId) => void;
  setStartingMoves: (uciMoves: string[]) => boolean;
  clearStartingMoves: () => void;
  startGame: (
    options?: {
      playAsChoice?: PlayAsChoice;
      timeControl?: TimeControlId;
      resolvedColor?: PlayerColor;
    },
    rng?: () => number,
  ) => void;
  applyMove: (
    uci: string,
    twinDecision?: MoveDecision,
  ) => { move: MoveRecord; ended: boolean } | null;
  tickClock: (elapsedMs: number) => boolean;
  resign: () => void;
  newGameSetup: () => void;
  rematch: () => void;
  switchSides: () => void;
  flipBoard: () => void;
  setViewPly: (ply: number | null) => void;
  resetStoreForTest: () => void;
}

function initialGameSlice(timeControl: TimeControlId = DEFAULT_TIME_CONTROL) {
  const { baseMs } = parseTimeControlPreset(timeControl);
  return {
    gameId: 0,
    phase: "setup" as GamePhaseStatus,
    playAsChoice: "white" as PlayAsChoice,
    playerColor: "white" as PlayerColor,
    boardOrientation: "white" as PlayerColor,
    timeControl,
    clocksMs: { white: baseMs, black: baseMs },
    clocksStarted: false,
    chess: createInitialGameState(),
    startingMovesUci: [] as string[],
    viewPly: null as number | null,
    lastTwinDecision: null as MoveDecision | null,
  };
}

function chessForOpeningLine(uciMoves: readonly string[]): LiveChessState {
  if (uciMoves.length === 0) return createInitialGameState();
  return createGameStateFromUciMoves(uciMoves).state;
}

function normalizeUser(value: string): string {
  return value.trim().toLowerCase();
}

export const useEloTwinStore = create<EloTwinStoreState>((set, get) => ({
  chesscomUsername: "",
  lichessUsername: "",
  lookupId: 0,
  isInitialLoading: false,
  isSyncingMore: false,
  games: [],
  cachedProfile: null,
  loadedFromCache: false,
  loraAvailable: false,
  warnings: [],
  notices: [],
  errors: [],

  ...initialGameSlice(),

  matchesLoadedTwin(chesscomUsername, lichessUsername) {
    const state = get();
    return (
      normalizeUser(state.chesscomUsername) ===
        normalizeUser(chesscomUsername) &&
      normalizeUser(state.lichessUsername) === normalizeUser(lichessUsername) &&
      (state.games.length >= 100 ||
        state.cachedProfile !== null ||
        state.isInitialLoading)
    );
  },

  setLoadedTwinForTest(identity, games) {
    set((state) => ({
      chesscomUsername: identity.chesscomUsername.trim(),
      lichessUsername: identity.lichessUsername.trim(),
      lookupId: state.lookupId + 1,
      isInitialLoading: false,
      isSyncingMore: false,
      games,
      cachedProfile: null,
      loadedFromCache: false,
      loraAvailable: false,
      warnings: [],
      notices: [],
      errors: [],
    }));
  },

  async startIngestion(lichessRaw, chesscomRaw, fetchImpl = fetch) {
    const trimmedLichess = lichessRaw.trim();
    const trimmedChesscom = chesscomRaw.trim();

    if (!trimmedLichess && !trimmedChesscom) {
      activeAbortController?.abort();
      activeAbortController = null;
      set((state) => ({
        lookupId: state.lookupId + 1,
        isInitialLoading: false,
        isSyncingMore: false,
        games: [],
        cachedProfile: null,
        loadedFromCache: false,
        loraAvailable: false,
        warnings: [],
        notices: [],
        errors: [EMPTY_INPUT_ERROR],
      }));
      return;
    }

    activeAbortController?.abort();
    const controller = new AbortController();
    activeAbortController = controller;

    const currentLookupId = get().lookupId + 1;

    set({
      chesscomUsername: trimmedChesscom,
      lichessUsername: trimmedLichess,
      lookupId: currentLookupId,
      isInitialLoading: true,
      isSyncingMore: false,
      games: [],
      cachedProfile: null,
      loadedFromCache: false,
      loraAvailable: false,
      warnings: [],
      notices: [],
      errors: [],
      ...initialGameSlice(get().timeControl),
      gameId: get().gameId + 1,
    });

    const isCurrent = () =>
      get().lookupId === currentLookupId && !controller.signal.aborted;

    const params = new URLSearchParams();
    if (trimmedChesscom) params.set("chesscom", trimmedChesscom);
    if (trimmedLichess) params.set("lichess", trimmedLichess);
    const twinCacheUrl = `/api/twins?${params.toString()}`;

    const tryLoadCachedTwin = async (): Promise<"hit" | "miss" | "handled"> => {
      try {
        const cacheRes = await fetchImpl(twinCacheUrl, {
          method: "GET",
          signal: controller.signal,
        });
        if (!isCurrent()) return "handled";
        if (cacheRes.status === 400 || cacheRes.status === 429) {
          let message =
            cacheRes.status === 429 ? RATE_LIMIT_ERROR : INVALID_USERNAME_ERROR;
          try {
            const payload = (await cacheRes.json()) as { error?: string };
            if (typeof payload.error === "string" && payload.error.trim()) {
              message = payload.error;
            }
          } catch {
            // Use the default message for this status.
          }
          if (!isCurrent()) return "handled";
          set({
            errors: [message],
            isInitialLoading: false,
            isSyncingMore: false,
          });
          return "handled";
        }
        if (cacheRes.ok) {
          const payload = (await cacheRes.json()) as {
            hit?: boolean;
            profile?: PersonaProfile;
            meta?: { loraAvailable?: boolean };
          };
          if (payload.hit && payload.profile && isCurrent()) {
            set({
              cachedProfile: payload.profile,
              loadedFromCache: true,
              loraAvailable: Boolean(payload.meta?.loraAvailable),
              isInitialLoading: false,
              isSyncingMore: false,
            });
            return "hit";
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return "handled";
        }
        // Fall through to live streaming on cache lookup errors.
      }
      return "miss";
    };

    // 1. Check persistent Supabase cache first for instant serve-first load.
    const initialCacheOutcome = await tryLoadCachedTwin();
    if (initialCacheOutcome !== "miss" || !isCurrent()) return;

    // 2. Cache miss (or Supabase unconfigured): stream live via /api/ingestion.
    // The server builds and saves the twin when the stream finishes.
    try {
      const response = await fetchImpl("/api/ingestion", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lichessUsername: trimmedLichess || undefined,
          chesscomUsername: trimmedChesscom || undefined,
        }),
        signal: controller.signal,
      });

      if (!isCurrent()) return;

      // Another request may have finished caching this twin between our GET and POST.
      if (response.status === 409) {
        const retryOutcome = await tryLoadCachedTwin();
        if (retryOutcome !== "miss" || !isCurrent()) return;
      }

      if (!response.ok) {
        let errorMessages = [
          "Could not reach upstream game service. Try again.",
        ];
        try {
          const payload = (await response.json()) as { errors?: string[] };
          if (Array.isArray(payload.errors) && payload.errors.length > 0) {
            errorMessages = payload.errors;
          }
        } catch {
          // Use fallback error message.
        }
        set({
          errors: errorMessages,
          isInitialLoading: false,
          isSyncingMore: false,
        });
        return;
      }

      if (!response.body) {
        set({
          errors: ["Could not reach upstream game service. Try again."],
          isInitialLoading: false,
          isSyncingMore: false,
        });
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      const applyEvent = (streamEvent: IngestionStreamEvent) => {
        if (!isCurrent()) return;

        switch (streamEvent.type) {
          case "warning":
            set((state) => ({
              warnings: [...state.warnings, streamEvent.warning],
            }));
            break;
          case "notice":
            set((state) => ({
              notices: [...state.notices, streamEvent.message],
            }));
            break;
          case "initial":
            set({
              games: streamEvent.games,
              isInitialLoading: false,
              isSyncingMore: streamEvent.hasMore,
            });
            break;
          case "batch":
            set((state) => ({
              games: [...state.games, ...streamEvent.games],
            }));
            break;
          case "error":
            set({
              errors: streamEvent.errors,
              isInitialLoading: false,
              isSyncingMore: false,
            });
            break;
          case "done":
            set({
              isInitialLoading: false,
              isSyncingMore: false,
            });
            break;
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (!isCurrent()) {
          await reader.cancel().catch(() => {});
          return;
        }
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;
          applyEvent(JSON.parse(line) as IngestionStreamEvent);
        }
      }

      buffer += decoder.decode();
      if (buffer.trim().length > 0 && isCurrent()) {
        applyEvent(JSON.parse(buffer.trim()) as IngestionStreamEvent);
      }

      if (isCurrent()) {
        set({ isInitialLoading: false, isSyncingMore: false });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      if (!isCurrent()) return;
      set({
        errors: ["Could not reach upstream game service. Try again."],
        isInitialLoading: false,
        isSyncingMore: false,
      });
    }
  },

  setPlayAsChoice(choice) {
    set({ playAsChoice: choice });
  },

  setTimeControl(tc) {
    const { baseMs } = parseTimeControlPreset(tc);
    set((state) => ({
      timeControl: tc,
      ...(state.phase === "setup"
        ? { clocksMs: { white: baseMs, black: baseMs } }
        : {}),
    }));
  },

  setStartingMoves(uciMoves) {
    const replay = createGameStateFromUciMoves(uciMoves);
    if (!replay.valid) {
      set((state) => ({
        startingMovesUci: [],
        ...(state.phase === "setup"
          ? { chess: createInitialGameState(), viewPly: null }
          : {}),
      }));
      return false;
    }

    set((state) => ({
      startingMovesUci: [...uciMoves],
      ...(state.phase === "setup"
        ? { chess: replay.state, viewPly: null }
        : {}),
    }));
    return true;
  },

  clearStartingMoves() {
    set((state) => ({
      startingMovesUci: [],
      ...(state.phase === "setup"
        ? { chess: createInitialGameState(), viewPly: null }
        : {}),
    }));
  },

  startGame(options, rng = Math.random) {
    const state = get();
    const choice = options?.playAsChoice ?? state.playAsChoice;
    const tc = options?.timeControl ?? state.timeControl;
    const resolvedColor: PlayerColor =
      options?.resolvedColor ??
      (choice === "random" ? (rng() < 0.5 ? "white" : "black") : choice);
    const { baseMs } = parseTimeControlPreset(tc);

    set({
      gameId: state.gameId + 1,
      phase: "playing",
      playAsChoice: choice,
      playerColor: resolvedColor,
      boardOrientation: resolvedColor,
      timeControl: tc,
      clocksMs: { white: baseMs, black: baseMs },
      clocksStarted: false,
      chess: chessForOpeningLine(state.startingMovesUci),
      viewPly: null,
      lastTwinDecision: null,
    });
  },

  applyMove(uci, twinDecision) {
    const state = get();
    if (state.phase !== "playing") return null;

    const movingSide = state.chess.turn;
    const nextChess = applyGameMove(state.chess, uci);
    if (!nextChess) return null;

    const { incrementMs } = parseTimeControlPreset(state.timeControl);
    const nextClocks = { ...state.clocksMs };
    if (state.clocksStarted && incrementMs > 0) {
      nextClocks[movingSide] += incrementMs;
    }

    // Clocks start on the first live move after startGame. With no preloaded
    // line that is ply 1; with a preloaded opening it is the next ply.
    const nextClocksStarted =
      state.clocksStarted || nextChess.ply > state.startingMovesUci.length;
    const ended = nextChess.outcome !== null;

    set({
      chess: nextChess,
      clocksMs: nextClocks,
      clocksStarted: nextClocksStarted,
      phase: ended ? "ended" : "playing",
      viewPly: null,
      ...(twinDecision !== undefined ? { lastTwinDecision: twinDecision } : {}),
    });

    const move = nextChess.moves[nextChess.moves.length - 1];
    return { move, ended };
  },

  tickClock(elapsedMs) {
    const state = get();
    if (state.phase !== "playing" || !state.clocksStarted || elapsedMs <= 0) {
      return false;
    }

    const activeSide = state.chess.turn;
    const remaining = state.clocksMs[activeSide] - elapsedMs;

    if (remaining <= 0) {
      const outcome = makeTimeoutOutcome(activeSide);
      set({
        clocksMs: {
          ...state.clocksMs,
          [activeSide]: 0,
        },
        phase: "ended",
        chess: {
          ...state.chess,
          dests: new Map(),
          outcome,
        },
      });
      return true;
    }

    set({
      clocksMs: {
        ...state.clocksMs,
        [activeSide]: remaining,
      },
    });
    return false;
  },

  resign() {
    const state = get();
    if (state.phase !== "playing") return;

    const outcome = makeResignationOutcome(state.playerColor);
    set({
      phase: "ended",
      chess: {
        ...state.chess,
        dests: new Map(),
        outcome,
      },
    });
  },

  newGameSetup() {
    const state = get();
    const { baseMs } = parseTimeControlPreset(state.timeControl);
    set({
      gameId: state.gameId + 1,
      phase: "setup",
      clocksMs: { white: baseMs, black: baseMs },
      clocksStarted: false,
      chess: chessForOpeningLine(state.startingMovesUci),
      viewPly: null,
      lastTwinDecision: null,
    });
  },

  rematch() {
    const state = get();
    get().startGame({
      resolvedColor: state.playerColor,
      timeControl: state.timeControl,
    });
  },

  switchSides() {
    const state = get();
    const swapped: PlayerColor =
      state.playerColor === "white" ? "black" : "white";
    get().startGame({
      playAsChoice: swapped,
      resolvedColor: swapped,
      timeControl: state.timeControl,
    });
  },

  flipBoard() {
    set((state) => ({
      boardOrientation:
        state.boardOrientation === "white" ? "black" : "white",
    }));
  },

  setViewPly(ply) {
    const total = get().chess.moves.length;
    if (ply === null || ply >= total) {
      set({ viewPly: null });
      return;
    }
    set({ viewPly: Math.max(0, ply) });
  },

  resetStoreForTest() {
    activeAbortController?.abort();
    activeAbortController = null;
    set({
      chesscomUsername: "",
      lichessUsername: "",
      lookupId: 0,
      isInitialLoading: false,
      isSyncingMore: false,
      games: [],
      cachedProfile: null,
      loadedFromCache: false,
      loraAvailable: false,
      warnings: [],
      notices: [],
      errors: [],
      ...initialGameSlice(),
    });
  },
}));
