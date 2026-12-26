import type { ShortTermGainEnvelope } from "@shared/types";
import { clamp } from "./utils";

const WINDOW_SECONDS = 3;
const MEASUREMENT_STEP_SECONDS = 0.1;
const OUTPUT_STEP_SECONDS = 0.5;
const MIN_PROGRAM_SECONDS = 12;
const MAX_GAIN_DB = 1.5;
const MAX_GAIN_RATE_DB_PER_SECOND = 0.25;
const SMOOTHING_SECONDS = 7;
const NEAR_SILENCE_LUFS = -55;
const QUIET_PASSAGE_OFFSET_LU = 10;
const CORRECTION_RATIO = 0.12;
const MIN_MEANINGFUL_GAIN_DB = 0.05;
const MAX_OUTPUT_VALUES = 32_768;

interface FilterCoefficients {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function highShelf(sampleRate: number): FilterCoefficients {
  const frequency = Math.min(1681.974450955533, sampleRate * 0.45);
  const q = 0.7071752369554196;
  const highGain = 10 ** (3.999843853973347 / 20);
  const bandGain = highGain ** 0.4996667741545416;
  const k = Math.tan(Math.PI * frequency / sampleRate);
  const denominator = 1 + k / q + k * k;
  return {
    b0: (highGain + bandGain * k / q + k * k) / denominator,
    b1: 2 * (k * k - highGain) / denominator,
    b2: (highGain - bandGain * k / q + k * k) / denominator,
    a1: 2 * (k * k - 1) / denominator,
    a2: (1 - k / q + k * k) / denominator,
  };
}

function highPass(sampleRate: number): FilterCoefficients {
  const frequency = Math.min(38.13547087602444, sampleRate * 0.1);
  const q = 0.5003270373238773;
  const k = Math.tan(Math.PI * frequency / sampleRate);
  const denominator = 1 + k / q + k * k;
  const a1 = 2 * (k * k - 1) / denominator;
  const a2 = (1 - k / q + k * k) / denominator;
  const normalization = (1 - a1 + a2) / 4;
  return { b0: normalization, b1: -2 * normalization, b2: normalization, a1, a2 };
}

function kFilter(samples: Float32Array, sampleRate: number, length: number): Float32Array {
  const output = new Float32Array(length);
  const shelf = highShelf(sampleRate);
  const pass = highPass(sampleRate);
  let sx1 = 0;
  let sx2 = 0;
  let sy1 = 0;
  let sy2 = 0;
  let px1 = 0;
  let px2 = 0;
  let py1 = 0;
  let py2 = 0;
  for (let index = 0; index < length; index += 1) {
    const sample = samples[index];
    const input = Number.isFinite(sample) ? sample : 0;
    const shelfValue = shelf.b0 * input + shelf.b1 * sx1 + shelf.b2 * sx2
      - shelf.a1 * sy1 - shelf.a2 * sy2;
    sx2 = sx1;
    sx1 = input;
    sy2 = sy1;
    sy1 = shelfValue;
    const value = pass.b0 * shelfValue + pass.b1 * px1 + pass.b2 * px2
      - pass.a1 * py1 - pass.a2 * py2;
    px2 = px1;
    px1 = shelfValue;
    py2 = py1;
    py1 = value;
    output[index] = value;
  }
  return output;
}

function powerPrefix(samples: Float32Array): Float64Array {
  const prefix = new Float64Array(samples.length + 1);
  for (let index = 0; index < samples.length; index += 1) {
    prefix[index + 1] = prefix[index] + samples[index] * samples[index];
  }
  return prefix;
}

export interface ShortTermGainOptions {
  startAt: number;
  endAt: number;
  fadeInSeconds: number;
  fadeOutSeconds: number;
  integratedLufs: number | null;
}

/**
 * Designs slow dB trims around the programme's integrated loudness. These values
 * are deltas to apply after loudnessGainDb; they never target -16 LUFS directly.
 */
export function analyzeShortTermGain(
  channels: Float32Array[],
  sampleRate: number,
  options: ShortTermGainOptions,
): ShortTermGainEnvelope | null {
  if (
    channels.length === 0 ||
    !Number.isFinite(sampleRate) ||
    sampleRate <= 0 ||
    options.integratedLufs === null ||
    !Number.isFinite(options.integratedLufs) ||
    !Number.isFinite(options.startAt) ||
    !Number.isFinite(options.endAt) ||
    !Number.isFinite(options.fadeInSeconds) ||
    !Number.isFinite(options.fadeOutSeconds)
  ) {
    return null;
  }

  const length = Math.min(...channels.map((channel) => channel.length));
  const startSample = Math.max(0, Math.ceil(options.startAt * sampleRate));
  const endSample = Math.min(length, Math.floor(options.endAt * sampleRate));
  const startSeconds = startSample / sampleRate;
  const endSeconds = endSample / sampleRate;
  const programSeconds = endSeconds - startSeconds;
  if (!Number.isFinite(programSeconds) || programSeconds < MIN_PROGRAM_SECONDS) return null;

  const measurementCount = Math.floor(
    (programSeconds - WINDOW_SECONDS) / MEASUREMENT_STEP_SECONDS,
  ) + 1;
  const outputCount = Math.floor(
    (measurementCount - 1) / (OUTPUT_STEP_SECONDS / MEASUREMENT_STEP_SECONDS),
  ) + 1;
  if (measurementCount < 2 || outputCount > MAX_OUTPUT_VALUES) return null;

  const prefixes = channels.map((channel) =>
    powerPrefix(kFilter(channel, sampleRate, length))
  );
  const output: number[] = [];
  const outputEvery = OUTPUT_STEP_SECONDS / MEASUREMENT_STEP_SECONDS;
  const smoothingAlpha = 1 - Math.exp(-MEASUREMENT_STEP_SECONDS / SMOOTHING_SECONDS);
  const maxGainStep = MAX_GAIN_RATE_DB_PER_SECOND * MEASUREMENT_STEP_SECONDS;
  const fadeInSeconds = Math.max(0, options.fadeInSeconds);
  const fadeOutSeconds = Math.max(0, options.fadeOutSeconds);
  const integratedLufs = options.integratedLufs;
  let smoothedTarget = 0;
  let gain = 0;

  for (let index = 0; index < measurementCount; index += 1) {
    const center = startSeconds + WINDOW_SECONDS / 2 + index * MEASUREMENT_STEP_SECONDS;
    const windowStart = Math.max(
      startSample,
      Math.round((center - WINDOW_SECONDS / 2) * sampleRate),
    );
    const windowEnd = Math.min(
      endSample,
      Math.round((center + WINDOW_SECONDS / 2) * sampleRate),
    );
    const windowLength = windowEnd - windowStart;
    if (windowLength <= 0) return null;
    let power = 0;
    for (const prefix of prefixes) {
      power += (prefix[windowEnd] - prefix[windowStart]) / windowLength;
    }
    const shortTermLufs = -0.691 + 10 * Math.log10(Math.max(1e-12, power));
    const protectedFade = center - startSeconds < fadeInSeconds + WINDOW_SECONDS / 2
      || endSeconds - center < fadeOutSeconds + WINDOW_SECONDS / 2;
    const quietOrIntentional = shortTermLufs < NEAR_SILENCE_LUFS
      || shortTermLufs < integratedLufs - QUIET_PASSAGE_OFFSET_LU;
    const neutral = protectedFade || quietOrIntentional;
    const target = neutral
      ? 0
      : clamp(
          (integratedLufs - shortTermLufs) * CORRECTION_RATIO,
          -MAX_GAIN_DB,
          MAX_GAIN_DB,
        );

    if (neutral) {
      smoothedTarget = 0;
    } else {
      smoothedTarget += smoothingAlpha * (target - smoothedTarget);
    }
    gain = clamp(
      gain + clamp((neutral ? 0 : smoothedTarget) - gain, -maxGainStep, maxGainStep),
      -MAX_GAIN_DB,
      MAX_GAIN_DB,
    );
    if (index % outputEvery !== 0) continue;
    let value = Number(gain.toFixed(3));
    const previous = output.at(-1);
    if (previous !== undefined) {
      const maxOutputStep = MAX_GAIN_RATE_DB_PER_SECOND * OUTPUT_STEP_SECONDS;
      value = Number(clamp(
        value,
        previous - maxOutputStep,
        previous + maxOutputStep,
      ).toFixed(3));
    }
    output.push(value);
  }

  if (
    output.length === 0 ||
    !output.every(Number.isFinite) ||
    output.every((value) => Math.abs(value) < MIN_MEANINGFUL_GAIN_DB)
  ) {
    return null;
  }
  return {
    stepSeconds: OUTPUT_STEP_SECONDS,
    startAt: startSeconds + WINDOW_SECONDS / 2,
    values: output,
  };
}

const SUBSONIC_MEASUREMENT_HZ = 15;
const SUBSONIC_WINDOW_SECONDS = 2;
const SUBSONIC_HOP_SECONDS = 1;
const MIN_SUBSONIC_WINDOWS = 3;
const MIN_ACTIVE_RMS = 0.0001;
const MIN_FULL_PEAK = 0.05;
const MIN_LOW_PEAK = 0.02;
const MIN_LOW_PEAK_RATIO = 0.2;
const MIN_DC_OFFSET = 0.01;
const MIN_DC_RMS_RATIO = 0.2;
const MIN_SUBSONIC_RMS = 0.003;
const MIN_SUBSONIC_RMS_RATIO = 0.2;
const MIN_ANOMALOUS_WINDOW_RATIO = 0.5;

function lowPass(sampleRate: number, frequency: number, q: number): FilterCoefficients {
  const k = Math.tan(Math.PI * frequency / sampleRate);
  const denominator = 1 + k / q + k * k;
  const b0 = k * k / denominator;
  return {
    b0,
    b1: 2 * b0,
    b2: b0,
    a1: 2 * (k * k - 1) / denominator,
    a2: (1 - k / q + k * k) / denominator,
  };
}

function subsonicLowPass(samples: Float32Array, sampleRate: number, length: number) {
  const frequency = Math.min(SUBSONIC_MEASUREMENT_HZ, sampleRate * 0.1);
  const stages = [lowPass(sampleRate, frequency, 0.541196100146197),
    lowPass(sampleRate, frequency, 1.3065629648763766)];
  const output = new Float32Array(length);
  const states = stages.map(() => ({ x1: 0, x2: 0, y1: 0, y2: 0 }));
  for (let index = 0; index < length; index += 1) {
    const sample = samples[index];
    let value = Number.isFinite(sample) ? sample : 0;
    for (let stageIndex = 0; stageIndex < stages.length; stageIndex += 1) {
      const coefficients = stages[stageIndex];
      const state = states[stageIndex];
      const filtered = coefficients.b0 * value + coefficients.b1 * state.x1
        + coefficients.b2 * state.x2 - coefficients.a1 * state.y1
        - coefficients.a2 * state.y2;
      state.x2 = state.x1;
      state.x1 = value;
      state.y2 = state.y1;
      state.y1 = filtered;
      value = filtered;
    }
    output[index] = value;
  }
  return output;
}

/** Return a fixed 20 Hz option only for persistent, peak-relevant DC/subsonic content. */
export function analyzeSubsonicHighPass(
  channels: Float32Array[],
  sampleRate: number,
  startAt: number,
  endAt: number,
): number | null {
  if (
    channels.length === 0 ||
    !Number.isFinite(sampleRate) ||
    sampleRate < 100 ||
    !Number.isFinite(startAt) ||
    !Number.isFinite(endAt)
  ) {
    return null;
  }
  const length = Math.min(...channels.map((channel) => channel.length));
  const startSample = Math.max(0, Math.floor(startAt * sampleRate));
  const endSample = Math.min(length, Math.floor(endAt * sampleRate));
  const windowSize = Math.round(sampleRate * SUBSONIC_WINDOW_SECONDS);
  const hopSize = Math.round(sampleRate * SUBSONIC_HOP_SECONDS);
  if (windowSize <= 0 || hopSize <= 0 || endSample - startSample < windowSize) return null;
  const lowChannels = channels.map((channel) => subsonicLowPass(channel, sampleRate, length));
  let activeWindows = 0;
  let anomalousWindows = 0;
  let anomalousRun = 0;
  let longestAnomalousRun = 0;

  for (let start = startSample; start + windowSize <= endSample; start += hopSize) {
    const end = start + windowSize;
    let fullSquareSum = 0;
    let subsonicSquareSum = 0;
    let fullPeak = 0;
    let lowPeak = 0;
    let dcOffset = 0;
    for (let channelIndex = 0; channelIndex < channels.length; channelIndex += 1) {
      const channel = channels[channelIndex];
      const lowChannel = lowChannels[channelIndex];
      let channelSum = 0;
      let lowSum = 0;
      let lowSquareSum = 0;
      for (let index = start; index < end; index += 1) {
        const rawSample = channel[index];
        const rawLowSample = lowChannel[index];
        const sample = Number.isFinite(rawSample) ? rawSample : 0;
        const lowSample = Number.isFinite(rawLowSample) ? rawLowSample : 0;
        channelSum += sample;
        lowSum += lowSample;
        fullSquareSum += sample * sample;
        lowSquareSum += lowSample * lowSample;
        fullPeak = Math.max(fullPeak, Math.abs(sample));
        lowPeak = Math.max(lowPeak, Math.abs(lowSample));
      }
      dcOffset = Math.max(dcOffset, Math.abs(channelSum / windowSize));
      const lowMean = lowSum / windowSize;
      subsonicSquareSum += Math.max(0, lowSquareSum - windowSize * lowMean * lowMean);
    }
    const count = windowSize * channels.length;
    const fullRms = Math.sqrt(fullSquareSum / count);
    const subsonicRms = Math.sqrt(subsonicSquareSum / count);
    if (fullRms < MIN_ACTIVE_RMS) {
      anomalousRun = 0;
      continue;
    }
    activeWindows += 1;
    const dcAnomaly = dcOffset >= MIN_DC_OFFSET
      && dcOffset >= fullRms * MIN_DC_RMS_RATIO;
    const subsonicAnomaly = subsonicRms >= MIN_SUBSONIC_RMS
      && subsonicRms >= fullRms * MIN_SUBSONIC_RMS_RATIO;
    const occupiesPeakHeadroom = fullPeak >= MIN_FULL_PEAK
      && lowPeak >= MIN_LOW_PEAK
      && lowPeak >= fullPeak * MIN_LOW_PEAK_RATIO;
    if (occupiesPeakHeadroom && (dcAnomaly || subsonicAnomaly)) {
      anomalousWindows += 1;
      anomalousRun += 1;
      longestAnomalousRun = Math.max(longestAnomalousRun, anomalousRun);
    } else {
      anomalousRun = 0;
    }
  }

  return longestAnomalousRun >= MIN_SUBSONIC_WINDOWS
    && anomalousWindows >= MIN_SUBSONIC_WINDOWS
    && anomalousWindows >= activeWindows * MIN_ANOMALOUS_WINDOW_RATIO
    ? 20
    : null;
}
