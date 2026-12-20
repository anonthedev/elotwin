import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isSupabaseConfigured } from "@/lib/cache/supabase";
import { getSupabaseAdmin } from "@/lib/cache/supabase";
import { runIngestionStream } from "@/lib/ingestion/service";
import type { NormalizedGame } from "@/lib/ingestion/types";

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

interface FeaturedRow {
  twin_key: string;
  display_name: string;
  chesscom_username: string | null;
  lichess_username: string | null;
  game_count: number;
  target_elo: number;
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

function cacheFileName(chesscom: string, lichess: string): string | null {
  if (chesscom && !lichess) return `cc_${chesscom.toLowerCase()}.json`;
  if (lichess && !chesscom) return `li_${lichess.toLowerCase()}.json`;
  return null;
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

  const outDir = path.resolve(process.cwd(), ".cache/lora/games");
  mkdirSync(outDir, { recursive: true });
  const benchDir = path.resolve(process.cwd(), ".cache/bench");

  for (const row of data) {
    const chesscom = row.chesscom_username ?? "";
    const lichess = row.lichess_username ?? "";
    const outPath = path.join(outDir, `${row.twin_key.replace(/[^a-z0-9_-]+/gi, "_")}.json`);
    if (existsSync(outPath)) {
      console.log(`skip existing ${row.display_name}`);
      continue;
    }

    const benchName = cacheFileName(chesscom, lichess);
    const benchPath = benchName ? path.join(benchDir, benchName) : null;
    let games: NormalizedGame[] | null = null;
    if (benchPath && existsSync(benchPath)) {
      const parsed = JSON.parse(readFileSync(benchPath, "utf8")) as
        | NormalizedGame[]
        | { games?: NormalizedGame[] };
      games = Array.isArray(parsed) ? parsed : (parsed.games ?? null);
      if (games) {
        console.log(`reuse bench cache ${row.display_name} (${games.length} games)`);
      }
    }

    if (!games) {
      const maxGames = Math.max(100, row.game_count || 1000);
      console.log(`fetch ${row.display_name} maxGames=${maxGames}`);
      games = await fetchPlayerGames(chesscom, lichess, maxGames);
    }

    if (games.length < 100) {
      console.warn(`skip ${row.display_name}: only ${games.length} games`);
      continue;
    }

    writeFileSync(
      outPath,
      JSON.stringify({
        twinKey: row.twin_key,
        displayName: row.display_name,
        chesscomUsername: chesscom,
        lichessUsername: lichess,
        targetElo: row.target_elo,
        games,
      }),
    );
    console.log(`wrote ${row.display_name}: ${games.length} games`);
  }
}

void main();
