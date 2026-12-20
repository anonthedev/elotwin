import { Chess } from "chessops/chess";
import { makeFen } from "chessops/fen";
import type { NormalizedGame } from "@/lib/ingestion/types";
import type {
  MaiaWebProvider,
  MaiaWorkerRequest,
  MaiaWorkerResponse,
} from "@/workers/maia.worker";
import type {
  StockfishCalibrationJob,
  StockfishCandidateEvalResult,
  StockfishGameAnalysisJob,
  StockfishGameAnalysisPly,
  StockfishPositionAnalysis,
  StockfishWorkerRequest,
  StockfishWorkerResponse,
} from "@/workers/stockfish.worker";

export type {
  StockfishGameAnalysisJob,
  StockfishGameAnalysisPly,
  StockfishPositionAnalysis,
};
import { resolveAssetUrls } from "./assets";
import { sampleThinkDelayMs } from "./clock";
import {
  applySoftFilter,
  CALIBRATION_DEPTH,
  CALIBRATION_GAMES,
  CALIBRATION_MAX_PLY,
  CALIBRATION_MIN_PLY,
  eloToSkillLevel,
  LIVE_EVAL_DEPTH,
  LIVE_TOP_CANDIDATES,
  sampleWithTemperature,
  shouldUseEndgameTakeover,
  summarizeBlunderCalibration,
} from "./guardrail";
import { MAIA_LOAD_ERROR, STOCKFISH_LOAD_WARNING } from "./messages";
import {
  applySessionAntiRepeat,
  blendOpeningWithMaia,
  recordSessionMove,
  type SessionRepeatHistory,
} from "./opening-tree";
import {
  moveToStandardUci,
  parsePositionInput,
  resolveLegalMoveFromUci,
} from "./position";
import { applyStyleNudge } from "./style";
import type {
  BlunderProfile,
  CandidateScore,
  EngineAvailability,
  MaiaModelVariant,
  MoveDecision,
  MoveSource,
  PersonaProfile,
} from "./types";

export interface MaiaBackend {
  init(variant: MaiaModelVariant): Promise<void>;
  predict(
    fen: string,
    selfElo: number,
    priorMoves?: string[],
  ): Promise<Record<string, number>>;
  setAdapter?(adapterBytes: ArrayBuffer | null): Promise<boolean>;
  getProvider?(): MaiaWebProvider | null;
  isLoraActive?(): boolean;
  dispose(): void;
}

export interface StockfishBackend {
  init(): Promise<void>;
  evaluateCandidates(
    fen: string,
    candidates: string[],
    depth: number,
  ): Promise<StockfishCandidateEvalResult>;
  pickEndgameMove(
    fen: string,
    skillLevel: number,
    depth: number,
  ): Promise<string | null>;
  calibrate(
    jobs: StockfishCalibrationJob[],
    depth: number,
  ): Promise<number[]>;
  cancelCalibration(): void;
  analyzePosition?(
    fen: string,
    playedMoveUci: string | undefined,
    depth: number,
  ): Promise<StockfishPositionAnalysis>;
  analyzeGame?(
    jobs: StockfishGameAnalysisJob[],
    depth: number,
    onProgress?: (completed: number, total: number) => void,
  ): Promise<StockfishGameAnalysisPly[] | null>;
  cancelReview?(): void;
  dispose(): void;
}

export function buildCalibrationJobs(
  games: NormalizedGame[],
  maxGames: number = CALIBRATION_GAMES,
  maxSamplesPerGame: number = 4,
): StockfishCalibrationJob[] {
  const jobs: StockfishCalibrationJob[] = [];
  const recentGames = [...games]
    .sort((a, b) => {
      if (b.playedAt !== a.playedAt) return b.playedAt - a.playedAt;
      return a.id.localeCompare(b.id);
    })
    .slice(0, maxGames);

  for (const game of recentGames) {
    const pos = Chess.default();
    const gamePositions: StockfishCalibrationJob[] = [];

    for (let plyIdx = 0; plyIdx < game.movesUci.length; plyIdx += 1) {
      const move = resolveLegalMoveFromUci(pos, game.movesUci[plyIdx]);
      if (!move) break;

      const ply1Based = plyIdx + 1;
      if (
        ply1Based >= CALIBRATION_MIN_PLY &&
        ply1Based <= CALIBRATION_MAX_PLY &&
        pos.turn === game.playerColor
      ) {
        gamePositions.push({
          fen: makeFen(pos.toSetup()),
          playedMoveUci: moveToStandardUci(pos, move),
        });
      }
      pos.play(move);
    }

    if (gamePositions.length <= maxSamplesPerGame) {
      jobs.push(...gamePositions);
    } else {
      const step = gamePositions.length / maxSamplesPerGame;
      for (let i = 0; i < maxSamplesPerGame; i += 1) {
        jobs.push(gamePositions[Math.floor(i * step)]);
      }
    }
  }

  return jobs;
}

