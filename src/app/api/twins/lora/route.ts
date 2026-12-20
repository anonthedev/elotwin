import { NextResponse } from "next/server";
import { downloadLoraAdapter } from "@/lib/cache/lora-repository";
import { isSupabaseConfigured } from "@/lib/cache/supabase";
import { INVALID_USERNAME_ERROR, RATE_LIMIT_ERROR } from "@/lib/ingestion/messages";
import { enforceRateLimits } from "@/lib/security/guard";
import { parsePlatformHandle } from "@/lib/security/handles";
import { clientIp, RATE_LIMITS } from "@/lib/security/rate-limit";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  const ip = clientIp(request);
  const limited = await enforceRateLimits(
    [
      {
        bucket: `twins-lora:ip:${ip}`,
        limit: RATE_LIMITS.twinsReadIp.limit,
        windowMs: RATE_LIMITS.twinsReadIp.windowMs,
      },
    ],
    { error: RATE_LIMIT_ERROR },
  );
  if (limited) return limited;

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: "LoRA adapters are unavailable." },
      { status: 404, headers: NO_STORE },
    );
  }

  const url = new URL(request.url);
  const chesscom = parsePlatformHandle(url.searchParams.get("chesscom") ?? "");
  const lichess = parsePlatformHandle(url.searchParams.get("lichess") ?? "");
  if (chesscom === null || lichess === null) {
    return NextResponse.json(
      { error: INVALID_USERNAME_ERROR },
      { status: 400, headers: NO_STORE },
    );
  }
  if (!chesscom && !lichess) {
    return NextResponse.json(
      { error: "Missing username query parameter." },
      { status: 400, headers: NO_STORE },
    );
  }

  try {
    const adapter = await downloadLoraAdapter(chesscom, lichess);
    if (!adapter) {
      return NextResponse.json(
        { error: "No LoRA adapter for this twin." },
        { status: 404, headers: NO_STORE },
      );
    }
    return new NextResponse(adapter, {
      status: 200,
      headers: {
        ...NO_STORE,
        "Content-Type": "application/octet-stream",
      },
    });
  } catch (err) {
    console.warn("[EloTwin] LoRA adapter download failed:", err);
    return NextResponse.json(
      { error: "Could not load the LoRA adapter." },
      { status: 500, headers: NO_STORE },
    );
  }
}
