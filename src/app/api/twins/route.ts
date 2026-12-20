import { after, NextResponse } from "next/server";
import { runTwinDeltaSync } from "@/lib/cache/delta-sync";
import { isStaleForDeltaSync, isSyncLocked } from "@/lib/cache/keys";
import { isSupabaseConfigured } from "@/lib/cache/supabase";
import { hasLoraAdapter } from "@/lib/cache/lora-repository";
import { getCachedTwin, touchTwinAccess } from "@/lib/cache/twin-repository";
import { INVALID_USERNAME_ERROR, RATE_LIMIT_ERROR } from "@/lib/ingestion/messages";
import { enforceRateLimits } from "@/lib/security/guard";
import { parsePlatformHandle } from "@/lib/security/handles";
import { clientIp, consumeRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";

export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  const ip = clientIp(request);
  const limited = await enforceRateLimits(
    [
      {
        bucket: `twins-read:ip:${ip}`,
        limit: RATE_LIMITS.twinsReadIp.limit,
        windowMs: RATE_LIMITS.twinsReadIp.windowMs,
      },
    ],
    { hit: false, error: RATE_LIMIT_ERROR },
  );
  if (limited) return limited;

  const url = new URL(request.url);
  const chesscom = parsePlatformHandle(url.searchParams.get("chesscom") ?? "");
  const lichess = parsePlatformHandle(url.searchParams.get("lichess") ?? "");

  if (chesscom === null || lichess === null) {
    return NextResponse.json(
      { hit: false, error: INVALID_USERNAME_ERROR },
      { status: 400, headers: NO_STORE },
    );
  }

  if (!chesscom && !lichess) {
    return NextResponse.json(
      { hit: false, error: "Missing username query parameter." },
      { status: 400, headers: NO_STORE },
    );
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { hit: false, configured: false },
      { headers: NO_STORE },
    );
  }

  try {
    const cached = await getCachedTwin(chesscom, lichess);
    if (!cached) {
      return NextResponse.json(
        { hit: false, configured: true },
        { headers: NO_STORE },
      );
    }

    const nowMs = Date.now();
    const syncedAtMs = Date.parse(cached.row.synced_at);
    const lockUntilMs = cached.row.sync_locked_until
      ? Date.parse(cached.row.sync_locked_until)
      : null;
    const shouldDeltaSync =
      isStaleForDeltaSync(syncedAtMs, nowMs) &&
      !isSyncLocked(lockUntilMs, nowMs);
    const twinKey = cached.row.twin_key;
    const playCount = cached.row.play_count;

    try {
      after(async () => {
        try {
          const play = await consumeRateLimit(
            `play-count:${ip}:${twinKey}`,
            RATE_LIMITS.playCount.limit,
            RATE_LIMITS.playCount.windowMs,
          );
          await touchTwinAccess(twinKey, playCount, Date.now(), play.allowed);
          if (shouldDeltaSync) {
            await runTwinDeltaSync(
              cached.row,
              cached.profile.openingTree,
              Date.now(),
            );
          }
        } catch (err) {
          console.warn("[EloTwin] Background twin SWR task failed:", err);
        }
      });
    } catch (err) {
      console.warn("[EloTwin] Could not schedule twin SWR task:", err);
    }

    let loraAvailable = false;
    if (cached.row.is_featured) {
      try {
        loraAvailable = await hasLoraAdapter(chesscom, lichess);
      } catch (err) {
        console.warn("[EloTwin] LoRA adapter lookup failed:", err);
      }
    }

    const payload = {
      hit: true,
      configured: true,
      profile: cached.profile,
      meta: {
        twinKey: cached.row.twin_key,
        displayName: cached.row.display_name,
        chesscomUsername: cached.row.chesscom_username ?? "",
        lichessUsername: cached.row.lichess_username ?? "",
        gameCount: cached.row.game_count,
        syncedAt: cached.row.synced_at,
        lastGameAt: cached.row.last_game_at,
        isFeatured: cached.row.is_featured,
        deltaSyncScheduled: shouldDeltaSync,
        loraAvailable,
      },
    };

    // Return plain JSON and let the host compress the response. Setting
    // Content-Encoding here makes Vercel compress the already-gzipped body
    // again, so the browser unwraps one layer and fetch().json() fails.
    return NextResponse.json(payload, { headers: NO_STORE });
  } catch (err) {
    console.warn("[EloTwin] Twin cache lookup failed, falling back to live:", err);
    return NextResponse.json(
      { hit: false, configured: true },
      { headers: NO_STORE },
    );
  }
}

export function POST() {
  return NextResponse.json(
    {
      saved: false,
      error: "Twin profiles are saved by the server during ingestion.",
    },
    { status: 405, headers: { Allow: "GET", "Cache-Control": "no-store" } },
  );
}
