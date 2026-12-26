import {
  ADAPTIVE_ANALYSIS_ALGORITHM,
  type FadeAnalysis,
  type FadeReason,
} from "@shared/types";
import { clamp } from "./utils";
import { alignFadeStartToBeat, analyzeBeats, analyzeIntro } from "./intro-beats";
import { detectTrailingAudioLogo } from "./audio-watermark";
import { measureLoudness } from "./loudness";
import { analyzeShortTermGain, analyzeSubsonicHighPass } from "./short-term-loudness";

const WINDOW_SECONDS = 0.05;
const TAIL_SECONDS = 30;

function rmsForWindow(
  channels: Float32Array[],
  start: number,
  end: number,
) {
  let sum = 0;
  let count = 0;
  for (const channel of channels) {
    const safeEnd = Math.min(end, channel.length);
    for (let index = start; index < safeEnd; index += 1) {
      const sample = channel[index];
      sum += sample * sample;
    }
    count += Math.max(0, safeEnd - start);
  }
  return count === 0 ? 0 : Math.sqrt(sum / count);
}

function percentile(values: number[], ratio: number) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
}

function energyTrend(values: number[]): number {
  if (values.length < 4) return 0;
  const meanX = (values.length - 1) / 2;
  const decibels = values.map((value) => 20 * Math.log10(Math.max(0.00001, value)));
  const meanY = decibels.reduce((sum, value) => sum + value, 0) / decibels.length;
  let numerator = 0;
  let denominator = 0;
  for (let index = 0; index < values.length; index += 1) {
    const x = index - meanX;
    numerator += x * (decibels[index] - meanY);
    denominator += x * x;
  }
  return denominator === 0 ? 0 : numerator / denominator / WINDOW_SECONDS;
}

function quietFadeStart(
  tailRms: number[],
  tailStartSeconds: number,
  desiredStart: number,
  effectiveEnd: number,
): number {
  const first = Math.max(0, Math.floor((desiredStart - 0.3 - tailStartSeconds) / WINDOW_SECONDS));
  const last = Math.min(
    tailRms.length - 1,
    Math.ceil((desiredStart + 0.3 - tailStartSeconds) / WINDOW_SECONDS),
  );
  let bestIndex = -1;
  let bestRms = Number.POSITIVE_INFINITY;
  for (let index = first; index <= last; index += 1) {
    const time = tailStartSeconds + index * WINDOW_SECONDS;
    if (time < 0 || time >= effectiveEnd - 0.1 || tailRms[index] >= bestRms) continue;
    bestIndex = index;
    bestRms = tailRms[index];
  }
  return bestIndex < 0 ? desiredStart : tailStartSeconds + bestIndex * WINDOW_SECONDS;
}

