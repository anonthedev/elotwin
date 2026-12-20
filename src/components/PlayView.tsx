"use client";

import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowUpDown,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Flag,
  Info,
  Loader2,
  Play,
  RotateCcw,
  Swords,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { BenchmarkLink } from "@/components/BenchmarkLink";
import { useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import {
  CAPTURED_PIECE_GLYPHS,
  computeMaterialSummary,
} from "@/lib/game/material";
import { upsertRecentTwin } from "@/lib/game/recent-twins";
import {
  buildGamePgn,
  buildMoveUci,
  buildPlayUrl,
  createGameStateFromUciMoves,
  getBoardFenAtViewPly,
  isPromotionMove,
  parsePlayQuery,
  soundKindForMove,
} from "@/lib/game/rules";
import { playChessSound } from "@/lib/game/sound";
import { useEloTwinStore } from "@/lib/game/store";
import {
  BOARD_THEME_OPTIONS,
  type BoardThemeId,
  formatClockMs,
  readStoredBoardTheme,
  readStoredShowProbabilities,
  readStoredSimulateThinkTime,
  readStoredSoundEnabled,
  readStoredTimeControl,
  TIME_CONTROL_OPTIONS,
  writeStoredBoardTheme,
  writeStoredShowProbabilities,
  writeStoredSimulateThinkTime,
  writeStoredSoundEnabled,
  writeStoredTimeControl,
} from "@/lib/game/time-controls";
import type {
  PlayAsChoice,
  PromotionRole,
  TimeControlId,
} from "@/lib/game/types";
import { progressStatusMessage } from "@/lib/ingestion/messages";
import type { PlayerColor } from "@/lib/ingestion/types";
import {
  detectWebGpuAvailable,
  MAX_TEMPERATURE,
  MIN_TEMPERATURE,
  readStoredMaiaModel,
  readStoredTemperature,
  resolveDefaultMaiaModel,
  TEMPERATURE_STEP,
  writeStoredMaiaModel,
  writeStoredTemperature,
} from "@/lib/persona/assets";
import {
  createBrowserPersonaEngine,
  type PersonaEngineController,
  type StockfishGameAnalysisJob,
} from "@/lib/persona/engine-client";
import {
  BLUNDER_ESTIMATING_LABEL,
  formatBlunderRate,
  formatTargetEloDisplay,
  formatThinkDelay,
} from "@/lib/persona/messages";
import { STARTPOS_FEN, toFen4 } from "@/lib/persona/position";
import { buildPersonaProfile } from "@/lib/persona/profile";
import type {
  BlunderProfile,
  EngineAvailability,
  MaiaModelVariant,
} from "@/lib/persona/types";
import {
  formatOpeningLabel,
  isBookPosition,
  lookupOpeningByMoves,
} from "@/lib/prep/eco";
import {
  buildPrepUrl,
  type ChessBoardArrow,
} from "@/lib/prep/repertoire";
import {
  buildGameReviewSummary,
  formatAccuracy,
  formatEvalScore,
  REVIEW_DEPTH,
  uciToSan,
} from "@/lib/review/analysis";
import type {
  AnalyzedMove,
  GameReviewResult,
  MoveClassification,
  PlyEvalInput,
} from "@/lib/review/types";
import { cn } from "@/lib/utils";
import { ChessBoard } from "./ChessBoard";
import { EvalBar } from "./EvalBar";
import { EvalGraph } from "./EvalGraph";

const PROMOTION_OPTIONS: ReadonlyArray<{
  role: PromotionRole;
  label: string;
  glyph: string;
}> = [
  { role: "queen", label: "Queen", glyph: "♕" },
  { role: "rook", label: "Rook", glyph: "♖" },
  { role: "bishop", label: "Bishop", glyph: "♗" },
  { role: "knight", label: "Knight", glyph: "♘" },
];

const CLASSIFICATION_ORDER: readonly MoveClassification[] = [
  "book",
  "best",
  "good",
  "inaccuracy",
  "mistake",
  "blunder",
];

const CLASSIFICATION_META: Record<
  MoveClassification,
  { label: string; dot: string; badge: string }
> = {
  book: {
    label: "Book",
    dot: "bg-muted-foreground",
    badge: "border-border bg-muted text-muted-foreground",
  },
  best: {
    label: "Best",
    dot: "bg-felt-soft",
    badge: "border-felt/45 bg-felt/15 text-felt-soft",
  },
  good: {
    label: "Good",
    dot: "bg-felt",
    badge: "border-felt/35 bg-felt/10 text-felt-soft",
  },
  inaccuracy: {
    label: "Inaccuracy",
    dot: "bg-brass-bright",
    badge: "border-brass/45 bg-brass/15 text-brass",
  },
  mistake: {
    label: "Mistake",
    dot: "bg-brass",
    badge: "border-brass bg-brass/20 text-brass",
  },
  blunder: {
    label: "Blunder",
    dot: "bg-crimson",
    badge: "border-crimson/55 bg-crimson/15 text-crimson",
  },
};

type ReviewStatus = "idle" | "analyzing" | "ready";

function subscribeNoop() {
  return () => {};
}

function formatReviewedMoveLabel(ply: number, san: string): string {
  const moveNumber = Math.floor((ply - 1) / 2) + 1;
  return ply % 2 === 0 ? `${moveNumber}... ${san}` : `${moveNumber}. ${san}`;
}

function sameUciLine(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    left.every((uci, index) => uci === right[index])
  );
}

function HistoryMoveButton({
  san,
  ply,
  selected,
  analyzed,
  onSelect,
}: {
  san: string;
  ply: number;
  selected: boolean;
  analyzed: AnalyzedMove | undefined;
  onSelect: () => void;
}) {
  const meta = analyzed ? CLASSIFICATION_META[analyzed.classification] : null;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-label={
        meta ? `Move ${ply}, ${san}, ${meta.label}` : `Move ${ply}, ${san}`
      }
      className={cn(
        "hover:bg-accent inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-left transition-colors cursor-pointer",
        selected && "bg-brass font-semibold text-[#12120f] hover:bg-brass",
      )}
    >
      {meta && (
        <span
          className={cn("size-1.5 shrink-0 rounded-full", meta.dot)}
          title={meta.label}
          aria-hidden="true"
        />
      )}
      <span>{san}</span>
    </button>
  );
}

