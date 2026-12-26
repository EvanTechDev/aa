export type BiquadKind = "lowpass" | "highpass";

/** Transposed direct-form II biquad, used as Butterworth Q=1/sqrt(2) sections. */
export class Biquad {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private z1 = 0;
  private z2 = 0;

  constructor(
    kind: BiquadKind,
    sampleRate: number,
    frequency: number,
    quality = Math.SQRT1_2,
  ) {
    this.configure(kind, sampleRate, frequency, quality);
  }

  configure(kind: BiquadKind, sampleRate: number, frequency: number, quality = Math.SQRT1_2) {
    const cutoff = Math.min(Math.max(frequency, 1), sampleRate * 0.49);
    const omega = 2 * Math.PI * cutoff / sampleRate;
    const cosine = Math.cos(omega);
    const sine = Math.sin(omega);
    const alpha = sine / (2 * quality);
    const a0 = 1 + alpha;
    const shared = kind === "lowpass" ? 1 - cosine : 1 + cosine;
    this.b0 = shared * 0.5 / a0;
    this.b1 = (kind === "lowpass" ? shared : -shared) / a0;
    this.b2 = this.b0;
    this.a1 = -2 * cosine / a0;
    this.a2 = (1 - alpha) / a0;
    this.reset();
  }

  reset() {
    this.z1 = 0;
    this.z2 = 0;
  }

  process(input: number) {
    const output = this.b0 * input + this.z1;
    this.z1 = this.b1 * input - this.a1 * output + this.z2;
    this.z2 = this.b2 * input - this.a2 * output;
    return output;
  }
}

export class StereoHighPass {
  private readonly left: Biquad;
  private readonly right: Biquad;

  constructor(
    private readonly sampleRate: number,
    frequency: number,
  ) {
    this.left = new Biquad("highpass", sampleRate, frequency);
    this.right = new Biquad("highpass", sampleRate, frequency);
  }

  setFrequency(frequency: number) {
    this.left.configure("highpass", this.sampleRate, frequency);
    this.right.configure("highpass", this.sampleRate, frequency);
  }

  reset() {
    this.left.reset();
    this.right.reset();
  }

  processLeft(input: number) {
    return this.left.process(input);
  }

  processRight(input: number) {
    return this.right.process(input);
  }
}
