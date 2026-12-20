/// <reference lib="webworker" />

import { Maia3 } from "maia3-js/web";
import { fetchCachedAsset } from "@/lib/persona/assets";
import {
  type ParsedLoraAdapter,
  parseLoraAdapter,
} from "@/lib/persona/lora-adapter";
import { LoraMaiaRuntime } from "@/lib/persona/lora-runtime";
import { STARTPOS_FEN } from "@/lib/persona/position";
import type { MaiaModelVariant } from "@/lib/persona/types";

export type MaiaWebProvider = "webgpu" | "wasm";

export type MaiaWorkerRequest =
  | {
      id: number;
      type: "init";
      variant: MaiaModelVariant;
      modelUrl: string;
      loraModelUrl: string;
      ortWasmPath: string;
    }
  | {
      id: number;
      type: "setAdapter";
      adapterBytes: ArrayBuffer | null;
    }
  | {
      id: number;
      type: "predict";
      fen: string;
      selfElo: number;
      priorMoves?: string[];
    };

export type MaiaWorkerResponse =
  | {
      id: number;
      type: "ready";
      variant: MaiaModelVariant;
      provider: MaiaWebProvider;
      loraActive: boolean;
    }
  | { id: number; type: "adapter"; loraActive: boolean; provider: MaiaWebProvider }
  | { id: number; type: "prediction"; moves: Record<string, number> }
  | { id: number; type: "error"; error: string };

let maia: Maia3 | null = null;
let loadedVariant: MaiaModelVariant | null = null;
let stockProvider: MaiaWebProvider = "wasm";
let activeProvider: MaiaWebProvider = "wasm";
let loraRuntime: LoraMaiaRuntime | null = null;
let loraModelUrl: string | null = null;
let ortWasmPath: string | null = null;
let pendingAdapter: ArrayBuffer | null = null;

async function hasWebGpuAdapter(): Promise<boolean> {
  try {
    const nav = self.navigator as Navigator & {
      gpu?: { requestAdapter?: () => Promise<unknown | null> };
    };
    if (!nav?.gpu?.requestAdapter) return false;
    const adapter = await nav.gpu.requestAdapter();
    return adapter !== null;
  } catch {
    return false;
  }
}

async function initMaiaWithBestProvider(
  variant: MaiaModelVariant,
  modelBytes: ArrayBuffer,
  wasmPath: string,
): Promise<{ instance: Maia3; provider: MaiaWebProvider }> {
  if (await hasWebGpuAdapter()) {
    const gpuInstance = new Maia3({
      variant,
      modelBytes: modelBytes.slice(0),
      wasmPaths: wasmPath,
      numThreads: 1,
      simd: true,
      executionProviders: ["webgpu"],
    });
    try {
      await gpuInstance.load();
      await gpuInstance.predict({
        fen: STARTPOS_FEN,
        selfElo: 1500,
        oppoElo: 1500,
        topK: 1,
      });
      return { instance: gpuInstance, provider: "webgpu" };
    } catch (err) {
      console.warn(
        `[EloTwin] WebGPU init/probe failed for Maia-3 (${variant}); falling back to WASM:`,
        err,
      );
      await gpuInstance.close().catch(() => {});
    }
  }

  const wasmInstance = new Maia3({
    variant,
    modelBytes,
    wasmPaths: wasmPath,
    numThreads: 1,
    simd: true,
    executionProviders: ["wasm"],
  });
  await wasmInstance.load();
  return { instance: wasmInstance, provider: "wasm" };
}

async function ensureLoraRuntime(
  initialAdapter: ParsedLoraAdapter,
): Promise<LoraMaiaRuntime> {
  if (loraRuntime?.isLoaded()) {
    loraRuntime.setAdapter(initialAdapter);
    return loraRuntime;
  }
  if (!loraModelUrl || !ortWasmPath) {
    throw new Error("LoRA Maia-3 model URL is not configured.");
  }
  const runtime = new LoraMaiaRuntime();
  const modelBytes = await fetchCachedAsset(loraModelUrl);
  await runtime.load({
    modelBytes,
    ortWasmPath,
    preferWebGpu: await hasWebGpuAdapter(),
    adapter: initialAdapter,
  });
  loraRuntime = runtime;
  return runtime;
}

