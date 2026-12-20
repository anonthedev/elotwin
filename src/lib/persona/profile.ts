import type { NormalizedGame } from "@/lib/ingestion/types";
import { extractClockProfile } from "./clock";
import { computePlatformElos, computeTargetElo } from "./elo";
import { recalibrateBlunderForElo } from "./guardrail";
import { buildOpeningTree } from "./opening-tree";
import { extractStyleProfile } from "./style";
import type { BlunderProfile, PersonaProfile } from "./types";

export function buildPersonaProfile(
  games: NormalizedGame[],
  nowMs: number = Date.now(),
  existingBlunder?: BlunderProfile,
): PersonaProfile {
  const targetElo = computeTargetElo(games, nowMs);
  const platformElos = computePlatformElos(games, nowMs);
  const openingTree = buildOpeningTree(games, nowMs);
  const style = extractStyleProfile(games);
  const clock = extractClockProfile(games);
  const blunder = recalibrateBlunderForElo(existingBlunder, targetElo);

  return {
    targetElo,
    platformElos,
    gameCount: games.length,
    openingTree,
    style,
    blunder,
    clock,
  };
}
