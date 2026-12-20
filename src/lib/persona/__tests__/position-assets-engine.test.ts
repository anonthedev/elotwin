import { afterEach, describe, expect, it, vi } from "vitest";
import type { NormalizedGame } from "@/lib/ingestion/types";
import {
  DEFAULT_LORA_MODEL_URL,
  DEFAULT_MAIA_MODEL,
  DEFAULT_MAIA_MODELS_BASE_URL,
  DEFAULT_ORT_WASM_BASE_URL,
  DEFAULT_TEMPERATURE,
  MAIA_MODEL_STORAGE_KEY,
  readStoredMaiaModel,
  readStoredTemperature,
  resolveAssetUrls,
  resolveDefaultMaiaModel,
  type StorageLike,
  TEMPERATURE_STORAGE_KEY,
  writeStoredMaiaModel,
  writeStoredTemperature,
} from "../assets";
import {
  buildCalibrationJobs,
  type MaiaBackend,
  PersonaEngineController,
  type StockfishBackend,
} from "../engine-client";
import {
  INVALID_POSITION_ERROR,
  MAIA_LOAD_ERROR,
  STOCKFISH_LOAD_WARNING,
} from "../messages";
import { parsePositionInput, STARTPOS_FEN } from "../position";
import { buildPersonaProfile } from "../profile";

const NOW_MS = Date.UTC(2026, 11, 18, 0, 0, 0);

function makeMemoryStorage(): StorageLike {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
}

function makeGames(): NormalizedGame[] {
  return Array.from({ length: 10 }, (_, i) => ({
    platform: "lichess",
    id: `g-${i}`,
    playedAt: NOW_MS - i * 86_400_000,
    timeControl: "180+2",
    timeClass: "blitz",
    rated: true,
    playerColor: "white",
    playerElo: 1700,
    opponentElo: 1700,
    result: "win",
    movesUci: [
      "e2e4",
      "e7e5",
      "g1f3",
      "b8c6",
      "f1b5",
      "a7a6",
      "b5a4",
      "g8f6",
      "e1g1",
      "f8e7",
    ],
    clocksSeconds: null,
  }));
}

