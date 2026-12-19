import type { NormalizedGame } from "@/lib/ingestion/types";
import { extractClockProfile } from "./clock";
import { computePlatformElos, computeTargetElo } from "./elo";
import { estimateInitialBlunderProfile } from "./guardrail";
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
  const blunder =
    existingBlunder?.isMeasured
      ? existingBlunder
      : estimateInitialBlunderProfile(targetElo);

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