function ClassificationCountsList({
  counts,
}: {
  counts: GameReviewResult["white"]["counts"];
}) {
  return (
    <ul className="flex flex-col gap-1">
      {CLASSIFICATION_ORDER.map((key) => (
        <li
          key={key}
          className="flex items-center justify-between gap-3 text-[11px]"
        >
          <span className="inline-flex items-center gap-1.5">
            <span
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                CLASSIFICATION_META[key].dot,
              )}
              aria-hidden="true"
            />
            <span className="text-muted-foreground">
              {CLASSIFICATION_META[key].label}
            </span>
          </span>
          <span className="font-mono font-semibold tabular-nums">
            {counts[key]}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function PlayView() {
  const isClient = useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false,
  );
  if (!isClient) {
    return (
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 px-4 py-8 sm:px-6">
        <p className="text-muted-foreground text-sm">Loading game board...</p>
      </main>
    );
  }
  return <PlayViewClient />;
}

function PlayViewClient() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const query = useMemo(() => parsePlayQuery(searchParams), [searchParams]);

  const chesscomUsername = useEloTwinStore((s) => s.chesscomUsername);
  const lichessUsername = useEloTwinStore((s) => s.lichessUsername);
  const lookupId = useEloTwinStore((s) => s.lookupId);
  const isInitialLoading = useEloTwinStore((s) => s.isInitialLoading);
  const isSyncingMore = useEloTwinStore((s) => s.isSyncingMore);
  const games = useEloTwinStore((s) => s.games);
  const cachedProfile = useEloTwinStore((s) => s.cachedProfile);
  const loadedFromCache = useEloTwinStore((s) => s.loadedFromCache);
  const loraAvailable = useEloTwinStore((s) => s.loraAvailable);
  const warnings = useEloTwinStore((s) => s.warnings);
  const notices = useEloTwinStore((s) => s.notices);
  const errors = useEloTwinStore((s) => s.errors);
  const startIngestion = useEloTwinStore((s) => s.startIngestion);
  const matchesLoadedTwin = useEloTwinStore((s) => s.matchesLoadedTwin);

  const gameId = useEloTwinStore((s) => s.gameId);
  const phase = useEloTwinStore((s) => s.phase);
  const playAsChoice = useEloTwinStore((s) => s.playAsChoice);
  const playerColor = useEloTwinStore((s) => s.playerColor);
  const boardOrientation = useEloTwinStore((s) => s.boardOrientation);
  const timeControl = useEloTwinStore((s) => s.timeControl);
  const clocksMs = useEloTwinStore((s) => s.clocksMs);
  const clocksStarted = useEloTwinStore((s) => s.clocksStarted);
  const chess = useEloTwinStore((s) => s.chess);
  const startingMovesUci = useEloTwinStore((s) => s.startingMovesUci);
  const viewPly = useEloTwinStore((s) => s.viewPly);
  const lastTwinDecision = useEloTwinStore((s) => s.lastTwinDecision);

  const setPlayAsChoice = useEloTwinStore((s) => s.setPlayAsChoice);
  const setTimeControl = useEloTwinStore((s) => s.setTimeControl);
  const startGame = useEloTwinStore((s) => s.startGame);
  const applyMove = useEloTwinStore((s) => s.applyMove);
  const tickClock = useEloTwinStore((s) => s.tickClock);
  const resign = useEloTwinStore((s) => s.resign);
  const setStartingMoves = useEloTwinStore((s) => s.setStartingMoves);
  const clearStartingMoves = useEloTwinStore((s) => s.clearStartingMoves);
  const newGameSetup = useEloTwinStore((s) => s.newGameSetup);
  const rematch = useEloTwinStore((s) => s.rematch);
  const switchSides = useEloTwinStore((s) => s.switchSides);
  const flipBoard = useEloTwinStore((s) => s.flipBoard);
  const setViewPly = useEloTwinStore((s) => s.setViewPly);

  const [modelVariant, setModelVariant] = useState<MaiaModelVariant>(() =>
    readStoredMaiaModel(),
  );
  const [temperature, setTemperature] = useState<number>(() =>
    readStoredTemperature(),
  );
  const [simulateThinkTime, setSimulateThinkTime] = useState<boolean>(() =>
    readStoredSimulateThinkTime(),
  );
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() =>
    readStoredSoundEnabled(),
  );
  const [showProbabilities, setShowProbabilities] = useState<boolean>(() =>
    readStoredShowProbabilities(),
  );
  const [boardTheme, setBoardTheme] = useState<BoardThemeId>(() =>
    readStoredBoardTheme(),
  );
  const [selectedTimeControl, setSelectedTimeControl] = useState<TimeControlId>(
    () => readStoredTimeControl(),
  );

  const [availability, setAvailability] = useState<EngineAvailability>({
    maiaReady: false,
    maiaError: null,
    stockfishReady: false,
    stockfishWarning: null,
  });
  const [isEngineInitializing, setIsEngineInitializing] = useState(true);
  const [isSwitchingModel, setIsSwitchingModel] = useState(false);
  const [isTwinThinking, setIsTwinThinking] = useState(false);
  const [maiaProvider, setMaiaProvider] = useState<"webgpu" | "wasm" | null>(
    null,
  );
  const [loraActive, setLoraActive] = useState(false);
  const loraAdapterRef = useRef<ArrayBuffer | null>(null);

  const [calibrationState, setCalibrationState] = useState<{
    lookupId: number;
    profile: BlunderProfile | null;
    finished: boolean;
  } | null>(null);

  const [pendingPromotion, setPendingPromotion] = useState<{
    from: string;
    to: string;
  } | null>(null);
  const [boardSyncNonce, setBoardSyncNonce] = useState(0);
  const [copiedPgn, setCopiedPgn] = useState(false);
  const [reviewStatus, setReviewStatus] = useState<ReviewStatus>("idle");
  const [reviewProgress, setReviewProgress] = useState<{
    completed: number;
    total: number;
  } | null>(null);
  const [reviewResult, setReviewResult] = useState<GameReviewResult | null>(
    null,
  );
  const [isReviewOpen, setIsReviewOpen] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  const engineRef = useRef<PersonaEngineController | null>(null);
  const reviewGenerationRef = useRef(0);
  const [reviewBoundGameId, setReviewBoundGameId] = useState(gameId);
  if (reviewBoundGameId !== gameId) {
    setReviewBoundGameId(gameId);
    setReviewStatus("idle");
    setReviewProgress(null);
    setReviewResult(null);
    setIsReviewOpen(false);
    setReviewError(null);
  }
  const calibratedLookupRef = useRef<number | null>(null);
  const autoFetchKeyRef = useRef<string | null>(null);
  const soundEnabledRef = useRef(soundEnabled);
  const simulateThinkRef = useRef(simulateThinkTime);
  const temperatureRef = useRef(temperature);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    simulateThinkRef.current = simulateThinkTime;
  }, [simulateThinkTime]);

  useEffect(() => {
    temperatureRef.current = temperature;
  }, [temperature]);

  // Sync persisted time control into store when in setup phase.
  useEffect(() => {
    if (phase === "setup" && timeControl !== selectedTimeControl) {
      setTimeControl(selectedTimeControl);
    }
  }, [phase, timeControl, selectedTimeControl, setTimeControl]);

  // Route guard & direct URL auto-load.
  useEffect(() => {
    if (!query.hasAnyUsername) {
      if (games.length < 100 && !cachedProfile && !isInitialLoading) {
        router.replace("/");
      }
      return;
    }

    const fetchKey = `${query.chesscomUsername.toLowerCase()}|${query.lichessUsername.toLowerCase()}`;
    if (
      matchesLoadedTwin(query.chesscomUsername, query.lichessUsername) ||
      autoFetchKeyRef.current === fetchKey
    ) {
      return;
    }

    autoFetchKeyRef.current = fetchKey;
    void startIngestion(query.lichessUsername, query.chesscomUsername);
  }, [
    query.hasAnyUsername,
    query.chesscomUsername,
    query.lichessUsername,
    games.length,
    cachedProfile,
    isInitialLoading,
    matchesLoadedTwin,
    startIngestion,
    router,
  ]);

  const movesQueryKey = query.hasMovesParam ? query.movesUci.join(",") : "";
  const invalidMovesNotice = useMemo(
    () =>
      query.hasMovesParam &&
      !createGameStateFromUciMoves(query.movesUci).valid,
    [query.hasMovesParam, query.movesUci],
  );

  // Apply ?moves=<uci-csv> into pre-game setup. A matching in-progress line is
  // left alone so browser-back does not abort a live game.
  useEffect(() => {
    if (!query.hasMovesParam) return;

    const movesUci = movesQueryKey
      .split(",")
      .map((move) => move.trim())
      .filter((move) => move.length > 0);
    const state = useEloTwinStore.getState();
    if (sameUciLine(state.startingMovesUci, movesUci) && state.phase === "playing") {
      return;
    }

    setStartingMoves(movesUci);
    if (useEloTwinStore.getState().phase !== "setup") {
      newGameSetup();
    }
  }, [query.hasMovesParam, movesQueryKey, setStartingMoves, newGameSetup]);

  const resetReview = useCallback(() => {
    reviewGenerationRef.current += 1;
    engineRef.current?.cancelReview();
    setReviewStatus("idle");
    setReviewProgress(null);
    setReviewResult(null);
    setIsReviewOpen(false);
    setReviewError(null);
  }, []);

  useEffect(() => {
    return () => {
      reviewGenerationRef.current += 1;
      engineRef.current?.cancelReview();
    };
  }, [gameId]);

  const activeMeasuredBlunder =
    calibrationState?.lookupId === lookupId && calibrationState.profile
      ? calibrationState.profile
      : undefined;
  const calibrationFinished =
    calibrationState?.lookupId === lookupId && calibrationState.finished;

  const profile = useMemo(() => {
    if (cachedProfile) {
      return activeMeasuredBlunder
        ? { ...cachedProfile, blunder: activeMeasuredBlunder }
        : cachedProfile;
    }
    return games.length >= 100
      ? buildPersonaProfile(games, undefined, activeMeasuredBlunder)
      : null;
  }, [cachedProfile, games, activeMeasuredBlunder]);
  const profileRef = useRef(profile);
  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  const effectiveChesscom = chesscomUsername || query.chesscomUsername;
  const effectiveLichess = lichessUsername || query.lichessUsername;
  const twinDisplayName =
    effectiveChesscom && effectiveLichess
      ? `${effectiveChesscom} / ${effectiveLichess}`
      : effectiveChesscom || effectiveLichess || "EloTwin";
  const twinLabel =
    effectiveChesscom || effectiveLichess
      ? `${twinDisplayName} Twin`
      : "EloTwin";

  // Persist loaded twin into elotwin:recent-twins once profile is ready.
  useEffect(() => {
    if (!profile || profile.gameCount < 100) return;
    if (!effectiveChesscom && !effectiveLichess) return;

    upsertRecentTwin({
      chesscomUsername: effectiveChesscom,
      lichessUsername: effectiveLichess,
      displayName: twinDisplayName,
      targetEloDisplay: formatTargetEloDisplay(
        profile.targetElo,
        profile.platformElos,
      ),
      gameCount: profile.gameCount,
    });
  }, [
    profile,
    effectiveChesscom,
    effectiveLichess,
    twinDisplayName,
  ]);

  // Initialize Web Workers once on mount, auto-selecting 23m when WebGPU is available
  // and the user has not explicitly stored a model preference.
  useEffect(() => {
    const engine = createBrowserPersonaEngine();
    engineRef.current = engine;
    let cancelled = false;

    const boot = async () => {
      const hasWebGpu = await detectWebGpuAvailable();
      if (cancelled) return;
      const initialVariant = resolveDefaultMaiaModel(hasWebGpu);
      setModelVariant(initialVariant);

      try {
        const status = await engine.init(initialVariant);
        if (cancelled) return;
        setAvailability(status);
        setMaiaProvider(engine.getMaiaProvider());
        setIsEngineInitializing(false);
      } catch {
        if (cancelled) return;
        setAvailability(engine.getAvailability());
        setIsEngineInitializing(false);
      }
    };

    void boot();

    return () => {
      cancelled = true;
      engineRef.current?.cancelReview();
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || isEngineInitializing || !availability.maiaReady) return;

    let cancelled = false;
    const loadAdapter = async () => {
      if (!loadedFromCache || !loraAvailable) {
        loraAdapterRef.current = null;
        await engine.setLoraAdapter(null);
        if (!cancelled) setLoraActive(false);
        return;
      }

      const params = new URLSearchParams();
      if (effectiveChesscom) params.set("chesscom", effectiveChesscom);
      if (effectiveLichess) params.set("lichess", effectiveLichess);
      try {
        const response = await fetch(`/api/twins/lora?${params.toString()}`);
        if (!response.ok) {
          loraAdapterRef.current = null;
          await engine.setLoraAdapter(null);
          if (!cancelled) setLoraActive(false);
          return;
        }
        const bytes = await response.arrayBuffer();
        if (cancelled) return;
        loraAdapterRef.current = bytes.slice(0);
        if (modelVariant !== "23m") {
          setModelVariant("23m");
          await engine.switchMaiaModel("23m");
        }
        const active = await engine.setLoraAdapter(bytes);
        if (!cancelled) {
          setLoraActive(active);
          setMaiaProvider(engine.getMaiaProvider());
        }
      } catch {
        if (!cancelled) {
          loraAdapterRef.current = null;
          await engine.setLoraAdapter(null);
          setLoraActive(false);
        }
      }
    };

    void loadAdapter();
    return () => {
      cancelled = true;
    };
  }, [
    availability.maiaReady,
    effectiveChesscom,
    effectiveLichess,
    isEngineInitializing,
    loadedFromCache,
    lookupId,
    loraAvailable,
  ]);

  // Run background Stockfish blunder-rate calibration once per unmeasured twin lookup.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !availability.stockfishReady || !profile) return;
    if (profile.blunder.isMeasured) return;
    if (games.length < 100) return;
    if (calibratedLookupRef.current === lookupId) return;

    calibratedLookupRef.current = lookupId;
    let cancelled = false;

    engine
      .calibrateBlunderRate(games, profile.targetElo)
      .then((result) => {
        if (cancelled) return;
        setCalibrationState({ lookupId, profile: result, finished: true });

        if (result?.isMeasured && (effectiveChesscom || effectiveLichess)) {
          void fetch("/api/twins/calibration", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chesscomUsername: effectiveChesscom || undefined,
              lichessUsername: effectiveLichess || undefined,
              blunder: result,
            }),
          }).catch(() => {
            // Best-effort calibration writeback.
          });
        }
      })
      .catch(() => {
        if (cancelled) return;
        setCalibrationState({ lookupId, profile: null, finished: true });
      });

    return () => {
      cancelled = true;
      engine.cancelCalibration();
    };
    // Trigger once per lookupId when Stockfish is ready and >= 100 games are loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availability.stockfishReady, lookupId, games.length >= 100, profile?.blunder.isMeasured]);

  // Countdown clock ticker (active after White's move 1).
  useEffect(() => {
    if (phase !== "playing" || !clocksStarted) return;

    let lastTick = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const delta = now - lastTick;
      lastTick = now;
      const flagged = tickClock(delta);
      if (flagged) {
        playChessSound("gameEnd", soundEnabledRef.current);
      }
    }, 100);

    return () => {
      window.clearInterval(timer);
    };
  }, [phase, clocksStarted, gameId, tickClock]);

  // Trigger twin move automatically whenever it is the twin's turn.
  const twinColor: PlayerColor = playerColor === "white" ? "black" : "white";
  const isTwinTurn = phase === "playing" && chess.turn === twinColor;

  useEffect(() => {
    if (!isTwinTurn || !availability.maiaReady || !profileRef.current) return;
    const engine = engineRef.current;
    if (!engine) return;

    let cancelled = false;
    let delayTimer: number | null = null;
    const activeGameId = gameId;
    const activeProfile = profileRef.current;
    const positionInput =
      chess.moves.length > 0
        ? chess.moves.map((m) => m.uci).join(" ")
        : STARTPOS_FEN;

    const runTwinTurn = async () => {
      setIsTwinThinking(true);
      const startedAt = performance.now();

      try {
        const decision = await engine.pickMove({
          positionInput,
          profile: activeProfile,
          temperature: temperatureRef.current,
        });
        if (cancelled) return;

        setAvailability(engine.getAvailability());

        const remainingDelay = simulateThinkRef.current
          ? Math.max(0, decision.thinkDelayMs - (performance.now() - startedAt))
          : 0;

        if (remainingDelay > 0) {
          await new Promise<void>((resolve) => {
            delayTimer = window.setTimeout(resolve, remainingDelay);
          });
        }

        if (cancelled) return;

        const latest = useEloTwinStore.getState();
        if (
          latest.gameId !== activeGameId ||
          latest.phase !== "playing" ||
          latest.chess.turn !== twinColor
        ) {
          return;
        }

        const applied = latest.applyMove(decision.uci, decision);
        if (applied) {
          const outcome = useEloTwinStore.getState().chess.outcome;
          playChessSound(
            soundKindForMove(applied.move, outcome),
            soundEnabledRef.current,
          );
        }
      } catch {
        if (!cancelled) {
          setAvailability(engine.getAvailability());
        }
      } finally {
        if (!cancelled) {
          setIsTwinThinking(false);
        }
      }
    };

    void runTwinTurn();

    return () => {
      cancelled = true;
      if (delayTimer !== null) {
        window.clearTimeout(delayTimer);
      }
      setIsTwinThinking(false);
    };
  }, [
    isTwinTurn,
    availability.maiaReady,
    gameId,
    chess.ply,
    chess.moves,
    twinColor,
  ]);

  // Keyboard arrow navigation for SAN move history.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "SELECT" ||
          target.tagName === "TEXTAREA" ||
          target.getAttribute("role") === "slider" ||
          target.isContentEditable)
      ) {
        return;
      }

      const total = chess.moves.length;
      if (total === 0) return;

      const current = viewPly === null ? total : viewPly;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setViewPly(Math.max(0, current - 1));
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        setViewPly(current + 1 >= total ? null : current + 1);
      } else if (event.key === "Home") {
        event.preventDefault();
        setViewPly(0);
      } else if (event.key === "End") {
        event.preventDefault();
        setViewPly(null);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [chess.moves.length, viewPly, setViewPly]);

  const handleMoveAttempt = useCallback(
    (from: string, to: string) => {
      if (
        phase !== "playing" ||
        chess.turn !== playerColor ||
        viewPly !== null
      ) {
        setBoardSyncNonce((n) => n + 1);
        return;
      }

      if (isPromotionMove(chess.fen, from, to)) {
        setPendingPromotion({ from, to });
        return;
      }

      const applied = applyMove(buildMoveUci(from, to));
      if (!applied) {
        setBoardSyncNonce((n) => n + 1);
        return;
      }
      const outcome = useEloTwinStore.getState().chess.outcome;
      playChessSound(
        soundKindForMove(applied.move, outcome),
        soundEnabledRef.current,
      );
    },
    [phase, chess.turn, chess.fen, playerColor, viewPly, applyMove],
  );

  function handleSelectPromotion(role: PromotionRole) {
    if (!pendingPromotion) return;
    const { from, to } = pendingPromotion;
    setPendingPromotion(null);

    const applied = applyMove(buildMoveUci(from, to, role));
    if (!applied) {
      setBoardSyncNonce((n) => n + 1);
      return;
    }
    const outcome = useEloTwinStore.getState().chess.outcome;
    playChessSound(
      soundKindForMove(applied.move, outcome),
      soundEnabledRef.current,
    );
  }

  function handleCancelPromotion() {
    setPendingPromotion(null);
    setBoardSyncNonce((n) => n + 1);
  }

  async function handleModelChange(nextVariant: MaiaModelVariant) {
    setModelVariant(nextVariant);
    writeStoredMaiaModel(nextVariant);

    const engine = engineRef.current;
    if (!engine) return;

    setIsSwitchingModel(true);
    const status = await engine.switchMaiaModel(nextVariant);
    if (nextVariant === "23m" && loraAdapterRef.current) {
      const active = await engine.setLoraAdapter(loraAdapterRef.current.slice(0));
      setLoraActive(active);
    } else {
      await engine.setLoraAdapter(null);
      setLoraActive(false);
    }
    setAvailability(status);
    setMaiaProvider(engine.getMaiaProvider());
    setIsSwitchingModel(false);
  }

  function handleTemperatureChange(nextValue: number) {
    const saved = writeStoredTemperature(nextValue);
    setTemperature(saved);
  }

  function handleTimeControlChange(tc: TimeControlId) {
    setSelectedTimeControl(tc);
    writeStoredTimeControl(tc);
    setTimeControl(tc);
  }

  function handleSimulateThinkToggle(checked: boolean) {
    setSimulateThinkTime(checked);
    writeStoredSimulateThinkTime(checked);
  }

  function handleSoundToggle(checked: boolean) {
    setSoundEnabled(checked);
    writeStoredSoundEnabled(checked);
  }

  function handleShowProbabilitiesToggle() {
    const next = !showProbabilities;
    setShowProbabilities(next);
    writeStoredShowProbabilities(next);
  }

  function handleBoardThemeChange(nextTheme: BoardThemeId) {
    setBoardTheme(nextTheme);
    writeStoredBoardTheme(nextTheme);
  }

  function handleStartGame() {
    setPendingPromotion(null);
    resetReview();
    startGame({
      playAsChoice,
      timeControl: selectedTimeControl,
    });
  }

  function handleResign() {
    setPendingPromotion(null);
    resign();
    playChessSound("gameEnd", soundEnabledRef.current);
  }

  function handleNewGame() {
    setPendingPromotion(null);
    resetReview();
    newGameSetup();
  }

  function handleRematch() {
    setPendingPromotion(null);
    resetReview();
    rematch();
  }

  function handleSwitchSides() {
    setPendingPromotion(null);
    resetReview();
    switchSides();
  }

  function handleResetStartingPosition() {
    clearStartingMoves();
    router.replace(buildPlayUrl(effectiveChesscom, effectiveLichess));
  }

  function handleCancelReview() {
    resetReview();
  }

  function handleExitReview() {
    setIsReviewOpen(false);
  }

  async function handleReviewGame() {
    if (chess.moves.length < 1) return;
    if (reviewResult) {
      setReviewError(null);
      setIsReviewOpen(true);
      setViewPly(chess.moves.length);
      return;
    }
    if (reviewStatus === "analyzing") return;

    const engine = engineRef.current;
    if (!engine || !availability.stockfishReady) {
      setReviewError("Stockfish is required for post-game review.");
      return;
    }

    const generation = reviewGenerationRef.current + 1;
    reviewGenerationRef.current = generation;
    const activeGameId = gameId;
    const moves = chess.moves;
    const activeProfile = profile;
    const activeTwinColor = twinColor;

    const jobs: StockfishGameAnalysisJob[] = moves.map((move, index) => ({
      fenBefore: index === 0 ? STARTPOS_FEN : moves[index - 1].fen,
      fenAfter: move.fen,
      playedMoveUci: move.uci,
      moverColor: index % 2 === 0 ? "white" : "black",
    }));

    setReviewStatus("analyzing");
    setReviewProgress({ completed: 0, total: moves.length });
    setReviewResult(null);
    setIsReviewOpen(false);
    setReviewError(null);
    engine.cancelReview();

    try {
      const plies = await engine.analyzeGame(
        jobs,
        REVIEW_DEPTH,
        (completed, total) => {
          if (reviewGenerationRef.current !== generation) return;
          if (useEloTwinStore.getState().gameId !== activeGameId) return;
          setReviewProgress({ completed, total });
        },
      );

      if (reviewGenerationRef.current !== generation) return;
      if (useEloTwinStore.getState().gameId !== activeGameId) return;
      if (plies === null) {
        setReviewStatus("idle");
        setReviewProgress(null);
        setIsReviewOpen(false);
        return;
      }

      const plyInputs: PlyEvalInput[] = plies.map((ply, index) => {
        const fenBefore = index === 0 ? STARTPOS_FEN : moves[index - 1].fen;
        return {
          ply: moves[index].ply,
          uci: moves[index].uci,
          san: moves[index].san,
          fenBefore,
          fenAfter: moves[index].fen,
          fen4Before:
            index === 0 ? toFen4(STARTPOS_FEN) : moves[index - 1].fen4,
          fen4After: moves[index].fen4,
          moverColor: index % 2 === 0 ? "white" : "black",
          bestMoveUci: ply.bestMove,
          bestMoveSan: ply.bestMove
            ? uciToSan(fenBefore, ply.bestMove)
            : null,
          bestScoreCpBefore: ply.bestScoreCpBefore,
          playedScoreCpBefore: ply.playedScoreCpBefore,
          forcedMateInBefore: ply.forcedMateInBefore,
          evalCpWhiteAfter: ply.evalCpWhiteAfter,
          mateInWhiteAfter: ply.mateInWhiteAfter,
        };
      });

      const summary = buildGameReviewSummary({
        plyInputs,
        openingTree: activeProfile?.openingTree ?? null,
        twinColor: activeTwinColor,
        isEcoBookFen4: isBookPosition,
        opening: lookupOpeningByMoves(moves),
      });

      if (reviewGenerationRef.current !== generation) return;
      if (useEloTwinStore.getState().gameId !== activeGameId) return;

      setReviewResult(summary);
      setReviewStatus("ready");
      setReviewProgress(null);
      setIsReviewOpen(true);
      setViewPly(moves.length);
    } catch {
      if (reviewGenerationRef.current !== generation) return;
      if (useEloTwinStore.getState().gameId !== activeGameId) return;
      setReviewStatus("idle");
      setReviewProgress(null);
      setIsReviewOpen(false);
      setReviewError("Stockfish is required for post-game review.");
    }
  }

  async function handleCopyPgn() {
    const whiteName = playerColor === "white" ? "You" : twinLabel;
    const blackName = playerColor === "black" ? "You" : twinLabel;
    const result = chess.outcome?.result ?? "*";
    const pgn = buildGamePgn(chess.moves, {
      white: whiteName,
      black: blackName,
      timeControl,
      result,
    });

    try {
      await navigator.clipboard.writeText(pgn);
      setCopiedPgn(true);
      window.setTimeout(() => setCopiedPgn(false), 1500);
    } catch {
      // Clipboard write unavailable.
    }
  }

  const boardState = getBoardFenAtViewPly(chess.moves, viewPly);
  const showReview =
    phase === "ended" && isReviewOpen && reviewResult !== null;
  const effectiveReviewPly = viewPly === null ? chess.moves.length : viewPly;
  const reviewedMove: AnalyzedMove | null =
    showReview && reviewResult && effectiveReviewPly >= 1
      ? (reviewResult.moves[effectiveReviewPly - 1] ?? null)
      : null;
  const reviewEvalCp = reviewedMove?.evalCpWhiteAfter ?? 0;
  const reviewMate = reviewedMove?.mateInWhiteAfter ?? null;
  const reviewArrows = useMemo((): ReadonlyArray<ChessBoardArrow> | undefined => {
    if (!showReview || !reviewedMove) return undefined;
    if (
      reviewedMove.classification === "book" ||
      reviewedMove.classification === "best"
    ) {
      return undefined;
    }
    const bestMoveUci = reviewedMove.bestMoveUci;
    if (!bestMoveUci || bestMoveUci.length < 4) return undefined;
    return [
      {
        orig: bestMoveUci.slice(0, 2),
        dest: bestMoveUci.slice(2, 4),
        brush: "green",
        lineWidth: 8,
      },
    ];
  }, [showReview, reviewedMove]);
  const startingOpeningLabel =
    phase === "setup" && startingMovesUci.length > 0
      ? formatOpeningLabel(
          lookupOpeningByMoves(chess.moves),
          chess.moves.length,
        )
      : null;
  const material = useMemo(
    () => computeMaterialSummary(boardState.fen),
    [boardState.fen],
  );
  const isViewingHistory = viewPly !== null && viewPly < chess.moves.length;
  const isInteractive =
    phase === "playing" &&
    chess.turn === playerColor &&
    !isViewingHistory &&
    !isTwinThinking &&
    pendingPromotion === null;

  const topSide: PlayerColor = boardOrientation === "white" ? "black" : "white";
  const bottomSide: PlayerColor = boardOrientation;

  const startDisabled =
    isInitialLoading ||
    !profile ||
    isEngineInitializing ||
    isSwitchingModel ||
    !availability.maiaReady;

  const blunderRateDisplay = !profile
    ? BLUNDER_ESTIMATING_LABEL
    : availability.stockfishWarning
      ? formatBlunderRate(profile.blunder.blunderRate)
      : profile.blunder.isMeasured
        ? formatBlunderRate(profile.blunder.blunderRate)
        : !calibrationFinished && games.length >= 100
          ? BLUNDER_ESTIMATING_LABEL
          : formatBlunderRate(profile.blunder.blunderRate);

  const loadedGameCount = profile?.gameCount ?? games.length;
  const gamesSynced =
    loadedFromCache ||
    (games.length >= 100 && !isInitialLoading && !isSyncingMore);
  const stockfishCalibrationDone =
    Boolean(profile?.blunder.isMeasured) ||
    calibrationFinished ||
    Boolean(availability.stockfishWarning) ||
    (loadedFromCache && games.length < 100);
  const twinCalibrated =
    Boolean(profile) && gamesSynced && stockfishCalibrationDone;
  const showChecklist =
    isInitialLoading || isSyncingMore || loadedGameCount >= 100;

  const styleTraits = profile
    ? [
        {
          label: "Sharpness",
          pct: Math.round(profile.style.aggression * 100),
          tone: "brass" as const,
        },
        {
          label: "Queen trades",
          pct: Math.round(profile.style.queenTradeRate * 100),
          tone: "felt" as const,
        },
        {
          label: "Kingside O-O",
          pct: Math.round(profile.style.castlingSide.kingside * 100),
          tone: "felt" as const,
        },
        {
          label: "Early castle",
          pct: Math.round(profile.style.castlingTiming.early * 100),
          tone: "brass" as const,
        },
      ]
    : [];

  const movePairs: Array<{
    moveNumber: number;
    white?: (typeof chess.moves)[number];
    black?: (typeof chess.moves)[number];
  }> = [];
  for (let i = 0; i < chess.moves.length; i += 2) {
    movePairs.push({
      moveNumber: Math.floor(i / 2) + 1,
      white: chess.moves[i],
      black: chess.moves[i + 1],
    });
  }

  const renderPlayerStrip = (side: PlayerColor) => {
    const isPlayer = side === playerColor;
    const isActiveTurn = phase === "playing" && chess.turn === side;
    const isClockRunning = isActiveTurn && clocksStarted;
    const lowTime = clocksMs[side] < 10_000;
    const capturedPieces =
      side === "white" ? material.capturedByWhite : material.capturedByBlack;
    const opponentColor: PlayerColor = side === "white" ? "black" : "white";
    const advantage =
      side === "white" ? material.whiteAdvantage : material.blackAdvantage;

    const hasMaterialRow = capturedPieces.length > 0 || advantage > 0;

    return (
      <div
        className={cn(
          "bg-card editorial-card flex min-h-[54px] items-center justify-between gap-3 rounded-xl border px-3.5 py-2 text-sm transition-colors",
          isActiveTurn ? "border-brass/60" : "border-border",
        )}
      >
        <div className="flex min-w-0 items-center gap-3">
          <div
            className={cn(
              "flex size-9 shrink-0 items-center justify-center rounded-lg border font-serif text-lg",
              !isPlayer
                ? "border-brass/55 bg-cream text-[#141513] shadow-[1.5px_1.5px_0_rgba(0,0,0,0.3)]"
                : side === "white"
                  ? "border-border bg-cream/90 text-[#141513]"
                  : "border-border bg-[#222422] text-[#f5efe3]",
            )}
            aria-hidden="true"
          >
            {!isPlayer ? "♔" : side === "white" ? "♙" : "♟"}
          </div>

          <div className="flex min-w-0 flex-col justify-center gap-0.5">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="truncate font-semibold leading-tight tracking-tight">
                {isPlayer ? "You" : twinLabel}
              </span>
              <span className="text-muted-foreground font-mono text-[11px] leading-none">
                {side === "white" ? "White" : "Black"}
              </span>
              {!isPlayer && isTwinThinking && (
                <motion.span
                  initial={{ opacity: 0.45 }}
                  animate={{ opacity: [0.45, 1, 0.45] }}
                  transition={{ duration: 1.2, repeat: Number.POSITIVE_INFINITY }}
                  className="self-center rounded-full border border-brass/40 bg-brass/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-brass"
                >
                  Thinking...
                </motion.span>
              )}
            </div>

            {hasMaterialRow && (
              <div
                className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs"
                aria-label={`${isPlayer ? "Your" : `${twinLabel}'s`} captured pieces`}
              >
                {capturedPieces.length > 0 && (
                  <span className="text-foreground/85 text-sm leading-none tracking-tight">
                    {capturedPieces
                      .map((role) => CAPTURED_PIECE_GLYPHS[opponentColor][role])
                      .join("")}
                  </span>
                )}
                {advantage > 0 && (
                  <span className="rounded bg-felt/20 px-1.5 py-0.2 font-mono text-[11px] font-semibold text-felt-soft">
                    +{advantage}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        <span
          className={cn(
            "shrink-0 rounded-lg border px-3 py-1.5 font-mono text-base font-bold tabular-nums transition-colors",
            isClockRunning
              ? lowTime
                ? "border-crimson bg-crimson text-[#f5efe3]"
                : "border-brass bg-cream text-[#141513] shadow-[2px_2px_0_rgba(0,0,0,0.28)]"
              : "border-border bg-muted/80 text-foreground/85",
          )}
        >
          {formatClockMs(clocksMs[side])}
        </span>
      </div>
    );
  };

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-6 sm:px-6 sm:py-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-serif text-3xl leading-none tracking-tight sm:text-4xl">
              {twinLabel}
            </h1>
            {effectiveChesscom && (
              <Badge
                variant="outline"
                className="border-brass/35 font-mono text-[10px] text-brass"
              >
                Chess.com
              </Badge>
            )}
            {effectiveLichess && (
              <Badge
                variant="outline"
                className="border-felt/50 font-mono text-[10px] text-felt-soft"
              >
                Lichess
              </Badge>
            )}
          </div>
          {showChecklist && (
            <div
              role="status"
              aria-live="polite"
              className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono text-xs"
            >
              <span
                className={cn(
                  "inline-flex items-center gap-1.5",
                  gamesSynced ? "text-felt-soft" : "text-brass",
                )}
              >
                {gamesSynced ? (
                  <CheckCircle2 className="size-3.5 shrink-0" />
                ) : (
                  <Loader2 className="size-3.5 shrink-0 animate-spin" />
                )}
                <span>
                  {isInitialLoading
                    ? "Loading games..."
                    : loadedFromCache
                      ? `${loadedGameCount.toLocaleString()} games cached`
                      : isSyncingMore
                        ? `${progressStatusMessage(games.length, true)}`
                        : `${games.length.toLocaleString()} games synced`}
                </span>
              </span>

              <span
                className={cn(
                  "inline-flex items-center gap-1.5",
                  twinCalibrated ? "text-felt-soft" : "text-brass",
                )}
              >
                {twinCalibrated ? (
                  <CheckCircle2 className="size-3.5 shrink-0" />
                ) : (
                  <Loader2 className="size-3.5 shrink-0 animate-spin" />
                )}
                <span>
                  {twinCalibrated
                    ? "Twin calibrated"
                    : "Calibrating Elo, style & Stockfish..."}
                </span>
              </span>

              {!twinCalibrated && games.length >= 100 && (
                <span className="text-muted-foreground text-[11px]">
                  Updates live mid-game
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="bg-card flex items-center gap-1 rounded-lg border p-1"
            role="group"
            aria-label="Board theme"
          >
            {BOARD_THEME_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                title={opt.label}
                aria-label={opt.label}
                aria-pressed={boardTheme === opt.id}
                onClick={() => handleBoardThemeChange(opt.id)}
                className={cn(
                  "flex items-center overflow-hidden rounded-md border p-0.5 transition-all cursor-pointer",
                  boardTheme === opt.id
                    ? "border-brass ring-1 ring-brass/60"
                    : "border-transparent opacity-65 hover:opacity-100",
                )}
              >
                <span
                  className="size-3 rounded-l-[3px]"
                  style={{ backgroundColor: opt.lightSwatch }}
                />
                <span
                  className="size-3 rounded-r-[3px]"
                  style={{ backgroundColor: opt.darkSwatch }}
                />
              </button>
            ))}
          </div>

          <BenchmarkLink />
          <Button asChild variant="outline" size="sm">
            <Link href={buildPrepUrl(effectiveChesscom, effectiveLichess)}>
              <BookOpen className="size-3.5" />
              Opening prep
            </Link>
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link href="/">
              <ArrowLeft className="size-3.5" />
              Switch player
            </Link>
          </Button>
        </div>
      </header>

      {notices.length > 0 && (
        <Alert variant="info">
          <Info className="size-4" />
          <AlertDescription>
            {notices.map((message, idx) => (
              <p key={`${idx}-${message}`}>{message}</p>
            ))}
          </AlertDescription>
        </Alert>
      )}

      {warnings.length > 0 && (
        <Alert variant="warning">
          <AlertTriangle className="size-4" />
          <AlertDescription>
            {warnings.map((w) => (
              <p key={`${w.platform}-${w.code}`}>{w.message}</p>
            ))}
          </AlertDescription>
        </Alert>
      )}

      {errors.length > 0 && (
        <Alert variant="destructive">
          <AlertCircle className="size-4" />
          <AlertDescription>
            {errors.map((message, idx) => (
              <p key={`${idx}-${message}`}>{message}</p>
            ))}
          </AlertDescription>
        </Alert>
      )}

      {availability.maiaError && (
        <Alert variant="destructive">
          <AlertCircle className="size-4" />
          <AlertDescription>{availability.maiaError}</AlertDescription>
        </Alert>
      )}

      {availability.stockfishWarning && (
        <Alert variant="warning">
          <AlertTriangle className="size-4" />
          <AlertDescription>{availability.stockfishWarning}</AlertDescription>
        </Alert>
      )}

      {invalidMovesNotice && (
        <Alert variant="warning">
          <AlertTriangle className="size-4" />
          <AlertDescription>
            Starting position reset because the move list was invalid.
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,560px)_1fr]">
        {/* Left column: clocks + captured pieces + board + promotion picker + action bar */}
        <div className="flex flex-col gap-3">
          {renderPlayerStrip(topSide)}

          <div className="flex w-full max-w-[560px] items-stretch gap-2">
            {showReview && (
              <EvalBar
                evalCpWhite={reviewEvalCp}
                mateInWhite={reviewMate}
                orientation={boardOrientation}
                className="w-7 shrink-0 self-stretch sm:w-8"
              />
            )}
            <div className="relative min-w-0 flex-1">
            <ChessBoard
              fen={boardState.fen}
              orientation={boardOrientation}
              turnColor={chess.turn}
              playerColor={playerColor}
              dests={chess.dests}
              lastMoveFrom={boardState.lastMove?.[0]}
              lastMoveTo={boardState.lastMove?.[1]}
              inCheck={boardState.inCheck}
              interactive={isInteractive}
              syncNonce={boardSyncNonce}
              theme={boardTheme}
              arrows={reviewArrows}
              onMoveAttempt={handleMoveAttempt}
            />

            <AnimatePresence>
              {pendingPromotion && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.15 }}
                  className="absolute inset-0 z-20 flex items-center justify-center rounded-xl bg-black/60 p-4 backdrop-blur-[2px]"
                  onClick={handleCancelPromotion}
                >
                  <motion.div
                    initial={{ opacity: 0, scale: 0.94, y: 8 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.95 }}
                    transition={{ type: "spring", stiffness: 360, damping: 28 }}
                    className="w-full max-w-xs"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Card className="gap-3 border-brass/50 py-4 shadow-2xl">
                      <CardHeader className="px-4 text-center">
                        <CardTitle className="font-serif text-xl font-normal">
                          Choose promotion
                        </CardTitle>
                      </CardHeader>
                      <CardContent className="flex flex-col gap-2 px-4">
                        <div className="grid grid-cols-2 gap-2">
                          {PROMOTION_OPTIONS.map((opt) => (
                            <Button
                              key={opt.role}
                              type="button"
                              variant="outline"
                              onClick={() => handleSelectPromotion(opt.role)}
                              className="h-11 hover:border-brass/60"
                            >
                              <span className="text-lg">{opt.glyph}</span>
                              {opt.label}
                            </Button>
                          ))}
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={handleCancelPromotion}
                          className="text-muted-foreground"
                        >
                          Cancel
                        </Button>
                      </CardContent>
                    </Card>
                  </motion.div>
                </motion.div>
              )}
            </AnimatePresence>
            </div>
          </div>

          {renderPlayerStrip(bottomSide)}

          <AnimatePresence>
            {phase === "ended" && chess.outcome && (
              <motion.div
                initial={{ opacity: 0, y: 8, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ type: "spring", stiffness: 320, damping: 26 }}
              >
                <Card className="editorial-card border-brass/50 bg-card gap-0 py-3.5">
                  <CardContent className="flex flex-col gap-3 px-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-col">
                        <span className="font-serif text-xl leading-tight">
                          {chess.outcome.result} — {chess.outcome.reason}
                        </span>
                        <span className="text-muted-foreground text-xs">
                          {chess.outcome.winner === null
                            ? "Draw"
                            : chess.outcome.winner === playerColor
                              ? "You won"
                              : `${twinLabel} won`}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {chess.moves.length >= 1 &&
                          (reviewStatus === "analyzing" ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={handleCancelReview}
                            >
                              Cancel review
                            </Button>
                          ) : showReview ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={handleExitReview}
                            >
                              Exit review
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={
                                !reviewResult && !availability.stockfishReady
                              }
                              onClick={() => void handleReviewGame()}
                            >
                              Review game
                            </Button>
                          ))}
                        <Button
                          type="button"
                          variant="brass"
                          size="sm"
                          onClick={handleRematch}
                        >
                          <RotateCcw className="size-3.5" />
                          Rematch
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={handleSwitchSides}
                        >
                          <Swords className="size-3.5" />
                          Switch sides
                        </Button>
                      </div>
                    </div>
                    {chess.moves.length >= 1 &&
                      !showReview &&
                      reviewStatus !== "analyzing" &&
                      !reviewResult &&
                      !availability.stockfishReady && (
                        <p className="text-muted-foreground text-xs">
                          Stockfish is required for post-game review.
                        </p>
                      )}
                    {reviewStatus === "analyzing" && (
                      <p
                        className="text-brass inline-flex items-center gap-1.5 font-mono text-xs"
                        role="status"
                        aria-live="polite"
                      >
                        <Loader2 className="size-3.5 animate-spin" />
                        Analyzing move {reviewProgress?.completed ?? 0} of{" "}
                        {reviewProgress?.total ?? chess.moves.length}...
                      </p>
                    )}
                    {reviewError && (
                      <p className="text-crimson text-xs">{reviewError}</p>
                    )}
                  </CardContent>
                </Card>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={flipBoard}
            >
              <ArrowUpDown className="size-3.5" />
              Flip board
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={phase !== "playing"}
              onClick={handleResign}
            >
              <Flag className="size-3.5" />
              Resign
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleNewGame}
            >
              <RotateCcw className="size-3.5" />
              New game
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleCopyPgn()}
            >
              {copiedPgn ? (
                <Check className="size-3.5 text-felt-soft" />
              ) : (
                <Copy className="size-3.5" />
              )}
              {copiedPgn ? "Copied!" : "Copy PGN"}
            </Button>
          </div>
        </div>

        {/* Right column: pre-game setup, move history, and twin insight panel */}
        <div className="flex flex-col gap-4">
          {phase === "setup" && (
            <Card className="editorial-card relative overflow-hidden border-brass/35">
              <div
                className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-transparent via-brass/70 to-transparent"
                aria-hidden="true"
              />
              <CardHeader>
                <CardTitle className="font-serif text-2xl font-normal">
                  Game setup
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                {startingOpeningLabel && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brass/35 bg-brass/10 px-3 py-2.5">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="font-mono text-[10px] uppercase tracking-wider text-brass">
                        Starting position
                      </span>
                      <span className="font-serif text-base leading-tight">
                        {startingOpeningLabel}
                      </span>
                      <span className="text-muted-foreground font-mono text-[11px]">
                        {chess.moves.length} plies
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleResetStartingPosition}
                    >
                      Reset to start
                    </Button>
                  </div>
                )}
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="flex flex-col gap-2">
                    <Label
                      htmlFor="play-as-select"
                      className="text-muted-foreground text-xs uppercase tracking-wider"
                    >
                      Play as
                    </Label>
                    <Select
                      value={playAsChoice}
                      onValueChange={(value) =>
                        setPlayAsChoice(value as PlayAsChoice)
                      }
                    >
                      <SelectTrigger id="play-as-select">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="white">White</SelectItem>
                        <SelectItem value="black">Black</SelectItem>
                        <SelectItem value="random">Random</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="flex flex-col gap-2">
                    <Label
                      htmlFor="time-control-select"
                      className="text-muted-foreground text-xs uppercase tracking-wider"
                    >
                      Time control
                    </Label>
                    <Select
                      value={selectedTimeControl}
                      onValueChange={(value) =>
                        handleTimeControlChange(value as TimeControlId)
                      }
                    >
                      <SelectTrigger id="time-control-select">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {TIME_CONTROL_OPTIONS.map((opt) => (
                          <SelectItem key={opt.id} value={opt.id}>
                            {opt.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div>
                  <Button
                    type="button"
                    variant="brass"
                    size="lg"
                    disabled={startDisabled}
                    onClick={handleStartGame}
                    className="w-full sm:w-auto"
                  >
                    <Play className="size-4" />
                    {isInitialLoading
                      ? "Loading games..."
                      : isEngineInitializing
                        ? "Loading engine..."
                        : "Start game"}
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}

          {showReview && reviewResult && (
            <Card className="editorial-card relative overflow-hidden border-brass/40">
              <div
                className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-transparent via-brass/70 to-transparent"
                aria-hidden="true"
              />
              <CardHeader className="gap-1">
                <CardTitle className="font-serif text-2xl font-normal">
                  Review summary
                </CardTitle>
                <p className="text-muted-foreground font-mono text-[11px] uppercase tracking-wider">
                  {formatOpeningLabel(reviewResult.opening, chess.moves.length)}
                </p>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="bg-muted/50 flex flex-col gap-2.5 rounded-lg border border-border/60 p-3">
                    <div className="flex items-end justify-between gap-2">
                      <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                        White
                      </span>
                      <span className="font-serif text-3xl leading-none">
                        {formatAccuracy(reviewResult.white.accuracy)}
                      </span>
                    </div>
                    <ClassificationCountsList counts={reviewResult.white.counts} />
                  </div>
                  <div className="bg-muted/50 flex flex-col gap-2.5 rounded-lg border border-border/60 p-3">
                    <div className="flex items-end justify-between gap-2">
                      <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                        Black
                      </span>
                      <span className="font-serif text-3xl leading-none">
                        {formatAccuracy(reviewResult.black.accuracy)}
                      </span>
                    </div>
                    <ClassificationCountsList counts={reviewResult.black.counts} />
                  </div>
                </div>

                <EvalGraph
                  moves={reviewResult.moves}
                  selectedPly={effectiveReviewPly}
                  onSelectPly={(ply) => setViewPly(ply)}
                  className="w-full"
                />

                <div className="rounded-lg border border-brass/35 bg-brass/10 px-3 py-2.5">
                  {reviewedMove ? (
                    <div className="flex flex-col gap-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-semibold">
                          {formatReviewedMoveLabel(
                            reviewedMove.ply,
                            reviewedMove.san,
                          )}
                        </span>
                        <Badge
                          variant="outline"
                          className={cn(
                            "font-mono text-[10px]",
                            CLASSIFICATION_META[reviewedMove.classification].badge,
                          )}
                        >
                          {CLASSIFICATION_META[reviewedMove.classification].label}
                        </Badge>
                        <span className="font-mono text-xs font-semibold text-brass">
                          {reviewedMove.evalLabel}
                        </span>
                      </div>
                      {reviewedMove.classification !== "book" &&
                        reviewedMove.classification !== "best" && (
                          <p className="text-muted-foreground text-xs">
                            Played {reviewedMove.san} · Best was{" "}
                            {reviewedMove.bestMoveSan ??
                              reviewedMove.bestMoveUci ??
                              "—"}
                          </p>
                        )}
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-serif text-base">
                        Starting position
                      </span>
                      <span className="font-mono text-xs font-semibold text-brass">
                        {formatEvalScore(0, null)}
                      </span>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          )}

          {/* Move history */}
          <Card className="editorial-card gap-3 py-4">
            <CardHeader className="flex-row items-center justify-between space-y-0 px-5">
              <CardTitle className="font-mono text-xs uppercase tracking-widest text-muted-foreground">
                Moves
              </CardTitle>
              {isViewingHistory && (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  onClick={() => setViewPly(null)}
                  className="h-auto p-0 text-xs text-brass"
                >
                  Back to live
                </Button>
              )}
            </CardHeader>
            <CardContent className="px-5">
              {movePairs.length === 0 ? (
                <p className="text-muted-foreground text-xs">No moves yet.</p>
              ) : (
                <div className="bg-muted/60 max-h-44 overflow-y-auto rounded-lg border border-border/60 p-2 font-mono text-xs">
                  <div className="grid grid-cols-[2.5rem_1fr_1fr] gap-y-1">
                    {movePairs.map((pair) => (
                      <div key={pair.moveNumber} className="contents">
                        <span className="text-muted-foreground px-1 py-0.5">
                          {pair.moveNumber}.
                        </span>
                        {pair.white ? (
                          <HistoryMoveButton
                            san={pair.white.san}
                            ply={pair.white.ply}
                            selected={
                              (viewPly ?? chess.moves.length) === pair.white.ply
                            }
                            analyzed={
                              showReview
                                ? reviewResult?.moves[pair.white.ply - 1]
                                : undefined
                            }
                            onSelect={() => setViewPly(pair.white!.ply)}
                          />
                        ) : (
                          <span />
                        )}
                        {pair.black ? (
                          <HistoryMoveButton
                            san={pair.black.san}
                            ply={pair.black.ply}
                            selected={
                              (viewPly ?? chess.moves.length) === pair.black.ply
                            }
                            analyzed={
                              showReview
                                ? reviewResult?.moves[pair.black.ply - 1]
                                : undefined
                            }
                            onSelect={() => setViewPly(pair.black!.ply)}
                          />
                        ) : (
                          <span />
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Twin profile, Style DNA bars, controls & animated candidate probabilities */}
          <Card className="editorial-card gap-4 py-4">
            <CardHeader className="flex-row items-center justify-between gap-2 space-y-0 px-5">
              <CardTitle className="font-mono text-xs uppercase tracking-widest text-muted-foreground">
                Twin profile &amp; thinking
              </CardTitle>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleShowProbabilitiesToggle}
                className="text-muted-foreground hover:text-foreground h-7 px-2 text-xs"
              >
                {showProbabilities ? (
                  <>
                    <EyeOff className="size-3.5" />
                    Hide probabilities
                  </>
                ) : (
                  <>
                    <Eye className="size-3.5" />
                    Show probabilities
                  </>
                )}
              </Button>
            </CardHeader>

            <CardContent className="flex flex-col gap-4 px-5">
              {profile && (
                <div className="bg-muted/50 flex flex-col gap-3 rounded-lg border border-border/60 p-3.5 text-xs">
                  <dl className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <dt className="text-muted-foreground font-mono text-[10px] uppercase tracking-wider">
                        Target Elo
                      </dt>
                      <dd className="mt-0.5 font-mono text-sm font-semibold">
                        {formatTargetEloDisplay(
                          profile.targetElo,
                          profile.platformElos,
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground font-mono text-[10px] uppercase tracking-wider">
                        Blunder rate
                      </dt>
                      <dd className="mt-0.5 font-mono text-sm font-semibold">
                        {blunderRateDisplay}
                      </dd>
                    </div>
                  </dl>

                  <Separator className="bg-border/60" />

                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground font-mono text-[10px] uppercase tracking-wider">
                        Style profile
                      </span>
                      <span className="text-muted-foreground font-mono text-[10px]">
                        {profile.openingTree.whitePositions +
                          profile.openingTree.blackPositions}{" "}
                        book pos
                      </span>
                    </div>

                    <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                      {styleTraits.map((trait) => (
                        <div key={trait.label} className="flex flex-col gap-1">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-muted-foreground">
                              {trait.label}
                            </span>
                            <span className="font-mono font-semibold">
                              {trait.pct}%
                            </span>
                          </div>
                          <div className="bg-background/80 h-1.5 overflow-hidden rounded-full">
                            <motion.div
                              initial={{ width: 0 }}
                              animate={{
                                width: `${Math.min(100, Math.max(4, trait.pct))}%`,
                              }}
                              transition={{ duration: 0.45, ease: "easeOut" }}
                              className={cn(
                                "h-full rounded-full",
                                trait.tone === "brass"
                                  ? "bg-brass"
                                  : "bg-felt-soft",
                              )}
                            />
                          </div>
                        </div>
                      ))}
                    </div>

                    <p className="text-muted-foreground pt-0.5 text-[11px]">
                      {profile.style.summary}
                    </p>
                  </div>
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-2">
                  <Label
                    htmlFor="engine-model-select"
                    className="text-xs font-medium"
                  >
                    <span>Engine model</span>
                    {maiaProvider && (
                      <Badge
                        variant="secondary"
                        className="border-brass/30 font-mono text-[10px] text-brass"
                      >
                        {maiaProvider === "webgpu" ? "WebGPU" : "WASM"}
                      </Badge>
                    )}
                    {loraActive && (
                      <Badge
                        variant="secondary"
                        className="border-brass/30 font-mono text-[10px] text-brass"
                      >
                        Personalized
                      </Badge>
                    )}
                  </Label>
                  <Select
                    value={modelVariant}
                    disabled={isEngineInitializing || isSwitchingModel}
                    onValueChange={(value) =>
                      void handleModelChange(value as MaiaModelVariant)
                    }
                  >
                    <SelectTrigger id="engine-model-select">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="5m">5m (Fast)</SelectItem>
                      <SelectItem value="23m">23m (Stronger)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <Label
                      htmlFor="temperature-slider"
                      className="text-xs font-medium"
                    >
                      Temperature
                    </Label>
                    <span className="text-brass font-mono text-xs font-semibold">
                      {temperature.toFixed(2)}
                    </span>
                  </div>
                  <Slider
                    id="temperature-slider"
                    min={MIN_TEMPERATURE}
                    max={MAX_TEMPERATURE}
                    step={TEMPERATURE_STEP}
                    value={[temperature]}
                    onValueChange={([value]) => {
                      if (value !== undefined) {
                        handleTemperatureChange(value);
                      }
                    }}
                    className="py-2.5"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-6">
                <div className="flex items-center gap-2">
                  <Switch
                    id="simulate-think-switch"
                    checked={simulateThinkTime}
                    onCheckedChange={handleSimulateThinkToggle}
                  />
                  <Label
                    htmlFor="simulate-think-switch"
                    className="cursor-pointer text-sm font-normal"
                  >
                    Simulate think time
                  </Label>
                </div>

                <div className="flex items-center gap-2">
                  <Switch
                    id="sound-switch"
                    checked={soundEnabled}
                    onCheckedChange={handleSoundToggle}
                  />
                  <Label
                    htmlFor="sound-switch"
                    className="cursor-pointer text-sm font-normal"
                  >
                    Sound
                  </Label>
                </div>
              </div>

              {showProbabilities && (
                <>
                  <Separator />

                  {lastTwinDecision ? (
                    <div className="bg-muted/45 flex flex-col gap-3 rounded-lg border border-border/70 p-3.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-muted-foreground">Played</span>
                          <span className="rounded bg-brass/15 px-2 py-0.5 font-mono text-xs font-bold text-brass">
                            {lastTwinDecision.uci}
                          </span>
                          <Badge
                            variant="outline"
                            className="border-felt/50 font-mono text-[10px] text-felt-soft"
                          >
                            {lastTwinDecision.source}
                          </Badge>
                        </div>
                        <span className="text-muted-foreground font-mono text-[11px]">
                          {formatThinkDelay(lastTwinDecision.thinkDelayMs)}
                        </span>
                      </div>

                      <div className="flex flex-col gap-2">
                        {lastTwinDecision.candidates.map((cand, index) => {
                          const pct = Math.max(0, Math.min(100, cand.probability * 100));
                          const isChosen = cand.uci === lastTwinDecision.uci;

                          return (
                            <div
                              key={cand.uci}
                              className="flex flex-col gap-1"
                            >
                              <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                                <div className="flex items-center gap-2">
                                  <span
                                    className={cn(
                                      "w-12 font-semibold",
                                      isChosen
                                        ? "text-brass"
                                        : "text-foreground",
                                    )}
                                  >
                                    {cand.uci}
                                  </span>
                                  <span className="text-muted-foreground text-[10px]">
                                    Maia {(cand.maiaProbability * 100).toFixed(0)}%
                                    {cand.openingProbability !== null
                                      ? ` · Book ${(cand.openingProbability * 100).toFixed(0)}%`
                                      : ""}
                                    {cand.cpLoss !== null
                                      ? ` · ${cand.cpLoss} cp`
                                      : ""}
                                  </span>
                                </div>
                                <span
                                  className={cn(
                                    "font-semibold tabular-nums",
                                    isChosen
                                      ? "text-brass"
                                      : "text-foreground/85",
                                  )}
                                >
                                  {pct.toFixed(1)}%
                                </span>
                              </div>
                              <div className="bg-background/80 h-2 overflow-hidden rounded-full">
                                <motion.div
                                  initial={{ width: 0 }}
                                  animate={{ width: `${Math.max(2, pct)}%` }}
                                  transition={{
                                    duration: 0.35,
                                    delay: index * 0.03,
                                    ease: "easeOut",
                                  }}
                                  className={cn(
                                    "h-full rounded-full",
                                    isChosen
                                      ? "bg-gradient-to-r from-brass to-brass-bright"
                                      : "bg-felt-soft/85",
                                  )}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <p className="text-muted-foreground text-xs">
                      Top candidate probabilities appear here after the twin
                      moves.
                    </p>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </main>
  );
}
