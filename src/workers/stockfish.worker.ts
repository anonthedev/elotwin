/// <reference lib="webworker" />

import { fetchCachedAsset } from "@/lib/persona/assets";

export interface StockfishCalibrationJob {
  fen: string;
  playedMoveUci: string;
}

export interface StockfishCandidateEvalResult {
  bestScoreCp: number;
  bestMove: string | null;
  forcedMateIn: number | null;
  evalCpByUci: Record<string, number>;
}

export interface StockfishPositionAnalysis {
  bestMove: string | null;
  bestScoreCp: number;
  forcedMateIn: number | null;
  playedScoreCp: number | null;
  playedMateIn: number | null;
}

export interface StockfishGameAnalysisJob {
  fenBefore: string;
  fenAfter: string;
  playedMoveUci: string;
  moverColor: "white" | "black";
}

export interface StockfishGameAnalysisPly {
  bestMove: string | null;
  bestScoreCpBefore: number;
  forcedMateInBefore: number | null;
  playedScoreCpBefore: number;
  evalCpWhiteAfter: number;
  mateInWhiteAfter: number | null;
}

export type StockfishWorkerRequest =
  | {
      id: number;
      type: "init";
      jsUrl: string;
      wasmUrl: string;
    }
  | {
      id: number;
      type: "evaluateCandidates";
      fen: string;
      candidates: string[];
      depth: number;
    }
  | {
      id: number;
      type: "pickEndgameMove";
      fen: string;
      skillLevel: number;
      depth: number;
    }
  | {
      id: number;
      type: "calibrate";
      jobs: StockfishCalibrationJob[];
      depth: number;
    }
  | {
      id: number;
      type: "cancelCalibration";
    }
  | {
      id: number;
      type: "analyzePosition";
      fen: string;
      playedMoveUci?: string;
      depth: number;
    }
  | {
      id: number;
      type: "analyzeGame";
      jobs: StockfishGameAnalysisJob[];
      depth: number;
    }
  | {
      id: number;
      type: "cancelReview";
    };

export type StockfishWorkerResponse =
  | { id: number; type: "ready" }
  | {
      id: number;
      type: "candidatesEvaluated";
      result: StockfishCandidateEvalResult;
    }
  | { id: number; type: "endgameMove"; bestMove: string | null }
  | { id: number; type: "calibrationComplete"; cpLosses: number[] }
  | { id: number; type: "positionAnalyzed"; result: StockfishPositionAnalysis }
  | { id: number; type: "reviewProgress"; completed: number; total: number }
  | { id: number; type: "gameAnalyzed"; results: StockfishGameAnalysisPly[] }
  | { id: number; type: "reviewCancelled" }
  | { id: number; type: "error"; error: string };

interface RawStockfishModule {
  ccall: (
    ident: string,
    returnType: string | null,
    argTypes: string[],
    args: unknown[],
    opts?: { async?: boolean },
  ) => unknown;
  _isSearching?: () => number;
  onDoneSearching?: () => void;
  terminate?: () => void;
}

type StockfishFactory = (opts: {
  wasmBinary: Uint8Array;
  listener: (line: string) => void;
}) => Promise<RawStockfishModule>;

class UciBridge {
  private readonly module: RawStockfishModule;
  private readonly commandQueue: string[] = [];
  private listeners: Array<(line: string) => void> = [];

  constructor(module: RawStockfishModule) {
    this.module = module;
    this.module.onDoneSearching = () => {
      setTimeout(() => this.flushQueue(), 0);
    };
  }

  onLine(line: string): void {
    for (const listener of [...this.listeners]) {
      listener(line);
    }
  }

  send(command: string): void {
    const trimmed = command.trim();
    if (
      trimmed.startsWith("go") ||
      trimmed.startsWith("setoption") ||
      trimmed.startsWith("ucinewgame")
    ) {
      this.commandQueue.push(trimmed);
    } else {
      this.execNow(trimmed);
    }
    this.flushQueue();
  }

