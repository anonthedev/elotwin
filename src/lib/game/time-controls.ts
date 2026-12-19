import type { StorageLike } from "@/lib/persona/assets";
import type { TimeControlId } from "./types";

export const TIME_CONTROL_OPTIONS: ReadonlyArray<{
  id: TimeControlId;
  label: string;
  baseMs: number;
  incrementMs: number;
}> = [
  { id: "3+2", label: "3+2", baseMs: 3 * 60_000, incrementMs: 2_000 },
  { id: "5+0", label: "5+0", baseMs: 5 * 60_000, incrementMs: 0 },
  { id: "10+0", label: "10+0", baseMs: 10 * 60_000, incrementMs: 0 },
  { id: "15+10", label: "15+10", baseMs: 15 * 60_000, incrementMs: 10_000 },
  { id: "30+0", label: "30+0", baseMs: 30 * 60_000, incrementMs: 0 },
];

export const DEFAULT_TIME_CONTROL: TimeControlId = "5+0";
export const DEFAULT_SIMULATE_THINK_TIME = true;
export const DEFAULT_SOUND_ENABLED = true;
export const DEFAULT_SHOW_PROBABILITIES = true;

export const TIME_CONTROL_STORAGE_KEY = "elotwin:time-control";
export const SIMULATE_THINK_STORAGE_KEY = "elotwin:simulate-think-time";
export const SOUND_STORAGE_KEY = "elotwin:sound";
export const SHOW_PROBABILITIES_STORAGE_KEY = "elotwin:show-probabilities";

const PRESET_MAP = new Map<
  TimeControlId,
  { baseMs: number; incrementMs: number }
>(
  TIME_CONTROL_OPTIONS.map((opt) => [
    opt.id,
    { baseMs: opt.baseMs, incrementMs: opt.incrementMs },
  ]),
);

export function isTimeControlId(value: string): value is TimeControlId {
  return PRESET_MAP.has(value as TimeControlId);
}

export function parseTimeControlPreset(id: TimeControlId): {
  baseMs: number;
  incrementMs: number;
} {
  return PRESET_MAP.get(id) ?? PRESET_MAP.get(DEFAULT_TIME_CONTROL)!;
}

export function formatClockMs(ms: number): string {
  const clamped = Math.max(0, ms);
  if (clamped < 10_000) {
    const tenths = Math.floor(clamped / 100);
    const secs = Math.floor(tenths / 10);
    const dec = tenths % 10;
    return `0:0${secs}.${dec}`;
  }
  const totalSeconds = Math.ceil(clamped / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function defaultStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readStoredTimeControl(
  storage: StorageLike | null = defaultStorage(),
): TimeControlId {
  if (!storage) return DEFAULT_TIME_CONTROL;
  try {
    const raw = storage.getItem(TIME_CONTROL_STORAGE_KEY);
    if (raw && isTimeControlId(raw)) {
      return raw;
    }
  } catch {
    // Ignore storage read errors.
  }
  return DEFAULT_TIME_CONTROL;
}

export function writeStoredTimeControl(
  id: TimeControlId,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(TIME_CONTROL_STORAGE_KEY, id);
  } catch {
    // Ignore storage write errors.
  }
}

function readStoredBoolean(
  key: string,
  fallback: boolean,
  storage: StorageLike | null,
): boolean {
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(key);
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch {
    // Ignore storage read errors.
  }
  return fallback;
}

function writeStoredBoolean(
  key: string,
  value: boolean,
  storage: StorageLike | null,
): void {
  if (!storage) return;
  try {
    storage.setItem(key, value ? "true" : "false");
  } catch {
    // Ignore storage write errors.
  }
}

export function readStoredSimulateThinkTime(
  storage: StorageLike | null = defaultStorage(),
): boolean {
  return readStoredBoolean(
    SIMULATE_THINK_STORAGE_KEY,
    DEFAULT_SIMULATE_THINK_TIME,
    storage,
  );
}

export function writeStoredSimulateThinkTime(
  enabled: boolean,
  storage: StorageLike | null = defaultStorage(),
): void {
  writeStoredBoolean(SIMULATE_THINK_STORAGE_KEY, enabled, storage);
}

export function readStoredSoundEnabled(
  storage: StorageLike | null = defaultStorage(),
): boolean {
  return readStoredBoolean(
    SOUND_STORAGE_KEY,
    DEFAULT_SOUND_ENABLED,
    storage,
  );
}

export function writeStoredSoundEnabled(
  enabled: boolean,
  storage: StorageLike | null = defaultStorage(),
): void {
  writeStoredBoolean(SOUND_STORAGE_KEY, enabled, storage);
}

export function readStoredShowProbabilities(
  storage: StorageLike | null = defaultStorage(),
): boolean {
  return readStoredBoolean(
    SHOW_PROBABILITIES_STORAGE_KEY,
    DEFAULT_SHOW_PROBABILITIES,
    storage,
  );
}

export type BoardThemeId = "felt" | "walnut" | "obsidian";

export const BOARD_THEME_OPTIONS: ReadonlyArray<{
  id: BoardThemeId;
  label: string;
  lightSwatch: string;
  darkSwatch: string;
}> = [
  {
    id: "felt",
    label: "Tournament Felt",
    lightSwatch: "#eeeed2",
    darkSwatch: "#4f7959",
  },
  {
    id: "walnut",
    label: "Walnut Club",
    lightSwatch: "#f0d9b5",
    darkSwatch: "#b58863",
  },
  {
    id: "obsidian",
    label: "Obsidian Slate",
    lightSwatch: "#d8dee6",
    darkSwatch: "#4a5d73",
  },
];

export const DEFAULT_BOARD_THEME: BoardThemeId = "felt";
export const BOARD_THEME_STORAGE_KEY = "elotwin:board-theme";

export function readStoredBoardTheme(
  storage: StorageLike | null = defaultStorage(),
): BoardThemeId {
  if (!storage) return DEFAULT_BOARD_THEME;
  try {
    const raw = storage.getItem(BOARD_THEME_STORAGE_KEY);
    if (raw === "felt" || raw === "walnut" || raw === "obsidian") {
      return raw;
    }
  } catch {
    // Ignore storage read errors.
  }
  return DEFAULT_BOARD_THEME;
}

export function writeStoredBoardTheme(
  theme: BoardThemeId,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(BOARD_THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage write errors.
  }
}

export function writeStoredShowProbabilities(
  show: boolean,
  storage: StorageLike | null = defaultStorage(),
): void {
  writeStoredBoolean(SHOW_PROBABILITIES_STORAGE_KEY, show, storage);
}
