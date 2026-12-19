import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { NodeStockfishEngine } from "@/lib/bench/stockfish-node";
import {
  CURATED_FEATURED_ROSTER,
  type FeaturedRosterSeedEntry,
} from "@/lib/cache/featured-roster";
import { isSupabaseConfigured } from "@/lib/cache/supabase";
import {
  getCachedTwin,
  saveTwinSnapshot,
} from "@/lib/cache/twin-repository";
import { runIngestionStream } from "@/lib/ingestion/service";
import type { NormalizedGame } from "@/lib/ingestion/types";
import { buildCalibrationJobs } from "@/lib/persona/engine-client";
import {
  CALIBRATION_DEPTH,
  summarizeBlunderCalibration,
} from "@/lib/persona/guardrail";
import { buildPersonaProfile } from "@/lib/persona/profile";

function loadEnvLocal(): void {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!existsSync(envPath)) return;
  const content = readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

interface SeedCliOptions {
  limit: number;
  only: string | null;
  force: boolean;
  withStockfish: boolean;
  maxGames: number;
  concurrency: number;
}

function parseArgs(argv: string[]): SeedCliOptions {
  const opts: SeedCliOptions = {
    limit: CURATED_FEATURED_ROSTER.length,
    only: null,
    force: false,
    withStockfish: true,
    maxGames: 1000,
    concurrency: 3,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--limit" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[i + 1], 10);
      if (Number.isFinite(parsed) && parsed > 0) opts.limit = parsed;
      i += 1;
    } else if (arg === "--max-games" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[i + 1], 10);
      if (Number.isFinite(parsed) && parsed >= 100) opts.maxGames = parsed;
      i += 1;
    } else if (arg === "--concurrency" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[i + 1], 10);
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 6) {
        opts.concurrency = parsed;
      }
      i += 1;
    } else if (arg === "--only" && argv[i + 1]) {
      opts.only = argv[i + 1].trim().toLowerCase();
      i += 1;
    } else if (arg === "--force") {
      opts.force = true;
    } else if (arg === "--no-stockfish") {
      opts.withStockfish = false;
    }
  }
  return opts;
}

async function fetchPlayerGames(
  chesscomUsername: string,
  lichessUsername: string,
  maxGames: number,
): Promise<NormalizedGame[]> {
  const collected: NormalizedGame[] = [];
  const controller = new AbortController();

  for await (const event of runIngestionStream(
    {
      chesscomUsername: chesscomUsername || undefined,
      lichessUsername: lichessUsername || undefined,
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
      throw new Error(event.errors.join("; "));
    }
  }
  return collected.slice(0, maxGames);
}

async function seedOne(
  entry: FeaturedRosterSeedEntry,
  opts: SeedCliOptions,
  sfEngine: NodeStockfishEngine | null,
): Promise<"seeded" | "skipped" | "failed"> {
  const tag = `[#${entry.featuredRank} ${entry.label} (${entry.platform})]`;

  if (!opts.force) {
    const existing = await getCachedTwin(
      entry.chesscomUsername,
      entry.lichessUsername,
    );
    if (existing && existing.row.is_featured) {
      console.log(
        `${tag} already seeded (${existing.row.game_count} games), skipping.`,
      );
      return "skipped";
    }
  }

  try {
    const t0 = Date.now();
    const games = await fetchPlayerGames(
      entry.chesscomUsername,
      entry.lichessUsername,
      opts.maxGames,
    );
    const tFetch = ((Date.now() - t0) / 1000).toFixed(1);

    if (games.length < 100) {
      console.warn(`${tag} only ${games.length} qualifying games — skipping.`);
      return "failed";
    }

    const nowMs = Date.now();
    let profile = buildPersonaProfile(games, nowMs);

    const tCal0 = Date.now();
    if (sfEngine) {
      const jobs = buildCalibrationJobs(games);
      if (jobs.length > 0) {
        const cpLosses = await sfEngine.calibrate(jobs, CALIBRATION_DEPTH);
        const measured = summarizeBlunderCalibration(
          cpLosses,
          profile.targetElo,
        );
        profile = buildPersonaProfile(games, nowMs, measured);
      }
    }
    const tCal = ((Date.now() - tCal0) / 1000).toFixed(1);

    const lastGameAtMs = games.reduce(
      (max, g) => Math.max(max, g.playedAt),
      0,
    );

    const saved = await saveTwinSnapshot({
      chesscomUsername: entry.chesscomUsername,
      lichessUsername: entry.lichessUsername,
      displayName: entry.label,
      profile,
      lastGameAtMs: lastGameAtMs || nowMs,
      nowMs,
      featured: {
        isFeatured: true,
        featuredRank: entry.featuredRank,
        featuredTitle: entry.titleBadge,
        featuredTagline: entry.tagline,
        featuredPieceGlyph: entry.pieceGlyph,
      },
    });

    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    if (saved) {
      console.log(
        `${tag} seeded: ${games.length} games, Elo ${profile.targetElo}, blunder ${Math.round(profile.blunder.blunderRate * 100)}% (fetch ${tFetch}s, sf ${tCal}s, total ${elapsed}s)`,
      );
      return "seeded";
    }
    console.warn(`${tag} failed to save to Supabase.`);
    return "failed";
  } catch (err) {
    console.warn(
      `${tag} error:`,
      err instanceof Error ? err.message : String(err),
    );
    return "failed";
  }
}

async function main() {
  loadEnvLocal();

  if (!isSupabaseConfigured()) {
    console.error(
      "Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL) and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) in .env.local.",
    );
    process.exit(1);
  }

  const opts = parseArgs(process.argv.slice(2));
  const onlySet = opts.only
    ? new Set(
        opts.only
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
      )
    : null;

  const targets = CURATED_FEATURED_ROSTER.filter((entry) => {
    if (!onlySet) return true;
    return (
      onlySet.has(entry.label.toLowerCase()) ||
      onlySet.has(entry.chesscomUsername.toLowerCase()) ||
      onlySet.has(entry.lichessUsername.toLowerCase())
    );
  }).slice(0, opts.limit);

  console.log(
    `Seeding ${targets.length} featured twin(s) (maxGames=${opts.maxGames}, concurrency=${opts.concurrency}, stockfish=${opts.withStockfish ? "on" : "off"}, force=${opts.force})...`,
  );

  let cursor = 0;
  let succeeded = 0;
  let skipped = 0;
  let failed = 0;

  const workerCount = Math.min(opts.concurrency, Math.max(1, targets.length));
  const workers = Array.from({ length: workerCount }, async () => {
    let sfEngine: NodeStockfishEngine | null = null;
    if (opts.withStockfish) {
      sfEngine = new NodeStockfishEngine();
      await sfEngine.init();
    }
    try {
      while (cursor < targets.length) {
        const entry = targets[cursor];
        cursor += 1;
        const outcome = await seedOne(entry, opts, sfEngine);
        if (outcome === "seeded") succeeded += 1;
        else if (outcome === "skipped") skipped += 1;
        else failed += 1;
      }
    } finally {
      sfEngine?.dispose();
    }
  });

  await Promise.all(workers);

  console.log(
    `Done: ${succeeded} seeded, ${skipped} skipped, ${failed} failed.`,
  );
}

void main();