  private execNow(command: string): void {
    this.module.ccall("command", null, ["string"], [command], {
      async: /^go\b/.test(command),
    });
  }

  private flushQueue(): void {
    while (
      this.commandQueue.length > 0 &&
      (!this.module._isSearching || !this.module._isSearching())
    ) {
      const next = this.commandQueue.shift();
      if (next) this.execNow(next);
    }
  }

  waitFor(predicate: (line: string) => boolean): Promise<string[]> {
    return new Promise((resolve) => {
      const collected: string[] = [];
      const listener = (line: string) => {
        collected.push(line);
        if (predicate(line)) {
          this.listeners = this.listeners.filter((l) => l !== listener);
          resolve(collected);
        }
      };
      this.listeners.push(listener);
    });
  }

  async ensureReady(): Promise<void> {
    const wait = this.waitFor((line) => line.trim() === "readyok");
    this.send("isready");
    await wait;
  }

  async runSearch(
    fen: string,
    goArgs: string,
    options?: { multiPv?: number; skillLevel?: number },
  ): Promise<string[]> {
    if (options?.skillLevel !== undefined) {
      this.send(`setoption name Skill Level value ${options.skillLevel}`);
    }
    if (options?.multiPv !== undefined) {
      this.send(`setoption name MultiPV value ${options.multiPv}`);
    }
    await this.ensureReady();
    this.send(`position fen ${fen}`);
    const wait = this.waitFor((line) => line.startsWith("bestmove "));
    this.send(`go ${goArgs}`);
    return await wait;
  }
}

function mateToCp(mateMoves: number): number {
  if (mateMoves > 0) {
    return 10_000 - Math.min(99, mateMoves) * 100;
  }
  return -10_000 + Math.min(99, Math.abs(mateMoves)) * 100;
}

function parseSearchOutput(lines: string[]): {
  bestMove: string | null;
  bestScoreCp: number;
  forcedMateIn: number | null;
  scoresByFirstPvMove: Record<string, number>;
} {
  let bestMove: string | null = null;
  let bestScoreCp = 0;
  let forcedMateIn: number | null = null;
  let highestDepth = -1;
  let hasExactBest = false;
  const scoresByFirstPvMove: Record<string, number> = {};
  const exactScoreByMove = new Set<string>();

  for (const line of lines) {
    if (line.startsWith("bestmove ")) {
      const parts = line.trim().split(/\s+/);
      bestMove = parts[1] && parts[1] !== "(none)" ? parts[1] : null;
      continue;
    }

    if (!line.startsWith("info ") || !line.includes(" score ")) continue;

    const depthMatch = line.match(/\bdepth\s+(\d+)/);
    const depth = depthMatch ? Number.parseInt(depthMatch[1], 10) : 0;
    const multiPvMatch = line.match(/\bmultipv\s+(\d+)/);
    const multiPv = multiPvMatch ? Number.parseInt(multiPvMatch[1], 10) : 1;
    const scoreMatch = line.match(/\bscore\s+(cp|mate)\s+(-?\d+)/);
    const pvMatch = line.match(/\bpv\s+([a-h][1-8][a-h][1-8][qrbn]?)/);
    const isBound = /\b(?:upperbound|lowerbound)\b/.test(line);

    if (!scoreMatch) continue;

    const scoreType = scoreMatch[1];
    const scoreValue = Number.parseInt(scoreMatch[2], 10);
    const cp = scoreType === "mate" ? mateToCp(scoreValue) : scoreValue;

    if (pvMatch) {
      const uci = pvMatch[1];
      if (!isBound) {
        scoresByFirstPvMove[uci] = cp;
        exactScoreByMove.add(uci);
      } else if (!exactScoreByMove.has(uci)) {
        scoresByFirstPvMove[uci] = cp;
      }
    }

    if (multiPv === 1) {
      if (!isBound && (depth >= highestDepth || !hasExactBest)) {
        highestDepth = depth;
        hasExactBest = true;
        bestScoreCp = cp;
        forcedMateIn = scoreType === "mate" ? scoreValue : null;
      } else if (isBound && !hasExactBest && depth >= highestDepth) {
        highestDepth = depth;
        bestScoreCp = cp;
        forcedMateIn = scoreType === "mate" ? scoreValue : null;
      }
    }
  }

  return { bestMove, bestScoreCp, forcedMateIn, scoresByFirstPvMove };
}

