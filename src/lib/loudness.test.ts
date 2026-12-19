import { describe, expect, test } from "bun:test";
import { calculateLoudnessGain, measureLoudness } from "./loudness";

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
});
