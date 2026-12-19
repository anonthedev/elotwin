import { Chess } from "chessops/chess";
import { makeFen, parseFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import type { PlayerColor } from "@/lib/ingestion/types";
import { MAX_OPENING_PLY, MIN_TREE_WEIGHT } from "@/lib/persona/opening-tree";
import {
  moveToStandardUci,
  resolveLegalMoveFromUci,
  toFen4,
} from "@/lib/persona/position";
import type { OpeningTree } from "@/lib/persona/types";
import { lookupOpeningByFen4 } from "@/lib/prep/eco";

export type DrillReplyMode = "weighted" | "mainline";

export const DRILL_MAX_PLY = 20;
export const DRILL_REPLY_MODE_KEY = "elotwin:drill-reply-mode";

export interface ChessBoardArrow {
  orig: string;
  dest: string;
  brush: "green" | "blue" | "yellow" | "red";
  lineWidth?: number;
}

export interface RepertoireMoveEntry {
  uci: string;
  san: string;
  from: string;
  to: string;
  weight: number;
  share: number;
  fenAfter: string;
  fen4After: string;
  ecoName: string | null;
}

function compareRepertoireMoves(
  a: Pick<RepertoireMoveEntry, "weight" | "uci">,
  b: Pick<RepertoireMoveEntry, "weight" | "uci">,
): number {
  if (a.weight !== b.weight) return b.weight - a.weight;
  if (a.uci < b.uci) return -1;
  if (a.uci > b.uci) return 1;
  return 0;
}

function scaleArrowWidth(share: number): number {
  const clamped = Number.isFinite(share) ? Math.min(1, Math.max(0, share)) : 0;
  return Math.round(5 + clamped * 6);
}

export function getTwinBookMoves(
  tree: OpeningTree | null | undefined,
  color: PlayerColor,
  fen4: string,
  fen: string,
  ply: number,
): RepertoireMoveEntry[] {
  if (!tree || ply + 1 > MAX_OPENING_PLY) return [];

  const node = tree[color][fen4];
  if (!node || node.totalWeight < MIN_TREE_WEIGHT) return [];

  const setup = parseFen(fen);
  if (!setup.isOk) return [];
  const position = Chess.fromSetup(setup.value);
  if (!position.isOk) return [];
  const pos = position.value;

  const legal: RepertoireMoveEntry[] = [];
  let totalLegalWeight = 0;

  for (const [rawUci, weight] of Object.entries(node.moves)) {
    if (!(weight > 0)) continue;
    const move = resolveLegalMoveFromUci(pos, rawUci);
    if (!move || !("from" in move)) continue;

    const uci = moveToStandardUci(pos, move);
    const next = pos.clone();
    next.play(move);
    const fenAfter = makeFen(next.toSetup());
    const fen4After = toFen4(fenAfter);
    legal.push({
      uci,
      san: makeSan(pos, move),
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      weight,
      share: 0,
      fenAfter,
      fen4After,
      ecoName: lookupOpeningByFen4(fen4After)?.name ?? null,
    });
    totalLegalWeight += weight;
  }

  if (!(totalLegalWeight > 0)) return [];

  for (const entry of legal) {
    entry.share = entry.weight / totalLegalWeight;
  }

  legal.sort(compareRepertoireMoves);
  return legal;
}

export function pickTwinDrillMove(
  entries: ReadonlyArray<RepertoireMoveEntry>,
  mode: DrillReplyMode,
  rng: () => number = Math.random,
): RepertoireMoveEntry | null {
  if (entries.length === 0) return null;

  const sorted = [...entries].sort(compareRepertoireMoves);
  if (mode === "mainline") return sorted[0];

  const total = sorted.reduce((sum, entry) => sum + entry.weight, 0);
  if (!(total > 0)) return sorted[0];

  let ticket = rng() * total;
  for (const entry of sorted) {
    ticket -= entry.weight;
    if (ticket < 0) return entry;
  }
  return sorted[sorted.length - 1];
}

export function buildBookArrows(
  entries: ReadonlyArray<RepertoireMoveEntry>,
  maxArrows: number = 3,
): ChessBoardArrow[] {
  const limit = Math.max(0, maxArrows);
  return [...entries]
    .sort(compareRepertoireMoves)
    .slice(0, limit)
    .map((entry, index) => ({
      orig: entry.from,
      dest: entry.to,
      brush: index === 0 ? "green" : "blue",
      lineWidth: scaleArrowWidth(entry.share),
    }));
}

export function buildPrepUrl(
  chesscomUsername?: string,
  lichessUsername?: string,
): string {
  const params: string[] = [];
  const chesscom = chesscomUsername?.trim() ?? "";
  const lichess = lichessUsername?.trim() ?? "";
  if (chesscom) params.push(`chesscom=${encodeURIComponent(chesscom)}`);
  if (lichess) params.push(`lichess=${encodeURIComponent(lichess)}`);
  return params.length > 0 ? `/prep?${params.join("&")}` : "/prep";
}

function isDrillReplyMode(value: string | null): value is DrillReplyMode {
  return value === "weighted" || value === "mainline";
}

function defaultStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readStoredDrillReplyMode(
  storage?: Pick<Storage, "getItem"> | null,
): DrillReplyMode {
  const store = storage === undefined ? defaultStorage() : storage;
  if (!store) return "weighted";
  try {
    const raw = store.getItem(DRILL_REPLY_MODE_KEY);
    if (isDrillReplyMode(raw)) return raw;
  } catch {
    // Ignore storage read errors (private mode, denied access).
  }
  return "weighted";
}

export function writeStoredDrillReplyMode(
  mode: DrillReplyMode,
  storage?: Pick<Storage, "setItem"> | null,
): void {
  const store = storage === undefined ? defaultStorage() : storage;
  if (!store || !isDrillReplyMode(mode)) return;
  try {
    store.setItem(DRILL_REPLY_MODE_KEY, mode);
  } catch {
    // Ignore storage write errors.
  }
}
