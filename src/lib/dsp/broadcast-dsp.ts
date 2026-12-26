import { DeEsser } from "./de-esser";
import { LinkedCompressor } from "./dynamics";
import { StereoHighPass } from "./filters";
import { MultibandProcessor } from "./multiband";
import { TruePeakLimiter } from "./true-peak-limiter";

export interface BroadcastDspConfig {
  busCompression: boolean;
  multiband: boolean;
  deEsser: boolean;
  highPassHz: number;
  widthGainDb: number;
  truePeakCeilingDbtp: number;
}

export interface BroadcastDspProcessingSummary {
  frames: number;
  limiterGainReductionDb: number;
  limiterMaxGainReductionDb: number;
  limiterActiveFrames: number;
  busGainReductionDb: number;
  busMaxGainReductionDb: number;
  busActiveFrames: number;
  multibandGainReductionDb: number;
  multibandMaxGainReductionDb: number;
  multibandActiveFrames: number;
  deEsserGainReductionDb: number;
  deEsserMaxGainReductionDb: number;
  deEsserActiveFrames: number;
  truePeakCeilingDbtp: number;
  outputPeakDbfs: number;
  outputOverFullScaleFrames: number;
}

export const DEFAULT_BROADCAST_DSP_CONFIG: Readonly<BroadcastDspConfig> = {
  busCompression: false,
  multiband: false,
  deEsser: false,
  highPassHz: 0,
  widthGainDb: 0,
  truePeakCeilingDbtp: -1,
};

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