export interface PickMoveParams {
  positionInput: string;
  profile: PersonaProfile;
  temperature: number;
}

export class PersonaEngineController {
  private readonly maia: MaiaBackend;
  private readonly stockfish: StockfishBackend;
  private readonly rng: () => number;
  private sessionHistory: SessionRepeatHistory = {};

  private availability: EngineAvailability = {
    maiaReady: false,
    maiaError: null,
    stockfishReady: false,
    stockfishWarning: null,
  };

  constructor(deps: {
    maia: MaiaBackend;
    stockfish: StockfishBackend;
    rng?: () => number;
  }) {
    this.maia = deps.maia;
    this.stockfish = deps.stockfish;
    this.rng = deps.rng ?? Math.random;
  }

  getAvailability(): EngineAvailability {
    return { ...this.availability };
  }

  getMaiaProvider(): MaiaWebProvider | null {
    return this.maia.getProvider?.() ?? null;
  }

  isLoraActive(): boolean {
    return this.maia.isLoraActive?.() ?? false;
  }

  async setLoraAdapter(adapterBytes: ArrayBuffer | null): Promise<boolean> {
    if (!this.maia.setAdapter) return false;
    return await this.maia.setAdapter(adapterBytes);
  }

  getSessionHistory(): SessionRepeatHistory {
    return { ...this.sessionHistory };
  }

  resetSession(): void {
    this.sessionHistory = {};
  }

  async init(variant: MaiaModelVariant): Promise<EngineAvailability> {
    const [maiaResult, sfResult] = await Promise.allSettled([
      this.maia.init(variant),
      this.stockfish.init(),
    ]);

    if (maiaResult.status === "fulfilled") {
      this.availability.maiaReady = true;
      this.availability.maiaError = null;
    } else {
      this.availability.maiaReady = false;
      this.availability.maiaError = MAIA_LOAD_ERROR;
    }

    if (sfResult.status === "fulfilled") {
      this.availability.stockfishReady = true;
      this.availability.stockfishWarning = null;
    } else {
      this.availability.stockfishReady = false;
      this.availability.stockfishWarning = STOCKFISH_LOAD_WARNING;
    }

    return this.getAvailability();
  }

  async initStockfishOnly(): Promise<EngineAvailability> {
    try {
      await this.stockfish.init();
      this.availability.stockfishReady = true;
      this.availability.stockfishWarning = null;
    } catch {
      this.availability.stockfishReady = false;
      this.availability.stockfishWarning = STOCKFISH_LOAD_WARNING;
    }
    return this.getAvailability();
  }

  async switchMaiaModel(
    variant: MaiaModelVariant,
  ): Promise<EngineAvailability> {
    try {
      await this.maia.init(variant);
      this.availability.maiaReady = true;
      this.availability.maiaError = null;
    } catch {
      this.availability.maiaReady = false;
      this.availability.maiaError = MAIA_LOAD_ERROR;
    }
    return this.getAvailability();
  }

  async calibrateBlunderRate(
    games: NormalizedGame[],
    targetElo: number,
  ): Promise<BlunderProfile | null> {
    if (!this.availability.stockfishReady) return null;
    const jobs = buildCalibrationJobs(games);
    if (jobs.length === 0) return null;

    try {
      const cpLosses = await this.stockfish.calibrate(jobs, CALIBRATION_DEPTH);
      return summarizeBlunderCalibration(cpLosses, targetElo);
    } catch {
      return null;
    }
  }

  cancelCalibration(): void {
    this.stockfish.cancelCalibration();
  }

  async analyzePosition(
    fen: string,
    playedMoveUci: string | undefined,
    depth: number,
  ): Promise<StockfishPositionAnalysis | null> {
    if (!this.availability.stockfishReady || !this.stockfish.analyzePosition) {
      return null;
    }
    try {
      return await this.stockfish.analyzePosition(fen, playedMoveUci, depth);
    } catch {
      return null;
    }
  }

