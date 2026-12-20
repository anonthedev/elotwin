"use client";

import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpDown,
  CheckCircle2,
  Info,
  Loader2,
  RotateCcw,
  Swords,
} from "lucide-react";
import { motion } from "motion/react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { BenchmarkLink } from "@/components/BenchmarkLink";
import { ChessBoard } from "@/components/ChessBoard";
import { EvalBar } from "@/components/EvalBar";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  applyGameMove,
  buildMoveUci,
  buildPlayUrl,
  buildPlayUrlWithMoves,
  createInitialGameState,
  isPromotionMove,
  parsePlayQuery,
  soundKindForMove,
} from "@/lib/game/rules";
import { playChessSound } from "@/lib/game/sound";
import { useEloTwinStore } from "@/lib/game/store";
import {
  BOARD_THEME_OPTIONS,
  type BoardThemeId,
  readStoredBoardTheme,
  readStoredSoundEnabled,
  writeStoredBoardTheme,
} from "@/lib/game/time-controls";
import type {
  LiveChessState,
  MoveRecord,
  PromotionRole,
} from "@/lib/game/types";
import { progressStatusMessage } from "@/lib/ingestion/messages";
import type { PlayerColor } from "@/lib/ingestion/types";
import {
  createBrowserPersonaEngine,
  type PersonaEngineController,
} from "@/lib/persona/engine-client";
import { formatTargetEloDisplay } from "@/lib/persona/messages";
import { MAX_OPENING_PLY } from "@/lib/persona/opening-tree";
import { buildPersonaProfile } from "@/lib/persona/profile";
import type { EngineAvailability } from "@/lib/persona/types";
import {
  formatOpeningLabel,
  isBookPosition,
  lookupOpeningByMoves,
} from "@/lib/prep/eco";
import {
  buildBookArrows,
  DRILL_MAX_PLY,
  DRILL_REPLY_MODE_KEY,
  type ChessBoardArrow,
  type DrillReplyMode,
  type RepertoireMoveEntry,
  getTwinBookMoves,
  pickTwinDrillMove,
  readStoredDrillReplyMode,
  writeStoredDrillReplyMode,
} from "@/lib/prep/repertoire";
import {
  classifyMove,
  computeWpLoss,
  formatEvalScore,
  isBookMove,
  REVIEW_DEPTH,
  uciToSan,
} from "@/lib/review/analysis";
import type { MoveClassification } from "@/lib/review/types";
import { cn } from "@/lib/utils";

const TWIN_REPLY_DELAY_MS = 350;
const NO_ARROWS: readonly ChessBoardArrow[] = [];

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

const CLASSIFICATION_LABEL: Record<MoveClassification, string> = {
  book: "Book",
  best: "Best",
  good: "Good",
  inaccuracy: "Inaccuracy",
  mistake: "Mistake",
  blunder: "Blunder",
};

type PrepMode = "explorer" | "drill";
type DrillPhase = "idle" | "active" | "complete";

interface DrillFeedback {
  classification: MoveClassification;
  bestMoveUci: string | null;
  bestMoveSan: string | null;
  evalLabel: string;
}

interface DrillMoveLogEntry {
  fenBefore: string;
  fen4Before: string;
  fenAfter: string;
  fen4After: string;
  ply: number;
  uci: string;
  san: string;
  by: "user" | "twin";
  feedback: DrillFeedback | null;
}

interface PendingTwinReply {
  base: LiveChessState;
  entries: readonly RepertoireMoveEntry[];
  session: number;
}

let cachedDrillReplyMode: DrillReplyMode | null = null;
const drillReplyListeners = new Set<() => void>();

function subscribeDrillReplyMode(listener: () => void) {
  drillReplyListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== DRILL_REPLY_MODE_KEY) return;
    cachedDrillReplyMode = readStoredDrillReplyMode();
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    drillReplyListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function getDrillReplySnapshot(): DrillReplyMode {
  if (cachedDrillReplyMode === null) {
    cachedDrillReplyMode = readStoredDrillReplyMode();
  }
  return cachedDrillReplyMode;
}

function getDrillReplyServerSnapshot(): DrillReplyMode {
  return "weighted";
}

function commitDrillReplyMode(mode: DrillReplyMode) {
  cachedDrillReplyMode = mode;
  writeStoredDrillReplyMode(mode);
  for (const listener of drillReplyListeners) listener();
}

function subscribeNoop() {
  return () => {};
}

function replayToPly(moves: readonly MoveRecord[], ply: number): LiveChessState {
  let state = createInitialGameState();
  const limit = Math.max(0, Math.min(ply, moves.length));
  for (let index = 0; index < limit; index += 1) {
    const next = applyGameMove(state, moves[index].uci);
    if (!next) return state;
    state = next;
  }
  return state;
}

function classificationTone(classification: MoveClassification): string {
  switch (classification) {
    case "book":
    case "best":
      return "border-felt/45 bg-felt/15 text-felt-soft";
    case "good":
      return "border-brass/40 bg-brass/15 text-brass";
    case "inaccuracy":
      return "border-brass-bright/50 bg-brass/10 text-brass";
    case "mistake":
    case "blunder":
      return "border-crimson/50 bg-crimson/15 text-crimson";
    default:
      return "border-border text-muted-foreground";
  }
}

function emptyClassificationCounts(): Record<MoveClassification, number> {
  return {
    book: 0,
    best: 0,
    good: 0,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
  };
}

function userFeedbackCounts(
  log: readonly DrillMoveLogEntry[],
): Record<MoveClassification, number> {
  const counts = emptyClassificationCounts();
  for (const entry of log) {
    if (entry.by === "user" && entry.feedback) {
      counts[entry.feedback.classification] += 1;
    }
  }
  return counts;
}

