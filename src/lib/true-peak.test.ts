import { describe, expect, test } from "bun:test";
import { measureTruePeak } from "./true-peak";

function phaseSine(sampleRate: number, amplitude = 1.01) {
  const samples = new Float32Array(sampleRate / 2);
  const edgeFade = 128;
  for (let index = 0; index < samples.length; index += 1) {
    const fade = Math.min(1, index / edgeFade, (samples.length - 1 - index) / edgeFade);
    samples[index] = amplitude * fade * Math.sin(Math.PI / 2 * index + Math.PI / 4);
  }
  return samples;
}

describe("4x 低通插值真峰值测量", () => {
  test.each([44100, 48000])("%i Hz 的线性峰值和 dBTP 与相位正弦一致", (sampleRate) => {
    const samples = phaseSine(sampleRate);
    const result = measureTruePeak([samples]);
    expect(result.samplePeakDbfs ?? 0).toBeLessThan(0);
    expect(result.truePeakDbtp ?? -Infinity).toBeGreaterThan(0);
    expect(Math.abs((result.truePeakDbtp ?? 0) - 20 * Math.log10(1.01))).toBeLessThanOrEqual(0.05);
    expect(result.truePeak).toBeCloseTo(10 ** ((result.truePeakDbtp ?? -1000) / 20), 12);
  });

  test("双声道独立测量，极端反相不会因下混而抵消", () => {
    const left = phaseSine(48000);
    const right = new Float32Array(left.length);
    for (let index = 0; index < left.length; index += 1) right[index] = -left[index];
    const mono = measureTruePeak([left]);
    const stereo = measureTruePeak([left, right]);
    expect(stereo.samplePeak).toBeCloseTo(mono.samplePeak, 12);
    expect(stereo.truePeakDbtp ?? -Infinity).toBeCloseTo(mono.truePeakDbtp ?? -Infinity, 10);
  });

  test("空输入、静音、单样本和短输入返回有限线性值", () => {
    for (const channels of [
      [],
      [new Float32Array(4800)],
      [new Float32Array([0.25])],
      [new Float32Array([0, 0.25, 0])],
    ]) {
      const result = measureTruePeak(channels);
      expect(Number.isFinite(result.samplePeak)).toBe(true);
      expect(Number.isFinite(result.truePeak)).toBe(true);
      expect(result.truePeak).toBeGreaterThanOrEqual(result.samplePeak);
      expect(result.truePeakDbtp === null || Number.isFinite(result.truePeakDbtp)).toBe(true);
    }
    expect(measureTruePeak([])).toEqual({
      samplePeak: 0,
      samplePeakDbfs: null,
      truePeak: 0,
      truePeakDbtp: null,
    });
    expect(measureTruePeak([new Float32Array([0.25])]).truePeak).toBe(0.25);
  });

  test("接近 Nyquist 的极端交替样本不会产生非有限值", () => {
    const samples = new Float32Array(1024);
    for (let index = 0; index < samples.length; index += 1) samples[index] = index % 2 ? -0.9 : 0.9;
    const result = measureTruePeak([samples]);
    expect(Number.isFinite(result.truePeak)).toBe(true);
    expect(result.truePeak).toBeGreaterThan(result.samplePeak);
  });
});
