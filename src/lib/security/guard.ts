import { NextResponse } from "next/server";
import { consumeRateLimit, type RateLimitRule } from "./rate-limit";

export async function enforceRateLimits(
  rules: RateLimitRule[],
  body: unknown,
): Promise<NextResponse | null> {
  for (const rule of rules) {
    const decision = await consumeRateLimit(rule.bucket, rule.limit, rule.windowMs);
    if (!decision.allowed) {
      return NextResponse.json(body, {
        status: 429,
        headers: {
          "Retry-After": String(decision.retryAfterSec),
          "Cache-Control": "no-store",
          "X-RateLimit-Limit": String(decision.limit),
          "X-RateLimit-Remaining": "0",
        },
      });
    }
  }
  return null;
}
