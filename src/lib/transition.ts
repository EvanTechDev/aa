import type { Track } from "@shared/types";
import { clamp } from "./utils";

export function planAutoGap(current: Track | null, next: Track, baseSeconds = 3): number {
  const reason = current?.analysis?.reason;
  const outroAdjustment = reason === "energetic" ? -0.35
    : reason === "natural" ? 0.35
      : reason === "trailing-silence" ? 0.2
        : 0;
  const fadeIn = next.analysis?.suggestedFadeInSeconds;
  const introAdjustment = fadeIn === undefined ? 0
    : fadeIn <= 0.75 ? 0.25
      : fadeIn >= 2.8 ? -0.25
        : 0;
  const currentBpm = current?.analysis?.bpm;
  const nextBpm = next.analysis?.bpm;
  const tempoAdjustment = currentBpm && nextBpm && Math.abs(currentBpm - nextBpm) <= 4 ? -0.15 : 0;
  const gap = clamp(Math.max(0, baseSeconds) + outroAdjustment + introAdjustment + tempoAdjustment, 2, 4);
  return Math.round(gap * 10) / 10;
}
