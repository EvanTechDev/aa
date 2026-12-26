import { LinkedCompressor } from "./dynamics";
import { Biquad } from "./filters";

class DeEsserChannel {
  private readonly lowA: Biquad;
  private readonly lowB: Biquad;
  private readonly highA: Biquad;
  private readonly highB: Biquad;
  private readonly detectorLowA: Biquad;
  private readonly detectorLowB: Biquad;

  constructor(sampleRate: number) {
    const splitFrequency = Math.min(5_000, sampleRate * 0.25);
    const detectorFrequency = Math.min(10_000, sampleRate * 0.45);
    this.lowA = new Biquad("lowpass", sampleRate, splitFrequency);
    this.lowB = new Biquad("lowpass", sampleRate, splitFrequency);
    this.highA = new Biquad("highpass", sampleRate, splitFrequency);
    this.highB = new Biquad("highpass", sampleRate, splitFrequency);
    this.detectorLowA = new Biquad("lowpass", sampleRate, detectorFrequency);
    this.detectorLowB = new Biquad("lowpass", sampleRate, detectorFrequency);
  }

  reset() {
    this.lowA.reset();
    this.lowB.reset();
    this.highA.reset();
    this.highB.reset();
    this.detectorLowA.reset();
    this.detectorLowB.reset();
  }

  process(input: number, output: Float64Array) {
    const low = this.lowB.process(this.lowA.process(input));
    const high = this.highB.process(this.highA.process(input));
    output[0] = low;
    output[1] = high;
    output[2] = this.detectorLowB.process(this.detectorLowA.process(high));
  }
}

/** 5–10 kHz detector driving gain on the >5 kHz band only. */
export class DeEsser {
  private readonly left: DeEsserChannel;
  private readonly right: DeEsserChannel;
  private readonly detector: LinkedCompressor;
  private readonly leftBands = new Float64Array(3);
  private readonly rightBands = new Float64Array(3);

  constructor(sampleRate: number) {
    this.left = new DeEsserChannel(sampleRate);
    this.right = new DeEsserChannel(sampleRate);
    this.detector = new LinkedCompressor(sampleRate, {
      thresholdDb: -26,
      ratio: 2,
      attackSeconds: 0.003,
      releaseSeconds: 0.08,
      maximumReductionDb: 2,
    });
  }

  reset() {
    this.left.reset();
    this.right.reset();
    this.detector.reset();
  }

  get gainReductionDb() {
    return this.detector.gainReductionDb;
  }

  get maximumGainReductionDb() {
    return this.detector.maximumGainReductionDb;
  }

  get activeFrames() {
    return this.detector.activeFrames;
  }

  process(left: number, right: number, output: Float64Array) {
    this.left.process(left, this.leftBands);
    this.right.process(right, this.rightBands);
    const gain = this.detector.gain(this.leftBands[2], this.rightBands[2]);
    output[0] = this.leftBands[0] + this.leftBands[1] * gain;
    output[1] = this.rightBands[0] + this.rightBands[1] * gain;
  }
}
