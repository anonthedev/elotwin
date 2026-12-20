import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getSupabaseAdmin, isSupabaseConfigured } from "@/lib/cache/supabase";
import { updateTwinElos } from "@/lib/cache/twin-repository";
import { runIngestionStream } from "@/lib/ingestion/service";
import type { NormalizedGame } from "@/lib/ingestion/types";
import {
  computePlatformElos,
  computeTargetElo,
} from "@/lib/persona/elo";

function loadEnvLocal(): void {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!existsSync(envPath)) return;
  for (const rawLine of readFileSync(envPath, "utf8").split(/\r?\n/)) {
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
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}

interface FeaturedRow {
  twin_key: string;
  display_name: string;
  chesscom_username: string | null;
  lichess_username: string | null;
  game_count: number;
  target_elo: number;
}

function cachePathForTwin(twinKey: string): string {
  const safe = twinKey
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gi, "_");
  return path.resolve(process.cwd(), ".cache/lora/games", `${safe}.json`);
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

function loadCachedGames(twinKey: string): NormalizedGame[] | null {
  const filePath = cachePathForTwin(twinKey);
  if (!existsSync(filePath)) return null;
  const parsed = JSON.parse(readFileSync(filePath, "utf8")) as
    | NormalizedGame[]
    | { games?: NormalizedGame[] };
  if (Array.isArray(parsed)) return parsed;
  return parsed.games ?? null;
}

async function main() {
  loadEnvLocal();
  if (!isSupabaseConfigured()) {
    throw new Error("Supabase is not configured.");
  }
  const supabase = getSupabaseAdmin();
  if (!supabase) throw new Error("Supabase admin client unavailable.");

  const { data, error } = await supabase
    .from("twins")
    .select(
      "twin_key, display_name, chesscom_username, lichess_username, game_count, target_elo",
    )
    .eq("is_featured", true)
    .order("featured_rank", { ascending: true })
    .returns<FeaturedRow[]>();
  if (error || !data) {
    throw new Error(error?.message ?? "Could not list featured twins.");
  }

  let updated = 0;
  for (const row of data) {
    const chesscom = row.chesscom_username ?? "";
    const lichess = row.lichess_username ?? "";
    let games = loadCachedGames(row.twin_key);
    if (!games || games.length < 25) {
      console.log(`fetch ${row.display_name}`);
      games = await fetchPlayerGames(
        chesscom,
        lichess,
        Math.max(100, row.game_count || 1000),
      );
    }

    const targetElo = computeTargetElo(games);
    const platformElos = computePlatformElos(games);
    const saved = await updateTwinElos(row.twin_key, targetElo, platformElos);
    if (!saved) {
      console.warn(`failed ${row.display_name}`);
      continue;
    }
    const cacheFile = cachePathForTwin(row.twin_key);
    if (existsSync(cacheFile)) {
      const parsed = JSON.parse(readFileSync(cacheFile, "utf8")) as Record<
        string,
        unknown
      >;
      if (!Array.isArray(parsed) && parsed && typeof parsed === "object") {
        parsed.targetElo = targetElo;
        writeFileSync(cacheFile, JSON.stringify(parsed));
      }
    }
    updated += 1;
    console.log(
      `${row.display_name}: ${row.target_elo} -> ${targetElo} (chesscom ${platformElos.chesscom ?? "-"}, lichess ${platformElos.lichess ?? "-"}, games ${games.length})`,
    );
  }

  console.log(`updated ${updated}/${data.length} featured twins`);
}

void main();