type ParsedScore = {
  bestMove: string | null;
  bestScoreCp: number;
  forcedMateIn: number | null;
};

function toGameAnalysisPly(
  job: StockfishGameAnalysisJob,
  beforeParsed: ParsedScore,
  afterParsed: ParsedScore,
): StockfishGameAnalysisPly {
  const nextSide = job.moverColor === "white" ? "black" : "white";
  // Playing the engine's top move reports that move's own score so win-probability loss is 0.
  const playedScoreCpBefore =
    beforeParsed.bestMove === job.playedMoveUci
      ? beforeParsed.bestScoreCp
      : -afterParsed.bestScoreCp;
  const evalCpWhiteAfter =
    nextSide === "white" ? afterParsed.bestScoreCp : -afterParsed.bestScoreCp;
  const mateInWhiteAfter =
    afterParsed.forcedMateIn === null || afterParsed.forcedMateIn === 0
      ? null
      : nextSide === "white"
        ? afterParsed.forcedMateIn
        : -afterParsed.forcedMateIn;

  return {
    bestMove: beforeParsed.bestMove,
    bestScoreCpBefore: beforeParsed.bestScoreCp,
    forcedMateInBefore: beforeParsed.forcedMateIn,
    playedScoreCpBefore,
    evalCpWhiteAfter,
    mateInWhiteAfter,
  };
}

function postReviewCancelled(id: number): void {
  self.postMessage({
    id,
    type: "reviewCancelled",
  } satisfies StockfishWorkerResponse);
}

let bridge: UciBridge | null = null;
let operationQueue: Promise<void> = Promise.resolve();
let calibrationGeneration = 0;
let reviewGeneration = 0;

async function initStockfish(jsUrl: string, wasmUrl: string): Promise<void> {
  if (bridge) return;

  const [jsBuffer, wasmBuffer] = await Promise.all([
    fetchCachedAsset(jsUrl),
    fetchCachedAsset(wasmUrl),
  ]);

  const jsText = new TextDecoder().decode(jsBuffer);
  const cjsModule = { exports: {} as Record<string, unknown> };
  // Shadow `onmessage` as undefined so stockfish-19-lite-single.js exports
  // its Emscripten factory cleanly instead of auto-booting as a standalone worker.
  const evaluate = new Function("module", "exports", "onmessage", jsText);
  evaluate(cjsModule, cjsModule.exports, undefined);

  const factory = (cjsModule.exports.default ??
    cjsModule.exports) as StockfishFactory;
  if (typeof factory !== "function") {
    throw new Error("Stockfish factory export not found.");
  }

  let activeBridge: UciBridge | null = null;
  const rawModule = await factory({
    wasmBinary: new Uint8Array(wasmBuffer),
    listener: (line: string) => {
      activeBridge?.onLine(line);
    },
  });

  activeBridge = new UciBridge(rawModule);
  const uciWait = activeBridge.waitFor((line) => line.trim() === "uciok");
  activeBridge.send("uci");
  await uciWait;
  await activeBridge.ensureReady();
  bridge = activeBridge;
}

function enqueueWork(work: () => Promise<void>): void {
  operationQueue = operationQueue.then(work, work);
}

