import { clamp } from "./utils";

export const CONTROL_FADE_SECONDS = 0.35;

export function controlFadeValue(start: number, target: number, progress: number): number {
  const from = clamp(start, 0, 1);
  const to = clamp(target, 0, 1);
  const safeProgress = clamp(progress, 0, 1);
  const eased = safeProgress * safeProgress * (3 - 2 * safeProgress);
  return from + (to - from) * eased;
}