async function applyAdapter(adapterBytes: ArrayBuffer | null): Promise<boolean> {
  pendingAdapter = adapterBytes;
  if (!adapterBytes) {
    loraRuntime?.setAdapter(null);
    activeProvider = stockProvider;
    return false;
  }
  const parsed = parseLoraAdapter(adapterBytes);
  const runtime = await ensureLoraRuntime(parsed);
  runtime.setAdapter(parsed);
  activeProvider = runtime.provider;
  return true;
}

self.onmessage = async (event: MessageEvent<MaiaWorkerRequest>) => {
  const msg = event.data;

  try {
    if (msg.type === "init") {
      loraModelUrl = msg.loraModelUrl;
      ortWasmPath = msg.ortWasmPath;

      if (maia && loadedVariant === msg.variant && maia.isLoaded()) {
        self.postMessage({
          id: msg.id,
          type: "ready",
          variant: msg.variant,
          provider: activeProvider,
          loraActive: Boolean(loraRuntime?.hasAdapter()),
        } satisfies MaiaWorkerResponse);
        return;
      }

      if (maia) {
        await maia.close().catch(() => {});
        maia = null;
        loadedVariant = null;
      }

      const modelBytes = await fetchCachedAsset(msg.modelUrl);
      const { instance, provider } = await initMaiaWithBestProvider(
        msg.variant,
        modelBytes,
        msg.ortWasmPath,
      );
      maia = instance;
      loadedVariant = msg.variant;
      stockProvider = provider;
      activeProvider = provider;

      let loraActive = false;
      if (msg.variant !== "23m") {
        pendingAdapter = null;
        loraRuntime?.setAdapter(null);
      } else if (pendingAdapter) {
        try {
          loraActive = await applyAdapter(pendingAdapter);
        } catch (err) {
          console.warn("[EloTwin] LoRA adapter failed to load:", err);
          loraActive = false;
        }
      }

      console.info(
        `[EloTwin] Maia-3 (${msg.variant}) ready using ${activeProvider.toUpperCase()}${
          loraActive ? " + LoRA" : ""
        }`,
      );

      self.postMessage({
        id: msg.id,
        type: "ready",
        variant: msg.variant,
        provider: activeProvider,
        loraActive,
      } satisfies MaiaWorkerResponse);
      return;
    }

    if (msg.type === "setAdapter") {
      let loraActive = false;
      try {
        loraActive = await applyAdapter(msg.adapterBytes);
      } catch (err) {
        console.warn("[EloTwin] LoRA adapter failed to load:", err);
        loraRuntime?.setAdapter(null);
        activeProvider = stockProvider;
        loraActive = false;
      }
      self.postMessage({
        id: msg.id,
        type: "adapter",
        loraActive,
        provider: activeProvider,
      } satisfies MaiaWorkerResponse);
      return;
    }

    if (msg.type === "predict") {
      if (loraRuntime?.hasAdapter()) {
        const moves = await loraRuntime.predict({
          fen: msg.fen,
          selfElo: msg.selfElo,
          priorMoves: msg.priorMoves,
        });
        self.postMessage({
          id: msg.id,
          type: "prediction",
          moves,
        } satisfies MaiaWorkerResponse);
        return;
      }

      if (!maia || !maia.isLoaded()) {
        throw new Error("Maia-3 model is not loaded.");
      }

      const prediction = await maia.predict({
        fen: msg.fen,
        selfElo: msg.selfElo,
        oppoElo: msg.selfElo,
        topK: 0,
        ...(msg.priorMoves && msg.priorMoves.length > 0
          ? { priorMoves: msg.priorMoves }
          : {}),
      });

      const moves: Record<string, number> = {};
      for (const [uci, prob] of prediction.moves.entries()) {
        moves[uci] = prob;
      }

      self.postMessage({
        id: msg.id,
        type: "prediction",
        moves,
      } satisfies MaiaWorkerResponse);
    }
  } catch (err) {
    self.postMessage({
      id: msg.id,
      type: "error",
      error: err instanceof Error ? err.message : String(err),
    } satisfies MaiaWorkerResponse);
  }
};
