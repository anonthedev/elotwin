"use client";

import type { PlayerColor } from "@/lib/ingestion/types";
import { evalToBarPercent, formatEvalScore } from "@/lib/review/analysis";
import { cn } from "@/lib/utils";

export interface EvalBarProps {
  evalCpWhite: number;
  mateInWhite: number | null;
  orientation: PlayerColor;
  className?: string;
}

export function EvalBar({
  evalCpWhite,
  mateInWhite,
  orientation,
  className,
}: EvalBarProps) {
  const whitePct = evalToBarPercent(evalCpWhite, mateInWhite);
  const scoreLabel = formatEvalScore(evalCpWhite, mateInWhite);
  const whiteLeads = whitePct >= 50;
  const labelAtBottom = orientation === "white" ? whiteLeads : !whiteLeads;

  return (
    <div
      role="img"
      aria-label={`Evaluation ${scoreLabel}`}
      className={cn(
        "relative w-7 shrink-0 self-stretch select-none overflow-hidden rounded-lg border border-brass/25 sm:w-8",
        className,
      )}
    >
      <div className="absolute inset-0 bg-[#1A1C1A]" />
      <div
        className={cn(
          "absolute inset-x-0 bg-[#EFE9DC] transition-[height] duration-300 ease-out",
          orientation === "white" ? "bottom-0" : "top-0",
        )}
        style={{ height: `${whitePct}%` }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-1 top-1/2 z-10 h-px -translate-y-1/2 bg-[#D4A853]"
      />
      <span
        className={cn(
          "pointer-events-none absolute inset-x-0 z-20 text-center font-mono text-[10px] font-semibold tabular-nums leading-none",
          labelAtBottom ? "bottom-1" : "top-1",
          whiteLeads ? "text-[#1A1C1A]" : "text-[#F5EFE3]",
        )}
      >
        {scoreLabel}
      </span>
    </div>
  );
}
