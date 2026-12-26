import type { FadeAnalysis, Settings, ShortTermGainEnvelope } from "@shared/types";

export const BROADCAST_DSP_WORKLET_URL = "/worklets/broadcast-dsp.js";
export const BROADCAST_DSP_PROCESSOR_NAME = "broadcast-dsp";
export const AUDIO_WORKLET_FALLBACK_NOTICE = "AudioWorklet 不可用，已回退到基础限幅；此模式不提供真峰值保护";

export interface BroadcastDspSettings {
  busCompression: boolean;
  multiband: boolean;
  deEsser: boolean;
  highPassHz: number;
  widthGainDb: number;
  truePeakCeilingDbtp: number;
}

export function createBroadcastDspSettings(
  settings: Settings,
  analysis: Pick<FadeAnalysis, "subsonicHighPassHz"> | null,
): BroadcastDspSettings {
  const enabled = settings.audioEnhancementEnabled;
  const recommendedHighPass = analysis?.subsonicHighPassHz;
  const highPassHz = enabled
    && settings.subsonicHighPass
    && typeof recommendedHighPass === "number"
    && Number.isFinite(recommendedHighPass)
    && recommendedHighPass > 0
    ? recommendedHighPass
    : 0;

  return {
    busCompression: enabled && settings.busCompression,
    multiband: enabled && settings.multibandDynamics,
    deEsser: enabled && settings.deEsser,
    highPassHz,
    widthGainDb: enabled && settings.stereoWidth ? 1 : 0,
    truePeakCeilingDbtp: -1,
  };
}

export interface ShortTermAutomationOptions {
  settings: Pick<Settings, "audioEnhancementEnabled" | "shortTermLeveling">;
  envelope: ShortTermGainEnvelope | null | undefined;
  currentTime: number;
  effectiveEnd: number;
}

export interface ShortTermAutomationPoint {
  /** Absolute media time, not an AudioContext timestamp. */
  trackTime: number;
  gain: number;
}

function validEnvelope(envelope: ShortTermGainEnvelope | null | undefined): envelope is ShortTermGainEnvelope {
  return Boolean(
    envelope
    && Number.isFinite(envelope.stepSeconds)
    && envelope.stepSeconds > 0
    && Number.isFinite(envelope.startAt)
    && envelope.startAt >= 0
    && envelope.values.length > 0
    && envelope.values.every((value) => Number.isFinite(value) && Number.isFinite(10 ** (value / 20))),
  );
}

function envelopeGainAt(envelope: ShortTermGainEnvelope, trackTime: number): number {
  const position = Math.min(
    envelope.values.length - 1,
    Math.max(0, (trackTime - envelope.startAt) / envelope.stepSeconds),
  );
  const lowerIndex = Math.floor(position);
  const upperIndex = Math.min(envelope.values.length - 1, lowerIndex + 1);
  const fraction = position - lowerIndex;
  const lower = envelope.values[lowerIndex];
  const upper = envelope.values[upperIndex];
  const interpolatedDb = lower * (1 - fraction) + upper * fraction;
  const gain = 10 ** (interpolatedDb / 20);
  return Number.isFinite(gain) ? gain : 1;
}

/**
 * Returns media-time automation points. Values outside the measured envelope
 * hold the nearest endpoint; the analyzer emits neutral endpoints at fades.
 */
export function planShortTermAutomation({
  settings,
  envelope,
  currentTime,
  effectiveEnd,
}: ShortTermAutomationOptions): ShortTermAutomationPoint[] {
  const neutral = [{ trackTime: Number.isFinite(currentTime) && currentTime >= 0 ? currentTime : 0, gain: 1 }];
  if (
    !settings.audioEnhancementEnabled
    || !settings.shortTermLeveling
    || !validEnvelope(envelope)
    || !Number.isFinite(currentTime)
    || currentTime < 0
    || !Number.isFinite(effectiveEnd)
    || effectiveEnd <= currentTime
  ) {
    return neutral;
  }

  const points = [{
    trackTime: currentTime,
    gain: envelopeGainAt(envelope, currentTime),
  }];
  for (let index = 0; index < envelope.values.length; index += 1) {
    const trackTime = envelope.startAt + index * envelope.stepSeconds;
    if (trackTime <= currentTime || trackTime >= effectiveEnd) continue;
    points.push({ trackTime, gain: 10 ** (envelope.values[index] / 20) });
  }
  points.push({
    trackTime: effectiveEnd,
    gain: envelopeGainAt(envelope, effectiveEnd),
  });
  return points.every((point) => Number.isFinite(point.gain)) ? points : neutral;
}

export type BroadcastDspLoadFailureReason = "worklet-unavailable" | "worklet-load-failed";

/** Returns null only when the real Worklet cannot be loaded or constructed. */
export async function loadBroadcastDspNodeOrNull(
  context: AudioContext,
  onFailure?: (reason: BroadcastDspLoadFailureReason, error?: unknown) => void,
): Promise<AudioWorkletNode | null> {
  if (!context.audioWorklet) {
    onFailure?.("worklet-unavailable");
    return null;
  }
  try {
    await context.audioWorklet.addModule(BROADCAST_DSP_WORKLET_URL);
    if (typeof AudioWorkletNode === "undefined") {
      onFailure?.("worklet-unavailable");
      return null;
    }
    return new AudioWorkletNode(context, BROADCAST_DSP_PROCESSOR_NAME);
  } catch (error) {
    onFailure?.("worklet-load-failed", error);
    return null;
  }
}