  async analyzeGame(
    jobs: StockfishGameAnalysisJob[],
    depth: number,
    onProgress?: (completed: number, total: number) => void,
  ): Promise<StockfishGameAnalysisPly[] | null> {
    if (!this.availability.stockfishReady || !this.stockfish.analyzeGame) {
      return null;
    }
    try {
      return await this.stockfish.analyzeGame(jobs, depth, onProgress);
    } catch {
      return null;
    }
  }

  cancelReview(): void {
    this.stockfish.cancelReview?.();
  }

  async pickMove(params: PickMoveParams): Promise<MoveDecision> {
    const parsed = parsePositionInput(params.positionInput);
    if (!parsed.ok) {
      throw new Error(parsed.error);
    }
    const pos = parsed.position;

    if (!this.availability.maiaReady) {
      throw new Error(MAIA_LOAD_ERROR);
    }

    const { profile, temperature } = params;
    const thinkDelayMs = sampleThinkDelayMs(
      profile.clock,
      Math.max(1, pos.ply + 1),
      this.rng,
    );

    // Direct low-piece endgame takeover when Stockfish is available.
    const lowPieceCheck = shouldUseEndgameTakeover(
      pos.pieceCount,
      null,
      profile.targetElo,
    );
    if (lowPieceCheck.takeover && this.availability.stockfishReady) {
      const skillLevel = eloToSkillLevel(profile.targetElo);
      const endgameMove = await this.stockfish.pickEndgameMove(
        pos.fen,
        skillLevel,
        LIVE_EVAL_DEPTH,
      );
      if (endgameMove) {
        return {
          uci: endgameMove,
          source: "Endgame Stockfish",
          thinkDelayMs,
          candidates: [
            {
              uci: endgameMove,
              probability: 1,
              maiaProbability: 0,
              openingProbability: null,
              cpLoss: 0,
            },
          ],
        };
      }
    }

    const maiaProbs = await this.maia.predict(
      pos.fen,
      profile.targetElo,
      pos.priorMovesUci.length > 0 ? pos.priorMovesUci : undefined,
    );

    const rawNode = profile.openingTree[pos.turn][pos.fen4];
    const adjustedNode = applySessionAntiRepeat(
      rawNode,
      pos.turn,
      pos.fen4,
      this.sessionHistory,
    );
    const blended = blendOpeningWithMaia(
      adjustedNode,
      maiaProbs,
      pos.ply,
      profile.targetElo,
    );
    const workingBase = blended.usedOpeningTree
      ? blended.probabilities
      : applyStyleNudge(pos.fen, pos.ply, blended.probabilities, profile.style)
          .probabilities;

    let workingProbs = workingBase;
    let cpLossByUci: Record<string, number> = {};

    if (this.availability.stockfishReady) {
      const topCandidates = Object.entries(workingProbs)
        .sort((a, b) => b[1] - a[1])
        .slice(0, LIVE_TOP_CANDIDATES)
        .map(([uci]) => uci);

      try {
        const sfEval = await this.stockfish.evaluateCandidates(
          pos.fen,
          topCandidates,
          LIVE_EVAL_DEPTH,
        );

        const mateCheck = shouldUseEndgameTakeover(
          pos.pieceCount,
          sfEval.forcedMateIn,
          profile.targetElo,
        );
        if (mateCheck.takeover) {
          let endgameMove: string | null = null;
          if (mateCheck.enforceForcedMate && sfEval.bestMove) {
            endgameMove = sfEval.bestMove;
          } else {
            endgameMove = await this.stockfish.pickEndgameMove(
              pos.fen,
              eloToSkillLevel(profile.targetElo),
              LIVE_EVAL_DEPTH,
            );
          }

          if (endgameMove) {
            return {
              uci: endgameMove,
              source: "Endgame Stockfish",
              thinkDelayMs,
              candidates: [
                {
                  uci: endgameMove,
                  probability: 1,
                  maiaProbability: maiaProbs[endgameMove] ?? 0,
                  openingProbability:
                    blended.openingProbabilities?.[endgameMove] ?? null,
                  cpLoss: 0,
                },
              ],
            };
          }
        }

        const filtered = applySoftFilter(
          workingProbs,
          sfEval.evalCpByUci,
          sfEval.bestScoreCp,
          profile.blunder,
        );
        workingProbs = filtered.probabilities;
        cpLossByUci = filtered.cpLossByUci;
      } catch {
        // If Stockfish fails mid-session, continue without guardrail.
        this.availability.stockfishReady = false;
        this.availability.stockfishWarning = STOCKFISH_LOAD_WARNING;
      }
    }

    const sampled = sampleWithTemperature(workingProbs, temperature, this.rng);

    if (blended.usedOpeningTree) {
      this.sessionHistory = recordSessionMove(
        this.sessionHistory,
        pos.turn,
        pos.fen4,
        sampled.uci,
      );
    }

    const source: MoveSource = blended.usedOpeningTree
      ? "Opening + Maia"
      : "Maia + Guardrail";

    const candidates: CandidateScore[] = Object.entries(
      sampled.scaledProbabilities,
    )
      .sort((a, b) => b[1] - a[1])
      .slice(0, LIVE_TOP_CANDIDATES)
      .map(([uci, probability]) => ({
        uci,
        probability,
        maiaProbability: maiaProbs[uci] ?? 0,
        openingProbability: blended.openingProbabilities?.[uci] ?? null,
        cpLoss: cpLossByUci[uci] ?? null,
      }));

    return {
      uci: sampled.uci,
      source,
      thinkDelayMs,
      candidates,
    };
  }

