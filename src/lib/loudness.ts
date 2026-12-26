import { clamp } from "./utils";
import { measureTruePeak } from "./true-peak";

const TARGET_LUFS = -16;
const PEAK_CEILING_DBTP = -1;
const MAX_BOOST_DB = 4;
export const MAX_LOUDNESS_BOOST_GAIN = 10 ** (MAX_BOOST_DB / 20);
const MAX_CUT_DB = -18;
const MOMENTARY_WINDOW_SECONDS = 0.4;
const SHORT_TERM_WINDOW_SECONDS = 3;
const WINDOWED_LOUDNESS_HOP_SECONDS = 0.1;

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

function kFilter(samples: Float32Array, sampleRate: number): Float32Array {
  const output = new Float32Array(samples.length);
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
  for (let index = 0; index < samples.length; index += 1) {
    const input = samples[index];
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

function windowStarts(length: number, windowSize: number, hopSize: number) {
  if (length <= 0) return { starts: [] as number[], size: 0 };
  const size = Math.min(length, Math.max(1, windowSize));
  if (length <= size) return { starts: [0], size };
  const starts: number[] = [];
  for (let start = 0; start + size <= length; start += hopSize) starts.push(start);
  return { starts, size };
}

function blockPowers(
  filteredChannels: Float32Array[],
  length: number,
  windowSize: number,
  hopSize: number,
) {
  const { starts, size } = windowStarts(length, windowSize, hopSize);
  const powers = new Float64Array(starts.length);
  for (const channel of filteredChannels) {
    const prefix = new Float64Array(length + 1);
    for (let index = 0; index < length; index += 1) {
      prefix[index + 1] = prefix[index] + channel[index] * channel[index];
    }
    for (let index = 0; index < starts.length; index += 1) {
      const start = starts[index];
      powers[index] += (prefix[start + size] - prefix[start]) / size;
    }
  }
  return powers;
}

function loudnessOf(power: number) {
  return -0.691 + 10 * Math.log10(Math.max(1e-12, power));
}

export interface LoudnessWindowMeasurement {
  startSeconds: number;
  endSeconds: number;
  /** Ungated window loudness; null represents digital silence. */
  loudnessLufs: number | null;
}

function measureLoudnessWindows(
  channels: Float32Array[],
  sampleRate: number,
  windowSeconds: number,
): LoudnessWindowMeasurement[] {
  const length = channels[0]?.length ?? 0;
  if (length === 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) return [];
  const windowSize = Math.max(1, Math.round(sampleRate * windowSeconds));
  const hopSize = Math.max(1, Math.round(sampleRate * WINDOWED_LOUDNESS_HOP_SECONDS));
  const filtered = channels.map((channel) => kFilter(channel, sampleRate));
  const powers = blockPowers(filtered, length, windowSize, hopSize);
  const { starts, size } = windowStarts(length, windowSize, hopSize);
  return starts.map((start, index) => ({
    startSeconds: start / sampleRate,
    endSeconds: (start + size) / sampleRate,
    loudnessLufs: powers[index] > 0 ? loudnessOf(powers[index]) : null,
  }));
}

/** Ungated 400 ms momentary loudness, sampled every 100 ms. */
export function measureMomentaryLoudness(channels: Float32Array[], sampleRate: number) {
  return measureLoudnessWindows(channels, sampleRate, MOMENTARY_WINDOW_SECONDS);
}

/** Ungated 3 s short-term loudness, sampled every 100 ms for LRA/EBU Mode use. */
export function measureShortTermLoudness(channels: Float32Array[], sampleRate: number) {
  return measureLoudnessWindows(channels, sampleRate, SHORT_TERM_WINDOW_SECONDS);
}

function integratedLoudness(powers: Float64Array): number | null {
  const absolute = Array.from(powers, (power, index) => ({ power, index }))
    .filter((item) => loudnessOf(item.power) > -70);
  if (absolute.length === 0) return null;
  const absoluteMean = absolute.reduce((sum, item) => sum + item.power, 0) / absolute.length;
  const threshold = loudnessOf(absoluteMean) - 10;
  const gated = absolute.filter((item) => loudnessOf(item.power) > threshold);
  if (gated.length === 0) return null;
  const mean = gated.reduce((sum, item) => sum + item.power, 0) / gated.length;
  return loudnessOf(mean);
}

function percentile(sorted: number[], ratio: number) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
}

function loudnessRange(powers: Float64Array): number | null {
  const absolute = Array.from(powers).filter((power) => loudnessOf(power) > -70);
  if (absolute.length < 2) return absolute.length === 1 ? 0 : null;
  const mean = absolute.reduce((sum, power) => sum + power, 0) / absolute.length;
  const threshold = loudnessOf(mean) - 20;
  const gated = absolute.filter((power) => loudnessOf(power) > threshold)
    .map(loudnessOf)
    .sort((a, b) => a - b);
  if (gated.length < 2) return 0;
  return Math.max(0, percentile(gated, 0.95) - percentile(gated, 0.1));
}

export function calculateLoudnessGain(
  integratedLufs: number | null,
  truePeakDbtp: number | null,
): number {
  if (integratedLufs === null || !Number.isFinite(integratedLufs)) return 0;
  const requested = clamp(TARGET_LUFS - integratedLufs, MAX_CUT_DB, MAX_BOOST_DB);
  const peakLimited = truePeakDbtp === null || !Number.isFinite(truePeakDbtp)
    ? requested
    : Math.min(requested, PEAK_CEILING_DBTP - truePeakDbtp);
  return clamp(peakLimited, MAX_CUT_DB, MAX_BOOST_DB);
}

export function measureLoudness(channels: Float32Array[], sampleRate: number) {
  const length = channels[0]?.length ?? 0;
  if (length === 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return {
      integratedLufs: null,
      truePeakDbtp: null,
      loudnessRange: null,
      loudnessGainDb: 0,
    };
  }
  const filtered = channels.map((channel) => kFilter(channel, sampleRate));
  const integrated = integratedLoudness(blockPowers(
    filtered,
    length,
    Math.round(sampleRate * MOMENTARY_WINDOW_SECONDS),
    Math.max(1, Math.round(sampleRate * WINDOWED_LOUDNESS_HOP_SECONDS)),
  ));
  const range = loudnessRange(blockPowers(
    filtered,
    length,
    Math.round(sampleRate * SHORT_TERM_WINDOW_SECONDS),
    Math.max(1, Math.round(sampleRate * WINDOWED_LOUDNESS_HOP_SECONDS)),
  ));
  const truePeak = measureTruePeak(channels).truePeakDbtp;
  return {
    integratedLufs: integrated,
    truePeakDbtp: truePeak,
    loudnessRange: range,
    loudnessGainDb: calculateLoudnessGain(integrated, truePeak),
  };
}
