"use client";

import {
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { formatEvalScore } from "@/lib/review/analysis";
import type { AnalyzedMove, MoveClassification } from "@/lib/review/types";
import { cn } from "@/lib/utils";

export interface EvalGraphProps {
  moves: ReadonlyArray<AnalyzedMove>;
  selectedPly: number;
  onSelectPly: (ply: number) => void;
  className?: string;
}

const VIEW_W = 360;
const VIEW_H = 96;
const MID_Y = 48;
const AMP = 38;
const PAD_X = 4;
const CP_CLAMP = 600;

interface PlotPoint {
  ply: number;
  x: number;
  y: number;
}

interface PlotMarker extends PlotPoint {
  classification: Extract<MoveClassification, "mistake" | "blunder">;
}

function clampPly(ply: number, count: number): number {
  if (count <= 0) return 0;
  return Math.min(count, Math.max(0, ply));
}

function xForPly(ply: number, count: number): number {
  if (count <= 0) return VIEW_W / 2;
  return PAD_X + (ply / count) * (VIEW_W - PAD_X * 2);
}

function plyFromX(x: number, count: number): number {
  if (count <= 0) return 0;
  const span = VIEW_W - PAD_X * 2;
  const ratio = (x - PAD_X) / span;
  return clampPly(Math.round(ratio * count), count);
}

function yForCp(cp: number): number {
  const clamped = Math.max(-CP_CLAMP, Math.min(CP_CLAMP, cp));
  return MID_Y - (clamped / CP_CLAMP) * AMP;
}

function cpForMove(move: AnalyzedMove): number {
  if (move.mateInWhiteAfter !== null && move.mateInWhiteAfter !== 0) {
    return move.mateInWhiteAfter > 0 ? CP_CLAMP : -CP_CLAMP;
  }
  return Math.max(-CP_CLAMP, Math.min(CP_CLAMP, move.evalCpWhiteAfter));
}

function describePly(ply: number, moves: ReadonlyArray<AnalyzedMove>): string {
  if (ply <= 0 || !moves[ply - 1]) return "Start · 0.0";
  const move = moves[ply - 1];
  const score = formatEvalScore(move.evalCpWhiteAfter, move.mateInWhiteAfter);
  const moveNo = Math.ceil(ply / 2);
  const prefix = move.moverColor === "black" ? `${moveNo}...` : `${moveNo}.`;
  const tag =
    move.classification === "mistake"
      ? " · Mistake"
      : move.classification === "blunder"
        ? " · Blunder"
        : "";
  return `${prefix} ${move.san} · ${score}${tag}`;
}

function advantagePath(points: ReadonlyArray<PlotPoint>, side: "white" | "black"): string {
  const onSide = (y: number) => (side === "white" ? y < MID_Y - 0.01 : y > MID_Y + 0.01);
  const segments: string[] = [];
  let current: PlotPoint[] = [];

  const flush = () => {
    if (current.length === 0) return;
    const first = current[0];
    const last = current[current.length - 1];
    const commands = [
      `M ${first.x.toFixed(2)} ${MID_Y}`,
      ...current.map((point) => `L ${point.x.toFixed(2)} ${point.y.toFixed(2)}`),
      `L ${last.x.toFixed(2)} ${MID_Y}`,
      "Z",
    ];
    segments.push(commands.join(" "));
    current = [];
  };

  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    const inside = onSide(point.y);
    if (index > 0) {
      const prev = points[index - 1];
      const prevInside = onSide(prev.y);
      if (inside !== prevInside && prev.y !== point.y) {
        const t = (MID_Y - prev.y) / (point.y - prev.y);
        const cross: PlotPoint = {
          ply: point.ply,
          x: prev.x + t * (point.x - prev.x),
          y: MID_Y,
        };
        if (prevInside) {
          current.push(cross);
          flush();
        } else {
          current.push(cross);
        }
      }
    }
    if (inside) current.push(point);
  }
  flush();
  return segments.join(" ");
}

function clientToViewBoxX(svg: SVGSVGElement, clientX: number): number | null {
  const matrix = svg.getScreenCTM();
  if (!matrix) return null;
  const point = svg.createSVGPoint();
  point.x = clientX;
  point.y = 0;
  const local = point.matrixTransform(matrix.inverse());
  return local.x;
}

