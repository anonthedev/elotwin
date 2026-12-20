import {
  buildHistoryTokens,
  getMoveToIndex,
  mirrorMove,
  NUM_MOVES,
  resolveHistory,
  softmax,
} from "maia3-js/web";
import type { ParsedLoraAdapter } from "./lora-adapter";

export type LoraOrtProvider = "webgpu" | "wasm";

interface OrtTensor {
  data: Float32Array;
}

interface OrtSession {
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensor>>;
  release?: () => Promise<void>;
}

interface OrtModule {
  Tensor: new (
    type: string,
    data: Float32Array | BigInt64Array,
    dims: number[],
  ) => unknown;
  InferenceSession: {
    create(
      bytes: Uint8Array,
      options: {
        executionProviders: string[];
        graphOptimizationLevel: string;
      },
    ): Promise<OrtSession>;
  };
  env: {
    wasm: {
      simd?: boolean;
      numThreads?: number;
      wasmPaths?: string;
    };
  };
}

export class LoraMaiaRuntime {
  private session: OrtSession | null = null;
  private ort: OrtModule | null = null;
  private adapter: ParsedLoraAdapter | null = null;
  provider: LoraOrtProvider = "wasm";

  isLoaded(): boolean {
    return this.session !== null;
  }

  hasAdapter(): boolean {
    return this.adapter !== null;
  }

  setAdapter(adapter: ParsedLoraAdapter | null): void {
    this.adapter = adapter;
  }

  async load(params: {
    modelBytes: ArrayBuffer;
    ortWasmPath: string;
    preferWebGpu: boolean;
    adapter?: ParsedLoraAdapter | null;
  }): Promise<LoraOrtProvider> {
    if (params.adapter !== undefined) {
      this.adapter = params.adapter;
    }
    this.ort = (await import("onnxruntime-web")) as unknown as OrtModule;
    this.ort.env.wasm.simd = true;
    this.ort.env.wasm.numThreads = 1;
    this.ort.env.wasm.wasmPaths = params.ortWasmPath;

    const bytes = new Uint8Array(params.modelBytes);

    if (params.preferWebGpu) {
      try {
        this.session = await this.ort.InferenceSession.create(bytes, {
          executionProviders: ["webgpu"],
          graphOptimizationLevel: "all",
        });
        this.provider = "webgpu";
        if (this.adapter) {
          await this.predict({
            fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            selfElo: 1500,
          });
        }
        return this.provider;
      } catch (err) {
        console.warn(
          "[EloTwin] LoRA WebGPU init failed; falling back to WASM:",
          err,
        );
        await this.close();
        this.ort = (await import("onnxruntime-web")) as unknown as OrtModule;
        this.ort.env.wasm.simd = true;
        this.ort.env.wasm.numThreads = 1;
        this.ort.env.wasm.wasmPaths = params.ortWasmPath;
      }
    }

    this.session = await this.ort.InferenceSession.create(bytes, {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    });
    this.provider = "wasm";
    return this.provider;
  }

  async predict(params: {
    fen: string;
    selfElo: number;
    priorMoves?: string[];
  }): Promise<Record<string, number>> {
    if (!this.session || !this.ort) {
      throw new Error("LoRA Maia-3 model is not loaded.");
    }
    if (!this.adapter) {
      throw new Error("LoRA adapter is not loaded.");
    }

    const boards = resolveHistory({
      fen: params.fen,
      priorMoves: params.priorMoves,
    });
    const current = boards[boards.length - 1];
    const mirrored = current.turn() === "b";
    const tokens = buildHistoryTokens(boards);
    const moveToIndex = getMoveToIndex();
    const legal = current.moves({ verbose: true });
    const mask = new Uint8Array(NUM_MOVES);
    const legalEntries: Array<{ uci: string; index: number }> = [];
    for (const move of legal) {
      const promo = move.promotion ?? "";
      const uci = `${move.from}${move.to}${promo}`;
      const lookup = mirrored ? mirrorMove(uci) : uci;
      const index = moveToIndex.get(lookup);
      if (index === undefined) continue;
      mask[index] = 1;
      legalEntries.push({ uci, index });
    }
    if (legalEntries.length === 0) {
      throw new Error(`No legal moves at FEN ${current.fen()}.`);
    }

    const feeds: Record<string, unknown> = {
      tokens: new this.ort.Tensor("float32", tokens, [1, 64, 96]),
      self_elo: new this.ort.Tensor(
        "int64",
        BigInt64Array.from([BigInt(Math.round(params.selfElo))]),
        [1],
      ),
      oppo_elo: new this.ort.Tensor(
        "int64",
        BigInt64Array.from([BigInt(Math.round(params.selfElo))]),
        [1],
      ),
    };
    for (const [name, tensor] of Object.entries(this.adapter.tensors)) {
      feeds[name] = new this.ort.Tensor("float32", tensor.data, tensor.shape);
    }

    const results = await this.session.run(feeds);
    const logits = results.logits_move.data;
    const scaled = new Float64Array(NUM_MOVES);
    for (let i = 0; i < NUM_MOVES; i += 1) {
      scaled[i] = mask[i] ? logits[i] : Number.NEGATIVE_INFINITY;
    }
    const probs = softmax(scaled, mask);
    const moves: Record<string, number> = {};
    for (const entry of legalEntries) {
      moves[entry.uci] = probs[entry.index] ?? 0;
    }
    return moves;
  }

  async close(): Promise<void> {
    if (this.session) {
      await this.session.release?.();
      this.session = null;
    }
  }
}
