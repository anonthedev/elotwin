import {
  recalibrateBlunderForElo,
  sanitizeMeasuredBlunderProfile,
} from "@/lib/persona/guardrail";
import type {
  BlunderProfile,
  ClockProfile,
  PersonaProfile,
  PlatformEloSummary,
  StyleProfile,
} from "@/lib/persona/types";
import type { FeaturedTwinItem } from "./featured-roster";
import {
  buildTwinKey,
  INACTIVE_CLEANUP_MS,
  OPENING_TREES_BUCKET,
  openingTreeStoragePath,
  SYNC_LOCK_MS,
} from "./keys";
import {
  compressOpeningTree,
  decompressOpeningTree,
} from "./opening-tree-codec";
import { getSupabaseAdmin } from "./supabase";

export interface TwinRow {
  twin_key: string;
  chesscom_username: string | null;
  lichess_username: string | null;
  display_name: string;
  target_elo: number;
  platform_elos: PlatformEloSummary;
  game_count: number;
  style_profile: StyleProfile;
  clock_profile: ClockProfile;
  blunder_profile: BlunderProfile;
  opening_tree_path: string;
  is_featured: boolean;
  featured_rank: number | null;
  featured_title: string | null;
  featured_tagline: string | null;
  featured_piece_glyph: string | null;
  play_count: number;
  last_game_at: string;
  synced_at: string;
  last_accessed_at: string;
  sync_locked_until: string | null;
  created_at: string;
  updated_at: string;
}

export interface CachedTwinRecord {
  row: TwinRow;
  profile: PersonaProfile;
}

export interface SaveTwinSnapshotParams {
  chesscomUsername: string;
  lichessUsername: string;
  displayName?: string;
  profile: PersonaProfile;
  lastGameAtMs: number;
  nowMs?: number;
  featured?: {
    isFeatured: boolean;
    featuredRank: number | null;
    featuredTitle: string | null;
    featuredTagline: string | null;
    featuredPieceGlyph: string | null;
  };
}

export async function hasCachedTwin(
  chesscomUsername: string,
  lichessUsername: string,
): Promise<boolean> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return false;

  const twinKey = buildTwinKey(chesscomUsername, lichessUsername);
  const { data, error } = await supabase
    .from("twins")
    .select("twin_key")
    .eq("twin_key", twinKey)
    .maybeSingle<{ twin_key: string }>();

  return !error && Boolean(data);
}

export async function getCachedTwin(
  chesscomUsername: string,
  lichessUsername: string,
): Promise<CachedTwinRecord | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return null;

  const twinKey = buildTwinKey(chesscomUsername, lichessUsername);
  const { data, error } = await supabase
    .from("twins")
    .select("*")
    .eq("twin_key", twinKey)
    .maybeSingle<TwinRow>();

  if (error || !data) return null;

  const { data: blob, error: downloadError } = await supabase.storage
    .from(OPENING_TREES_BUCKET)
    .download(data.opening_tree_path);

  if (downloadError || !blob) return null;

  try {
    const arrayBuffer = await blob.arrayBuffer();
    const openingTree = decompressOpeningTree(new Uint8Array(arrayBuffer));

    const profile: PersonaProfile = {
      targetElo: data.target_elo,
      platformElos: data.platform_elos,
      gameCount: data.game_count,
      openingTree,
      style: data.style_profile,
      blunder: data.blunder_profile,
      clock: data.clock_profile,
    };

    return { row: data, profile };
  } catch {
    return null;
  }
}

