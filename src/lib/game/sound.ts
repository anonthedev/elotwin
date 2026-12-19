import type { SoundKind } from "./types";

let sharedContext: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AudioCtx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return null;

  if (!sharedContext) {
    try {
      sharedContext = new AudioCtx();
    } catch {
      return null;
    }
  }
  if (sharedContext.state === "suspended") {
    void sharedContext.resume().catch(() => {});
  }
  return sharedContext;
}

function playTone(
  ctx: AudioContext,
  frequency: number,
  durationSec: number,
  type: OscillatorType,
  gainPeak: number,
  delaySec: number = 0,
): void {
  const start = ctx.currentTime + delaySec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(frequency, start);

  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(gainPeak, start + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + durationSec);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(start);
  osc.stop(start + durationSec + 0.01);
}

export function playChessSound(kind: SoundKind, enabled: boolean): void {
  if (!enabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  switch (kind) {
    case "move":
      playTone(ctx, 260, 0.07, "triangle", 0.14);
      break;
    case "capture":
      playTone(ctx, 180, 0.09, "sawtooth", 0.16);
      playTone(ctx, 120, 0.07, "triangle", 0.14, 0.02);
      break;
    case "check":
      playTone(ctx, 520, 0.11, "sine", 0.16);
      playTone(ctx, 680, 0.12, "sine", 0.14, 0.06);
      break;
    case "castle":
      playTone(ctx, 240, 0.07, "triangle", 0.14);
      playTone(ctx, 320, 0.08, "triangle", 0.14, 0.06);
      break;
    case "promotion":
      playTone(ctx, 440, 0.08, "sine", 0.14);
      playTone(ctx, 660, 0.12, "sine", 0.16, 0.07);
      break;
    case "gameEnd":
      playTone(ctx, 440, 0.14, "sine", 0.15);
      playTone(ctx, 330, 0.22, "sine", 0.15, 0.11);
      break;
  }
}
