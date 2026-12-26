import type { FadeAnalysis, FadeReason } from "@shared/types";
import { MAX_LOUDNESS_BOOST_GAIN } from "./loudness";
import { CONTROL_FADE_SECONDS } from "./control-fade";
import { clamp } from "./utils";

export interface EnvelopePlan {
  attack: number;
  release: number;
  fadeStart: number;
  startGain: number;
  targetGain: number;
  releaseStartGain: number;
  endGain: 0;
  toneEndHz: number | null;
}

type AnalysisHint = Pick<FadeAnalysis, "fadeOutSeconds" | "reason" | "energyTrend">;
type CurvePoint = readonly [progress: number, gain: number];

const CURVES: Record<FadeReason, readonly CurvePoint[]> = {
  energetic: [[0, 1], [0.18, 0.9], [0.52, 0.5], [0.84, 0.14], [1, 0]],
  balanced: [[0, 1], [0.15, 0.82], [0.55, 0.38], [0.85, 0.1], [1, 0]],
  natural: [[0, 1], [0.25, 0.94], [0.7, 0.55], [0.9, 0.12], [1, 0]],
  "trailing-silence": [[0, 1], [0.2, 0.7], [0.65, 0.25], [0.88, 0.06], [1, 0]],
  fallback: [[0, 1], [0.2, 0.85], [0.5, 0.5], [0.8, 0.15], [1, 0]],
};

function smoothstep(progress: number) {
  const value = clamp(progress, 0, 1);
  return value * value * (3 - 2 * value);
}

function curvePoints(reason: FadeReason, energyTrend = 0) {
  const base = CURVES[reason].slice(0, -1);
  const pressure = clamp(energyTrend / 4, -1, 1);
  return [
    ...base.map(([progress, gain], index) => [progress, index === 0 ? gain : gain ** (1 + pressure * 0.28)] as const),
    [1, 0] as const,
  ];
}

function monotoneSlopes(points: readonly CurvePoint[]) {
  const intervals = points.slice(1).map((point, index) => point[0] - points[index][0]);
  const deltas = points.slice(1).map((point, index) => (point[1] - points[index][1]) / intervals[index]);
  const slopes = points.map((_, index) => {
    if (index === 0) return deltas[0];
    if (index === points.length - 1) return deltas.at(-1) ?? 0;
    const previous = deltas[index - 1];
    const next = deltas[index];
    if (previous === 0 || next === 0 || Math.sign(previous) !== Math.sign(next)) return 0;
    const before = intervals[index - 1];
    const after = intervals[index];
    const weightA = 2 * after + before;
    const weightB = after + 2 * before;
    return (weightA + weightB) / (weightA / previous + weightB / next);
  });
  return { intervals, deltas, slopes };
}

export function fadeCurveValue(
  progress: number,
  reason: FadeReason,
  energyTrend = 0,
): number {
  const value = clamp(progress, 0, 1);
  if (value === 0) return 1;
  if (value === 1) return 0;
  const points = curvePoints(reason, energyTrend).map(([position, gain]) => [
    position,
    20 * Math.log10(Math.max(0.0001, gain)),
  ] as const);
  const { intervals, deltas, slopes } = monotoneSlopes(points);
  for (let index = 1; index < points.length; index += 1) {
    const [endAt] = points[index];
    if (value > endAt) continue;
    const [startAt, startDb] = points[index - 1];
    const [, endDb] = points[index];
    const interval = intervals[index - 1];
    const position = (value - startAt) / interval;
    const position2 = position * position;
    const position3 = position2 * position;
    const decibels = (2 * position3 - 3 * position2 + 1) * startDb
      + (position3 - 2 * position2 + position) * interval * slopes[index - 1]
      + (-2 * position3 + 3 * position2) * endDb
      + (position3 - position2) * interval * slopes[index];
    return 10 ** (decibels / 20);
  }
  return 0;
}

export function planEnvelope({
  remaining,
  targetGain,
  fadeIn,
  currentGain,
  resume,
  analysis,
}: {
  remaining: number;
  targetGain: number;
  fadeIn: number;
  currentGain: number;
  resume: boolean;
  analysis?: AnalysisHint | null;
}): EnvelopePlan {
  const safeRemaining = Math.max(0.05, remaining);
  const target = clamp(targetGain, 0, MAX_LOUDNESS_BOOST_GAIN);
  const reason = analysis?.reason ?? "fallback";
  const fadeOut = clamp(analysis?.fadeOutSeconds ?? 4, 0.1, 12);
  const alreadyFading = resume && safeRemaining <= fadeOut + 0.05;
  const attack = alreadyFading
    ? 0
    : Math.min(resume ? CONTROL_FADE_SECONDS : Math.max(0, fadeIn), safeRemaining * 0.25);
  const release = alreadyFading
    ? safeRemaining
    : Math.min(fadeOut, safeRemaining - attack);

  return {
    attack,
    release,
    fadeStart: safeRemaining - release,
    startGain: resume ? clamp(currentGain, 0, target) : 0,
    targetGain: target,
    releaseStartGain: alreadyFading ? clamp(currentGain, 0, target) : target,
    endGain: 0,
    toneEndHz: reason === "energetic" ? 6500 : reason === "balanced" ? 11000 : null,
  };
}

export function createGainCurves(
  plan: EnvelopePlan,
  reason: FadeReason,
  energyTrend = 0,
  pointCount = 257,
): { attack: Float32Array; release: Float32Array } {
  const count = Math.max(2, Math.floor(pointCount));
  const attack = new Float32Array(count);
  const release = new Float32Array(count);
  for (let index = 0; index < count; index += 1) {
    const progress = index / (count - 1);
    attack[index] = plan.startGain
      + (plan.targetGain - plan.startGain) * smoothstep(progress);
    release[index] = plan.releaseStartGain * fadeCurveValue(progress, reason, energyTrend);
  }
  attack[count - 1] = plan.targetGain;
  release[count - 1] = 0;
  return { attack, release };
}
