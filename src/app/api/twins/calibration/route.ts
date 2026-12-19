import { NextResponse } from "next/server";
import { isSupabaseConfigured } from "@/lib/cache/supabase";
import { saveMeasuredBlunderProfile } from "@/lib/cache/twin-repository";
import {
  INVALID_USERNAME_ERROR,
  RATE_LIMIT_ERROR,
} from "@/lib/ingestion/messages";
import { sanitizeMeasuredBlunderProfile } from "@/lib/persona/guardrail";
import { enforceRateLimits } from "@/lib/security/guard";
import { handlePairKey, parsePlatformHandle } from "@/lib/security/handles";
import { clientIp, RATE_LIMITS } from "@/lib/security/rate-limit";
import { readJsonObject } from "@/lib/security/read-json";

const MAX_BODY_BYTES = 4_096;
const NO_STORE = { "Cache-Control": "no-store" };

export async function PATCH(request: Request) {
  const ip = clientIp(request);
  const limited = await enforceRateLimits(
    [
      {
        bucket: `calibration:ip:${ip}`,
        limit: RATE_LIMITS.calibrationIp.limit,
        windowMs: RATE_LIMITS.calibrationIp.windowMs,
      },
    ],
    { updated: false, error: RATE_LIMIT_ERROR },
  );
  if (limited) return limited;

  const body = await readJsonObject(request, MAX_BODY_BYTES);
  if (!body.ok) {
    return NextResponse.json(
      { updated: false, error: body.error },
      { status: body.status, headers: NO_STORE },
    );
  }

  const chesscom = parsePlatformHandle(body.value.chesscomUsername);
  const lichess = parsePlatformHandle(body.value.lichessUsername);
  if (chesscom === null || lichess === null) {
    return NextResponse.json(
      { updated: false, error: INVALID_USERNAME_ERROR },
      { status: 400, headers: NO_STORE },
    );
  }
  if (!chesscom && !lichess) {
    return NextResponse.json(
      { updated: false, error: "Invalid calibration payload." },
      { status: 400, headers: NO_STORE },
    );
  }

  const measured = readMeasuredFields(body.value.blunder);
  if (!measured) {
    return NextResponse.json(
      { updated: false, error: "Invalid calibration payload." },
      { status: 400, headers: NO_STORE },
    );
  }

  // Shape check only. The repository recomputes guardrail fields from the
  // stored target Elo and refuses featured twins and already-measured rows.
  const shape = sanitizeMeasuredBlunderProfile({
    ...measured,
    targetElo: 1500,
  });
  if (!shape) {
    return NextResponse.json(
      { updated: false, error: "Invalid calibration payload." },
      { status: 400, headers: NO_STORE },
    );
  }

  const pairLimited = await enforceRateLimits(
    [
      {
        bucket: `calibration:pair:${ip}:${handlePairKey(chesscom, lichess)}`,
        limit: RATE_LIMITS.calibrationPair.limit,
        windowMs: RATE_LIMITS.calibrationPair.windowMs,
      },
    ],
    { updated: false, error: RATE_LIMIT_ERROR },
  );
  if (pairLimited) return pairLimited;

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { updated: false, configured: false },
      { headers: NO_STORE },
    );
  }

  try {
    const updated = await saveMeasuredBlunderProfile(chesscom, lichess, measured);
    return NextResponse.json({ updated }, { headers: NO_STORE });
  } catch (err) {
    console.warn("[EloTwin] Calibration save failed:", err);
    return NextResponse.json(
      { updated: false },
      { status: 500, headers: NO_STORE },
    );
  }
}

function readMeasuredFields(
  value: unknown,
): { blunderRate: number; acpl: number; sampleMoves: number } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.isMeasured !== true) return null;
  if (typeof record.blunderRate !== "number") return null;
  if (typeof record.acpl !== "number") return null;
  if (typeof record.sampleMoves !== "number") return null;
  return {
    blunderRate: record.blunderRate,
    acpl: record.acpl,
    sampleMoves: record.sampleMoves,
  };
}
