export const SWR_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours
export const SYNC_LOCK_MS = 5 * 60 * 1000; // 5 minutes
export const INACTIVE_CLEANUP_MS = 20 * 24 * 60 * 60 * 1000; // 20 days
export const OPENING_TREES_BUCKET = "opening-trees";

export function normalizePlatformHandle(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

export function buildTwinKey(
  chesscomUsername: string | null | undefined,
  lichessUsername: string | null | undefined,
): string {
  const c = normalizePlatformHandle(chesscomUsername);
  const l = normalizePlatformHandle(lichessUsername);
  return `c:${c}|l:${l}`;
}

export function openingTreeStoragePath(twinKey: string): string {
  const safe = twinKey
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `${safe || "twin"}.json.gz`;
}

export function isStaleForDeltaSync(
  syncedAtMs: number,
  nowMs: number = Date.now(),
): boolean {
  if (!Number.isFinite(syncedAtMs)) return true;
  return nowMs - syncedAtMs >= SWR_COOLDOWN_MS;
}

export function isSyncLocked(
  syncLockedUntilMs: number | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (syncLockedUntilMs === null || syncLockedUntilMs === undefined) {
    return false;
  }
  if (!Number.isFinite(syncLockedUntilMs)) return false;
  return syncLockedUntilMs > nowMs;
}

export function isInactiveForCleanup(
  lastAccessedAtMs: number,
  isFeatured: boolean,
  nowMs: number = Date.now(),
): boolean {
  if (isFeatured) return false;
  if (!Number.isFinite(lastAccessedAtMs)) return true;
  return nowMs - lastAccessedAtMs >= INACTIVE_CLEANUP_MS;
}

export function isAuthorizedCronRequest(
  request: Request,
  cronSecret: string | undefined = process.env.CRON_SECRET,
): boolean {
  const expected = (cronSecret ?? "").trim();
  if (!expected) return false;
  const authHeader = request.headers.get("authorization") ?? "";
  return authHeader === `Bearer ${expected}`;
}
