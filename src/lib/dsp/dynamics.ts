export const ACTIVE_GAIN_REDUCTION_DB = 0.01;

export interface CompressorSettings {
  thresholdDb: number;
  ratio: number;
  attackSeconds: number;
  releaseSeconds: number;
  maximumReductionDb?: number;
}

/** Peak-detected, stereo-linked downward compressor without automatic makeup. */
export class LinkedCompressor {
  private readonly attackCoefficient: number;
  private readonly releaseCoefficient: number;
  private reductionDb = 0;
  private maximumObservedReductionDb = 0;
  private activeFrameCount = 0;

  constructor(
    sampleRate: number,
    private readonly settings: CompressorSettings,
  ) {
    this.attackCoefficient = Math.exp(-1 / (sampleRate * settings.attackSeconds));
    this.releaseCoefficient = Math.exp(-1 / (sampleRate * settings.releaseSeconds));
  }

  reset() {
    this.reductionDb = 0;
    this.maximumObservedReductionDb = 0;
    this.activeFrameCount = 0;
  }

  /** Positive dB amount of attenuation currently applied by the compressor. */
  get gainReductionDb() {
    return Math.max(0, -this.reductionDb);
  }

  get maximumGainReductionDb() {
    return this.maximumObservedReductionDb;
  }

  get activeFrames() {
    return this.activeFrameCount;
  }

  gain(left: number, right: number) {
    const peak = Math.max(Math.abs(left), Math.abs(right), 1e-6);
    const levelDb = 20 * Math.log10(peak);
    const excessDb = Math.max(0, levelDb - this.settings.thresholdDb);
    let targetReduction = -excessDb * (1 - 1 / this.settings.ratio);
    if (this.settings.maximumReductionDb !== undefined) {
      targetReduction = Math.max(targetReduction, -this.settings.maximumReductionDb);
    }
    const coefficient = targetReduction < this.reductionDb
      ? this.attackCoefficient
      : this.releaseCoefficient;
    this.reductionDb = targetReduction
      + (this.reductionDb - targetReduction) * coefficient;
    const currentReduction = Math.max(0, -this.reductionDb);
    if (currentReduction > this.maximumObservedReductionDb) {
      this.maximumObservedReductionDb = currentReduction;
    }
    if (currentReduction > ACTIVE_GAIN_REDUCTION_DB) this.activeFrameCount += 1;
    return 10 ** (this.reductionDb / 20);
  }
}
