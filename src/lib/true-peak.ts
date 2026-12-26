const OVERSAMPLING_FACTOR = 4;
const FILTER_HALF_LENGTH = 16;
const FILTER_TAPS = FILTER_HALF_LENGTH * 2;
const KAISER_BETA = 8.6;

export interface TruePeakMeasurement {
  /** Largest absolute input sample across all channels. */
  samplePeak: number;
  /** Sample peak in dBFS, or null for digital silence. */
  samplePeakDbfs: number | null;
  /** Largest absolute value after 4x low-pass interpolation. */
  truePeak: number;
  /** True peak in dBTP, or null for digital silence. */
  truePeakDbtp: number | null;
}

function besselI0(value: number) {
  let sum = 1;
  let term = 1;
  const squaredQuarter = value * value / 4;
  for (let index = 1; index < 24; index += 1) {
    term *= squaredQuarter / (index * index);
    sum += term;
    if (term < sum * 1e-16) break;
  }
  return sum;
}

function sinc(value: number) {
  if (Math.abs(value) < 1e-10) return 1;
  const angle = Math.PI * value;
  return Math.sin(angle) / angle;
}

/**
 * Polyphase form of a 4x zero-stuffing interpolator followed by a linear-phase
 * low-pass FIR. Each phase has 32 input-rate taps (128 taps at the 4x rate).
 */
function createInterpolationPhases() {
  const phases: Float64Array[] = [];
  const denominator = besselI0(KAISER_BETA);
  for (let phase = 0; phase < OVERSAMPLING_FACTOR; phase += 1) {
    const coefficients = new Float64Array(FILTER_TAPS);
    const offset = phase / OVERSAMPLING_FACTOR;
    let sum = 0;
    for (let tap = 0; tap < FILTER_TAPS; tap += 1) {
      const sourceOffset = tap - FILTER_HALF_LENGTH + 1;
      const distance = offset - sourceOffset;
      const window = Math.abs(distance) >= FILTER_HALF_LENGTH
        ? 0
        : besselI0(KAISER_BETA * Math.sqrt(1 - (distance / FILTER_HALF_LENGTH) ** 2))
          / denominator;
      const coefficient = sinc(distance) * window;
      coefficients[tap] = coefficient;
      sum += coefficient;
    }
    if (phase === 0) {
      coefficients.fill(0);
      coefficients[FILTER_HALF_LENGTH - 1] = 1;
    } else {
      for (let tap = 0; tap < FILTER_TAPS; tap += 1) coefficients[tap] /= sum;
    }
    phases.push(coefficients);
  }
  return phases;
}

const INTERPOLATION_PHASES = createInterpolationPhases();

function dbFromLinear(peak: number) {
  return peak > 0 ? 20 * Math.log10(peak) : null;
}

export function measureTruePeak(channels: Float32Array[]): TruePeakMeasurement {
  let samplePeak = 0;
  let truePeak = 0;

  for (const channel of channels) {
    let channelPeak = 0;
    for (let index = 0; index < channel.length; index += 1) {
      const value = Math.abs(channel[index]);
      if (Number.isFinite(value)) channelPeak = Math.max(channelPeak, value);
    }
    samplePeak = Math.max(samplePeak, channelPeak);
    truePeak = Math.max(truePeak, channelPeak);
    if (channelPeak === 0) continue;

    // Phase zero is the original sample; evaluate only the three new phases.
    for (let index = 0; index < channel.length - 1; index += 1) {
      const firstSource = Math.max(0, index - FILTER_HALF_LENGTH + 1);
      const lastSource = Math.min(channel.length - 1, index + FILTER_HALF_LENGTH);
      for (let phase = 1; phase < OVERSAMPLING_FACTOR; phase += 1) {
        const coefficients = INTERPOLATION_PHASES[phase];
        let value = 0;
        for (let source = firstSource; source <= lastSource; source += 1) {
          const input = channel[source];
          if (Number.isFinite(input)) {
            value += input * coefficients[source - index + FILTER_HALF_LENGTH - 1];
          }
        }
        if (Number.isFinite(value)) truePeak = Math.max(truePeak, Math.abs(value));
      }
    }
  }

  return {
    samplePeak,
    samplePeakDbfs: dbFromLinear(samplePeak),
    truePeak,
    truePeakDbtp: dbFromLinear(truePeak),
  };
}
