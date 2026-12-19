import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import path from "node:path";
import type {
  StockfishCalibrationJob,
  StockfishCandidateEvalResult,
} from "@/workers/stockfish.worker";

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
  const scoresByFirstPvMove: Record<string, number> = {};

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

    if (!scoreMatch) continue;

    const scoreType = scoreMatch[1];
    const scoreValue = Number.parseInt(scoreMatch[2], 10);
    const cp = scoreType === "mate" ? mateToCp(scoreValue) : scoreValue;

    if (pvMatch) {
      scoresByFirstPvMove[pvMatch[1]] = cp;
    }

    if (multiPv === 1 && depth >= highestDepth) {
      highestDepth = depth;
      bestScoreCp = cp;
      forcedMateIn = scoreType === "mate" ? scoreValue : null;
    }
  }

  return { bestMove, bestScoreCp, forcedMateIn, scoresByFirstPvMove };
}

export class NodeStockfishEngine {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private listeners: Array<(line: string) => void> = [];
  private buffer = "";

  async init(): Promise<void> {
    if (this.proc) return;
    const scriptPath = path.resolve(
      process.cwd(),
      "node_modules/stockfish/bin/stockfish-19-lite-single.js",
    );
    const proc = spawn(process.execPath, [scriptPath], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc = proc;

    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
      const lines = this.buffer.split(/\r?\n/);
      this.buffer = lines.pop() ?? "";
      for (const line of lines) {
        for (const listener of [...this.listeners]) {
          listener(line);
        }
      }
    });

    const uciWait = this.waitFor((line) => line.trim() === "uciok");
    this.send("uci");
    await uciWait;
    await this.ensureReady();
  }

  private send(cmd: string): void {
    this.proc?.stdin.write(`${cmd}\n`);
  }

  private waitFor(predicate: (line: string) => boolean): Promise<string[]> {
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

  private async ensureReady(): Promise<void> {
    const wait = this.waitFor((line) => line.trim() === "readyok");
    this.send("isready");
    await wait;
  }

  private async runSearch(
    fen: string,
    goArgs: string,
    multiPv = 1,
  ): Promise<string[]> {
    this.send("setoption name Skill Level value 20");
    this.send(`setoption name MultiPV value ${multiPv}`);
    await this.ensureReady();
    this.send(`position fen ${fen}`);
    const wait = this.waitFor((line) => line.startsWith("bestmove "));
    this.send(`go ${goArgs}`);
    return await wait;
  }

  async evaluateCandidates(
    fen: string,
    candidates: string[],
    depth: number,
  ): Promise<StockfishCandidateEvalResult> {
    const bestLines = await this.runSearch(fen, `depth ${depth}`, 1);
    const bestParsed = parseSearchOutput(bestLines);
    const evalCpByUci: Record<string, number> = {
      ...bestParsed.scoresByFirstPvMove,
    };

    if (candidates.length > 0) {
      const candLines = await this.runSearch(
        fen,
        `depth ${depth} searchmoves ${candidates.join(" ")}`,
        candidates.length,
      );
      const candParsed = parseSearchOutput(candLines);
      Object.assign(evalCpByUci, candParsed.scoresByFirstPvMove);
    }

    return {
      bestScoreCp: bestParsed.bestScoreCp,
      bestMove: bestParsed.bestMove,
      forcedMateIn: bestParsed.forcedMateIn,
      evalCpByUci,
    };
  }

  async calibrate(
    jobs: StockfishCalibrationJob[],
    depth: number,
  ): Promise<number[]> {
    const cpLosses: number[] = [];
    for (const job of jobs) {
      const bestLines = await this.runSearch(job.fen, `depth ${depth}`, 1);
      const bestParsed = parseSearchOutput(bestLines);
      if (bestParsed.bestMove === job.playedMoveUci) {
        cpLosses.push(0);
        continue;
      }
      const moveLines = await this.runSearch(
        job.fen,
        `depth ${depth} searchmoves ${job.playedMoveUci}`,
        1,
      );
      const moveParsed = parseSearchOutput(moveLines);
      cpLosses.push(
        Math.max(0, bestParsed.bestScoreCp - moveParsed.bestScoreCp),
      );
    }
    return cpLosses;
  }

  dispose(): void {
    if (!this.proc) return;
    try {
      this.send("quit");
    } catch {
      // Ignore stdin close errors.
    }
    this.proc.kill();
    this.proc = null;
    this.listeners = [];
  }
}
