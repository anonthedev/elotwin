import { connection, NextResponse } from "next/server";
import type { FeaturedTwinItem } from "@/lib/cache/featured-roster";
import { listFeaturedTwins } from "@/lib/cache/twin-repository";
import { FEATURED_TWINS } from "@/lib/game/featured-twins";
import { RATE_LIMIT_ERROR } from "@/lib/ingestion/messages";
import { enforceRateLimits } from "@/lib/security/guard";
import { clientIp, RATE_LIMITS } from "@/lib/security/rate-limit";

function fallbackFeaturedItems(): FeaturedTwinItem[] {
  return FEATURED_TWINS.map((preset, idx) => ({
    id: preset.id,
    label: preset.label,
    titleBadge: preset.titleBadge,
    pieceGlyph: preset.pieceGlyph,
    targetElo: Number.parseInt(preset.eloHint, 10) || 2000,
    eloHint: preset.eloHint,
    platform: preset.platform,
    platformLabel: preset.platformLabel,
    chesscomUsername: preset.chesscomUsername,
    lichessUsername: preset.lichessUsername,
    tagline: preset.tagline,
    featuredRank: idx + 1,
  }));
}

export async function GET(request: Request) {
  const ip = clientIp(request);
  const limited = await enforceRateLimits(
    [
      {
        bucket: `featured:ip:${ip}`,
        limit: RATE_LIMITS.featuredIp.limit,
        windowMs: RATE_LIMITS.featuredIp.windowMs,
      },
    ],
    { error: RATE_LIMIT_ERROR },
  );
  if (limited) return limited;

  await connection();
  try {
    const seeded = await listFeaturedTwins();
    if (seeded && seeded.length > 0) {
      return NextResponse.json(
        { source: "supabase", twins: seeded },
        {
          headers: {
            "Cache-Control":
              "public, s-maxage=300, stale-while-revalidate=3600",
          },
        },
      );
    }
  } catch (err) {
    console.warn("[EloTwin] Featured twins query failed, using fallback:", err);
  }

  return NextResponse.json({
    source: "fallback",
    twins: fallbackFeaturedItems(),
  });
}
