import { NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cache/keys";
import { deleteInactiveTwins } from "@/lib/cache/twin-repository";
import { enforceRateLimits } from "@/lib/security/guard";
import { clientIp, RATE_LIMITS } from "@/lib/security/rate-limit";

export async function GET(request: Request) {
  const ip = clientIp(request);
  const limited = await enforceRateLimits(
    [
      {
        bucket: `cleanup:ip:${ip}`,
        limit: RATE_LIMITS.cleanupIp.limit,
        windowMs: RATE_LIMITS.cleanupIp.windowMs,
      },
    ],
    { error: "Too many requests." },
  );
  if (limited) return limited;

  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const result = await deleteInactiveTwins(Date.now());
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Cleanup failed.",
      },
      { status: 500 },
    );
  }
}
