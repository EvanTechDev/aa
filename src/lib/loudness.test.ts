import { describe, expect, test } from "bun:test";
import {
  calculateLoudnessGain,
  measureLoudness,
  measureMomentaryLoudness,
  measureShortTermLoudness,
} from "./loudness";

function sine(duration: number, amplitude: number | ((time: number) => number)) {
  const sampleRate = 8000;
  const samples = new Float32Array(duration * sampleRate);
  for (let index = 0; index < samples.length; index += 1) {
    const time = index / sampleRate;
    const gain = typeof amplitude === "function" ? amplitude(time) : amplitude;
    samples[index] = gain * Math.sin(2 * Math.PI * 440 * time);
  }
  return { channels: [samples], sampleRate };
}

describe("自动响度与峰值保护", () => {
  test("安静歌曲最多提升 4 dB", () => {
    expect(calculateLoudnessGain(-30, -30)).toBe(4);
  });

  test("响度增益不会让估算峰值超过 -1 dBTP", () => {
    expect(calculateLoudnessGain(-20, -0.5)).toBe(-0.5);
    const peak = -8;
    const gain = calculateLoudnessGain(-22, peak);
    expect(peak + gain).toBeLessThanOrEqual(-1);
  });

  test("没有可测响度时保持原增益", () => {
    expect(calculateLoudnessGain(null, null)).toBe(0);
    expect(measureLoudness([], 44100).loudnessGainDb).toBe(0);
  });

  test("测量综合响度、动态范围和有限峰值", () => {
    const constant = sine(8, 0.1);
    const varying = sine(8, (time) => time < 4 ? 0.04 : 0.3);
    const constantResult = measureLoudness(constant.channels, constant.sampleRate);
    const varyingResult = measureLoudness(varying.channels, varying.sampleRate);
    expect(constantResult.integratedLufs).not.toBeNull();
    expect(Number.isFinite(constantResult.truePeakDbtp)).toBe(true);
    expect(varyingResult.loudnessRange ?? 0).toBeGreaterThan(constantResult.loudnessRange ?? 0);
    expect(Number.isFinite(varyingResult.loudnessGainDb)).toBe(true);
  });

  test.each([44100, 48000])("%i Hz 相位正弦能检出超过 0 dBTP 的样本间峰", (sampleRate) => {
    const amplitude = 1.01;
    const samples = new Float32Array(sampleRate / 2);
    let samplePeak = 0;
    const edgeFade = 128;
    for (let index = 0; index < samples.length; index += 1) {
      const fade = Math.min(1, index / edgeFade, (samples.length - 1 - index) / edgeFade);
      samples[index] = amplitude * fade * Math.sin(Math.PI / 2 * index + Math.PI / 4);
      samplePeak = Math.max(samplePeak, Math.abs(samples[index]));
    }
    expect(20 * Math.log10(samplePeak)).toBeLessThan(0);
    const result = measureLoudness([samples], sampleRate);
    expect(result.truePeakDbtp ?? -Infinity).toBeGreaterThan(0);
    expect(result.truePeakDbtp ?? -Infinity).toBeCloseTo(20 * Math.log10(amplitude), 1);
  });

  test("LRA 的 3 秒短期窗以不超过 100 ms 的间隔采样", () => {
    const input = sine(6, 0.1);
    const windows = measureShortTermLoudness(input.channels, input.sampleRate);
    expect(windows).toHaveLength(31);
    expect(windows[0]).toMatchObject({ startSeconds: 0, endSeconds: 3 });
    expect(windows.at(-1)?.startSeconds).toBeCloseTo(3, 6);
    for (let index = 1; index < windows.length; index += 1) {
      expect(windows[index].startSeconds - windows[index - 1].startSeconds)
        .toBeLessThanOrEqual(0.1000001);
    }
  });

  test("momentary 使用 400 ms 窗，短输入保留一个实际长度窗口", () => {
    const input = sine(1, 0.1);
    const windows = measureMomentaryLoudness(input.channels, input.sampleRate);
    expect(windows).toHaveLength(7);
    expect(windows[0].endSeconds - windows[0].startSeconds).toBeCloseTo(0.4, 6);
    expect(windows[1].startSeconds - windows[0].startSeconds).toBeCloseTo(0.1, 6);
    expect(windows.every((window) => window.loudnessLufs !== null)).toBe(true);

    const short = measureShortTermLoudness([new Float32Array(800)], 8000);
    expect(short).toHaveLength(1);
    expect(short[0].startSeconds).toBe(0);
    expect(short[0].endSeconds).toBeCloseTo(0.1, 6);
    expect(short[0].loudnessLufs).toBeNull();
  });

  test("静音、单声道和短输入均安全测量", () => {
    expect(measureLoudness([new Float32Array(4800)], 48000)).toEqual({
      integratedLufs: null,
      truePeakDbtp: null,
      loudnessRange: null,
      loudnessGainDb: 0,
    });
    const mono = sine(1, 0.1);
    expect(measureLoudness(mono.channels, mono.sampleRate).truePeakDbtp).toBeCloseTo(
      20 * Math.log10(0.1),
      0,
    );
    const short = measureLoudness([new Float32Array([0, 0.25, 0])], 48000);
    expect(short.truePeakDbtp).not.toBeNull();
    expect(Number.isFinite(short.truePeakDbtp)).toBe(true);
    expect(short.truePeakDbtp ?? -Infinity).toBeGreaterThanOrEqual(20 * Math.log10(0.25));
  });
});
