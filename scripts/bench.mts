import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Maia3 } from "maia3-js";
import {
  formatBenchTable,
  macroAverageSfSamples,
  macroAverageVariants,
  parseBenchCliArgs,
  VariantMetricsAccumulator,
} from "@/lib/bench/metrics";
import {
  extractEvalPositions,
  selectEvenlySpacedIndices,
  splitChronological,
} from "@/lib/bench/split";
import { NodeStockfishEngine } from "@/lib/bench/stockfish-node";
import type {
  ActiveBenchDevice,
  BenchDeviceOption,
  BenchPlayerSpec,
  BenchReport,
  PlayerBenchReport,
} from "@/lib/bench/types";
import { runIngestionStream } from "@/lib/ingestion/service";
import type { NormalizedGame } from "@/lib/ingestion/types";
import { buildCalibrationJobs } from "@/lib/persona/engine-client";
import {
  applySoftFilter,
  CALIBRATION_DEPTH,
  LIVE_EVAL_DEPTH,
  LIVE_TOP_CANDIDATES,
  summarizeBlunderCalibration,
} from "@/lib/persona/guardrail";
import { blendOpeningWithMaia } from "@/lib/persona/opening-tree";
import { STARTPOS_FEN } from "@/lib/persona/position";
import { buildPersonaProfile } from "@/lib/persona/profile";
import { applyStyleNudge } from "@/lib/persona/style";
import type { MaiaModelVariant } from "@/lib/persona/types";

const CACHE_DIR = path.resolve(process.cwd(), ".cache/bench");
const LOCAL_CUDNN_LIB_DIRS = [
  path.resolve(process.cwd(), ".cache/cudnn/nvidia/cudnn/lib"),
  path.resolve(process.cwd(), ".cache/cudnn/nvidia/cublas/lib"),
  path.resolve(process.cwd(), ".cache/cudnn/nvidia/cuda_nvrtc/lib"),
];

function ensureLocalCudaLibPath(device: BenchDeviceOption): void {
  if (device === "cpu" || process.platform !== "linux") return;
  if (process.env.ELOTWIN_CUDNN_REEXEC === "1") return;

  const existingDirs = LOCAL_CUDNN_LIB_DIRS.filter((dir) => fs.existsSync(dir));
  if (existingDirs.length === 0) return;

  // Ensure libcudnn.so symlink exists alongside libcudnn.so.9 for ORT dlopen.
  const cudnnDir = existingDirs[0];
  const cudnnSo = path.join(cudnnDir, "libcudnn.so");
  const cudnnSo9 = path.join(cudnnDir, "libcudnn.so.9");
  if (!fs.existsSync(cudnnSo) && fs.existsSync(cudnnSo9)) {
    try {
      fs.symlinkSync("libcudnn.so.9", cudnnSo);
    } catch {
      // Ignore symlink races.
    }
  }

  const currentLd = process.env.LD_LIBRARY_PATH ?? "";
  const currentEntries = currentLd.split(":").filter(Boolean);
  const missingDirs = existingDirs.filter((d) => !currentEntries.includes(d));
  if (missingDirs.length === 0) return;

  const nextLd = [...missingDirs, ...currentEntries].join(":");
  const res = spawnSync(
    process.execPath,
    [...process.execArgv, ...process.argv.slice(1)],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        LD_LIBRARY_PATH: nextLd,
        ELOTWIN_CUDNN_REEXEC: "1",
      },
    },
  );
  process.exit(res.status ?? 1);
}