export async function saveTwinSnapshot(
  params: SaveTwinSnapshotParams,
): Promise<boolean> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return false;

  const chesscom = params.chesscomUsername.trim();
  const lichess = params.lichessUsername.trim();
  if (!chesscom && !lichess) return false;

  const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
  const lastGameIso = new Date(
    Number.isFinite(params.lastGameAtMs)
      ? params.lastGameAtMs
      : (params.nowMs ?? Date.now()),
  ).toISOString();

  const twinKey = buildTwinKey(chesscom, lichess);
  const storagePath = openingTreeStoragePath(twinKey);
  const compressed = compressOpeningTree(params.profile.openingTree);

  const { error: uploadError } = await supabase.storage
    .from(OPENING_TREES_BUCKET)
    .upload(storagePath, compressed, {
      contentType: "application/gzip",
      upsert: true,
    });

  if (uploadError) {
    console.warn("[EloTwin] Opening tree upload failed:", uploadError.message);
    return false;
  }

  // Preserve featured metadata and play_count when updating an existing twin
  // from a normal play session or delta sync.
  const { data: existing } = await supabase
    .from("twins")
    .select(
      "is_featured, featured_rank, featured_title, featured_tagline, featured_piece_glyph, play_count, blunder_profile",
    )
    .eq("twin_key", twinKey)
    .maybeSingle<{
      is_featured: boolean;
      featured_rank: number | null;
      featured_title: string | null;
      featured_tagline: string | null;
      featured_piece_glyph: string | null;
      play_count: number;
      blunder_profile: BlunderProfile | null;
    }>();

  const displayName =
    params.displayName?.trim() ||
    (chesscom && lichess ? `${chesscom} / ${lichess}` : chesscom || lichess);

  // Never downgrade an already-measured blunder profile to an unmeasured estimate,
  // and always keep Elo-derived guardrail knobs in sync with the current targetElo.
  const effectiveBlunder =
    !params.profile.blunder.isMeasured && existing?.blunder_profile?.isMeasured
      ? recalibrateBlunderForElo(
          existing.blunder_profile,
          params.profile.targetElo,
        )
      : recalibrateBlunderForElo(
          params.profile.blunder,
          params.profile.targetElo,
        );

  const rowPayload = {
    twin_key: twinKey,
    chesscom_username: chesscom || null,
    lichess_username: lichess || null,
    display_name: displayName,
    target_elo: Math.round(params.profile.targetElo),
    platform_elos: params.profile.platformElos,
    game_count: params.profile.gameCount,
    style_profile: params.profile.style,
    clock_profile: params.profile.clock,
    blunder_profile: effectiveBlunder,
    opening_tree_path: storagePath,
    is_featured: params.featured
      ? params.featured.isFeatured
      : (existing?.is_featured ?? false),
    featured_rank: params.featured
      ? params.featured.featuredRank
      : (existing?.featured_rank ?? null),
    featured_title: params.featured
      ? params.featured.featuredTitle
      : (existing?.featured_title ?? null),
    featured_tagline: params.featured
      ? params.featured.featuredTagline
      : (existing?.featured_tagline ?? null),
    featured_piece_glyph: params.featured
      ? params.featured.featuredPieceGlyph
      : (existing?.featured_piece_glyph ?? null),
    play_count: existing?.play_count ?? 0,
    last_game_at: lastGameIso,
    synced_at: nowIso,
    last_accessed_at: nowIso,
    sync_locked_until: null,
    updated_at: nowIso,
  };

  const { error: upsertError } = await supabase
    .from("twins")
    .upsert(rowPayload, { onConflict: "twin_key" });

  if (upsertError) {
    console.warn("[EloTwin] Twin metadata upsert failed:", upsertError.message);
    return false;
  }

  return true;
}

export async function updateTwinElos(
  twinKey: string,
  targetElo: number,
  platformElos: PlatformEloSummary,
  nowMs: number = Date.now(),
): Promise<boolean> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return false;

  const { data: existing } = await supabase
    .from("twins")
    .select("blunder_profile")
    .eq("twin_key", twinKey)
    .maybeSingle<{ blunder_profile: BlunderProfile | null }>();

  const roundedTargetElo = Math.round(targetElo);
  const nextBlunder = recalibrateBlunderForElo(
    existing?.blunder_profile,
    roundedTargetElo,
  );

  const { error } = await supabase
    .from("twins")
    .update({
      target_elo: roundedTargetElo,
      platform_elos: platformElos,
      blunder_profile: nextBlunder,
      updated_at: new Date(nowMs).toISOString(),
    })
    .eq("twin_key", twinKey);

  if (error) {
    console.warn("[EloTwin] Twin Elo update failed:", error.message);
    return false;
  }
  return true;
}

export async function touchTwinAccess(
  twinKey: string,
  currentPlayCount: number,
  nowMs: number = Date.now(),
  incrementPlayCount: boolean = true,
): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return;

  const nowIso = new Date(nowMs).toISOString();
  const patch: {
    last_accessed_at: string;
    updated_at: string;
    play_count?: number;
  } = {
    last_accessed_at: nowIso,
    updated_at: nowIso,
  };
  if (incrementPlayCount) {
    patch.play_count = Math.max(0, currentPlayCount) + 1;
  }
  await supabase.from("twins").update(patch).eq("twin_key", twinKey);
}

export async function acquireSyncLock(
  twinKey: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return false;

  const nowIso = new Date(nowMs).toISOString();
  const lockUntilIso = new Date(nowMs + SYNC_LOCK_MS).toISOString();

  const { data, error } = await supabase
    .from("twins")
    .update({ sync_locked_until: lockUntilIso })
    .eq("twin_key", twinKey)
    .or(`sync_locked_until.is.null,sync_locked_until.lt.${nowIso}`)
    .select("twin_key");

  if (error || !data) return false;
  return data.length > 0;
}

export async function releaseSyncLock(twinKey: string): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return;

  await supabase
    .from("twins")
    .update({ sync_locked_until: null })
    .eq("twin_key", twinKey);
}

