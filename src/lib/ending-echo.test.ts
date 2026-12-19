import { describe, expect, test } from "bun:test";
import { ENDING_ECHO, endingEchoGainAfterRepeats, planEndingEcho } from "./ending-echo";

describe("轻量结尾回声", () => {
  test("只在主音轨结束后保留短暂余韵", () => {
    const plan = planEndingEcho(20);
    expect(plan.flushSeconds).toBeLessThan(plan.mainEnd);
    expect(plan.mainEnd).toBe(20);
    expect(plan.tailFadeStart).toBe(20.85);
    expect(plan.finishAt).toBeCloseTo(21.1);
  });

  test("极短余量也能在结束前恢复效果输出", () => {
    const plan = planEndingEcho(0.05);
    expect(plan.flushSeconds).toBeLessThan(plan.mainEnd);
    expect(plan.finishAt).toBeGreaterThan(plan.tailFadeStart);
  });

  test("湿声较轻且每次重复快速衰减", () => {
    expect(ENDING_ECHO.wetGain).toBeLessThanOrEqual(0.16);
    expect(ENDING_ECHO.feedback).toBeLessThan(0.2);
    expect(endingEchoGainAfterRepeats(0)).toBeCloseTo(0.16);
    expect(endingEchoGainAfterRepeats(1)).toBeCloseTo(0.0288);
    expect(endingEchoGainAfterRepeats(4)).toBeLessThan(0.001);
  });
});
