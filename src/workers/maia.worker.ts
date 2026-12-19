/// <reference lib="webworker" />

import { Maia3 } from "maia3-js/web";
import { fetchCachedAsset } from "@/lib/persona/assets";
import { STARTPOS_FEN } from "@/lib/persona/position";
import type { MaiaModelVariant } from "@/lib/persona/types";

export type MaiaWebProvider = "webgpu" | "wasm";

export type MaiaWorkerRequest =
  | {
      id: number;
      type: "init";
      variant: MaiaModelVariant;
      modelUrl: string;
      ortWasmPath: string;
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
    }
  | { id: number; type: "prediction"; moves: Record<string, number> }
  | { id: number; type: "error"; error: string };

let maia: Maia3 | null = null;
let loadedVariant: MaiaModelVariant | null = null;
let activeProvider: MaiaWebProvider = "wasm";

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
  ortWasmPath: string,
): Promise<{ instance: Maia3; provider: MaiaWebProvider }> {
  if (await hasWebGpuAdapter()) {
    const gpuInstance = new Maia3({
      variant,
      modelBytes: modelBytes.slice(0),
      wasmPaths: ortWasmPath,
      numThreads: 1,
      simd: true,
      executionProviders: ["webgpu"],
    });
    try {
      await gpuInstance.load();
      // Probe a single position to verify all graph ops execute cleanly on WebGPU.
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
    wasmPaths: ortWasmPath,
    numThreads: 1,
    simd: true,
    executionProviders: ["wasm"],
  });
  await wasmInstance.load();
  return { instance: wasmInstance, provider: "wasm" };
}

self.onmessage = async (event: MessageEvent<MaiaWorkerRequest>) => {
  const msg = event.data;

  try {
    if (msg.type === "init") {
      if (maia && loadedVariant === msg.variant && maia.isLoaded()) {
        self.postMessage({
          id: msg.id,
          type: "ready",
          variant: msg.variant,
          provider: activeProvider,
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
      activeProvider = provider;

      console.info(
        `[EloTwin] Maia-3 (${msg.variant}) ready using ${provider.toUpperCase()}`,
      );

      self.postMessage({
        id: msg.id,
        type: "ready",
        variant: msg.variant,
        provider,
      } satisfies MaiaWorkerResponse);
      return;
    }

    if (msg.type === "predict") {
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