describe("position parser, asset resolution, storage, and engine degradation", () => {
  const originalAssetsBase = process.env.NEXT_PUBLIC_ASSETS_BASE_URL;
  const originalModelsBase = process.env.NEXT_PUBLIC_MODELS_BASE_URL;
  const originalOrtBase = process.env.NEXT_PUBLIC_ORT_WASM_BASE_URL;
  const originalLoraModel = process.env.NEXT_PUBLIC_LORA_MODEL_URL;

  afterEach(() => {
    if (originalAssetsBase === undefined) {
      delete process.env.NEXT_PUBLIC_ASSETS_BASE_URL;
    } else {
      process.env.NEXT_PUBLIC_ASSETS_BASE_URL = originalAssetsBase;
    }
    if (originalModelsBase === undefined) {
      delete process.env.NEXT_PUBLIC_MODELS_BASE_URL;
    } else {
      process.env.NEXT_PUBLIC_MODELS_BASE_URL = originalModelsBase;
    }
    if (originalOrtBase === undefined) {
      delete process.env.NEXT_PUBLIC_ORT_WASM_BASE_URL;
    } else {
      process.env.NEXT_PUBLIC_ORT_WASM_BASE_URL = originalOrtBase;
    }
    if (originalLoraModel === undefined) {
      delete process.env.NEXT_PUBLIC_LORA_MODEL_URL;
    } else {
      process.env.NEXT_PUBLIC_LORA_MODEL_URL = originalLoraModel;
    }
    vi.restoreAllMocks();
  });

  it("parses valid FEN strings and UCI move sequences and rejects invalid FENs or illegal UCI moves with the exact error copy", () => {
    const fenRes = parsePositionInput(STARTPOS_FEN);
    expect(fenRes.ok).toBe(true);
    if (fenRes.ok) {
      expect(fenRes.position.ply).toBe(0);
      expect(fenRes.position.pieceCount).toBe(32);
      expect(fenRes.position.turn).toBe("white");
      expect(fenRes.position.legalMovesUci).toContain("e2e4");
    }

    const uciRes = parsePositionInput("e2e4 e7e5 g1f3 b8c6");
    expect(uciRes.ok).toBe(true);
    if (uciRes.ok) {
      expect(uciRes.position.ply).toBe(4);
      expect(uciRes.position.turn).toBe("white");
      expect(uciRes.position.priorMovesUci).toEqual([
        "e2e4",
        "e7e5",
        "g1f3",
        "b8c6",
      ]);
    }

    const badFen = parsePositionInput("invalid/fen/string w - - 0 1");
    expect(badFen).toEqual({ ok: false, error: INVALID_POSITION_ERROR });

    const illegalUci = parsePositionInput("e2e4 e7e5 e1e8");
    expect(illegalUci).toEqual({ ok: false, error: INVALID_POSITION_ERROR });
  });

  it("reads and persists elotwin:maia-model (default 5m) and elotwin:temperature (default 0.85, clamped 0.2-1.5), falling back on invalid values", () => {
    const storage = makeMemoryStorage();
    expect(readStoredMaiaModel(storage)).toBe(DEFAULT_MAIA_MODEL);
    expect(readStoredTemperature(storage)).toBe(DEFAULT_TEMPERATURE);

    writeStoredMaiaModel("23m", storage);
    expect(storage.getItem(MAIA_MODEL_STORAGE_KEY)).toBe("23m");
    expect(readStoredMaiaModel(storage)).toBe("23m");

    writeStoredTemperature(1.25, storage);
    expect(storage.getItem(TEMPERATURE_STORAGE_KEY)).toBe("1.25");
    expect(readStoredTemperature(storage)).toBe(1.25);

    // Out-of-range temperature gets clamped.
    expect(writeStoredTemperature(9.9, storage)).toBe(1.5);
    expect(writeStoredTemperature(-1, storage)).toBe(0.2);

    // Invalid stored values fall back to defaults.
    storage.setItem(MAIA_MODEL_STORAGE_KEY, "invalid-variant");
    storage.setItem(TEMPERATURE_STORAGE_KEY, "not-a-number");
    expect(readStoredMaiaModel(storage)).toBe("5m");
    expect(readStoredTemperature(storage)).toBe(0.85);
  });

  it("resolves the default Maia-3 model to 23m when WebGPU is available and no preference is stored, 5m when WebGPU is unavailable, and honors explicit stored 5m or 23m preferences regardless of WebGPU", () => {
    const emptyStorage = makeMemoryStorage();
    expect(resolveDefaultMaiaModel(true, emptyStorage)).toBe("23m");
    expect(resolveDefaultMaiaModel(false, emptyStorage)).toBe("5m");
    // Does not overwrite storage automatically.
    expect(emptyStorage.getItem(MAIA_MODEL_STORAGE_KEY)).toBeNull();

    writeStoredMaiaModel("5m", emptyStorage);
    expect(resolveDefaultMaiaModel(true, emptyStorage)).toBe("5m");

    writeStoredMaiaModel("23m", emptyStorage);
    expect(resolveDefaultMaiaModel(false, emptyStorage)).toBe("23m");

    emptyStorage.setItem(MAIA_MODEL_STORAGE_KEY, "corrupt");
    expect(resolveDefaultMaiaModel(true, emptyStorage)).toBe("23m");
    expect(resolveDefaultMaiaModel(false, emptyStorage)).toBe("5m");
  });

  it("resolves Maia models from Hugging Face and ORT WASM from jsDelivr by default, serves Stockfish from /engines, and respects env overrides", () => {
    delete process.env.NEXT_PUBLIC_ASSETS_BASE_URL;
    delete process.env.NEXT_PUBLIC_MODELS_BASE_URL;
    delete process.env.NEXT_PUBLIC_ORT_WASM_BASE_URL;
    delete process.env.NEXT_PUBLIC_LORA_MODEL_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    const defaultUrls = resolveAssetUrls();
    expect(defaultUrls.maiaModelUrl("5m")).toBe(
      `${DEFAULT_MAIA_MODELS_BASE_URL}/maia3_5m.onnx`,
    );
    expect(defaultUrls.maiaModelUrl("23m")).toBe(
      `${DEFAULT_MAIA_MODELS_BASE_URL}/maia3_23m.onnx`,
    );
    expect(defaultUrls.loraModelUrl).toBe(DEFAULT_LORA_MODEL_URL);
    expect(defaultUrls.ortWasmPath).toBe(`${DEFAULT_ORT_WASM_BASE_URL}/`);
    expect(defaultUrls.stockfishJsUrl).toBe(
      "/engines/stockfish-19-lite-single.js",
    );
    expect(defaultUrls.stockfishWasmUrl).toBe(
      "/engines/stockfish-19-lite-single.wasm",
    );

    process.env.NEXT_PUBLIC_ASSETS_BASE_URL = "https://cdn.elotwin.dev/";
    const assetsUrls = resolveAssetUrls();
    expect(assetsUrls.maiaModelUrl("5m")).toBe(
      "https://cdn.elotwin.dev/models/maia3_5m.onnx",
    );
    expect(assetsUrls.ortWasmPath).toBe("https://cdn.elotwin.dev/engines/ort/");
    expect(assetsUrls.stockfishWasmUrl).toBe(
      "https://cdn.elotwin.dev/engines/stockfish-19-lite-single.wasm",
    );

    process.env.NEXT_PUBLIC_MODELS_BASE_URL =
      "https://huggingface.co/elotwin/models/resolve/main/";
    process.env.NEXT_PUBLIC_ORT_WASM_BASE_URL =
      "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/";
    process.env.NEXT_PUBLIC_LORA_MODEL_URL = "/models/maia3_23m_lora.onnx";
    const overrideUrls = resolveAssetUrls();
    expect(overrideUrls.maiaModelUrl("23m")).toBe(
      "https://huggingface.co/elotwin/models/resolve/main/maia3_23m.onnx",
    );
    expect(overrideUrls.loraModelUrl).toBe("/models/maia3_23m_lora.onnx");
    expect(overrideUrls.ortWasmPath).toBe(
      "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/",
    );
  });

  it("degrades to Opening Tree + Maia-3 + style nudging with the Stockfish warning when Stockfish fails, and blocks move generation with the Maia error when Maia-3 fails", async () => {
    const profile = buildPersonaProfile(makeGames(), NOW_MS);

    // Case 1: Stockfish fails to load, Maia succeeds -> warning + move still generated.
    const workingMaia: MaiaBackend = {
      init: vi.fn().mockResolvedValue(undefined),
      predict: vi.fn().mockResolvedValue({ e2e4: 0.6, d2d4: 0.4 }),
      dispose: vi.fn(),
    };
    const failingStockfish: StockfishBackend = {
      init: vi.fn().mockRejectedValue(new Error("404 wasm")),
      evaluateCandidates: vi.fn(),
      pickEndgameMove: vi.fn(),
      calibrate: vi.fn(),
      cancelCalibration: vi.fn(),
      dispose: vi.fn(),
    };

    const degradedController = new PersonaEngineController({
      maia: workingMaia,
      stockfish: failingStockfish,
      rng: () => 0.25,
    });
    const degradedStatus = await degradedController.init("5m");
    expect(degradedStatus).toEqual({
      maiaReady: true,
      maiaError: null,
      stockfishReady: false,
      stockfishWarning: STOCKFISH_LOAD_WARNING,
    });

    const decision = await degradedController.pickMove({
      positionInput: STARTPOS_FEN,
      profile,
      temperature: 0.85,
    });
    expect(decision.uci).toBe("e2e4");
    expect(decision.source).toBe("Opening + Maia");
    expect(decision.thinkDelayMs).toBeGreaterThanOrEqual(1000);
    expect(decision.thinkDelayMs).toBeLessThanOrEqual(4000);
    expect(failingStockfish.evaluateCandidates).not.toHaveBeenCalled();

    // Case 2: Maia fails to load -> exact Maia error and move generation blocked.
    const failingMaia: MaiaBackend = {
      init: vi.fn().mockRejectedValue(new Error("ONNX load failed")),
      predict: vi.fn(),
      dispose: vi.fn(),
    };
    const workingStockfish: StockfishBackend = {
      init: vi.fn().mockResolvedValue(undefined),
      evaluateCandidates: vi.fn(),
      pickEndgameMove: vi.fn(),
      calibrate: vi.fn(),
      cancelCalibration: vi.fn(),
      dispose: vi.fn(),
    };

    const blockedController = new PersonaEngineController({
      maia: failingMaia,
      stockfish: workingStockfish,
    });
    const blockedStatus = await blockedController.init("5m");
    expect(blockedStatus).toEqual({
      maiaReady: false,
      maiaError: MAIA_LOAD_ERROR,
      stockfishReady: true,
      stockfishWarning: null,
    });

    await expect(
      blockedController.pickMove({
        positionInput: STARTPOS_FEN,
        profile,
        temperature: 0.85,
      }),
    ).rejects.toThrow(MAIA_LOAD_ERROR);
  });

  it("orders Stockfish calibration jobs newest-first even when input games are oldest-first", () => {
    const longMoves = [
      "e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "b5a4", "g8f6",
      "e1g1", "f8e7", "f1e1", "b7b5", "a4b3", "d7d6", "c2c3", "e8g8",
      "h2h3", "c6a5", "b3c2", "c7c5", "d2d4", "d8c7",
    ];
    const altMoves = [
      "d2d4", "d7d5", "c2c4", "e7e6", "b1c3", "g8f6", "c1g5", "f8e7",
      "e2e3", "e8g8", "g1f3", "b8d7", "a1c1", "c7c6", "f1d3", "d5c4",
      "d3c4", "f6d5", "g5e7", "d8e7", "e1g1", "d5c3",
    ];
    const oldest = {
      platform: "chesscom" as const,
      id: "old",
      playedAt: NOW_MS - 10 * 86_400_000,
      timeControl: "600",
      timeClass: "rapid" as const,
      rated: true,
      playerColor: "white" as const,
      playerElo: 600,
      opponentElo: 600,
      result: "loss" as const,
      movesUci: longMoves,
      clocksSeconds: null,
    };
    const newest = {
      platform: "chesscom" as const,
      id: "new",
      playedAt: NOW_MS,
      timeControl: "600",
      timeClass: "rapid" as const,
      rated: true,
      playerColor: "white" as const,
      playerElo: 1800,
      opponentElo: 1800,
      result: "win" as const,
      movesUci: altMoves,
      clocksSeconds: null,
    };

    const jobs = buildCalibrationJobs([oldest, newest], 1, 1);
    expect(jobs).toHaveLength(1);
    // Ply 17 of altMoves is d3c4 (White's 9th move), whereas longMoves has h2h3.
    expect(jobs[0].playedMoveUci).toBe("d3c4");
  });
});
