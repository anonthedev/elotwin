import type { MaiaModelVariant } from "./types";

export const MODEL_CACHE_NAME = "elotwin-models-v2";
export const MAIA_MODEL_STORAGE_KEY = "elotwin:maia-model";
export const TEMPERATURE_STORAGE_KEY = "elotwin:temperature";
export const DEFAULT_MAIA_MODELS_BASE_URL =
  "https://huggingface.co/cemoss17/maia3-onnx/resolve/main";
export const DEFAULT_LORA_MODEL_URL =
  "https://huggingface.co/anonthedev/elotwin-maia3-lora/resolve/main/maia3_23m_lora.onnx";
export const DEFAULT_ORT_WASM_BASE_URL =
  "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist";

export const DEFAULT_MAIA_MODEL: MaiaModelVariant = "5m";
export const DEFAULT_TEMPERATURE = 0.85;
export const MIN_TEMPERATURE = 0.2;
export const MAX_TEMPERATURE = 1.5;
export const TEMPERATURE_STEP = 0.05;

export interface ResolvedAssetUrls {
  maiaModelUrl: (variant: MaiaModelVariant) => string;
  loraModelUrl: string;
  ortWasmPath: string;
  stockfishJsUrl: string;
  stockfishWasmUrl: string;
}

export function resolveAssetUrls(
  baseUrl?: string,
  modelsBaseUrl?: string,
): ResolvedAssetUrls {
  const rawAssets =
    baseUrl !== undefined
      ? baseUrl
      : process.env.NEXT_PUBLIC_ASSETS_BASE_URL ?? "";
  const assetsPrefix = rawAssets.trim().replace(/\/+$/, "");

  const rawModels =
    modelsBaseUrl !== undefined
      ? modelsBaseUrl
      : process.env.NEXT_PUBLIC_MODELS_BASE_URL ?? "";
  const modelsPrefix = rawModels.trim().replace(/\/+$/, "");

  const ortBase = (process.env.NEXT_PUBLIC_ORT_WASM_BASE_URL ?? "")
    .trim()
    .replace(/\/+$/, "");

  const resolvedModelsPrefix = modelsPrefix
    ? modelsPrefix
    : assetsPrefix
      ? `${assetsPrefix}/models`
      : DEFAULT_MAIA_MODELS_BASE_URL;

  const resolvedOrtBase = ortBase
    ? ortBase
    : assetsPrefix
      ? `${assetsPrefix}/engines/ort`
      : DEFAULT_ORT_WASM_BASE_URL;

  const rawLoraModel = (process.env.NEXT_PUBLIC_LORA_MODEL_URL ?? "")
    .trim()
    .replace(/\/+$/, "");
  const loraModelUrl = rawLoraModel
    ? rawLoraModel
    : modelsPrefix || assetsPrefix
      ? `${resolvedModelsPrefix}/maia3_23m_lora.onnx`
      : DEFAULT_LORA_MODEL_URL;

  return {
    maiaModelUrl: (variant: MaiaModelVariant) =>
      `${resolvedModelsPrefix}/maia3_${variant}.onnx`,
    loraModelUrl,
    ortWasmPath: `${resolvedOrtBase}/`,
    stockfishJsUrl: `${assetsPrefix}/engines/stockfish-19-lite-single.js`,
    stockfishWasmUrl: `${assetsPrefix}/engines/stockfish-19-lite-single.wasm`,
  };
}

export async function fetchCachedAsset(
  url: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ArrayBuffer> {
  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const cached = await cache.match(url);
      if (cached) {
        return await cached.arrayBuffer();
      }

      const response = await fetchImpl(url);
      if (!response.ok) {
        throw new Error(`Failed to fetch asset ${url}: HTTP ${response.status}`);
      }
      const clone = response.clone();
      const buffer = await response.arrayBuffer();
      await cache.put(url, clone).catch(() => {
        // Cache writes are best-effort.
      });
      return buffer;
    } catch (err) {
      if (
        err instanceof Error &&
        err.message.startsWith("Failed to fetch asset ")
      ) {
        throw err;
      }
      // Fall through to direct fetch when Cache Storage is unavailable.
    }
  }

  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch asset ${url}: HTTP ${response.status}`);
  }
  return await response.arrayBuffer();
}

export function clampTemperature(value: number): number {
  const clamped = Math.max(MIN_TEMPERATURE, Math.min(MAX_TEMPERATURE, value));
  return Math.round(clamped * 100) / 100;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function hasStoredMaiaModel(
  storage: StorageLike | null = defaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(MAIA_MODEL_STORAGE_KEY);
    return raw === "5m" || raw === "23m";
  } catch {
    return false;
  }
}

export function readStoredMaiaModel(
  storage: StorageLike | null = defaultStorage(),
): MaiaModelVariant {
  if (!storage) return DEFAULT_MAIA_MODEL;
  try {
    const raw = storage.getItem(MAIA_MODEL_STORAGE_KEY);
    if (raw === "5m" || raw === "23m") {
      return raw;
    }
  } catch {
    // Ignore storage read errors.
  }
  return DEFAULT_MAIA_MODEL;
}

export function resolveDefaultMaiaModel(
  hasWebGpu: boolean,
  storage: StorageLike | null = defaultStorage(),
): MaiaModelVariant {
  if (hasStoredMaiaModel(storage)) {
    return readStoredMaiaModel(storage);
  }
  return hasWebGpu ? "23m" : "5m";
}

export async function detectWebGpuAvailable(): Promise<boolean> {
  if (typeof navigator === "undefined") return false;
  try {
    const nav = navigator as Navigator & {
      gpu?: { requestAdapter?: () => Promise<unknown | null> };
    };
    if (!nav.gpu?.requestAdapter) return false;
    const adapter = await nav.gpu.requestAdapter();
    return adapter !== null;
  } catch {
    return false;
  }
}

export function writeStoredMaiaModel(
  variant: MaiaModelVariant,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(MAIA_MODEL_STORAGE_KEY, variant);
  } catch {
    // Ignore storage write errors.
  }
}

export function readStoredTemperature(
  storage: StorageLike | null = defaultStorage(),
): number {
  if (!storage) return DEFAULT_TEMPERATURE;
  try {
    const raw = storage.getItem(TEMPERATURE_STORAGE_KEY);
    if (raw === null || raw.trim() === "") return DEFAULT_TEMPERATURE;
    const parsed = Number.parseFloat(raw);
    if (Number.isFinite(parsed)) {
      return clampTemperature(parsed);
    }
  } catch {
    // Ignore storage read errors.
  }
  return DEFAULT_TEMPERATURE;
}

export function writeStoredTemperature(
  value: number,
  storage: StorageLike | null = defaultStorage(),
): number {
  const clamped = clampTemperature(value);
  if (storage) {
    try {
      storage.setItem(TEMPERATURE_STORAGE_KEY, String(clamped));
    } catch {
      // Ignore storage write errors.
    }
  }
  return clamped;
}
