"use client";

import { Chessground } from "chessground";
import type { Api } from "chessground/api";
import type { Config } from "chessground/config";
import type { DrawShape } from "chessground/draw";
import type { Key } from "chessground/types";
import "chessground/assets/chessground.base.css";
import "chessground/assets/chessground.brown.css";
import "chessground/assets/chessground.cburnett.css";
import { memo, useEffect, useRef } from "react";
import type { BoardThemeId } from "@/lib/game/time-controls";
import type { PlayerColor } from "@/lib/ingestion/types";
import type { ChessBoardArrow } from "@/lib/prep/repertoire";
import { cn } from "@/lib/utils";

interface ChessBoardProps {
  fen: string;
  orientation: PlayerColor;
  turnColor: PlayerColor;
  playerColor: PlayerColor;
  dests: Map<string, string[]>;
  lastMoveFrom?: string;
  lastMoveTo?: string;
  inCheck: boolean;
  interactive: boolean;
  syncNonce: number;
  theme?: BoardThemeId;
  arrows?: ReadonlyArray<ChessBoardArrow>;
  onMoveAttempt: (from: string, to: string) => void;
}

export const ChessBoard = memo(function ChessBoard({
  fen,
  orientation,
  turnColor,
  playerColor,
  dests,
  lastMoveFrom,
  lastMoveTo,
  inCheck,
  interactive,
  syncNonce,
  theme = "felt",
  arrows,
  onMoveAttempt,
}: ChessBoardProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<Api | null>(null);
  const onMoveRef = useRef(onMoveAttempt);

  useEffect(() => {
    onMoveRef.current = onMoveAttempt;
  }, [onMoveAttempt]);

  useEffect(() => {
    if (!containerRef.current) return;
    const api = Chessground(containerRef.current, {
      coordinates: true,
      viewOnly: false,
      animation: { enabled: true, duration: 150 },
      highlight: { lastMove: true, check: true },
      movable: {
        free: false,
        showDests: true,
        rookCastle: true,
        events: {
          after: (orig, dest) => {
            onMoveRef.current(orig, dest);
          },
        },
      },
    });
    apiRef.current = api;

    return () => {
      api.destroy();
      apiRef.current = null;
    };
  }, []);

  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;

    const config: Config = {
      fen,
      orientation,
      turnColor,
      check: inCheck ? turnColor : false,
      lastMove:
        lastMoveFrom && lastMoveTo
          ? ([lastMoveFrom, lastMoveTo] as Key[])
          : undefined,
      draggable: {
        enabled: interactive,
      },
      selectable: {
        enabled: interactive,
      },
      movable: {
        free: false,
        color: interactive ? playerColor : undefined,
        dests: interactive
          ? (dests as Map<Key, Key[]>)
          : new Map<Key, Key[]>(),
        showDests: interactive,
        rookCastle: true,
      },
      drawable: {
        enabled: false,
        visible: true,
        autoShapes: (arrows ?? []).map((arrow): DrawShape => ({
          orig: arrow.orig as Key,
          dest: arrow.dest as Key,
          brush: arrow.brush,
          ...(arrow.lineWidth ? { modifiers: { lineWidth: arrow.lineWidth } } : {}),
        })),
      },
    };

    api.state.dom.bounds.clear();
    api.set(config);
  }, [
    fen,
    orientation,
    turnColor,
    playerColor,
    dests,
    lastMoveFrom,
    lastMoveTo,
    inCheck,
    interactive,
    syncNonce,
    arrows,
  ]);

  const refreshBounds = () => {
    apiRef.current?.state.dom.bounds.clear();
  };

  return (
    <div
      ref={containerRef}
      onMouseDownCapture={refreshBounds}
      onTouchStartCapture={refreshBounds}
      className={cn(
        "cg-wrap aspect-square w-full max-w-[560px] select-none overflow-hidden rounded-xl border border-brass/30 shadow-[0_14px_38px_-18px_rgba(0,0,0,0.65)]",
        `board-theme-${theme}`,
      )}
    />
  );
});