export function EvalGraph({
  moves,
  selectedPly,
  onSelectPly,
  className,
}: EvalGraphProps) {
  const draggingRef = useRef(false);
  const emittedPlyRef = useRef(selectedPly);
  const [hoverPly, setHoverPly] = useState<number | null>(null);

  useEffect(() => {
    emittedPlyRef.current = selectedPly;
  }, [selectedPly]);

  const maxPly = moves.length;
  const activePly = clampPly(selectedPly, maxPly);

  const plot = useMemo(() => {
    const points: PlotPoint[] = [{ ply: 0, x: xForPly(0, moves.length), y: yForCp(0) }];
    const markers: PlotMarker[] = [];

    for (let ply = 1; ply <= moves.length; ply += 1) {
      const move = moves[ply - 1];
      const point: PlotPoint = {
        ply,
        x: xForPly(ply, moves.length),
        y: yForCp(cpForMove(move)),
      };
      points.push(point);
      if (move.classification === "mistake" || move.classification === "blunder") {
        markers.push({ ...point, classification: move.classification });
      }
    }

    return {
      points,
      markers,
      line: points.map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(" "),
      whiteArea: advantagePath(points, "white"),
      blackArea: advantagePath(points, "black"),
    };
  }, [moves]);

  const active = plot.points[activePly] ?? plot.points[0];
  const hoverPoint = hoverPly === null ? null : (plot.points[hoverPly] ?? null);
  const tooltipLabel = hoverPoint ? describePly(hoverPoint.ply, moves) : null;
  const tooltipLeft = hoverPoint ? (hoverPoint.x / VIEW_W) * 100 : 0;
  const tooltipTop = hoverPoint ? (hoverPoint.y / VIEW_H) * 100 : 0;
  const tooltipTransform = hoverPoint
    ? `translate(${tooltipLeft < 18 ? "0" : tooltipLeft > 82 ? "-100%" : "-50%"}, ${tooltipTop < 28 ? "8px" : "calc(-100% - 8px)"})`
    : undefined;

  function selectPly(ply: number) {
    setHoverPly(ply);
    if (emittedPlyRef.current === ply) return;
    emittedPlyRef.current = ply;
    onSelectPly(ply);
  }

  function selectFromClientX(svg: SVGSVGElement, clientX: number) {
    const x = clientToViewBoxX(svg, clientX);
    if (x === null) return;
    selectPly(plyFromX(x, maxPly));
  }

  function handlePointerDown(event: ReactPointerEvent<SVGSVGElement>) {
    draggingRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus();
    selectFromClientX(event.currentTarget, event.clientX);
  }

  function handlePointerMove(event: ReactPointerEvent<SVGSVGElement>) {
    const x = clientToViewBoxX(event.currentTarget, event.clientX);
    if (x === null) return;
    const ply = plyFromX(x, maxPly);
    if (draggingRef.current) selectPly(ply);
    else setHoverPly(ply);
  }

  function handlePointerUp(event: ReactPointerEvent<SVGSVGElement>) {
    draggingRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const bounds = event.currentTarget.getBoundingClientRect();
    const inside =
      event.clientX >= bounds.left &&
      event.clientX <= bounds.right &&
      event.clientY >= bounds.top &&
      event.clientY <= bounds.bottom;
    if (!inside) setHoverPly(null);
  }

  function handlePointerLeave() {
    if (!draggingRef.current) setHoverPly(null);
  }

  function handleKeyDown(event: KeyboardEvent<SVGSVGElement>) {
    const current = emittedPlyRef.current;
    let next: number | null = null;
    if (event.key === "ArrowLeft" || event.key === "ArrowDown") next = current - 1;
    else if (event.key === "ArrowRight" || event.key === "ArrowUp") next = current + 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = maxPly;
    if (next === null) return;
    event.preventDefault();
    selectPly(clampPly(next, maxPly));
  }

  return (
    <div className={cn("relative w-full", className)}>
      <svg
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        preserveAspectRatio="none"
        role="slider"
        tabIndex={0}
        aria-label={`Evaluation graph, ${describePly(activePly, moves)}`}
        aria-valuemin={0}
        aria-valuemax={maxPly}
        aria-valuenow={activePly}
        aria-valuetext={describePly(activePly, moves)}
        className="h-24 w-full cursor-crosshair touch-none select-none outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brass"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        onBlur={() => {
          if (!draggingRef.current) setHoverPly(null);
        }}
        onKeyDown={handleKeyDown}
      >
        {plot.whiteArea ? (
          <path d={plot.whiteArea} className="fill-[#D4A853]/35 dark:fill-[#EFE9DC]/30" />
        ) : null}
        {plot.blackArea ? (
          <path d={plot.blackArea} className="fill-[#2A2E2C]/50 dark:fill-[#8A8478]/40" />
        ) : null}
        <line
          x1={PAD_X}
          x2={VIEW_W - PAD_X}
          y1={MID_Y}
          y2={MID_Y}
          className="stroke-foreground/35"
          strokeWidth={1}
          strokeDasharray="3 4"
        />
        <polyline
          points={plot.line}
          fill="none"
          className="stroke-foreground"
          strokeWidth={1.65}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        <line
          x1={active.x}
          x2={active.x}
          y1={7}
          y2={VIEW_H - 7}
          stroke="#D4A853"
          strokeWidth={1.35}
        />
        {plot.markers.map((marker) => (
          <circle
            key={`mark-${marker.ply}`}
            cx={marker.x}
            cy={marker.y}
            r={marker.classification === "blunder" ? 3.1 : 2.6}
            fill={marker.classification === "blunder" ? "#C84B31" : "#D4A853"}
            stroke="#111211"
            strokeWidth={0.8}
          />
        ))}
        <circle
          cx={active.x}
          cy={active.y}
          r={4}
          fill="#F5EFE3"
          stroke="#D4A853"
          strokeWidth={1.8}
        />
      </svg>
      {hoverPoint && tooltipLabel ? (
        <div
          role="tooltip"
          className="pointer-events-none absolute z-10 rounded-md border border-brass/40 bg-[#181A18] px-1.5 py-0.5 font-mono text-[10px] font-semibold whitespace-nowrap text-[#F5EFE3] tabular-nums shadow-[0_10px_24px_-14px_rgba(0,0,0,0.85)]"
          style={{
            left: `${tooltipLeft}%`,
            top: `${tooltipTop}%`,
            transform: tooltipTransform,
          }}
        >
          {tooltipLabel}
        </div>
      ) : null}
    </div>
  );
}