  dispose(): void {
    this.maia.dispose();
    this.stockfish.dispose();
  }
}

class WorkerMaiaBackend implements MaiaBackend {
  private worker: Worker | null = null;
  private provider: MaiaWebProvider | null = null;
  private loraActive = false;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (res: MaiaWorkerResponse) => void; reject: (err: Error) => void }
  >();

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(
        new URL("../../workers/maia.worker.ts", import.meta.url),
        { type: "module" },
      );
      this.worker.onmessage = (event: MessageEvent<MaiaWorkerResponse>) => {
        const msg = event.data;
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.type === "error") {
          entry.reject(new Error(msg.error));
        } else {
          entry.resolve(msg);
        }
      };
      this.worker.onerror = (err) => {
        const error = new Error(err.message || "Maia worker failed.");
        for (const [, entry] of this.pending) {
          entry.reject(error);
        }
        this.pending.clear();
      };
    }
    return this.worker;
  }

  private request(
    payload:
      | Omit<Extract<MaiaWorkerRequest, { type: "init" }>, "id">
      | Omit<Extract<MaiaWorkerRequest, { type: "setAdapter" }>, "id">
      | Omit<Extract<MaiaWorkerRequest, { type: "predict" }>, "id">,
    transfer?: Transferable[],
  ): Promise<MaiaWorkerResponse> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, ...payload } as MaiaWorkerRequest, transfer ?? []);
    });
  }

  getProvider(): MaiaWebProvider | null {
    return this.provider;
  }

  isLoraActive(): boolean {
    return this.loraActive;
  }

  async init(variant: MaiaModelVariant): Promise<void> {
    const urls = resolveAssetUrls();
    const res = await this.request({
      type: "init",
      variant,
      modelUrl: urls.maiaModelUrl(variant),
      loraModelUrl: urls.loraModelUrl,
      ortWasmPath: urls.ortWasmPath,
    });
    if (res.type !== "ready") {
      throw new Error("Unexpected Maia worker response.");
    }
    this.provider = res.provider;
    this.loraActive = res.loraActive;
  }

  async setAdapter(adapterBytes: ArrayBuffer | null): Promise<boolean> {
    const transfer = adapterBytes ? [adapterBytes] : [];
    const res = await this.request(
      {
        type: "setAdapter",
        adapterBytes,
      },
      transfer,
    );
    if (res.type !== "adapter") {
      throw new Error("Unexpected Maia worker adapter response.");
    }
    this.loraActive = res.loraActive;
    this.provider = res.provider;
    return res.loraActive;
  }

  async predict(
    fen: string,
    selfElo: number,
    priorMoves?: string[],
  ): Promise<Record<string, number>> {
    const res = await this.request({
      type: "predict",
      fen,
      selfElo,
      priorMoves,
    });
    if (res.type !== "prediction") {
      throw new Error("Unexpected Maia worker prediction response.");
    }
    return res.moves;
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.pending.clear();
  }
}

type OmitId<T> = T extends unknown ? Omit<T, "id"> : never;