function finiteOr(value: number | undefined, fallback: number) {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function configuredNumber(
  value: number | undefined,
  previous: number,
  invalidFallback: number,
) {
  return value === undefined ? previous : finiteOr(value, invalidFallback);
}

export function normalizeBroadcastDspConfig(
  config: Partial<BroadcastDspConfig>,
  sampleRate: number,
  previous: Readonly<BroadcastDspConfig> = DEFAULT_BROADCAST_DSP_CONFIG,
): BroadcastDspConfig {
  const highPass = configuredNumber(config.highPassHz, previous.highPassHz, 0);
  const width = configuredNumber(config.widthGainDb, previous.widthGainDb, 0);
  const ceiling = configuredNumber(config.truePeakCeilingDbtp, previous.truePeakCeilingDbtp, -1);
  return {
    busCompression: config.busCompression ?? previous.busCompression,
    multiband: config.multiband ?? previous.multiband,
    deEsser: config.deEsser ?? previous.deEsser,
    highPassHz: highPass <= 0 ? 0 : clamp(highPass, 10, Math.min(200, sampleRate * 0.45)),
    widthGainDb: clamp(width, 0, 1),
    truePeakCeilingDbtp: clamp(ceiling, -12, 0),
  };
}

function safeSample(value: number | undefined) {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return clamp(value, -16, 16);
}

export class BroadcastDsp {
  private settings: BroadcastDspConfig;
  private readonly limiter: TruePeakLimiter;
  private readonly busCompressor: LinkedCompressor;
  private readonly highPass: StereoHighPass;
  private readonly multiband: MultibandProcessor;
  private readonly multibandOutput = new Float64Array(2);
  private readonly deEsser: DeEsser;
  private readonly deEsserOutput = new Float64Array(2);
  private sideGain = 1;
  private frames = 0;
  private outputPeak = 0;
  private outputOverFullScaleFrames = 0;

  constructor(private readonly sampleRate: number) {
    this.settings = normalizeBroadcastDspConfig({}, sampleRate);
    this.limiter = new TruePeakLimiter(sampleRate);
    this.busCompressor = new LinkedCompressor(sampleRate, {
      thresholdDb: -12,
      ratio: 1.3,
      attackSeconds: 0.025,
      releaseSeconds: 0.2,
    });
    this.highPass = new StereoHighPass(sampleRate, 20);
    this.multiband = new MultibandProcessor(sampleRate);
    this.deEsser = new DeEsser(sampleRate);
  }

  get config(): Readonly<BroadcastDspConfig> {
    return { ...this.settings };
  }

  get latencySamples() {
    return this.limiter.latencySamples;
  }

  get processingSummary(): BroadcastDspProcessingSummary {
    return {
      frames: this.frames,
      limiterGainReductionDb: this.limiter.gainReductionDb,
      limiterMaxGainReductionDb: this.limiter.maximumGainReductionDb,
      limiterActiveFrames: this.limiter.activeFrames,
      busGainReductionDb: this.settings.busCompression ? this.busCompressor.gainReductionDb : 0,
      busMaxGainReductionDb: this.busCompressor.maximumGainReductionDb,
      busActiveFrames: this.busCompressor.activeFrames,
      multibandGainReductionDb: this.settings.multiband ? this.multiband.gainReductionDb : 0,
      multibandMaxGainReductionDb: this.multiband.maximumGainReductionDb,
      multibandActiveFrames: this.multiband.activeFrames,
      deEsserGainReductionDb: this.settings.deEsser ? this.deEsser.gainReductionDb : 0,
      deEsserMaxGainReductionDb: this.deEsser.maximumGainReductionDb,
      deEsserActiveFrames: this.deEsser.activeFrames,
      truePeakCeilingDbtp: this.settings.truePeakCeilingDbtp,
      outputPeakDbfs: this.outputPeak > 0
        ? Math.max(-120, 20 * Math.log10(this.outputPeak))
        : -120,
      outputOverFullScaleFrames: this.outputOverFullScaleFrames,
    };
  }

  configure(config: Partial<BroadcastDspConfig>) {
    const next = normalizeBroadcastDspConfig(config, this.sampleRate, this.settings);
    if (next.busCompression !== this.settings.busCompression) this.busCompressor.reset();
    if (next.multiband !== this.settings.multiband) this.multiband.reset();
    if (next.deEsser !== this.settings.deEsser) this.deEsser.reset();
    if (next.highPassHz !== this.settings.highPassHz) this.highPass.setFrequency(next.highPassHz > 0 ? next.highPassHz : 20);
    this.sideGain = 10 ** (next.widthGainDb / 20);
    this.settings = next;
    this.limiter.setCeiling(this.settings.truePeakCeilingDbtp);
  }

  reset() {
    this.busCompressor.reset();
    this.highPass.reset();
    this.multiband.reset();
    this.deEsser.reset();
    this.limiter.reset();
    this.frames = 0;
    this.outputPeak = 0;
    this.outputOverFullScaleFrames = 0;
  }

  process(inputs: readonly Float32Array[], outputs: Float32Array[]) {
    const frameCount = outputs[0]?.length ?? 0;
    if (frameCount === 0) return;
    this.frames += frameCount;
    for (let index = 0; index < frameCount; index += 1) {
      let left = safeSample(inputs[0]?.[index]);
      let right = safeSample(inputs[1]?.[index] ?? left);
      if (this.settings.highPassHz > 0) {
        left = this.highPass.processLeft(left);
        right = this.highPass.processRight(right);
      }
      if (this.settings.busCompression) {
        const gain = this.busCompressor.gain(left, right);
        left *= gain;
        right *= gain;
      }
      if (this.settings.multiband) {
        this.multiband.process(left, right, this.multibandOutput);
        left = this.multibandOutput[0];
        right = this.multibandOutput[1];
      }
      if (this.settings.deEsser) {
        this.deEsser.process(left, right, this.deEsserOutput);
        left = this.deEsserOutput[0];
        right = this.deEsserOutput[1];
      }
      if (this.settings.widthGainDb > 0) {
        const mid = 0.5 * (left + right);
        const side = 0.5 * (left - right) * this.sideGain;
        left = mid + side;
        right = mid - side;
      }
      const [limitedLeft, limitedRight] = this.limiter.process(left, right);
      let outputLeft = limitedLeft;
      let outputRight = limitedRight;
      if (outputs.length === 1) {
        outputLeft = 0.5 * (limitedLeft + limitedRight);
        outputRight = outputLeft;
        outputs[0][index] = outputLeft;
      } else {
        outputs[0][index] = limitedLeft;
        outputs[1][index] = limitedRight;
        for (let channel = 2; channel < outputs.length; channel += 1) {
          outputs[channel][index] = 0;
        }
      }
      const outputPeak = Math.max(Math.abs(outputLeft), Math.abs(outputRight));
      if (outputPeak > this.outputPeak) this.outputPeak = outputPeak;
      if (outputPeak > 1) this.outputOverFullScaleFrames += 1;
    }
  }
}
