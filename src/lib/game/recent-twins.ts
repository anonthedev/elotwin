import type { StorageLike } from "@/lib/persona/assets";

export const RECENT_TWINS_STORAGE_KEY = "elotwin:recent-twins";
export const MAX_RECENT_TWINS = 6;

export interface RecentTwinEntry {
  key: string;
  chesscomUsername: string;
  lichessUsername: string;
  displayName: string;
  targetEloDisplay: string;
  gameCount: number;
  lastPlayedAt: number;
}

export interface UpsertRecentTwinInput {
  chesscomUsername: string;
  lichessUsername: string;
  displayName: string;
  targetEloDisplay: string;
  gameCount: number;
  lastPlayedAt?: number;
}

function defaultStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function recentTwinKey(
  chesscomUsername: string,
  lichessUsername: string,
): string {
  return `${chesscomUsername.trim().toLowerCase()}|${lichessUsername.trim().toLowerCase()}`;
}

function isValidRecentTwinEntry(value: unknown): value is RecentTwinEntry {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if (
    typeof record.key !== "string" ||
    typeof record.chesscomUsername !== "string" ||
    typeof record.lichessUsername !== "string" ||
    typeof record.displayName !== "string" ||
    typeof record.targetEloDisplay !== "string" ||
    typeof record.gameCount !== "number" ||
    !Number.isFinite(record.gameCount) ||
    typeof record.lastPlayedAt !== "number" ||
    !Number.isFinite(record.lastPlayedAt)
  ) {
    return false;
  }
  return (
    record.chesscomUsername.trim().length > 0 ||
    record.lichessUsername.trim().length > 0
  );
}

export function readRecentTwins(
  storage: StorageLike | null = defaultStorage(),
): RecentTwinEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(RECENT_TWINS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const valid: RecentTwinEntry[] = [];
    for (const item of parsed) {
      if (!isValidRecentTwinEntry(item)) continue;
      const normalizedKey = recentTwinKey(
        item.chesscomUsername,
        item.lichessUsername,
      );
      if (seen.has(normalizedKey)) continue;
      seen.add(normalizedKey);
      valid.push({
        ...item,
        key: normalizedKey,
        chesscomUsername: item.chesscomUsername.trim(),
        lichessUsername: item.lichessUsername.trim(),
      });
      if (valid.length >= MAX_RECENT_TWINS) break;
    }
    return valid;
  } catch {
    return [];
  }
}

const EMPTY_RECENT_TWINS: RecentTwinEntry[] = [];
const listeners = new Set<() => void>();
let cachedRawSnapshot: string | null | undefined;
let cachedParsedSnapshot: RecentTwinEntry[] = EMPTY_RECENT_TWINS;

function notifyRecentTwinsListeners(): void {
  cachedRawSnapshot = undefined;
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeRecentTwins(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === RECENT_TWINS_STORAGE_KEY) {
      cachedRawSnapshot = undefined;
      listener();
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

export function getRecentTwinsSnapshot(): RecentTwinEntry[] {
  const storage = defaultStorage();
  if (!storage) return EMPTY_RECENT_TWINS;
  let raw: string | null = null;
  try {
    raw = storage.getItem(RECENT_TWINS_STORAGE_KEY);
  } catch {
    return EMPTY_RECENT_TWINS;
  }
  if (raw === cachedRawSnapshot) {
    return cachedParsedSnapshot;
  }
  cachedRawSnapshot = raw;
  cachedParsedSnapshot = readRecentTwins(storage);
  return cachedParsedSnapshot;
}

export function getEmptyRecentTwinsSnapshot(): RecentTwinEntry[] {
  return EMPTY_RECENT_TWINS;
}

export function upsertRecentTwin(
  input: UpsertRecentTwinInput,
  storage: StorageLike | null = defaultStorage(),
): RecentTwinEntry[] {
  const chesscom = input.chesscomUsername.trim();
  const lichess = input.lichessUsername.trim();
  if (!chesscom && !lichess) {
    return readRecentTwins(storage);
  }

  const key = recentTwinKey(chesscom, lichess);
  const nextEntry: RecentTwinEntry = {
    key,
    chesscomUsername: chesscom,
    lichessUsername: lichess,
    displayName: input.displayName.trim() || chesscom || lichess,
    targetEloDisplay: input.targetEloDisplay,
    gameCount: input.gameCount,
    lastPlayedAt: input.lastPlayedAt ?? Date.now(),
  };

  const existing = readRecentTwins(storage).filter((entry) => entry.key !== key);
  const updated = [nextEntry, ...existing].slice(0, MAX_RECENT_TWINS);

  if (storage) {
    try {
      storage.setItem(RECENT_TWINS_STORAGE_KEY, JSON.stringify(updated));
    } catch {
      // Ignore storage write errors.
    }
  }
  notifyRecentTwinsListeners();
  return updated;
}

export function removeRecentTwin(
  key: string,
  storage: StorageLike | null = defaultStorage(),
): RecentTwinEntry[] {
  const normalized = key.trim().toLowerCase();
  const updated = readRecentTwins(storage).filter(
    (entry) => entry.key !== normalized,
  );
  if (storage) {
    try {
      storage.setItem(RECENT_TWINS_STORAGE_KEY, JSON.stringify(updated));
    } catch {
      // Ignore storage write errors.
    }
  }
  notifyRecentTwinsListeners();
  return updated;
}
