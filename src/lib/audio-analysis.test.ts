import { describe, expect, test } from "bun:test";
import { ADAPTIVE_ANALYSIS_ALGORITHM } from "@shared/types";
import { analyzePcm } from "./audio-analysis";

function synthesize(duration: number, ending: "loud" | "soft" | "quiet" | "silence") {
  const sampleRate = 1000;
  const samples = new Float32Array(duration * sampleRate);
  for (let index = 0; index < samples.length; index += 1) {
    const time = index / sampleRate;
    const remaining = duration - time;
    let amplitude = 0.5;
    if (ending === "soft" && remaining < 5) amplitude = 0.1;
    if (ending === "quiet" && remaining < 5) amplitude = 0.5 * (remaining / 5);
    if (ending === "silence" && remaining < 4) amplitude = 0;
    samples[index] = amplitude * Math.sin(index * 0.08);
  }
  return { channels: [samples], sampleRate };
}

describe("自适应智能结尾分析", () => {
  test("有力结尾使用较长淡出并标记新版算法", () => {
    const { channels, sampleRate } = synthesize(40, "loud");
    const result = analyzePcm(channels, sampleRate);
    expect(result.reason).toBe("energetic");
    expect(result.fadeOutSeconds).toBeGreaterThanOrEqual(4.1);
    expect(result.fadeOutSeconds).toBeLessThanOrEqual(6.1);
    expect(result.effectiveEnd).toBe(40);
    expect(Number.isFinite(result.energyTrend)).toBe(true);
    expect(result.algorithm).toBe(ADAPTIVE_ANALYSIS_ALGORITHM);
  });

  test("平稳低能量结尾与有力结尾使用不同长度", () => {
    const loud = synthesize(40, "loud");
    const soft = synthesize(40, "soft");
    const loudResult = analyzePcm(loud.channels, loud.sampleRate);
    const softResult = analyzePcm(soft.channels, soft.sampleRate);
    expect(softResult.reason).toBe("balanced");
    expect(softResult.fadeOutSeconds).toBeLessThan(loudResult.fadeOutSeconds);
  });

  test("自然渐弱尊重原曲并缩短额外处理", () => {
    const { channels, sampleRate } = synthesize(40, "quiet");
    const result = analyzePcm(channels, sampleRate);
    expect(["natural", "trailing-silence"]).toContain(result.reason);
    expect(result.energyTrend ?? 0).toBeLessThan(0);
    expect(result.fadeOutSeconds).toBeLessThanOrEqual(1.8);
  });

  test("尾部静音会提前有效结束点", () => {
    const { channels, sampleRate } = synthesize(40, "silence");
    const result = analyzePcm(channels, sampleRate);
    expect(result.reason).toBe("trailing-silence");
    expect(result.effectiveEnd).toBeLessThan(38);
    expect(result.trailingSilence).toBeGreaterThan(3);
  });

  test("空音频安全回退", () => {
    const result = analyzePcm([], 44100, 0);
    expect(result.reason).toBe("fallback");
    expect(result.fadeOutSeconds).toBe(4);
    expect(result.algorithm).toBe(ADAPTIVE_ANALYSIS_ALGORITHM);
  });
});