self.onmessage = (event: MessageEvent<StockfishWorkerRequest>) => {
  const msg = event.data;

  if (msg.type === "cancelCalibration") {
    calibrationGeneration += 1;
    return;
  }

  if (msg.type === "cancelReview") {
    reviewGeneration += 1;
    return;
  }

  if (msg.type === "calibrate") {
    const myGen = ++calibrationGeneration;
    enqueueWork(async () => {
      try {
        if (!bridge) {
          throw new Error("Stockfish is not initialized.");
        }

        const cpLosses: number[] = [];
        for (const job of msg.jobs) {
          if (myGen !== calibrationGeneration) return;

          const bestLines = await bridge.runSearch(
            job.fen,
            `depth ${msg.depth}`,
            { multiPv: 1, skillLevel: 20 },
          );
          if (myGen !== calibrationGeneration) return;
          const bestParsed = parseSearchOutput(bestLines);

          if (bestParsed.bestMove === job.playedMoveUci) {
            cpLosses.push(0);
            continue;
          }

          const moveLines = await bridge.runSearch(
            job.fen,
            `depth ${msg.depth} searchmoves ${job.playedMoveUci}`,
            { multiPv: 1, skillLevel: 20 },
          );
          if (myGen !== calibrationGeneration) return;
          const moveParsed = parseSearchOutput(moveLines);

          cpLosses.push(
            Math.max(0, bestParsed.bestScoreCp - moveParsed.bestScoreCp),
          );
        }

        if (myGen === calibrationGeneration) {
          self.postMessage({
            id: msg.id,
            type: "calibrationComplete",
            cpLosses,
          } satisfies StockfishWorkerResponse);
        }
      } catch (err) {
        if (myGen === calibrationGeneration) {
          self.postMessage({
            id: msg.id,
            type: "error",
            error: err instanceof Error ? err.message : String(err),
          } satisfies StockfishWorkerResponse);
        }
      }
    });
    return;
  }

  if (msg.type === "analyzeGame") {
    const myGen = ++reviewGeneration;
    enqueueWork(async () => {
      try {
        if (myGen !== reviewGeneration) {
          postReviewCancelled(msg.id);
          return;
        }
        if (!bridge) {
          throw new Error("Stockfish is not initialized.");
        }

        const results: StockfishGameAnalysisPly[] = [];
        // fenAfter of ply i is fenBefore of ply i+1, so one search feeds the next ply.
        let cachedFen: string | null = null;
        let cachedParsed: ParsedScore | null = null;

        for (let i = 0; i < msg.jobs.length; i += 1) {
          if (myGen !== reviewGeneration) {
            postReviewCancelled(msg.id);
            return;
          }

          const job = msg.jobs[i];
          let beforeParsed: ParsedScore;
          if (cachedFen === job.fenBefore && cachedParsed) {
            beforeParsed = cachedParsed;
          } else {
            const beforeLines = await bridge.runSearch(
              job.fenBefore,
              `depth ${msg.depth}`,
              { multiPv: 1, skillLevel: 20 },
            );
            if (myGen !== reviewGeneration) {
              postReviewCancelled(msg.id);
              return;
            }
            beforeParsed = parseSearchOutput(beforeLines);
          }

          const afterLines = await bridge.runSearch(
            job.fenAfter,
            `depth ${msg.depth}`,
            { multiPv: 1, skillLevel: 20 },
          );
          if (myGen !== reviewGeneration) {
            postReviewCancelled(msg.id);
            return;
          }
          const afterParsed = parseSearchOutput(afterLines);
          cachedFen = job.fenAfter;
          cachedParsed = afterParsed;

          results.push(toGameAnalysisPly(job, beforeParsed, afterParsed));
          self.postMessage({
            id: msg.id,
            type: "reviewProgress",
            completed: i + 1,
            total: msg.jobs.length,
          } satisfies StockfishWorkerResponse);
        }

        if (myGen !== reviewGeneration) {
          postReviewCancelled(msg.id);
          return;
        }

        self.postMessage({
          id: msg.id,
          type: "gameAnalyzed",
          results,
        } satisfies StockfishWorkerResponse);
      } catch (err) {
        if (myGen === reviewGeneration) {
          self.postMessage({
            id: msg.id,
            type: "error",
            error: err instanceof Error ? err.message : String(err),
          } satisfies StockfishWorkerResponse);
        } else {
          postReviewCancelled(msg.id);
        }
      }
    });
    return;
  }

  enqueueWork(async () => {
    try {
      if (msg.type === "init") {
        await initStockfish(msg.jsUrl, msg.wasmUrl);
        self.postMessage({
          id: msg.id,
          type: "ready",
        } satisfies StockfishWorkerResponse);
        return;
      }

      if (!bridge) {
        throw new Error("Stockfish is not initialized.");
      }

      if (msg.type === "evaluateCandidates") {
        const bestLines = await bridge.runSearch(
          msg.fen,
          `depth ${msg.depth}`,
          { multiPv: 1, skillLevel: 20 },
        );
        const bestParsed = parseSearchOutput(bestLines);

        const evalCpByUci: Record<string, number> = {
          ...bestParsed.scoresByFirstPvMove,
        };

        if (msg.candidates.length > 0) {
          const candLines = await bridge.runSearch(
            msg.fen,
            `depth ${msg.depth} searchmoves ${msg.candidates.join(" ")}`,
            { multiPv: msg.candidates.length, skillLevel: 20 },
          );
          const candParsed = parseSearchOutput(candLines);
          Object.assign(evalCpByUci, candParsed.scoresByFirstPvMove);
        }

        let bestScoreCp = bestParsed.bestScoreCp;
        for (const score of Object.values(evalCpByUci)) {
          if (score > bestScoreCp) {
            bestScoreCp = score;
          }
        }

        self.postMessage({
          id: msg.id,
          type: "candidatesEvaluated",
          result: {
            bestScoreCp,
            bestMove: bestParsed.bestMove,
            forcedMateIn: bestParsed.forcedMateIn,
            evalCpByUci,
          },
        } satisfies StockfishWorkerResponse);
        return;
      }

      if (msg.type === "pickEndgameMove") {
        const lines = await bridge.runSearch(msg.fen, `depth ${msg.depth}`, {
          multiPv: 1,
          skillLevel: msg.skillLevel,
        });
        const parsed = parseSearchOutput(lines);
        self.postMessage({
          id: msg.id,
          type: "endgameMove",
          bestMove: parsed.bestMove,
        } satisfies StockfishWorkerResponse);
        return;
      }

      if (msg.type === "analyzePosition") {
        const bestLines = await bridge.runSearch(
          msg.fen,
          `depth ${msg.depth}`,
          { multiPv: 1, skillLevel: 20 },
        );
        const bestParsed = parseSearchOutput(bestLines);

        let playedScoreCp: number | null = null;
        let playedMateIn: number | null = null;
        if (msg.playedMoveUci) {
          if (bestParsed.bestMove === msg.playedMoveUci) {
            playedScoreCp = bestParsed.bestScoreCp;
            playedMateIn = bestParsed.forcedMateIn;
          } else {
            const moveLines = await bridge.runSearch(
              msg.fen,
              `depth ${msg.depth} searchmoves ${msg.playedMoveUci}`,
              { multiPv: 1, skillLevel: 20 },
            );
            const moveParsed = parseSearchOutput(moveLines);
            playedScoreCp = moveParsed.bestScoreCp;
            playedMateIn = moveParsed.forcedMateIn;
          }
        }

        self.postMessage({
          id: msg.id,
          type: "positionAnalyzed",
          result: {
            bestMove: bestParsed.bestMove,
            bestScoreCp: bestParsed.bestScoreCp,
            forcedMateIn: bestParsed.forcedMateIn,
            playedScoreCp,
            playedMateIn,
          },
        } satisfies StockfishWorkerResponse);
      }
    } catch (err) {
      self.postMessage({
        id: msg.id,
        type: "error",
        error: err instanceof Error ? err.message : String(err),
      } satisfies StockfishWorkerResponse);
    }
  });
};
