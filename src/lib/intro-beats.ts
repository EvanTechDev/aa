import { clamp } from "./utils";

export interface BeatAnalysis {
  bpm: number | null;
  confidence: number;
  phase: number;
  barOffset: number;
}

export interface IntroAnalysis {
  startAt: number;
  suggestedFadeInSeconds: number;
}

const EMPTY_BEATS: BeatAnalysis = { bpm: null, confidence: 0, phase: 0, barOffset: 0 };

function percentile(values: number[], ratio: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
}

function createOnsetEnvelope(envelope: number[]): number[] {
  if (envelope.length < 3) return envelope.map(() => 0);
  const raw = envelope.map(() => 0);
  for (let index = 1; index < envelope.length; index += 1) {
    raw[index] = Math.max(0, Math.log((envelope[index] + 1e-8) / (envelope[index - 1] + 1e-8)));
  }
  const onset = raw.map(() => 0);
  for (let index = 1; index < raw.length; index += 1) {
    let mean = 0;
    let count = 0;
    for (let offset = -4; offset <= 4; offset += 1) {
      const sample = index + offset;
      if (sample > 0 && sample < raw.length) {
        mean += raw[sample];
        count += 1;
      }
    }
    onset[index] = Math.max(0, raw[index] - (count ? mean / count : 0) * 0.55);
  }
  const scale = Math.max(1e-6, percentile(onset.filter((value) => value > 0), 0.95));
  return onset.map((value) => Math.min(1, value / scale));
}

function correlation(values: number[], lag: number): number {
  if (lag <= 0 || lag >= values.length - 2) return 0;
  let numerator = 0;
  let leftEnergy = 0;
  let rightEnergy = 0;
  for (let index = lag; index < values.length; index += 1) {
    const left = values[index];
    const right = values[index - lag];
    numerator += left * right;
    leftEnergy += left * left;
    rightEnergy += right * right;
  }
  return numerator / Math.max(1e-8, Math.sqrt(leftEnergy * rightEnergy));
}

export function analyzeBeats(envelope: number[], sampleRate: number): BeatAnalysis {
  if (envelope.length < sampleRate * 8 || sampleRate <= 0) return EMPTY_BEATS;
  const windowSeconds = 1 / sampleRate;
  const onset = createOnsetEnvelope(envelope);
  const mean = onset.reduce((sum, value) => sum + value, 0) / onset.length;
  const centered = onset.map((value) => value - mean);
  const minLag = Math.max(2, Math.floor(60 / 170 / windowSeconds));
  const maxLag = Math.min(Math.floor(centered.length / 4), Math.ceil(60 / 70 / windowSeconds));
  if (maxLag <= minLag) return EMPTY_BEATS;

  let bestLag = minLag;
  let bestScore = -Infinity;
  const scores = new Map<number, number>();
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    const score = correlation(centered, lag) + correlation(centered, lag * 2) * 0.25;
    scores.set(lag, score);
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }
  if (!Number.isFinite(bestScore) || bestScore < 0.12) return EMPTY_BEATS;

  const left = scores.get(bestLag - 1) ?? bestScore;
  const right = scores.get(bestLag + 1) ?? bestScore;
  const denominator = left - 2 * bestScore + right;
  const adjustment = Math.abs(denominator) > 1e-8
    ? clamp(0.5 * (left - right) / denominator, -0.5, 0.5)
    : 0;
  const period = (bestLag + adjustment) * windowSeconds;
  const bpm = 60 / period;
  if (bpm < 65 || bpm > 175) return EMPTY_BEATS;

  let bestPhase = 0;
  let bestPhaseScore = -1;
  const phaseSteps = Math.max(1, Math.ceil(period * sampleRate * 2));
  for (let step = 0; step < phaseSteps; step += 1) {
    const phase = step / phaseSteps * period;
    let score = 0;
    let count = 0;
    for (let time = phase; time < envelope.length * windowSeconds; time += period) {
      const index = Math.round(time * sampleRate);
      score += Math.max(onset[index - 1] ?? 0, onset[index] ?? 0, onset[index + 1] ?? 0);
      count += 1;
    }
    if (count && score / count > bestPhaseScore) {
      bestPhaseScore = score / count;
      bestPhase = phase;
    }
  }

  let barOffset = 0;
  let bestBarScore = -Infinity;
  for (let offset = 0; offset < 4; offset += 1) {
    let downbeats = 0;
    let downbeatCount = 0;
    let others = 0;
    let otherCount = 0;
    for (let beat = 0; ; beat += 1) {
      const time = bestPhase + beat * period;
      if (time >= envelope.length * windowSeconds) break;
      const value = Math.max(
        onset[Math.round(time * sampleRate) - 1] ?? 0,
        onset[Math.round(time * sampleRate)] ?? 0,
        onset[Math.round(time * sampleRate) + 1] ?? 0,
      );
      if (beat % 4 === offset) {
        downbeats += value;
        downbeatCount += 1;
      } else {
        others += value;
        otherCount += 1;
      }
    }
    const score = downbeats / Math.max(1, downbeatCount) - others / Math.max(1, otherCount) * 0.35;
    if (score > bestBarScore) {
      bestBarScore = score;
      barOffset = offset;
    }
  }

  return {
    bpm: Math.round(bpm * 10) / 10,
    confidence: clamp(bestScore, 0, 1),
    phase: bestPhase,
    barOffset,
  };
}

