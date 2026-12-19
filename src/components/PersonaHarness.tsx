"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { NormalizedGame, PlayerColor } from "@/lib/ingestion/types";
import {
  MAX_TEMPERATURE,
  MIN_TEMPERATURE,
  readStoredMaiaModel,
  readStoredTemperature,
  TEMPERATURE_STEP,
  writeStoredMaiaModel,
  writeStoredTemperature,
} from "@/lib/persona/assets";
import {
  createBrowserPersonaEngine,
  type PersonaEngineController,
} from "@/lib/persona/engine-client";
import {
  BLUNDER_ESTIMATING_LABEL,
  formatBlunderRate,
  formatTargetEloDisplay,
  formatThinkDelay,
} from "@/lib/persona/messages";
import { parsePositionInput, STARTPOS_FEN } from "@/lib/persona/position";
import { buildPersonaProfile } from "@/lib/persona/profile";
import type {
  BlunderProfile,
  EngineAvailability,
  MaiaModelVariant,
  MoveDecision,
} from "@/lib/persona/types";

interface PersonaHarnessProps {
  games: NormalizedGame[];
  lookupId: number;
}

const DEFAULT_BLACK_POSITION = "e2e4";

export function PersonaHarness({ games, lookupId }: PersonaHarnessProps) {
  const [modelVariant, setModelVariant] = useState<MaiaModelVariant>(() =>
    readStoredMaiaModel(),
  );
  const [temperature, setTemperature] = useState<number>(() =>
    readStoredTemperature(),
  );
  const [twinSide, setTwinSide] = useState<PlayerColor>("black");
  const [positionInput, setPositionInput] = useState<string>(
    DEFAULT_BLACK_POSITION,
  );

  const [availability, setAvailability] = useState<EngineAvailability>({
    maiaReady: false,
    maiaError: null,
    stockfishReady: false,
    stockfishWarning: null,
  });
  const [isInitializing, setIsInitializing] = useState(true);
  const [isSwitchingModel, setIsSwitchingModel] = useState(false);
  const [isThinking, setIsThinking] = useState(false);
  const [maiaProvider, setMaiaProvider] = useState<"webgpu" | "wasm" | null>(
    null,
  );

  const [calibrationState, setCalibrationState] = useState<{
    lookupId: number;
    profile: BlunderProfile | null;
    finished: boolean;
  } | null>(null);

  const [moveDecision, setMoveDecision] = useState<MoveDecision | null>(null);
  const [positionError, setPositionError] = useState<string | null>(null);
  const [sessionResetNotice, setSessionResetNotice] = useState(false);

  const engineRef = useRef<PersonaEngineController | null>(null);
  const initialModelRef = useRef<MaiaModelVariant>(modelVariant);
  const calibratedLookupRef = useRef<number | null>(null);

  const activeMeasuredBlunder =
    calibrationState?.lookupId === lookupId && calibrationState.profile
      ? calibrationState.profile
      : undefined;
  const calibrationFinishedForLookup =
    calibrationState?.lookupId === lookupId && calibrationState.finished;

  const profile = useMemo(
    () => buildPersonaProfile(games, undefined, activeMeasuredBlunder),
    [games, activeMeasuredBlunder],
  );

  // Initialize browser Web Workers once on mount.
  useEffect(() => {
    const engine = createBrowserPersonaEngine();
    engineRef.current = engine;
    let cancelled = false;

    engine
      .init(initialModelRef.current)
      .then((status) => {
        if (cancelled) return;
        setAvailability(status);
        setMaiaProvider(engine.getMaiaProvider());
        setIsInitializing(false);
      })
      .catch(() => {
        if (cancelled) return;
        setAvailability(engine.getAvailability());
        setIsInitializing(false);
      });

    return () => {
      cancelled = true;
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  // Run background Stockfish blunder-rate calibration once per lookup once Stockfish is ready.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !availability.stockfishReady) return;
    if (games.length < 100) return;
    if (calibratedLookupRef.current === lookupId) return;

    calibratedLookupRef.current = lookupId;
    let cancelled = false;

    engine
      .calibrateBlunderRate(games, profile.targetElo)
      .then((result) => {
        if (cancelled) return;
        setCalibrationState({
          lookupId,
          profile: result,
          finished: true,
        });
      })
      .catch(() => {
        if (cancelled) return;
        setCalibrationState({
          lookupId,
          profile: null,
          finished: true,
        });
      });

    return () => {
      cancelled = true;
      engine.cancelCalibration();
    };
    // Trigger once per lookupId when Stockfish becomes ready with >= 100 games.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availability.stockfishReady, lookupId]);

  async function handleModelChange(nextVariant: MaiaModelVariant) {
    setModelVariant(nextVariant);
    writeStoredMaiaModel(nextVariant);

    const engine = engineRef.current;
    if (!engine) return;

    setIsSwitchingModel(true);
    const status = await engine.switchMaiaModel(nextVariant);
    setAvailability(status);
    setMaiaProvider(engine.getMaiaProvider());
    setIsSwitchingModel(false);
  }

  function handleTemperatureChange(nextValue: number) {
    const saved = writeStoredTemperature(nextValue);
    setTemperature(saved);
  }

  function handleResetSession() {
    engineRef.current?.resetSession();
    setSessionResetNotice(true);
  }

  function handleTwinSideChange(nextSide: PlayerColor) {
    setTwinSide(nextSide);
    setPositionError(null);
    const trimmed = positionInput.trim();
    if (nextSide === "white" && trimmed === DEFAULT_BLACK_POSITION) {
      setPositionInput(STARTPOS_FEN);
    } else if (nextSide === "black" && trimmed === STARTPOS_FEN) {
      setPositionInput(DEFAULT_BLACK_POSITION);
    }
  }

  async function handlePickMove() {
    const engine = engineRef.current;
    if (!engine) return;

    setPositionError(null);
    setSessionResetNotice(false);

    const parsed = parsePositionInput(positionInput);
    if (!parsed.ok) {
      setPositionError(parsed.error);
      return;
    }

    if (parsed.position.turn !== twinSide) {
      const turnLabel = parsed.position.turn === "white" ? "White" : "Black";
      const twinLabel = twinSide === "white" ? "White" : "Black";
      setPositionError(
        `Position is ${turnLabel} to move. Switch Twin plays as to ${turnLabel} or enter a ${twinLabel}-to-move position.`,
      );
      return;
    }

    setIsThinking(true);

    try {
      const decision = await engine.pickMove({
        positionInput,
        profile,
        temperature,
      });
      setAvailability(engine.getAvailability());
      setMoveDecision(decision);
    } catch (err) {
      setAvailability(engine.getAvailability());
      setPositionError(
        err instanceof Error ? err.message : "Could not generate move.",
      );
    } finally {
      setIsThinking(false);
    }
  }

  const totalOpeningPositions =
    profile.openingTree.whitePositions + profile.openingTree.blackPositions;

  const blunderRateDisplay = availability.stockfishWarning
    ? formatBlunderRate(profile.blunder.blunderRate)
    : profile.blunder.isMeasured
      ? formatBlunderRate(profile.blunder.blunderRate)
      : !calibrationFinishedForLookup
        ? BLUNDER_ESTIMATING_LABEL
        : formatBlunderRate(profile.blunder.blunderRate);

  const pickDisabled =
    isInitializing ||
    isSwitchingModel ||
    isThinking ||
    !availability.maiaReady;

  return (
    <section className="flex flex-col gap-4 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold tracking-tight">Persona engine</h2>
        <p className="text-xs text-zinc-600 dark:text-zinc-400">
          Built from {profile.gameCount} games
        </p>
      </div>

      {availability.maiaError && (
        <div
          role="alert"
          className="rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200"
        >
          {availability.maiaError}
        </div>
      )}

      {availability.stockfishWarning && (
        <div
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
        >
          {availability.stockfishWarning}
        </div>
      )}

      <dl className="grid gap-3 rounded-md bg-zinc-50 p-3 text-sm sm:grid-cols-2 dark:bg-zinc-900/50">
        <div>
          <dt className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Target Elo
          </dt>
          <dd className="font-semibold">
            {formatTargetEloDisplay(profile.targetElo, profile.platformElos)}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Opening positions
          </dt>
          <dd className="font-semibold">
            {totalOpeningPositions} ({profile.openingTree.whitePositions} White
            / {profile.openingTree.blackPositions} Black)
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Blunder rate
          </dt>
          <dd className="font-semibold">{blunderRateDisplay}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Style profile
          </dt>
          <dd className="font-medium">{profile.style.summary}</dd>
        </div>
      </dl>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          <span>
            Engine model
            {maiaProvider ? (
              <span className="ml-1.5 text-xs font-normal text-zinc-500 dark:text-zinc-400">
                ({maiaProvider === "webgpu" ? "WebGPU" : "WASM"})
              </span>
            ) : null}
          </span>
          <select
            value={modelVariant}
            disabled={isInitializing || isSwitchingModel}
            onChange={(e) =>
              void handleModelChange(e.target.value as MaiaModelVariant)
            }
            className="rounded-md border border-zinc-300 bg-transparent px-3 py-2 text-sm font-normal outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:focus:border-zinc-100"
          >
            <option value="5m">5m (Fast)</option>
            <option value="23m">23m (Stronger)</option>
          </select>
        </label>

        <label className="flex flex-col gap-1.5 text-sm font-medium">
          <span>Temperature ({temperature.toFixed(2)})</span>
          <input
            type="range"
            min={MIN_TEMPERATURE}
            max={MAX_TEMPERATURE}
            step={TEMPERATURE_STEP}
            value={temperature}
            onChange={(e) =>
              handleTemperatureChange(Number.parseFloat(e.target.value))
            }
            className="mt-2 accent-zinc-900 dark:accent-zinc-100"
          />
        </label>
      </div>

      <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          <span>Position (FEN or UCI moves)</span>
          <input
            type="text"
            value={positionInput}
            onChange={(e) => setPositionInput(e.target.value)}
            autoComplete="off"
            className="rounded-md border border-zinc-300 bg-transparent px-3 py-2 font-mono text-xs font-normal outline-none focus:border-zinc-900 dark:border-zinc-700 dark:focus:border-zinc-100"
          />
        </label>

        <label className="flex flex-col gap-1.5 text-sm font-medium">
          <span>Twin plays as</span>
          <select
            value={twinSide}
            onChange={(e) =>
              handleTwinSideChange(e.target.value as PlayerColor)
            }
            className="rounded-md border border-zinc-300 bg-transparent px-3 py-2 text-sm font-normal outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:focus:border-zinc-100"
          >
            <option value="white">White</option>
            <option value="black">Black</option>
          </select>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={pickDisabled}
          onClick={() => void handlePickMove()}
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
        >
          {isThinking
            ? "Thinking..."
            : isInitializing || isSwitchingModel
              ? "Loading engine..."
              : "Pick move"}
        </button>

        <button
          type="button"
          onClick={handleResetSession}
          className="rounded-md border border-zinc-300 px-4 py-2 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
        >
          Reset session
        </button>

        {sessionResetNotice && (
          <span className="text-xs text-zinc-600 dark:text-zinc-400">
            Session history cleared.
          </span>
        )}
      </div>

      {positionError && (
        <div
          role="alert"
          className="rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200"
        >
          {positionError}
        </div>
      )}

      {moveDecision && (
        <div className="flex flex-col gap-3 rounded-md border border-zinc-200 bg-zinc-50 p-3 text-sm dark:border-zinc-800 dark:bg-zinc-900/50">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
            <div>
              <span className="text-xs text-zinc-500 dark:text-zinc-400">
                Move:{" "}
              </span>
              <span className="font-mono font-semibold">
                {moveDecision.uci}
              </span>
            </div>
            <div>
              <span className="text-xs text-zinc-500 dark:text-zinc-400">
                Source:{" "}
              </span>
              <span className="font-medium">{moveDecision.source}</span>
            </div>
            <div>
              <span className="text-xs text-zinc-500 dark:text-zinc-400">
                Think time:{" "}
              </span>
              <span className="font-medium">
                {formatThinkDelay(moveDecision.thinkDelayMs)}
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <p className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
              Top candidate probabilities
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-left font-mono text-xs">
                <thead>
                  <tr className="border-b border-zinc-200 text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                    <th className="py-1 pr-4">UCI</th>
                    <th className="py-1 pr-4">Final</th>
                    <th className="py-1 pr-4">Maia</th>
                    <th className="py-1 pr-4">Opening</th>
                    <th className="py-1">cpLoss</th>
                  </tr>
                </thead>
                <tbody>
                  {moveDecision.candidates.map((cand) => (
                    <tr
                      key={cand.uci}
                      className="border-b border-zinc-100 last:border-0 dark:border-zinc-800/60"
                    >
                      <td className="py-1 pr-4 font-semibold">{cand.uci}</td>
                      <td className="py-1 pr-4">
                        {(cand.probability * 100).toFixed(1)}%
                      </td>
                      <td className="py-1 pr-4">
                        {(cand.maiaProbability * 100).toFixed(1)}%
                      </td>
                      <td className="py-1 pr-4">
                        {cand.openingProbability !== null
                          ? `${(cand.openingProbability * 100).toFixed(1)}%`
                          : "—"}
                      </td>
                      <td className="py-1">
                        {cand.cpLoss !== null ? `${cand.cpLoss}` : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