function toWhitePerspective(
  mover: PlayerColor,
  scoreCp: number,
  mateIn: number | null,
): { evalCpWhite: number; mateInWhite: number | null } {
  if (mover === "white") {
    return { evalCpWhite: scoreCp, mateInWhite: mateIn };
  }
  return {
    evalCpWhite: -scoreCp,
    mateInWhite: mateIn === null ? null : -mateIn,
  };
}

export function PrepView() {
  const isClient = useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false,
  );
  if (!isClient) {
    return (
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 px-4 py-8 sm:px-6">
        <p className="text-muted-foreground text-sm">Loading opening prep...</p>
      </main>
    );
  }
  return <PrepViewClient />;
}

function PrepViewClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const query = useMemo(() => parsePlayQuery(searchParams), [searchParams]);

  const chesscomUsername = useEloTwinStore((s) => s.chesscomUsername);
  const lichessUsername = useEloTwinStore((s) => s.lichessUsername);
  const isInitialLoading = useEloTwinStore((s) => s.isInitialLoading);
  const isSyncingMore = useEloTwinStore((s) => s.isSyncingMore);
  const games = useEloTwinStore((s) => s.games);
  const cachedProfile = useEloTwinStore((s) => s.cachedProfile);
  const loadedFromCache = useEloTwinStore((s) => s.loadedFromCache);
  const warnings = useEloTwinStore((s) => s.warnings);
  const notices = useEloTwinStore((s) => s.notices);
  const errors = useEloTwinStore((s) => s.errors);
  const startIngestion = useEloTwinStore((s) => s.startIngestion);
  const matchesLoadedTwin = useEloTwinStore((s) => s.matchesLoadedTwin);

  const replyMode = useSyncExternalStore(
    subscribeDrillReplyMode,
    getDrillReplySnapshot,
    getDrillReplyServerSnapshot,
  );

  const [mode, setMode] = useState<PrepMode>("explorer");
  const [prepAs, setPrepAs] = useState<PlayerColor>("white");
  const [boardOrientation, setBoardOrientation] = useState<PlayerColor>("white");
  const [boardTheme, setBoardTheme] = useState<BoardThemeId>(() =>
    readStoredBoardTheme(),
  );
  const [explorerMoves, setExplorerMoves] = useState<MoveRecord[]>([]);
  const [explorerPly, setExplorerPly] = useState(0);
  const [drillState, setDrillState] = useState<LiveChessState>(() =>
    createInitialGameState(),
  );
  const [drillPhase, setDrillPhase] = useState<DrillPhase>("idle");
  const [drillLog, setDrillLog] = useState<DrillMoveLogEntry[]>([]);
  const [completionReason, setCompletionReason] = useState<string | null>(null);
  const [awaitingTwin, setAwaitingTwin] = useState(false);
  const [isGrading, setIsGrading] = useState(false);
  const [hintArrow, setHintArrow] = useState<ChessBoardArrow | null>(null);
  const [evalCpWhite, setEvalCpWhite] = useState(0);
  const [mateInWhite, setMateInWhite] = useState<number | null>(null);
  const [pendingPromotion, setPendingPromotion] = useState<{
    from: string;
    to: string;
  } | null>(null);
  const [boardSyncNonce, setBoardSyncNonce] = useState(0);
  const [stockfishBooting, setStockfishBooting] = useState(true);
  const [availability, setAvailability] = useState<EngineAvailability>({
    maiaReady: false,
    maiaError: null,
    stockfishReady: false,
    stockfishWarning: null,
  });

  const engineRef = useRef<PersonaEngineController | null>(null);
  const sessionRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const pendingTwinRef = useRef<PendingTwinReply | null>(null);
  const replyModeRef = useRef(replyMode);
  const autoFetchKeyRef = useRef<string | null>(null);
  const finishDrillRef = useRef<(session: number, reason: string) => void>(
    () => {},
  );
  const applyTwinRef = useRef<(pending: PendingTwinReply) => void>(() => {});

  useEffect(() => {
    replyModeRef.current = replyMode;
  }, [replyMode]);

  const activeProfile = useMemo(() => {
    if (cachedProfile) return cachedProfile;
    return games.length >= 100 ? buildPersonaProfile(games) : null;
  }, [cachedProfile, games]);

  const twinColor: PlayerColor = prepAs === "white" ? "black" : "white";
  const activeChesscom = chesscomUsername || query.chesscomUsername;
  const activeLichess = lichessUsername || query.lichessUsername;
  const twinDisplayName =
    activeChesscom && activeLichess
      ? `${activeChesscom} / ${activeLichess}`
      : activeChesscom || activeLichess || "EloTwin";

  const explorerState = useMemo(
    () => replayToPly(explorerMoves, explorerPly),
    [explorerMoves, explorerPly],
  );

  const explorerBook = useMemo(() => {
    if (!activeProfile || explorerState.outcome) return [];
    if (explorerState.turn !== twinColor) return [];
    if (explorerState.ply >= MAX_OPENING_PLY) return [];
    return getTwinBookMoves(
      activeProfile.openingTree,
      twinColor,
      explorerState.fen4,
      explorerState.fen,
      explorerState.ply,
    );
  }, [activeProfile, explorerState, twinColor]);

  const explorerArrows = useMemo(
    () =>
      explorerBook.length > 0 ? buildBookArrows(explorerBook, 3) : NO_ARROWS,
    [explorerBook],
  );

  const drillArrows = useMemo(
    () => (hintArrow ? [hintArrow] : NO_ARROWS),
    [hintArrow],
  );

  const activeMoves = mode === "explorer" ? explorerState.moves : drillState.moves;
  const openingLabel = useMemo(
    () =>
      formatOpeningLabel(lookupOpeningByMoves(activeMoves), activeMoves.length),
    [activeMoves],
  );

  const feedbackByPly = useMemo(() => {
    const map = new Map<number, DrillFeedback>();
    for (const entry of drillLog) {
      if (entry.by === "user" && entry.feedback) {
        map.set(entry.ply, entry.feedback);
      }
    }
    return map;
  }, [drillLog]);

  const feedbackCounts = useMemo(() => userFeedbackCounts(drillLog), [drillLog]);

  const clearTwinTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const armPendingTwinTimer = useCallback(() => {
    const pending = pendingTwinRef.current;
    if (!pending || pending.session !== sessionRef.current) return;
    if (timerRef.current !== null) return;
    const session = pending.session;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      const current = pendingTwinRef.current;
      if (!current || current.session !== session) return;
      pendingTwinRef.current = null;
      applyTwinRef.current(current);
    }, TWIN_REPLY_DELAY_MS);
  }, []);

  const beginSession = useCallback(() => {
    sessionRef.current += 1;
    clearTwinTimer();
    pendingTwinRef.current = null;
    return sessionRef.current;
  }, [clearTwinTimer]);

  useEffect(() => {
    finishDrillRef.current = (session, reason) => {
      if (session !== sessionRef.current) return;
      clearTwinTimer();
      pendingTwinRef.current = null;
      setAwaitingTwin(false);
      setDrillPhase("complete");
      setCompletionReason(reason);
    };

    applyTwinRef.current = (pending) => {
      if (pending.session !== sessionRef.current) return;
      const reply = pickTwinDrillMove(pending.entries, replyModeRef.current);
      if (!reply) {
        finishDrillRef.current(pending.session, "Out of twin's book");
        return;
      }
      const after = applyGameMove(pending.base, reply.uci);
      const record = after?.moves[after.moves.length - 1];
      if (!after || !record) {
        finishDrillRef.current(pending.session, "Out of twin's book");
        return;
      }

      setDrillState(after);
      setDrillLog((log) => [
        ...log,
        {
          fenBefore: pending.base.fen,
          fen4Before: pending.base.fen4,
          fenAfter: after.fen,
          fen4After: after.fen4,
          ply: record.ply,
          uci: record.uci,
          san: record.san,
          by: "twin",
          feedback: null,
        },
      ]);
      playChessSound(
        soundKindForMove(record, after.outcome),
        readStoredSoundEnabled(),
      );
      setAwaitingTwin(false);

      if (after.outcome) {
        finishDrillRef.current(pending.session, after.outcome.reason);
        return;
      }
      if (after.ply >= DRILL_MAX_PLY) {
        finishDrillRef.current(pending.session, "Reached move 10");
      }
    };
  }, [clearTwinTimer]);

  useEffect(() => {
    const engine = createBrowserPersonaEngine();
    engineRef.current = engine;
    let cancelled = false;

    void engine
      .initStockfishOnly()
      .then((status) => {
        if (cancelled) return;
        setAvailability(status);
        setStockfishBooting(false);
      })
      .catch(() => {
        if (cancelled) return;
        setAvailability(engine.getAvailability());
        setStockfishBooting(false);
      });

    return () => {
      cancelled = true;
      sessionRef.current += 1;
      clearTwinTimer();
      engine.dispose();
      engineRef.current = null;
    };
  }, [clearTwinTimer]);

  useEffect(() => {
    if (!query.hasAnyUsername) {
      if (!cachedProfile && games.length < 100 && !isInitialLoading) {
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

  useEffect(() => {
    if (mode === "drill") {
      armPendingTwinTimer();
      return;
    }
    clearTwinTimer();
  }, [mode, armPendingTwinTimer, clearTwinTimer]);

  useEffect(() => {
    if (mode !== "explorer") return;

    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target.isContentEditable
        ) {
          return;
        }
      }

      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      setPendingPromotion(null);
      setBoardSyncNonce((nonce) => nonce + 1);
      if (event.key === "ArrowLeft") {
        setExplorerPly((current) => Math.max(0, current - 1));
        return;
      }
      setExplorerPly((current) => Math.min(explorerMoves.length, current + 1));
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode, explorerMoves.length]);

  function queueTwinReply(
    base: LiveChessState,
    entries: readonly RepertoireMoveEntry[],
    session: number,
  ) {
    pendingTwinRef.current = { base, entries, session };
    setAwaitingTwin(true);
    clearTwinTimer();
    if (mode !== "drill") return;
    armPendingTwinTimer();
  }

  function resetDrillBoard(session: number) {
    const initial = createInitialGameState();
    setDrillState(initial);
    setDrillLog([]);
    setCompletionReason(null);
    setAwaitingTwin(false);
    setIsGrading(false);
    setHintArrow(null);
    setEvalCpWhite(0);
    setMateInWhite(null);
    setPendingPromotion(null);
    setDrillPhase("active");
    setBoardSyncNonce((nonce) => nonce + 1);

    if (prepAs !== "black") return;
    if (!activeProfile) {
      finishDrillRef.current(session, "Out of twin's book");
      return;
    }

    const book = getTwinBookMoves(
      activeProfile.openingTree,
      "white",
      initial.fen4,
      initial.fen,
      initial.ply,
    );
    if (book.length === 0) {
      finishDrillRef.current(session, "Out of twin's book");
      return;
    }
    queueTwinReply(initial, book, session);
  }

  function startDrill() {
    if (!activeProfile) return;
    const session = beginSession();
    resetDrillBoard(session);
  }

  function handlePrepAsChange(next: PlayerColor) {
    if (next === prepAs) return;
    setPrepAs(next);
    setBoardOrientation(next);
    beginSession();
    setDrillState(createInitialGameState());
    setDrillLog([]);
    setDrillPhase("idle");
    setCompletionReason(null);
    setAwaitingTwin(false);
    setIsGrading(false);
    setHintArrow(null);
    setEvalCpWhite(0);
    setMateInWhite(null);
    setPendingPromotion(null);
    setBoardSyncNonce((nonce) => nonce + 1);
  }

  function handleReplyModeChange(next: DrillReplyMode) {
    replyModeRef.current = next;
    commitDrillReplyMode(next);
  }

  function handleBoardThemeChange(nextTheme: BoardThemeId) {
    setBoardTheme(nextTheme);
    writeStoredBoardTheme(nextTheme);
  }

  function playExplorerMove(uci: string) {
    const base = replayToPly(explorerMoves, explorerPly);
    if (base.outcome || base.ply >= MAX_OPENING_PLY) {
      setBoardSyncNonce((nonce) => nonce + 1);
      return;
    }
    const next = applyGameMove(base, uci);
    const record = next?.moves[next.moves.length - 1];
    if (!next || !record) {
      setBoardSyncNonce((nonce) => nonce + 1);
      return;
    }
    setExplorerMoves(next.moves);
    setExplorerPly(next.ply);
    setPendingPromotion(null);
    playChessSound(
      soundKindForMove(record, next.outcome),
      readStoredSoundEnabled(),
    );
  }

  function commitUserDrillMove(uci: string) {
    if (drillPhase !== "active" || awaitingTwin || isGrading) {
      setBoardSyncNonce((nonce) => nonce + 1);
      return;
    }
    if (
      drillState.turn !== prepAs ||
      drillState.outcome !== null ||
      drillState.ply >= DRILL_MAX_PLY
    ) {
      setBoardSyncNonce((nonce) => nonce + 1);
      return;
    }

    const session = sessionRef.current;
    const next = applyGameMove(drillState, uci);
    const record = next?.moves[next.moves.length - 1];
    if (!next || !record) {
      setBoardSyncNonce((nonce) => nonce + 1);
      return;
    }

    const fenBefore = drillState.fen;
    const fen4Before = drillState.fen4;
    setDrillState(next);
    setHintArrow(null);
    setDrillLog((log) => [
      ...log,
      {
        fenBefore,
        fen4Before,
        fenAfter: next.fen,
        fen4After: next.fen4,
        ply: record.ply,
        uci: record.uci,
        san: record.san,
        by: "user",
        feedback: null,
      },
    ]);
    playChessSound(
      soundKindForMove(record, next.outcome),
      readStoredSoundEnabled(),
    );

    const controller = engineRef.current;
    if (availability.stockfishReady && controller) {
      setIsGrading(true);
      void controller
        .analyzePosition(fenBefore, record.uci, REVIEW_DEPTH)
        .then((res) => {
          if (sessionRef.current !== session || !res) return;
          const playedCp = res.playedScoreCp ?? res.bestScoreCp;
          const wpLoss = computeWpLoss(res.bestScoreCp, playedCp);
          const book = isBookMove({
            ply: record.ply,
            uci: record.uci,
            fen4Before,
            fen4After: next.fen4,
            moverColor: prepAs,
            openingTree: activeProfile?.openingTree,
            twinColor,
            isEcoBookFen4: isBookPosition,
          });
          const classification = classifyMove({
            uci: record.uci,
            bestMoveUci: res.bestMove,
            wpLoss,
            isBook: book,
          });
          const whiteEval = toWhitePerspective(
            prepAs,
            playedCp,
            res.playedMateIn,
          );
          const feedback: DrillFeedback = {
            classification,
            bestMoveUci: res.bestMove,
            bestMoveSan: res.bestMove ? uciToSan(fenBefore, res.bestMove) : null,
            evalLabel: formatEvalScore(
              whiteEval.evalCpWhite,
              whiteEval.mateInWhite,
            ),
          };
          setEvalCpWhite(whiteEval.evalCpWhite);
          setMateInWhite(whiteEval.mateInWhite);
          setDrillLog((log) =>
            log.map((entry) =>
              entry.by === "user" && entry.ply === record.ply
                ? { ...entry, feedback }
                : entry,
            ),
          );
          if (
            (classification === "inaccuracy" ||
              classification === "mistake" ||
              classification === "blunder") &&
            res.bestMove &&
            res.bestMove.length >= 4
          ) {
            setHintArrow({
              orig: res.bestMove.slice(0, 2),
              dest: res.bestMove.slice(2, 4),
              brush: "green",
            });
          }
        })
        .catch(() => {
          // Stockfish errors already resolve to null; ignore late failures.
        })
        .finally(() => {
          if (sessionRef.current !== session) return;
          setIsGrading(false);
        });
    }

    if (next.outcome) {
      finishDrillRef.current(session, next.outcome.reason);
      return;
    }
    if (next.ply >= DRILL_MAX_PLY) {
      finishDrillRef.current(session, "Reached move 10");
      return;
    }

    const twinMoves = activeProfile
      ? getTwinBookMoves(
          activeProfile.openingTree,
          twinColor,
          next.fen4,
          next.fen,
          next.ply,
        )
      : [];
    if (twinMoves.length === 0) {
      finishDrillRef.current(session, "Out of twin's book");
      return;
    }
    queueTwinReply(next, twinMoves, session);
  }

  function handleMoveAttempt(from: string, to: string) {
    if (mode === "explorer") {
      const base = replayToPly(explorerMoves, explorerPly);
      if (base.outcome || base.ply >= MAX_OPENING_PLY || pendingPromotion) {
        setBoardSyncNonce((nonce) => nonce + 1);
        return;
      }
      if (isPromotionMove(base.fen, from, to)) {
        setPendingPromotion({ from, to });
        return;
      }
      playExplorerMove(buildMoveUci(from, to));
      return;
    }

    const drillBlocked =
      drillPhase !== "active" ||
      awaitingTwin ||
      isGrading ||
      pendingPromotion !== null ||
      drillState.turn !== prepAs ||
      drillState.outcome !== null ||
      drillState.ply >= DRILL_MAX_PLY;
    if (drillBlocked) {
      setBoardSyncNonce((nonce) => nonce + 1);
      return;
    }
    if (isPromotionMove(drillState.fen, from, to)) {
      setPendingPromotion({ from, to });
      return;
    }
    commitUserDrillMove(buildMoveUci(from, to));
  }

  function handleSelectPromotion(role: PromotionRole) {
    if (!pendingPromotion) return;
    const { from, to } = pendingPromotion;
    const uci = buildMoveUci(from, to, role);
    setPendingPromotion(null);
    if (mode === "explorer") {
      playExplorerMove(uci);
      return;
    }
    commitUserDrillMove(uci);
  }

  function handleCancelPromotion() {
    setPendingPromotion(null);
    setBoardSyncNonce((nonce) => nonce + 1);
  }

  function stepExplorer(delta: -1 | 1) {
    setPendingPromotion(null);
    setExplorerPly((current) => {
      const next = current + delta;
      if (next < 0 || next > explorerMoves.length) return current;
      return next;
    });
  }

  function resetExplorerLine() {
    setPendingPromotion(null);
    setExplorerMoves([]);
    setExplorerPly(0);
    setBoardSyncNonce((nonce) => nonce + 1);
  }

  function handoff(uciMoves: readonly string[]) {
    router.push(
      buildPlayUrlWithMoves(activeChesscom, activeLichess, uciMoves),
    );
  }

  const boardState = mode === "explorer" ? explorerState : drillState;
  const orientation = mode === "drill" ? prepAs : boardOrientation;
  const lastMove = boardState.moves[boardState.moves.length - 1];
  const explorerInteractive =
    mode === "explorer" &&
    explorerState.outcome === null &&
    explorerState.ply < MAX_OPENING_PLY &&
    pendingPromotion === null;
  const drillInteractive =
    mode === "drill" &&
    drillPhase === "active" &&
    drillState.outcome === null &&
    drillState.ply < DRILL_MAX_PLY &&
    drillState.turn === prepAs &&
    !awaitingTwin &&
    !isGrading &&
    pendingPromotion === null;
  const boardInteractive =
    mode === "explorer" ? explorerInteractive : drillInteractive;
  const boardArrows = mode === "explorer" ? explorerArrows : drillArrows;
  const canExplorerHandoff =
    explorerState.ply >= 1 && explorerState.outcome === null;
  const canDrillHandoff =
    drillState.moves.length >= 1 && drillState.outcome === null;
  const showEvalBar = mode === "drill" && availability.stockfishReady;
  const loadedGameCount = activeProfile?.gameCount ?? games.length;
  const gamesSynced =
    loadedFromCache ||
    (games.length >= 100 && !isInitialLoading && !isSyncingMore);
  const showStatus =
    isInitialLoading ||
    isSyncingMore ||
    loadedGameCount > 0 ||
    stockfishBooting ||
    availability.stockfishReady ||
    Boolean(availability.stockfishWarning);

  const yourTurnCopy = `Your turn as ${prepAs === "white" ? "White" : "Black"} — play a move on the board to see ${twinDisplayName}'s responses.`;

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-6 sm:px-6 sm:py-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="font-mono text-[11px] tracking-[0.18em] text-brass uppercase">
            Opening prep
          </p>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-serif text-3xl leading-none tracking-tight sm:text-4xl">
              {twinDisplayName}
            </h1>
            {activeChesscom && (
              <Badge
                variant="outline"
                className="border-brass/35 font-mono text-[10px] text-brass"
              >
                Chess.com
              </Badge>
            )}
            {activeLichess && (
              <Badge
                variant="outline"
                className="border-felt/50 font-mono text-[10px] text-felt-soft"
              >
                Lichess
              </Badge>
            )}
            {activeProfile && (
              <Badge
                variant="outline"
                title={formatTargetEloDisplay(
                  activeProfile.targetElo,
                  activeProfile.platformElos,
                )}
                className="max-w-full border-brass/40 font-mono text-[10px] text-brass"
              >
                {formatTargetEloDisplay(
                  activeProfile.targetElo,
                  activeProfile.platformElos,
                )}
              </Badge>
            )}
          </div>
          {showStatus && (
            <div
              role="status"
              aria-live="polite"
              className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono text-xs"
            >
              <span
                className={cn(
                  "inline-flex items-center gap-1.5",
                  gamesSynced || activeProfile ? "text-felt-soft" : "text-brass",
                )}
              >
                {gamesSynced || activeProfile ? (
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
                        ? progressStatusMessage(games.length, true)
                        : games.length >= 100
                          ? `${games.length.toLocaleString()} games synced`
                          : activeProfile
                            ? `${activeProfile.gameCount.toLocaleString()} games`
                            : "Waiting for games..."}
                </span>
              </span>
              <span
                className={cn(
                  "inline-flex items-center gap-1.5",
                  availability.stockfishReady
                    ? "text-felt-soft"
                    : availability.stockfishWarning
                      ? "text-crimson"
                      : "text-brass",
                )}
              >
                {stockfishBooting ? (
                  <Loader2 className="size-3.5 shrink-0 animate-spin" />
                ) : availability.stockfishReady ? (
                  <CheckCircle2 className="size-3.5 shrink-0" />
                ) : (
                  <AlertTriangle className="size-3.5 shrink-0" />
                )}
                <span>
                  {stockfishBooting
                    ? "Loading Stockfish..."
                    : availability.stockfishReady
                      ? "Stockfish ready"
                      : "Stockfish unavailable"}
                </span>
              </span>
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
                  "flex cursor-pointer items-center overflow-hidden rounded-md border p-0.5 transition-all",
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
            <Link href={buildPlayUrl(activeChesscom, activeLichess)}>
              <Swords className="size-3.5" />
              Back to play
            </Link>
          </Button>
          <Button asChild variant="ghost" size="sm">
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
            {warnings.map((warning) => (
              <p key={`${warning.platform}-${warning.code}`}>{warning.message}</p>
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

      {availability.stockfishWarning && (
        <Alert variant="warning">
          <AlertTriangle className="size-4" />
          <AlertDescription>{availability.stockfishWarning}</AlertDescription>
        </Alert>
      )}

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div
            role="tablist"
            aria-label="Prep mode"
            className="bg-card flex rounded-lg border p-1"
          >
            {(
              [
                ["explorer", "Explorer"],
                ["drill", "Book drill"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={`prep-tab-${id}`}
                aria-selected={mode === id}
                aria-controls={`prep-panel-${id}`}
                onClick={() => {
                  setPendingPromotion(null);
                  setMode(id);
                }}
                className={cn(
                  "cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                  mode === id
                    ? "bg-brass text-[#141513] shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label id="prep-as-label">Prep as</Label>
            <div
              role="radiogroup"
              aria-labelledby="prep-as-label"
              className="bg-card flex rounded-lg border p-1"
            >
              {(["white", "black"] as const).map((side) => (
                <button
                  key={side}
                  type="button"
                  role="radio"
                  aria-checked={prepAs === side}
                  onClick={() => handlePrepAsChange(side)}
                  className={cn(
                    "cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                    prepAs === side
                      ? "bg-brass text-[#141513] shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {side === "white" ? "White" : "Black"}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div
          className="editorial-card bg-card rounded-xl border border-brass/30 px-4 py-3"
          aria-live="polite"
        >
          <p className="font-mono text-[10px] tracking-[0.16em] text-brass uppercase">
            ECO opening
          </p>
          <p className="font-serif text-2xl leading-tight tracking-tight">
            {openingLabel}
          </p>
        </div>
      </section>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,560px)_1fr]">
        <div className="flex flex-col gap-3">
          <div className="flex w-full max-w-[40rem] items-stretch gap-2">
            {showEvalBar && (
              <div className="relative w-7 shrink-0 self-stretch sm:w-8">
                <EvalBar
                  evalCpWhite={evalCpWhite}
                  mateInWhite={mateInWhite}
                  orientation={orientation}
                  className="absolute inset-0 h-auto w-auto sm:w-auto"
                />
              </div>
            )}
            <div className="relative min-w-0 w-full max-w-[560px] flex-1">
              <ChessBoard
                fen={boardState.fen}
                orientation={orientation}
                turnColor={boardState.turn}
                playerColor={
                  mode === "explorer" ? boardState.turn : prepAs
                }
                dests={boardState.dests}
                lastMoveFrom={lastMove?.from}
                lastMoveTo={lastMove?.to}
                inCheck={boardState.inCheck}
                interactive={boardInteractive}
                syncNonce={boardSyncNonce}
                theme={boardTheme}
                arrows={boardArrows}
                onMoveAttempt={handleMoveAttempt}
              />

              {pendingPromotion && (
                <div
                  className="absolute inset-0 z-20 flex items-center justify-center rounded-xl bg-black/60 p-4 backdrop-blur-[2px]"
                  onClick={handleCancelPromotion}
                  role="presentation"
                >
                  <div
                    role="dialog"
                    aria-modal="true"
                    aria-label="Choose promotion"
                    className="w-full max-w-xs"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <Card className="gap-3 border-brass/50 py-4 shadow-2xl">
                      <CardHeader className="px-4 text-center">
                        <CardTitle className="font-serif text-xl font-normal">
                          Choose promotion
                        </CardTitle>
                      </CardHeader>
                      <CardContent className="flex flex-col gap-2 px-4">
                        <div className="grid grid-cols-2 gap-2">
                          {PROMOTION_OPTIONS.map((option) => (
                            <Button
                              key={option.role}
                              type="button"
                              variant="outline"
                              onClick={() => handleSelectPromotion(option.role)}
                              className="h-11 hover:border-brass/60"
                            >
                              <span className="text-lg">{option.glyph}</span>
                              {option.label}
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
                  </div>
                </div>
              )}
            </div>
          </div>

          {mode === "explorer" && (
            <div className="flex max-w-[560px] flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => stepExplorer(-1)}
                disabled={explorerPly <= 0}
              >
                <ArrowLeft className="size-3.5" />
                Step back
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => stepExplorer(1)}
                disabled={explorerPly >= explorerMoves.length}
              >
                Step forward
                <ArrowRight className="size-3.5" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={resetExplorerLine}
                disabled={explorerMoves.length === 0 && explorerPly === 0}
              >
                <RotateCcw className="size-3.5" />
                Reset line
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setBoardOrientation((current) =>
                    current === "white" ? "black" : "white",
                  )
                }
              >
                <ArrowUpDown className="size-3.5" />
                Flip board
              </Button>
              <Button
                type="button"
                variant="brass"
                size="sm"
                disabled={!canExplorerHandoff}
                onClick={() =>
                  handoff(explorerState.moves.map((move) => move.uci))
                }
              >
                <Swords className="size-3.5" />
                Play from here
              </Button>
            </div>
          )}

          {mode === "drill" && drillPhase === "idle" && (
            <div className="flex max-w-[560px] flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="brass"
                onClick={startDrill}
                disabled={!activeProfile}
              >
                <Swords className="size-3.5" />
                Start drill
              </Button>
            </div>
          )}

          {mode === "drill" && drillPhase === "active" && (awaitingTwin || isGrading) && (
            <p className="text-muted-foreground inline-flex max-w-[560px] items-center gap-1.5 font-mono text-xs">
              <Loader2 className="size-3.5 animate-spin" />
              {isGrading ? "Grading your move..." : "Twin is playing from the book..."}
            </p>
          )}

          {mode === "drill" && drillPhase === "complete" && completionReason && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ type: "spring", stiffness: 320, damping: 28 }}
              className="max-w-[560px]"
            >
              <Card className="editorial-card border-brass/50 gap-3 py-4">
                <CardHeader className="px-4">
                  <CardTitle className="font-serif text-2xl font-normal">
                    Line complete
                  </CardTitle>
                  <p className="text-foreground text-sm">{completionReason}</p>
                  <p className="text-muted-foreground font-serif text-lg leading-snug">
                    {formatOpeningLabel(
                      lookupOpeningByMoves(drillState.moves),
                      drillState.moves.length,
                    )}
                  </p>
                </CardHeader>
                <CardContent className="flex flex-col gap-3 px-4">
                  {availability.stockfishReady && (
                    <div className="grid grid-cols-3 gap-2">
                      {CLASSIFICATION_ORDER.map((key) => (
                        <div
                          key={key}
                          className="bg-background/50 rounded-lg border px-2 py-1.5"
                        >
                          <div className="font-mono text-lg font-semibold tabular-nums">
                            {feedbackCounts[key]}
                          </div>
                          <div className="text-muted-foreground text-[11px]">
                            {CLASSIFICATION_LABEL[key]}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {isGrading && (
                    <p className="text-muted-foreground font-mono text-xs">
                      Grading the last move...
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="brass"
                      size="sm"
                      onClick={startDrill}
                      disabled={!activeProfile}
                    >
                      <RotateCcw className="size-3.5" />
                      Retry line
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!canDrillHandoff}
                      onClick={() =>
                        handoff(drillState.moves.map((move) => move.uci))
                      }
                    >
                      <Swords className="size-3.5" />
                      Play from here
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </motion.div>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          {mode === "explorer" ? (
            <div
              role="tabpanel"
              id="prep-panel-explorer"
              aria-labelledby="prep-tab-explorer"
              className="flex flex-col gap-4"
            >
              <Card className="editorial-card gap-3 py-4">
                <CardHeader className="px-4">
                  <CardTitle className="font-serif text-xl font-normal">
                    Twin repertoire
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-4">
                  <ExplorerRepertoire
                    prepAs={prepAs}
                    turn={explorerState.turn}
                    ply={explorerState.ply}
                    outcomeReason={explorerState.outcome?.reason ?? null}
                    profileReady={Boolean(activeProfile)}
                    entries={explorerBook}
                    prompt={yourTurnCopy}
                    onPlayMove={playExplorerMove}
                  />
                </CardContent>
              </Card>

              <MoveHistory
                moves={explorerMoves}
                currentPly={explorerPly}
                onSelectPly={(ply) => {
                  setPendingPromotion(null);
                  setExplorerPly(ply);
                }}
              />
            </div>
          ) : (
            <div
              role="tabpanel"
              id="prep-panel-drill"
              aria-labelledby="prep-tab-drill"
              className="flex flex-col gap-4"
            >
              <Card className="editorial-card gap-3 py-4">
                <CardHeader className="px-4">
                  <CardTitle className="font-serif text-xl font-normal">
                    Book drill
                  </CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col gap-3 px-4">
                  <div className="flex flex-col gap-1.5">
                    <Label id="twin-reply-label">Twin reply</Label>
                    <div
                      role="radiogroup"
                      aria-labelledby="twin-reply-label"
                      className="bg-background flex w-fit rounded-lg border p-1"
                    >
                      {(
                        [
                          ["weighted", "Weighted"],
                          ["mainline", "Mainline"],
                        ] as const
                      ).map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          role="radio"
                          aria-checked={replyMode === id}
                          onClick={() => handleReplyModeChange(id)}
                          className={cn(
                            "cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                            replyMode === id
                              ? "bg-brass text-[#141513] shadow-sm"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <p className="text-muted-foreground text-sm leading-relaxed">
                    {drillPhase === "idle"
                      ? `Spar against ${twinDisplayName}'s opening book. Stockfish grades each of your moves when it is available.`
                      : drillPhase === "active"
                        ? awaitingTwin
                          ? "Waiting for the twin's book reply."
                          : drillState.turn === prepAs
                            ? yourTurnCopy
                            : "The twin is on move."
                        : "This line is finished. Retry it or play the position on the clock."}
                  </p>
                </CardContent>
              </Card>

              <MoveHistory
                moves={drillState.moves}
                currentPly={drillState.ply}
                feedbackByPly={
                  availability.stockfishReady ? feedbackByPly : undefined
                }
              />
            </div>
          )}
        </div>
      </div>
    </main>
  );
}

function ExplorerRepertoire({
  prepAs,
  turn,
  ply,
  outcomeReason,
  profileReady,
  entries,
  prompt,
  onPlayMove,
}: {
  prepAs: PlayerColor;
  turn: PlayerColor;
  ply: number;
  outcomeReason: string | null;
  profileReady: boolean;
  entries: readonly RepertoireMoveEntry[];
  prompt: string;
  onPlayMove: (uci: string) => void;
}) {
  if (outcomeReason) {
    return (
      <p className="text-muted-foreground text-sm">
        Game over — {outcomeReason}.
      </p>
    );
  }

  if (ply >= MAX_OPENING_PLY) {
    return (
      <p className="text-muted-foreground text-sm">Out of twin&apos;s opening book.</p>
    );
  }

  if (turn === prepAs) {
    return <p className="text-sm leading-relaxed">{prompt}</p>;
  }

  if (!profileReady) {
    return (
      <p className="text-muted-foreground inline-flex items-center gap-2 text-sm">
        <Loader2 className="size-3.5 animate-spin" />
        Loading twin repertoire...
      </p>
    );
  }

  if (entries.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">Out of twin&apos;s opening book.</p>
    );
  }

  return (
    <ul className="flex flex-col gap-1.5">
      {entries.map((entry) => (
        <li key={entry.uci}>
          <button
            type="button"
            onClick={() => onPlayMove(entry.uci)}
            className="hover:border-brass/50 hover:bg-brass/5 w-full cursor-pointer rounded-lg border border-transparent px-2.5 py-2 text-left transition-colors"
          >
            <span className="flex items-baseline justify-between gap-3">
              <span className="font-serif text-lg leading-none">{entry.san}</span>
              <span className="flex items-baseline gap-3 font-mono text-xs tabular-nums">
                <span className="text-brass">
                  {(entry.share * 100).toFixed(1)}%
                </span>
                <span className="text-muted-foreground">
                  {entry.weight.toFixed(1)}
                </span>
              </span>
            </span>
            <span className="bg-muted mt-2 block h-1.5 overflow-hidden rounded-full">
              <span
                className="block h-full rounded-full bg-gradient-to-r from-brass to-felt"
                style={{ width: `${Math.max(2, entry.share * 100)}%` }}
              />
            </span>
            {entry.ecoName && (
              <span className="text-muted-foreground mt-1.5 block truncate text-xs">
                {entry.ecoName}
              </span>
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}

function MoveHistory({
  moves,
  currentPly,
  onSelectPly,
  feedbackByPly,
}: {
  moves: readonly MoveRecord[];
  currentPly: number;
  onSelectPly?: (ply: number) => void;
  feedbackByPly?: ReadonlyMap<number, DrillFeedback>;
}) {
  const pairs: Array<{
    moveNumber: number;
    white?: MoveRecord;
    black?: MoveRecord;
  }> = [];
  for (let index = 0; index < moves.length; index += 2) {
    pairs.push({
      moveNumber: Math.floor(index / 2) + 1,
      white: moves[index],
      black: moves[index + 1],
    });
  }

  return (
    <Card className="editorial-card gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle className="font-serif text-xl font-normal">Moves</CardTitle>
      </CardHeader>
      <CardContent className="px-4">
        {pairs.length === 0 ? (
          <p className="text-muted-foreground text-sm">No moves yet.</p>
        ) : (
          <ol className="flex flex-col gap-1">
            {pairs.map((pair) => (
              <li
                key={pair.moveNumber}
                className="grid grid-cols-[2.25rem_1fr_1fr] items-start gap-1"
              >
                <span className="text-muted-foreground pt-1 font-mono text-xs tabular-nums">
                  {pair.moveNumber}.
                </span>
                <HistoryMove
                  move={pair.white}
                  currentPly={currentPly}
                  onSelectPly={onSelectPly}
                  feedback={
                    pair.white ? feedbackByPly?.get(pair.white.ply) : undefined
                  }
                />
                <HistoryMove
                  move={pair.black}
                  currentPly={currentPly}
                  onSelectPly={onSelectPly}
                  feedback={
                    pair.black ? feedbackByPly?.get(pair.black.ply) : undefined
                  }
                />
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}

function HistoryMove({
  move,
  currentPly,
  onSelectPly,
  feedback,
}: {
  move: MoveRecord | undefined;
  currentPly: number;
  onSelectPly?: (ply: number) => void;
  feedback?: DrillFeedback;
}) {
  if (!move) return <span />;

  const selected = move.ply === currentPly;
  const future = move.ply > currentPly;
  const showBest =
    feedback &&
    feedback.bestMoveSan &&
    feedback.classification !== "book" &&
    feedback.classification !== "best";

  const body = (
    <>
      <span className="font-medium">{move.san}</span>
      {feedback && (
        <span
          className={cn(
            "rounded border px-1.5 py-0.5 font-mono text-[10px] tracking-wide uppercase",
            classificationTone(feedback.classification),
          )}
        >
          {CLASSIFICATION_LABEL[feedback.classification]}
        </span>
      )}
      {feedback?.evalLabel && (
        <span className="text-muted-foreground font-mono text-[10px] tabular-nums">
          {feedback.evalLabel}
        </span>
      )}
      {showBest && (
        <span className="text-felt-soft text-[11px]">
          Best {feedback.bestMoveSan}
        </span>
      )}
    </>
  );

  const className = cn(
    "flex min-h-8 flex-wrap items-center gap-1.5 rounded-md px-2 py-1 text-left text-sm",
    selected && "bg-brass/20 text-foreground",
    future && "text-muted-foreground",
    onSelectPly && "cursor-pointer hover:bg-accent",
  );

  if (!onSelectPly) {
    return <span className={className}>{body}</span>;
  }

  return (
    <button
      type="button"
      onClick={() => onSelectPly(move.ply)}
      className={className}
      aria-current={selected ? "true" : undefined}
    >
      {body}
    </button>
  );
}
