import { MIN_REQUIRED_GAMES } from "@/lib/ingestion/filter";
import type { NormalizedGame } from "@/lib/ingestion/types";
import { buildPersonaProfile } from "@/lib/persona/profile";
import { isSupabaseConfigured } from "./supabase";
import { saveTwinSnapshot } from "./twin-repository";

export async function persistIngestedTwin(params: {
  chesscomUsername: string;
  lichessUsername: string;
  games: NormalizedGame[];
  nowMs?: number;
}): Promise<boolean> {
  if (!isSupabaseConfigured()) return false;
  if (params.games.length < MIN_REQUIRED_GAMES) return false;

  const nowMs = params.nowMs ?? Date.now();
  const profile = buildPersonaProfile(params.games, nowMs);
  const lastGameAtMs = params.games.reduce(
    (max, game) => Math.max(max, game.playedAt),
    0,
  );

  return saveTwinSnapshot({
    chesscomUsername: params.chesscomUsername,
    lichessUsername: params.lichessUsername,
    profile,
    lastGameAtMs: lastGameAtMs || nowMs,
    nowMs,
  });
}
