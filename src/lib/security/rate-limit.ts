import { getSupabaseAdmin } from "@/lib/cache/supabase";

export const RATE_LIMITS = {
  ingestionIp: { limit: 8, windowMs: 60_000 },
  ingestionPair: { limit: 8, windowMs: 10 * 60_000 },
  twinsReadIp: { limit: 30, windowMs: 60_000 },
  calibrationIp: { limit: 10, windowMs: 60_000 },
  calibrationPair: { limit: 4, windowMs: 60 * 60_000 },
  featuredIp: { limit: 120, windowMs: 60_000 },
  cleanupIp: { limit: 30, windowMs: 60_000 },
  playCount: { limit: 1, windowMs: 30 * 60_000 },
} as const;

export interface RateLimitRule {
  bucket: string;
  limit: number;
  windowMs: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSec: number;
}

interface MemoryBucket {
  windowStart: number;
  hits: number;
}

const SHARED_LIMITER_COOLDOWN_MS = 60_000;

const buckets = new Map<string, MemoryBucket>();
let sharedLimiterRetryAfterMs = 0;

export function resetRateLimitsForTests(): void {
  buckets.clear();
  sharedLimiterRetryAfterMs = 0;
}

export function clientIp(request: Request): string {
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return sanitizeIp(realIp);
  const vercel = request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
  if (vercel) return sanitizeIp(vercel);
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return sanitizeIp(forwarded);
  return "unknown";
}

function sanitizeIp(value: string): string {
  const cleaned = value.replace(/[^0-9a-fA-F:.]/g, "").slice(0, 64);
  return cleaned || "unknown";
}

function retryAfterSec(windowStart: number, windowMs: number, now: number): number {
  return Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000));
}

export function consumeMemoryLimit(
  bucket: string,
  limit: number,
  windowMs: number,
  now: number = Date.now(),
): RateLimitDecision {
  const windowStart = now - (now % windowMs);
  let entry = buckets.get(bucket);
  if (!entry || entry.windowStart !== windowStart) {
    entry = { windowStart, hits: 0 };
    buckets.set(bucket, entry);
  }

  if (entry.hits >= limit) {
    return {
      allowed: false,
      limit,
      remaining: 0,
      retryAfterSec: retryAfterSec(windowStart, windowMs, now),
    };
  }

  entry.hits += 1;
  if (buckets.size > 10_000) {
    const cutoff = now - 60 * 60 * 1000;
    for (const [key, candidate] of buckets) {
      if (candidate.windowStart < cutoff) buckets.delete(key);
    }
  }

  return {
    allowed: true,
    limit,
    remaining: Math.max(0, limit - entry.hits),
    retryAfterSec: 0,
  };
}

function asHitCount(data: unknown): number | null {
  if (typeof data === "number" && Number.isFinite(data)) return data;
  if (typeof data === "string" && data.trim() && Number.isFinite(Number(data))) {
    return Number(data);
  }
  return null;
}

async function bumpSharedWindow(
  bucket: string,
  windowMs: number,
  now: number,
): Promise<number | null> {
  if (now < sharedLimiterRetryAfterMs) return null;
  const supabase = getSupabaseAdmin();
  if (!supabase) return null;

  const windowStart = new Date(now - (now % windowMs)).toISOString();
  try {
    const { data, error } = await supabase.rpc("bump_rate_limit", {
      p_bucket: bucket,
      p_window_start: windowStart,
    });
    if (error) {
      sharedLimiterRetryAfterMs = now + SHARED_LIMITER_COOLDOWN_MS;
      console.warn(
        "[EloTwin] Shared rate limit unavailable; falling back to per-instance limits for 60s.",
        error.message,
      );
      return null;
    }
    sharedLimiterRetryAfterMs = 0;
    return asHitCount(data);
  } catch (err) {
    sharedLimiterRetryAfterMs = now + SHARED_LIMITER_COOLDOWN_MS;
    console.warn(
      "[EloTwin] Shared rate limit RPC threw; falling back to per-instance limits for 60s.",
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

export async function consumeRateLimit(
  bucket: string,
  limit: number,
  windowMs: number,
  now: number = Date.now(),
): Promise<RateLimitDecision> {
  const memory = consumeMemoryLimit(bucket, limit, windowMs, now);
  if (!memory.allowed) return memory;

  try {
    const sharedHits = await bumpSharedWindow(bucket, windowMs, now);
    if (sharedHits === null) return memory;
    if (sharedHits > limit) {
      const windowStart = now - (now % windowMs);
      return {
        allowed: false,
        limit,
        remaining: 0,
        retryAfterSec: retryAfterSec(windowStart, windowMs, now),
      };
    }
    return {
      allowed: true,
      limit,
      remaining: Math.max(0, limit - sharedHits),
      retryAfterSec: 0,
    };
  } catch {
    return memory;
  }
}