export function analyzePcm(
  channels: Float32Array[],
  sampleRate: number,
  duration = channels[0] ? channels[0].length / sampleRate : 0,
): Omit<FadeAnalysis, "analyzedAt"> {
  if (channels.length === 0 || channels[0].length === 0 || sampleRate <= 0 || duration <= 0) {
    return {
      effectiveEnd: Math.max(0, duration),
      fadeOutSeconds: 4,
      trailingSilence: 0,
      endingRms: 0,
      energyTrend: 0,
      startAt: 0,
      suggestedFadeInSeconds: 3,
      bpm: null,
      beatAligned: false,
      integratedLufs: null,
      truePeakDbtp: null,
      loudnessRange: null,
      loudnessGainDb: 0,
      shortTermGain: null,
      subsonicHighPassHz: null,
      audioLogoStart: null,
      audioLogoEnd: null,
      reason: "fallback",
      algorithm: ADAPTIVE_ANALYSIS_ALGORITHM,
    };
  }

  const windowSize = Math.max(1, Math.floor(sampleRate * WINDOW_SECONDS));
  const totalSamples = Math.min(channels[0].length, Math.floor(duration * sampleRate));
  const envelope: number[] = [];
  for (let start = 0; start < totalSamples; start += windowSize) {
    envelope.push(rmsForWindow(channels, start, start + windowSize));
  }
  const envelopeSampleRate = 1 / WINDOW_SECONDS;
  const intro = analyzeIntro(envelope, envelopeSampleRate);
  const beats = analyzeBeats(envelope, envelopeSampleRate);
  const referenceWindows: number[] = [];
  const referenceCount = Math.min(240, Math.max(1, Math.floor(totalSamples / windowSize)));
  for (let index = 0; index < referenceCount; index += 1) {
    const sample = Math.floor((index / referenceCount) * Math.max(0, totalSamples - windowSize));
    referenceWindows.push(rmsForWindow(channels, sample, sample + windowSize));
  }

  const referenceRms = Math.max(0.0001, percentile(referenceWindows, 0.75));
  const audioLogo = detectTrailingAudioLogo({
    channels,
    sampleRate,
    duration,
    referenceRms,
    rmsEnvelope: envelope,
  });
  const contentEnd = audioLogo ? Math.max(0, audioLogo.start - 0.1) : duration;
  const contentEndSamples = Math.min(totalSamples, Math.floor(contentEnd * sampleRate));
  const tailStart = Math.max(0, contentEndSamples - Math.floor(TAIL_SECONDS * sampleRate));
  const tailRms: number[] = [];
  for (let start = tailStart; start < contentEndSamples; start += windowSize) {
    tailRms.push(rmsForWindow(channels, start, Math.min(contentEndSamples, start + windowSize)));
  }

  const audibleThreshold = Math.max(0.000025, referenceRms * 0.012);
  let lastAudibleIndex = -1;
  for (let index = tailRms.length - 1; index >= 0; index -= 1) {
    if (tailRms[index] >= audibleThreshold) {
      lastAudibleIndex = index;
      break;
    }
  }

  if (lastAudibleIndex < 0) {
    return {
      effectiveEnd: contentEnd,
      fadeOutSeconds: Math.min(4, contentEnd),
      trailingSilence: Math.max(0, duration - contentEnd),
      endingRms: 0,
      energyTrend: 0,
      startAt: 0,
      suggestedFadeInSeconds: 3,
      bpm: null,
      beatAligned: false,
      integratedLufs: null,
      truePeakDbtp: null,
      loudnessRange: null,
      loudnessGainDb: 0,
      shortTermGain: null,
      subsonicHighPassHz: null,
      audioLogoStart: audioLogo?.start ?? null,
      audioLogoEnd: audioLogo?.end ?? null,
      reason: "fallback" satisfies FadeReason,
      algorithm: ADAPTIVE_ANALYSIS_ALGORITHM,
    };
  }

  const lastAudibleSample = Math.min(
    contentEndSamples,
    tailStart + (lastAudibleIndex + 1) * windowSize,
  );
  const lastAudible = lastAudibleSample / sampleRate;
  const trailingSilence = Math.max(0, duration - lastAudible);
  const contentTrailingSilence = Math.max(0, contentEnd - lastAudible);
  const effectiveEnd = contentTrailingSilence > 0.5
    ? clamp(lastAudible + 0.05, 0, contentEnd)
    : contentEnd;

  const endingWindowStart = Math.max(0, lastAudible - 1);
  const endingRms = rmsForWindow(
    channels,
    Math.floor(endingWindowStart * sampleRate),
    lastAudibleSample,
  );
  const endingRatio = endingRms / referenceRms;
  const trendStart = Math.max(0, lastAudibleIndex - Math.floor(6 / WINDOW_SECONDS));
  const trend = energyTrend(tailRms.slice(trendStart, lastAudibleIndex + 1));

  let fadeOutSeconds: number;
  let reason: FadeReason;
  if (contentTrailingSilence > 1.25) {
    reason = "trailing-silence";
    fadeOutSeconds = clamp(1.8 - contentTrailingSilence * 0.08, 0.9, 1.8);
  } else if (endingRatio <= 0.16 || trend < -3) {
    reason = "natural";
    fadeOutSeconds = clamp(1.6 + clamp(trend, -4, 0) * 0.12, 1, 1.6);
  } else if (endingRatio >= 0.22) {
    reason = "energetic";
    fadeOutSeconds = clamp(
      4.1 + Math.log2(1 + Math.min(2, endingRatio)) * 1.2 + clamp(trend, -1, 1) * 0.15,
      4.1,
      5.8,
    );
  } else {
    reason = "balanced";
    fadeOutSeconds = clamp(2.8 + endingRatio * 2 + clamp(trend, -2, 2) * 0.1, 2.6, 3.8);
  }

  const startAt = clamp(intro.startAt, 0, Math.max(0, effectiveEnd - 0.05));
  fadeOutSeconds = Math.min(fadeOutSeconds, Math.max(0.1, effectiveEnd - startAt));
  let fadeStart = effectiveEnd - fadeOutSeconds;
  let beatAligned = false;
  if (reason === "energetic" || reason === "balanced") {
    fadeStart = quietFadeStart(
      tailRms,
      tailStart / sampleRate,
      fadeStart,
      effectiveEnd,
    );
    const aligned = alignFadeStartToBeat(fadeStart, beats);
    if (aligned.start >= startAt && aligned.start < effectiveEnd - 0.1) {
      fadeStart = aligned.start;
      beatAligned = aligned.aligned;
    }
    fadeOutSeconds = clamp(effectiveEnd - fadeStart, 0.1, 6.8);
  }

  const loudnessEndSample = Math.min(totalSamples, Math.ceil(effectiveEnd * sampleRate));
  const loudnessChannels = loudnessEndSample === totalSamples
    ? channels
    : channels.map((channel) => channel.slice(0, loudnessEndSample));
  const loudness = measureLoudness(loudnessChannels, sampleRate);
  const loudnessGainDb = loudness.loudnessGainDb;
  const shortTermGain = analyzeShortTermGain(loudnessChannels, sampleRate, {
    startAt,
    endAt: effectiveEnd,
    fadeInSeconds: intro.suggestedFadeInSeconds,
    fadeOutSeconds,
    integratedLufs: loudness.integratedLufs,
  });
  const subsonicHighPassHz = analyzeSubsonicHighPass(
    loudnessChannels,
    sampleRate,
    startAt,
    effectiveEnd,
  );

  return {
    effectiveEnd,
    fadeOutSeconds,
    trailingSilence,
    endingRms,
    energyTrend: trend,
    startAt,
    suggestedFadeInSeconds: intro.suggestedFadeInSeconds,
    bpm: beats.bpm,
    beatAligned,
    integratedLufs: loudness.integratedLufs,
    truePeakDbtp: loudness.truePeakDbtp,
    loudnessRange: loudness.loudnessRange,
    loudnessGainDb,
    shortTermGain,
    subsonicHighPassHz,
    audioLogoStart: audioLogo?.start ?? null,
    audioLogoEnd: audioLogo?.end ?? null,
    reason,
    algorithm: ADAPTIVE_ANALYSIS_ALGORITHM,
  };
}

export async function analyzeAudioUrl(url: string, context: BaseAudioContext) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("无法读取音频，智能结尾分析已取消");
  const bytes = await response.arrayBuffer();
  const buffer = await context.decodeAudioData(bytes.slice(0));
  const channels = Array.from(
    { length: buffer.numberOfChannels },
    (_, index) => buffer.getChannelData(index),
  );
  return {
    duration: buffer.duration,
    analysis: {
      ...analyzePcm(channels, buffer.sampleRate, buffer.duration),
      analyzedAt: new Date().toISOString(),
    },
  };
}