export function alignFadeStartToBeat(start: number, beats: BeatAnalysis): { start: number; aligned: boolean } {
  if (!beats.bpm || beats.confidence < 0.18) return { start, aligned: false };
  const period = 60 / beats.bpm;
  const bar = period * 4;
  const firstBar = beats.phase + beats.barOffset * period;
  const firstIndex = Math.floor((start - firstBar) / bar) - 1;
  let candidate = -Infinity;
  for (let index = firstIndex; index <= firstIndex + 3; index += 1) {
    const time = firstBar + index * bar;
    if (time >= start - 0.8 && time <= start + 0.12) candidate = Math.max(candidate, time);
  }
  if (Number.isFinite(candidate)) {
    return { start: Math.max(0, candidate), aligned: Math.abs(candidate - start) > 0.04 };
  }

  const beatIndex = Math.floor((start - beats.phase) / period);
  const beat = beats.phase + beatIndex * period;
  if (beat >= start - 0.35 && beat <= start + 0.05) {
    return { start: Math.max(0, beat), aligned: Math.abs(beat - start) > 0.04 };
  }
  return { start, aligned: false };
}

export function analyzeIntro(envelope: number[], sampleRate: number): IntroAnalysis {
  if (envelope.length === 0 || sampleRate <= 0) return { startAt: 0, suggestedFadeInSeconds: 3 };
  const windowSeconds = 1 / sampleRate;
  const reference = Math.max(1e-6, percentile(envelope.slice(0, Math.min(envelope.length, sampleRate * 60)), 0.9));
  const audibleThreshold = Math.max(0.0001, reference * 0.02);
  let firstAudible = 0;
  for (let index = 0; index < Math.min(envelope.length, sampleRate * 20); index += 1) {
    if (envelope[index] < audibleThreshold) continue;
    let sustained = 0;
    for (let offset = 0; offset < 5 && index + offset < envelope.length; offset += 1) {
      if (envelope[index + offset] >= audibleThreshold * 0.65) sustained += 1;
    }
    if (sustained >= 3) {
      firstAudible = index;
      break;
    }
  }
  const startAt = Math.max(0, (firstAudible - 1) * windowSeconds);
  const startIndex = Math.min(envelope.length - 1, Math.floor(startAt * sampleRate));
  const onset = createOnsetEnvelope(envelope.slice(0, Math.min(envelope.length, sampleRate * 35)));
  const onsetThreshold = Math.max(0.12, percentile(onset.filter((value) => value > 0), 0.8) * 0.55);
  let firstStrongBeat: number | null = null;
  const beatSearchStart = startIndex + Math.floor(sampleRate * 0.5);
  for (let index = Math.max(1, beatSearchStart); index < onset.length - 1; index += 1) {
    if (
      onset[index] >= onsetThreshold
      && onset[index] >= onset[index - 1]
      && onset[index] >= onset[index + 1]
      && envelope[index] >= reference * 0.12
    ) {
      firstStrongBeat = index * windowSeconds;
      break;
    }
  }

  const initialRatio = envelope[startIndex] / reference;
  const timeToBeat = firstStrongBeat === null ? Infinity : firstStrongBeat - startAt;
  let suggestedFadeInSeconds: number;
  if (initialRatio >= 0.35 || timeToBeat <= 0.8) suggestedFadeInSeconds = 0.6;
  else if (timeToBeat >= 4) suggestedFadeInSeconds = clamp(2 + timeToBeat * 0.25, 2.5, 6);
  else if (initialRatio < 0.08) suggestedFadeInSeconds = 2.8;
  else suggestedFadeInSeconds = 1.5;

  return {
    startAt: Math.round(startAt * 100) / 100,
    suggestedFadeInSeconds: Math.round(suggestedFadeInSeconds * 10) / 10,
  };
}