async function initNodeMaia(
  variant: MaiaModelVariant,
  device: BenchDeviceOption,
  log: (msg: string) => void,
): Promise<{ maia: Maia3; activeDevice: ActiveBenchDevice }> {
  if (device === "auto" || device === "cuda") {
    const cudaMaia = new Maia3({
      variant,
      executionProviders: ["cuda"],
      maxBatchSize: 128,
    });
    try {
      await cudaMaia.load();
      // Probe 1 position to catch missing cuDNN / driver errors before running the sweep.
      await cudaMaia.predict({
        fen: STARTPOS_FEN,
        selfElo: 1500,
        oppoElo: 1500,
        topK: 1,
      });
      return { maia: cudaMaia, activeDevice: "cuda" };
    } catch (err) {
      await cudaMaia.close().catch(() => {});
      if (device === "cuda") {
        throw new Error(
          `CUDA requested (--device cuda) but failed to initialize: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      log(
        `CUDA unavailable (${err instanceof Error ? err.message.split("\n")[0] : String(err)}); falling back to CPU.`,
      );
    }
  }

  const cpuMaia = new Maia3({
    variant,
    executionProviders: ["cpu"],
  });
  await cpuMaia.load();
  return { maia: cpuMaia, activeDevice: "cpu" };
}

function loadEnvLocal(): void {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function cachePathForPlayer(player: BenchPlayerSpec): string {
  const parts: string[] = [];
  if (player.chesscomUsername) {
    parts.push(`cc_${player.chesscomUsername.toLowerCase()}`);
  }
  if (player.lichessUsername) {
    parts.push(`li_${player.lichessUsername.toLowerCase()}`);
  }
  const safeName = parts.join("__").replace(/[^a-z0-9_-]/gi, "_");
  return path.join(CACHE_DIR, `${safeName}.json`);
}

async function loadPlayerGames(
  player: BenchPlayerSpec,
  refresh: boolean,
  maxGames: number,
): Promise<NormalizedGame[]> {
  const filePath = cachePathForPlayer(player);
  if (!refresh && fs.existsSync(filePath)) {
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw) as NormalizedGame[];
  }

  const collected: NormalizedGame[] = [];
  const errors: string[] = [];
  const controller = new AbortController();

  for await (const event of runIngestionStream(
    {
      chesscomUsername: player.chesscomUsername,
      lichessUsername: player.lichessUsername,
    },
    { signal: controller.signal },
  )) {
    if (event.type === "initial" || event.type === "batch") {
      collected.push(...event.games);
      if (collected.length >= maxGames) {
        controller.abort();
        break;
      }
    } else if (event.type === "error") {
      errors.push(...event.errors);
    }
  }

  if (collected.length < 100) {
    throw new Error(
      errors.join("; ") ||
        `Not enough games loaded for ${player.label} (${collected.length})`,
    );
  }

  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(collected));
  return collected;
}

async function main(): Promise<void> {
  loadEnvLocal();
  const opts = parseBenchCliArgs(process.argv.slice(2));
  ensureLocalCudaLibPath(opts.device);

  const log = (msg: string) => {
    if (!opts.json) {
      process.stderr.write(`${msg}\n`);
    }
  };

  log(`Loading Maia-3 (${opts.model}) in Node ONNX runtime (device=${opts.device})...`);
  const { maia, activeDevice } = await initNodeMaia(opts.model, opts.device, log);
  log(`Maia-3 (${opts.model}) ready on ${activeDevice.toUpperCase()}.`);

  let stockfish: NodeStockfishEngine | null = null;
  if (opts.useStockfish) {
    log("Starting Node Stockfish lite engine...");
    stockfish = new NodeStockfishEngine();
    await stockfish.init();
  }

  const playerReports: PlayerBenchReport[] = [];

  try {
    for (const player of opts.players) {
      log(`\n[${player.label}] Loading games...`);
      let games: NormalizedGame[];
      try {
        games = await loadPlayerGames(player, opts.refresh, opts.maxGames);
      } catch (err) {
        log(
          `[${player.label}] Skipping: ${err instanceof Error ? err.message : String(err)}`,
        );
        continue;
      }

      const { trainGames, testGames, splitNowMs } = splitChronological(games, {
        maxGames: opts.maxGames,
      });

      let profile = buildPersonaProfile(trainGames, splitNowMs);

      if (stockfish) {
        const calibJobs = buildCalibrationJobs(
          [...trainGames].reverse(), // newest train games first
        );
        if (calibJobs.length > 0) {
          log(
            `[${player.label}] Calibrating blunder rate (${calibJobs.length} middlegame moves)...`,
          );
          const cpLosses = await stockfish.calibrate(
            calibJobs,
            CALIBRATION_DEPTH,
          );
          const measured = summarizeBlunderCalibration(
            cpLosses,
            profile.targetElo,
          );
          profile = buildPersonaProfile(trainGames, splitNowMs, measured);
        }
      }

      const positions = extractEvalPositions(testGames);
      log(
        `[${player.label}] Train=${trainGames.length}, Test=${testGames.length} (${positions.length} moves), Target Elo=${profile.targetElo}, Blunder=${Math.round(profile.blunder.blunderRate * 100)}%`,
      );

      const batchResults = await maia.predictBatch(
        positions.map((pos) => ({
          fen: pos.fen,
          selfElo: profile.targetElo,
          oppoElo: profile.targetElo,
          ...(pos.priorFens.length > 0 ? { priorFens: pos.priorFens } : {}),
        })),
        { topK: 0, onError: "collect" },
      );

      const stockAcc = new VariantMetricsAccumulator();
      const openStyleAcc = new VariantMetricsAccumulator();
      const fullAcc = stockfish ? new VariantMetricsAccumulator() : null;

      // Collect valid positions & precomputed Opening+Style distributions.
      const middlegameIndices: number[] = [];
      const prepared: Array<{
        posIdx: number;
        maiaProbs: Record<string, number>;
        openStyleProbs: Record<string, number>;
      } | null> = new Array(positions.length).fill(null);

      for (let i = 0; i < positions.length; i += 1) {
        const res = batchResults[i];
        if (!res || res instanceof Error) continue;

        const pos = positions[i];
        const maiaProbs: Record<string, number> = {};
        for (const [uci, prob] of res.moves.entries()) {
          maiaProbs[uci] = prob;
        }

        const treeNode = profile.openingTree[pos.turn][pos.fen4] ?? null;
        const blended = blendOpeningWithMaia(
          treeNode,
          maiaProbs,
          pos.ply,
          profile.targetElo,
        );
        const openStyleProbs = blended.usedOpeningTree
          ? blended.probabilities
          : applyStyleNudge(
              pos.fen,
              pos.ply,
              blended.probabilities,
              profile.style,
            ).probabilities;

        prepared[i] = {
          posIdx: i,
          maiaProbs,
          openStyleProbs,
        };

        stockAcc.record(pos.phase, maiaProbs, pos.actualUci);
        openStyleAcc.record(pos.phase, openStyleProbs, pos.actualUci);

        if (pos.phase === "middlegame") {
          middlegameIndices.push(i);
        }
      }

      let sfSampledPositions = 0;
      const sfSampleStockAcc = stockfish ? new VariantMetricsAccumulator() : null;
      const sfSampleOpenStyleAcc = stockfish
        ? new VariantMetricsAccumulator()
        : null;
      const sfSampleFullAcc = stockfish ? new VariantMetricsAccumulator() : null;

      if (stockfish && fullAcc && sfSampleStockAcc && sfSampleOpenStyleAcc && sfSampleFullAcc) {
        const sampledSet = new Set(
          selectEvenlySpacedIndices(
            middlegameIndices.length,
            opts.sfPositions,
          ).map((idx) => middlegameIndices[idx]),
        );
        sfSampledPositions = sampledSet.size;
        log(
          `[${player.label}] Running Stockfish depth-${LIVE_EVAL_DEPTH} guardrail on ${sfSampledPositions} Move 11+ positions...`,
        );

        for (let i = 0; i < positions.length; i += 1) {
          const item = prepared[i];
          if (!item) continue;
          const pos = positions[i];

          if (sampledSet.has(i)) {
            const topCandidates = Object.entries(item.openStyleProbs)
              .sort((a, b) => b[1] - a[1])
              .slice(0, LIVE_TOP_CANDIDATES)
              .map(([uci]) => uci);
            const sfEval = await stockfish.evaluateCandidates(
              pos.fen,
              topCandidates,
              LIVE_EVAL_DEPTH,
            );
            const filtered = applySoftFilter(
              item.openStyleProbs,
              sfEval.evalCpByUci,
              sfEval.bestScoreCp,
              profile.blunder,
            );
            fullAcc.record(pos.phase, filtered.probabilities, pos.actualUci);
            sfSampleStockAcc.record(pos.phase, item.maiaProbs, pos.actualUci);
            sfSampleOpenStyleAcc.record(
              pos.phase,
              item.openStyleProbs,
              pos.actualUci,
            );
            sfSampleFullAcc.record(
              pos.phase,
              filtered.probabilities,
              pos.actualUci,
            );
          } else {
            fullAcc.record(pos.phase, item.openStyleProbs, pos.actualUci);
          }
        }
      }

      playerReports.push({
        label: player.label,
        targetElo: profile.targetElo,
        trainGames: trainGames.length,
        testGames: testGames.length,
        blunderRate: profile.blunder.blunderRate,
        stockMaia: stockAcc.summarize(),
        openingStyle: openStyleAcc.summarize(),
        fullEloTwin: fullAcc ? fullAcc.summarize() : null,
        sfSampledPositions,
        sfSample:
          sfSampleStockAcc &&
          sfSampleOpenStyleAcc &&
          sfSampleFullAcc &&
          sfSampledPositions > 0
            ? {
                stockMaia: sfSampleStockAcc.summarize().middlegame,
                openingStyle: sfSampleOpenStyleAcc.summarize().middlegame,
                fullEloTwin: sfSampleFullAcc.summarize().middlegame,
              }
            : null,
      });
    }
  } finally {
    await maia.close().catch(() => {});
    stockfish?.dispose();
  }

  const fullReports = playerReports
    .map((p) => p.fullEloTwin)
    .filter((r): r is NonNullable<typeof r> => r !== null);
  const sfSamples = playerReports
    .map((p) => p.sfSample ?? null)
    .filter((s): s is NonNullable<typeof s> => s !== null);

  const report: BenchReport = {
    model: opts.model,
    device: activeDevice,
    useStockfish: opts.useStockfish,
    maxGames: opts.maxGames,
    players: playerReports,
    aggregate: {
      stockMaia: macroAverageVariants(playerReports.map((p) => p.stockMaia)),
      openingStyle: macroAverageVariants(
        playerReports.map((p) => p.openingStyle),
      ),
      fullEloTwin:
        fullReports.length > 0 ? macroAverageVariants(fullReports) : null,
      sfSample: macroAverageSfSamples(sfSamples),
    },
  };

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`\n${formatBenchTable(report)}\n`);
  }
}

main().catch((err) => {
  process.stderr.write(
    `Benchmark failed: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exitCode = 1;
});
