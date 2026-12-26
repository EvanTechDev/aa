import { describe, expect, test } from "bun:test";
import { createGainCurves, fadeCurveValue, planEnvelope } from "./envelope";
import { MAX_LOUDNESS_BOOST_GAIN } from "./loudness";

const base = {
  remaining: 200,
  targetGain: 0.8,
  fadeIn: 3,
  currentGain: 0,
  resume: false,
  analysis: { fadeOutSeconds: 5.4, reason: "energetic" as const },
};

describe("自适应广播音量包络", () => {
  test("使用分析决定的淡出时长并平滑归零", () => {
    const plan = planEnvelope(base);
    const curves = createGainCurves(plan, "energetic");
    expect(plan.attack).toBe(3);
    expect(plan.release).toBe(5.4);
    expect(plan.fadeStart).toBe(194.6);
    expect(plan.toneEndHz).toBe(6500);
    expect(curves.attack[0]).toBe(0);
    expect(curves.attack.length).toBe(257);
    expect(curves.attack.at(-1)).toBeCloseTo(0.8);
    expect(curves.release[0]).toBeCloseTo(0.8);
    expect(curves.release.at(-1)).toBe(0);
  });

  test("不同结尾使用不同曲线，而不是同一条直线", () => {
    expect(fadeCurveValue(0.2, "natural")).toBeGreaterThan(fadeCurveValue(0.2, "energetic"));
    expect(fadeCurveValue(0.5, "balanced")).not.toBeCloseTo(0.5, 1);
    expect(fadeCurveValue(0.5, "natural")).not.toBe(fadeCurveValue(0.5, "energetic"));
  });

  test("同类型歌曲会随能量趋势获得不同曲线压力", () => {
    expect(fadeCurveValue(0.5, "energetic", -4)).toBeGreaterThan(
      fadeCurveValue(0.5, "energetic", 4),
    );
    expect(fadeCurveValue(0.5, "balanced", -4)).not.toBe(
      fadeCurveValue(0.5, "balanced", 4),
    );
  });

  test("三次曲线在控制点两侧保持连续斜率", () => {
    const epsilon = 0.0001;
    const point = 0.52;
    const before = (fadeCurveValue(point, "energetic") - fadeCurveValue(point - epsilon, "energetic")) / epsilon;
    const after = (fadeCurveValue(point + epsilon, "energetic") - fadeCurveValue(point, "energetic")) / epsilon;
    expect(Math.abs(after - before)).toBeLessThan(0.002);
  });

  test("不同能量趋势下曲线始终单调、无过冲且限制在有效范围", () => {
    for (const reason of ["energetic", "balanced", "natural", "trailing-silence", "fallback"] as const) {
      for (const trend of [-4, 0, 4]) {
        let previous = 1;
        for (let index = 0; index <= 1000; index += 1) {
          const value = fadeCurveValue(index / 1000, reason, trend);
          expect(value).toBeGreaterThanOrEqual(0);
          expect(value).toBeLessThanOrEqual(1);
          expect(value).toBeLessThanOrEqual(previous);
          previous = value;
        }
        expect(previous).toBe(0);
      }
    }
  });

  test("短歌曲不会得到负数或重叠时间段", () => {
    const plan = planEnvelope({ ...base, remaining: 4 });
    expect(plan.attack).toBeLessThanOrEqual(1);
    expect(plan.fadeStart).toBe(plan.attack);
    expect(plan.fadeStart + plan.release).toBeCloseTo(4);
    expect(plan.endGain).toBe(0);
  });

  test("淡出过程中恢复不会重新拉高音量", () => {
    const plan = planEnvelope({ ...base, remaining: 3, resume: true, currentGain: 0.3 });
    expect(plan.attack).toBe(0);
    expect(plan.release).toBe(3);
    expect(plan.releaseStartGain).toBe(0.3);
    expect(createGainCurves(plan, "energetic").release[0]).toBeCloseTo(0.3);
  });

  test("自然渐弱不额外收束高频，目标音量始终安全", () => {
    const natural = planEnvelope({ ...base, analysis: { fadeOutSeconds: 1.4, reason: "natural" } });
    expect(natural.toneEndHz).toBeNull();
    expect(planEnvelope({ ...base, targetGain: 1.25 }).targetGain).toBe(1.25);
    expect(planEnvelope({ ...base, targetGain: 4 }).targetGain).toBeCloseTo(MAX_LOUDNESS_BOOST_GAIN);
    expect(planEnvelope({ ...base, targetGain: -1 }).targetGain).toBe(0);
  });
});
