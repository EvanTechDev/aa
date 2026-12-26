import { ACTIVE_GAIN_REDUCTION_DB } from "./dynamics";

const OVERSAMPLING = 4;
const FILTER_RADIUS = 16;
const FILTER_TAPS = FILTER_RADIUS * 2 + 1;
const LOOKAHEAD_SECONDS = 0.005;
const RELEASE_SECONDS = 0.1;
const SAFETY_MARGIN_DB = 0.35;
const ACTIVE_GAIN = 10 ** (-ACTIVE_GAIN_REDUCTION_DB / 20);

function sinc(value: number) {
  return Math.abs(value) < 1e-12 ? 1 : Math.sin(Math.PI * value) / (Math.PI * value);
}

function interpolationCoefficients() {
  const coefficients = Array.from(
    { length: OVERSAMPLING },
    () => new Float64Array(FILTER_TAPS),
  );
  coefficients[0][FILTER_RADIUS] = 1;
  for (let phase = 1; phase < OVERSAMPLING; phase += 1) {
    let sum = 0;
    for (let tap = 0; tap < FILTER_TAPS; tap += 1) {
      const offset = tap - FILTER_RADIUS;
      const window = 0.42
        + 0.5 * Math.cos(Math.PI * offset / FILTER_RADIUS)
        + 0.08 * Math.cos(2 * Math.PI * offset / FILTER_RADIUS);
      const coefficient = sinc(offset + phase / OVERSAMPLING) * window;
      coefficients[phase][tap] = coefficient;
      sum += coefficient;
    }
    for (let tap = 0; tap < FILTER_TAPS; tap += 1) {
      coefficients[phase][tap] /= sum;
    }
  }
  return coefficients;
}

const COEFFICIENTS = interpolationCoefficients();

function reductionFromGain(gain: number) {
  return Math.min(120, Math.max(0, -20 * Math.log10(Math.max(gain, 1e-6))));
}

/** Causal 4x interpolator with an integer group delay of FILTER_RADIUS samples. */
export class Oversampler4x {
  private readonly history = new Float64Array(FILTER_TAPS);
  private writeIndex = 0;

  reset() {
    this.history.fill(0);
    this.writeIndex = 0;
  }

  process(input: number, output: Float32Array | Float64Array) {
    this.history[this.writeIndex] = input;
    for (let phase = 0; phase < OVERSAMPLING; phase += 1) {
      let value = 0;
      const coefficients = COEFFICIENTS[phase];
      for (let tap = 0; tap < FILTER_TAPS; tap += 1) {
        const index = (this.writeIndex - tap + FILTER_TAPS) % FILTER_TAPS;
        value += this.history[index] * coefficients[tap];
      }
      output[phase] = value;
    }
    this.writeIndex = (this.writeIndex + 1) % FILTER_TAPS;
  }
}

class SlidingMaximum {
  private readonly values: Float64Array;
  private readonly positions: Float64Array;
  private head = 0;
  private size = 0;
  private position = 0;

  constructor(private readonly windowSize: number) {
    this.values = new Float64Array(windowSize);
    this.positions = new Float64Array(windowSize);
  }

  reset() {
    this.head = 0;
    this.size = 0;
    this.position = 0;
  }

  push(value: number) {
    this.position += 1;
    const oldestPosition = this.position - this.windowSize;
    while (this.size > 0 && this.positions[this.head] <= oldestPosition) {
      this.head = (this.head + 1) % this.windowSize;
      this.size -= 1;
    }
    while (this.size > 0) {
      const tail = (this.head + this.size - 1) % this.windowSize;
      if (this.values[tail] > value) break;
      this.size -= 1;
    }
    const tail = (this.head + this.size) % this.windowSize;
    this.values[tail] = value;
    this.positions[tail] = this.position;
    this.size += 1;
    return this.values[this.head];
  }
}

export class TruePeakLimiter {
  readonly latencySamples: number;

  private readonly lookaheadSamples: number;
  private readonly delayLeft: Float64Array;
  private readonly delayRight: Float64Array;
  private readonly oversamplerLeft = new Oversampler4x();
  private readonly oversamplerRight = new Oversampler4x();
  private readonly oversampledLeft = new Float64Array(OVERSAMPLING);
  private readonly oversampledRight = new Float64Array(OVERSAMPLING);
  private readonly peaks: SlidingMaximum;
  private readonly releaseCoefficient: number;
  private readonly output = new Float64Array(2);
  private delayIndex = 0;
  private gain = 1;
  private minimumGain = 1;
  private activeFrameCount = 0;
  private protectedCeiling = 10 ** ((-1 - SAFETY_MARGIN_DB) / 20);

  constructor(sampleRate: number) {
    this.lookaheadSamples = Math.max(FILTER_RADIUS * 2 + 1, Math.ceil(sampleRate * LOOKAHEAD_SECONDS));
    this.latencySamples = this.lookaheadSamples + FILTER_RADIUS;
    this.delayLeft = new Float64Array(this.latencySamples);
    this.delayRight = new Float64Array(this.latencySamples);
    this.peaks = new SlidingMaximum(this.lookaheadSamples + FILTER_RADIUS * 2 + 1);
    this.releaseCoefficient = Math.exp(-1 / (sampleRate * RELEASE_SECONDS));
  }

  setCeiling(ceilingDbtp: number) {
    this.protectedCeiling = 10 ** ((ceilingDbtp - SAFETY_MARGIN_DB) / 20);
  }

  reset() {
    this.delayLeft.fill(0);
    this.delayRight.fill(0);
    this.oversamplerLeft.reset();
    this.oversamplerRight.reset();
    this.peaks.reset();
    this.delayIndex = 0;
    this.gain = 1;
    this.minimumGain = 1;
    this.activeFrameCount = 0;
  }

  get gainReductionDb() {
    return reductionFromGain(this.gain);
  }

  get maximumGainReductionDb() {
    return reductionFromGain(this.minimumGain);
  }

  get activeFrames() {
    return this.activeFrameCount;
  }

  process(left: number, right: number): Float64Array {
    this.oversamplerLeft.process(left, this.oversampledLeft);
    this.oversamplerRight.process(right, this.oversampledRight);
    let peak = 0;
    for (let phase = 0; phase < OVERSAMPLING; phase += 1) {
      peak = Math.max(
        peak,
        Math.abs(this.oversampledLeft[phase]),
        Math.abs(this.oversampledRight[phase]),
      );
    }
    const lookaheadPeak = this.peaks.push(peak);
    const targetGain = lookaheadPeak > this.protectedCeiling
      ? this.protectedCeiling / lookaheadPeak
      : 1;
    this.gain = targetGain < this.gain
      ? targetGain
      : targetGain + (this.gain - targetGain) * this.releaseCoefficient;

    let outputLeft = this.delayLeft[this.delayIndex] * this.gain;
    let outputRight = this.delayRight[this.delayIndex] * this.gain;
    this.delayLeft[this.delayIndex] = left;
    this.delayRight[this.delayIndex] = right;
    this.delayIndex = (this.delayIndex + 1) % this.latencySamples;

    const samplePeak = Math.max(Math.abs(outputLeft), Math.abs(outputRight));
    if (samplePeak > this.protectedCeiling) {
      const safetyGain = this.protectedCeiling / samplePeak;
      outputLeft *= safetyGain;
      outputRight *= safetyGain;
      this.gain *= safetyGain;
    }
    if (this.gain < this.minimumGain) this.minimumGain = this.gain;
    if (this.gain < ACTIVE_GAIN) this.activeFrameCount += 1;
    this.output[0] = outputLeft;
    this.output[1] = outputRight;
    return this.output;
  }
}