class WorkerStockfishBackend implements StockfishBackend {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<
    number,
    {
      resolve: (res: StockfishWorkerResponse) => void;
      reject: (err: Error) => void;
    }
  >();
  private progressListeners = new Map<
    number,
    (completed: number, total: number) => void
  >();

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(
        new URL("../../workers/stockfish.worker.ts", import.meta.url),
        { type: "module" },
      );
      this.worker.onmessage = (
        event: MessageEvent<StockfishWorkerResponse>,
      ) => {
        const msg = event.data;
        if (msg.type === "reviewProgress") {
          try {
            this.progressListeners.get(msg.id)?.(msg.completed, msg.total);
          } catch {
            // A progress listener must not drop the in-flight analysis result.
          }
          return;
        }
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.type === "error") {
          entry.reject(new Error(msg.error));
        } else {
          entry.resolve(msg);
        }
      };
      this.worker.onerror = (err) => {
        const error = new Error(err.message || "Stockfish worker failed.");
        for (const [, entry] of this.pending) {
          entry.reject(error);
        }
        this.pending.clear();
        this.progressListeners.clear();
      };
    }
    return this.worker;
  }

  private request(
    payload: OmitId<StockfishWorkerRequest>,
  ): Promise<StockfishWorkerResponse> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, ...payload } as StockfishWorkerRequest);
    });
  }

  async init(): Promise<void> {
    const urls = resolveAssetUrls();
    const res = await this.request({
      type: "init",
      jsUrl: urls.stockfishJsUrl,
      wasmUrl: urls.stockfishWasmUrl,
    });
    if (res.type !== "ready") {
      throw new Error("Unexpected Stockfish worker response.");
    }
  }

  async evaluateCandidates(
    fen: string,
    candidates: string[],
    depth: number,
  ): Promise<StockfishCandidateEvalResult> {
    const res = await this.request({
      type: "evaluateCandidates",
      fen,
      candidates,
      depth,
    });
    if (res.type !== "candidatesEvaluated") {
      throw new Error("Unexpected Stockfish evaluation response.");
    }
    return res.result;
  }

  async pickEndgameMove(
    fen: string,
    skillLevel: number,
    depth: number,
  ): Promise<string | null> {
    const res = await this.request({
      type: "pickEndgameMove",
      fen,
      skillLevel,
      depth,
    });
    if (res.type !== "endgameMove") {
      throw new Error("Unexpected Stockfish endgame response.");
    }
    return res.bestMove;
  }

  async calibrate(
    jobs: StockfishCalibrationJob[],
    depth: number,
  ): Promise<number[]> {
    const res = await this.request({
      type: "calibrate",
      jobs,
      depth,
    });
    if (res.type !== "calibrationComplete") {
      throw new Error("Unexpected Stockfish calibration response.");
    }
    return res.cpLosses;
  }

  cancelCalibration(): void {
    if (!this.worker) return;
    this.worker.postMessage({
      id: this.nextId++,
      type: "cancelCalibration",
    } satisfies StockfishWorkerRequest);
  }

  async analyzePosition(
    fen: string,
    playedMoveUci: string | undefined,
    depth: number,
  ): Promise<StockfishPositionAnalysis> {
    const res = await this.request(
      playedMoveUci
        ? { type: "analyzePosition", fen, playedMoveUci, depth }
        : { type: "analyzePosition", fen, depth },
    );
    if (res.type !== "positionAnalyzed") {
      throw new Error("Unexpected Stockfish position analysis response.");
    }
    return res.result;
  }

  async analyzeGame(
    jobs: StockfishGameAnalysisJob[],
    depth: number,
    onProgress?: (completed: number, total: number) => void,
  ): Promise<StockfishGameAnalysisPly[] | null> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    if (onProgress) {
      this.progressListeners.set(id, onProgress);
    }

    try {
      const res = await new Promise<StockfishWorkerResponse>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        worker.postMessage({
          id,
          type: "analyzeGame",
          jobs,
          depth,
        } satisfies StockfishWorkerRequest);
      });

      if (res.type === "reviewCancelled") return null;
      if (res.type !== "gameAnalyzed") {
        throw new Error("Unexpected Stockfish game analysis response.");
      }
      return res.results;
    } finally {
      this.progressListeners.delete(id);
    }
  }

  cancelReview(): void {
    if (!this.worker) return;
    this.worker.postMessage({
      id: this.nextId++,
      type: "cancelReview",
    } satisfies StockfishWorkerRequest);
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.pending.clear();
    this.progressListeners.clear();
  }
}

export function createBrowserPersonaEngine(): PersonaEngineController {
  return new PersonaEngineController({
    maia: new WorkerMaiaBackend(),
    stockfish: new WorkerStockfishBackend(),
  });
}