export async function saveMeasuredBlunderProfile(
  chesscomUsername: string,
  lichessUsername: string,
  blunder: Pick<BlunderProfile, "blunderRate" | "acpl" | "sampleMoves">,
): Promise<boolean> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return false;

  const twinKey = buildTwinKey(chesscomUsername, lichessUsername);
  const { data: existing } = await supabase
    .from("twins")
    .select("blunder_profile, target_elo, is_featured")
    .eq("twin_key", twinKey)
    .maybeSingle<{
      blunder_profile: BlunderProfile | null;
      target_elo: number;
      is_featured: boolean;
    }>();

  // Featured blunder profiles come from the seed script. A client measurement
  // still applies for the current browser session, but it must not stick.
  if (!existing || existing.is_featured || existing.blunder_profile?.isMeasured) {
    return false;
  }

  const sanitized = sanitizeMeasuredBlunderProfile({
    blunderRate: blunder.blunderRate,
    acpl: blunder.acpl,
    sampleMoves: blunder.sampleMoves,
    targetElo: existing.target_elo,
  });
  if (!sanitized) return false;

  const { error } = await supabase
    .from("twins")
    .update({
      blunder_profile: sanitized,
      updated_at: new Date().toISOString(),
    })
    .eq("twin_key", twinKey);

  return !error;
}

function normalizeTitleBadge(
  raw: string | null,
): FeaturedTwinItem["titleBadge"] {
  if (
    raw === "GM" ||
    raw === "IM" ||
    raw === "WGM" ||
    raw === "FM" ||
    raw === "NM" ||
    raw === "CLUB"
  ) {
    return raw;
  }
  return "CLUB";
}

export async function listFeaturedTwins(): Promise<FeaturedTwinItem[] | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return null;

  const { data, error } = await supabase
    .from("twins")
    .select(
      "twin_key, chesscom_username, lichess_username, display_name, target_elo, game_count, play_count, featured_rank, featured_title, featured_tagline, featured_piece_glyph",
    )
    .eq("is_featured", true)
    .order("featured_rank", { ascending: true, nullsFirst: false })
    .order("play_count", { ascending: false })
    .returns<
      Array<{
        twin_key: string;
        chesscom_username: string | null;
        lichess_username: string | null;
        display_name: string;
        target_elo: number;
        game_count: number;
        play_count: number;
        featured_rank: number | null;
        featured_title: string | null;
        featured_tagline: string | null;
        featured_piece_glyph: string | null;
      }>
    >();

  if (error || !data) return null;

  return data.map((row, idx) => {
    const chesscom = row.chesscom_username ?? "";
    const lichess = row.lichess_username ?? "";
    const platform: "chesscom" | "lichess" = chesscom ? "chesscom" : "lichess";

    return {
      id: row.twin_key,
      label: row.display_name,
      titleBadge: normalizeTitleBadge(row.featured_title),
      pieceGlyph: row.featured_piece_glyph || "♔",
      targetElo: row.target_elo,
      eloHint: row.target_elo >= 2600 ? "2600+" : String(row.target_elo),
      platform,
      platformLabel: platform === "chesscom" ? "Chess.com" : "Lichess",
      chesscomUsername: chesscom,
      lichessUsername: lichess,
      tagline:
        row.featured_tagline ||
        `${row.game_count.toLocaleString()} cached games ready to play`,
      gameCount: row.game_count,
      playCount: row.play_count,
      featuredRank: row.featured_rank ?? idx + 100,
    };
  });
}

export async function deleteInactiveTwins(
  nowMs: number = Date.now(),
): Promise<{ deleted: number; skipped: boolean }> {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return { deleted: 0, skipped: true };
  }

  const cutoffIso = new Date(nowMs - INACTIVE_CLEANUP_MS).toISOString();
  const { data: staleRows, error: selectError } = await supabase
    .from("twins")
    .select("twin_key, opening_tree_path")
    .eq("is_featured", false)
    .lt("last_accessed_at", cutoffIso)
    .returns<Array<{ twin_key: string; opening_tree_path: string }>>();

  if (selectError || !staleRows || staleRows.length === 0) {
    return { deleted: 0, skipped: false };
  }

  const CLEANUP_BATCH_SIZE = 100;
  let totalDeleted = 0;

  for (let i = 0; i < staleRows.length; i += CLEANUP_BATCH_SIZE) {
    const chunk = staleRows.slice(i, i + CLEANUP_BATCH_SIZE);
    const paths = chunk
      .map((r) => r.opening_tree_path)
      .filter((p) => p.length > 0);
    if (paths.length > 0) {
      await supabase.storage.from(OPENING_TREES_BUCKET).remove(paths);
    }

    const keys = chunk.map((r) => r.twin_key);
    const { error: deleteError } = await supabase
      .from("twins")
      .delete()
      .in("twin_key", keys);

    if (deleteError) {
      throw new Error(`Failed to delete inactive twins: ${deleteError.message}`);
    }

    totalDeleted += keys.length;
  }

  return { deleted: totalDeleted, skipped: false };
}
