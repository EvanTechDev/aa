import { ACTIVE_GAIN_REDUCTION_DB, LinkedCompressor } from "./dynamics";
import { Biquad } from "./filters";

class LinkwitzRiley4 {
  private readonly lowA: Biquad;
  private readonly lowB: Biquad;
  private readonly highA: Biquad;
  private readonly highB: Biquad;

  constructor(sampleRate: number, frequency: number) {
    this.lowA = new Biquad("lowpass", sampleRate, frequency);
    this.lowB = new Biquad("lowpass", sampleRate, frequency);
    this.highA = new Biquad("highpass", sampleRate, frequency);
    this.highB = new Biquad("highpass", sampleRate, frequency);
  }

  reset() {
    this.lowA.reset();
    this.lowB.reset();
    this.highA.reset();
    this.highB.reset();
  }

  process(input: number, output: Float64Array) {
    output[0] = this.lowB.process(this.lowA.process(input));
    output[1] = this.highB.process(this.highA.process(input));
  }
}

class ThreeBandSplitter {
  private readonly firstLeft: LinkwitzRiley4;
  private readonly firstRight: LinkwitzRiley4;
  private readonly secondLeft: LinkwitzRiley4;
  private readonly secondRight: LinkwitzRiley4;
  private readonly firstOutputLeft = new Float64Array(2);
  private readonly firstOutputRight = new Float64Array(2);
  private readonly secondOutputLeft = new Float64Array(2);
  private readonly secondOutputRight = new Float64Array(2);

  constructor(sampleRate: number) {
    const firstFrequency = Math.min(180, sampleRate * 0.1);
    const secondFrequency = Math.min(2_500, sampleRate * 0.4);
    this.firstLeft = new LinkwitzRiley4(sampleRate, firstFrequency);
    this.firstRight = new LinkwitzRiley4(sampleRate, firstFrequency);
    this.secondLeft = new LinkwitzRiley4(sampleRate, secondFrequency);
    this.secondRight = new LinkwitzRiley4(sampleRate, secondFrequency);
  }

  reset() {
    this.firstLeft.reset();
    this.firstRight.reset();
    this.secondLeft.reset();
    this.secondRight.reset();
  }

  process(left: number, right: number, bandsLeft: Float64Array, bandsRight: Float64Array) {
    this.firstLeft.process(left, this.firstOutputLeft);
    this.firstRight.process(right, this.firstOutputRight);
    this.secondLeft.process(this.firstOutputLeft[1], this.secondOutputLeft);
    this.secondRight.process(this.firstOutputRight[1], this.secondOutputRight);
    bandsLeft[0] = this.firstOutputLeft[0];
    bandsRight[0] = this.firstOutputRight[0];
    bandsLeft[1] = this.secondOutputLeft[0];
    bandsRight[1] = this.secondOutputRight[0];
    bandsLeft[2] = this.secondOutputLeft[1];
    bandsRight[2] = this.secondOutputRight[1];
  }
}

/** Three LR4 bands with linked light compression and zero makeup gain. */
export class MultibandProcessor {
  private readonly splitter: ThreeBandSplitter;
  private readonly compressors: LinkedCompressor[];
  private readonly bandsLeft = new Float64Array(3);
  private readonly bandsRight = new Float64Array(3);
  private maximumReductionDb = 0;
  private activeFrameCount = 0;

  constructor(sampleRate: number) {
    this.splitter = new ThreeBandSplitter(sampleRate);
    this.compressors = Array.from({ length: 3 }, () => new LinkedCompressor(sampleRate, {
      thresholdDb: -16,
      ratio: 1.25,
      attackSeconds: 0.02,
      releaseSeconds: 0.16,
    }));
  }

  reset() {
    this.splitter.reset();
    for (const compressor of this.compressors) compressor.reset();
    this.maximumReductionDb = 0;
    this.activeFrameCount = 0;
  }

  /** Strongest current per-band attenuation; all bands remain stereo-linked. */
  get gainReductionDb() {
    return Math.max(...this.compressors.map((compressor) => compressor.gainReductionDb));
  }

  get maximumGainReductionDb() {
    return this.maximumReductionDb;
  }

  get activeFrames() {
    return this.activeFrameCount;
  }

  process(left: number, right: number, output: Float64Array) {
    this.splitter.process(left, right, this.bandsLeft, this.bandsRight);
    let outputLeft = 0;
    let outputRight = 0;
    let frameReductionDb = 0;
    for (let band = 0; band < 3; band += 1) {
      const gain = this.compressors[band].gain(this.bandsLeft[band], this.bandsRight[band]);
      frameReductionDb = Math.max(frameReductionDb, this.compressors[band].gainReductionDb);
      outputLeft += this.bandsLeft[band] * gain;
      outputRight += this.bandsRight[band] * gain;
    }
    if (frameReductionDb > this.maximumReductionDb) this.maximumReductionDb = frameReductionDb;
    if (frameReductionDb > ACTIVE_GAIN_REDUCTION_DB) this.activeFrameCount += 1;
    output[0] = outputLeft;
    output[1] = outputRight;
  }
}
