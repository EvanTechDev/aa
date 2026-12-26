import { describe, expect, test } from "bun:test";
import { CONTROL_FADE_SECONDS, controlFadeValue } from "./control-fade";

describe("播放暂停音量过渡", () => {
  test("使用短平滑曲线并精确到达两端", () => {
    expect(CONTROL_FADE_SECONDS).toBe(0.35);
    expect(controlFadeValue(0, 1, 0)).toBe(0);
    expect(controlFadeValue(0, 1, 0.5)).toBe(0.5);
    expect(controlFadeValue(0, 1, 1)).toBe(1);
    let previous = 0;
    for (let step = 0; step <= 100; step += 1) {
      const value = controlFadeValue(0, 1, step / 100);
      expect(value).toBeGreaterThanOrEqual(previous);
      expect(value).toBeLessThanOrEqual(1);
      previous = value;
    }
  });

  test("暂停淡出与越界输入保持安全", () => {
    expect(controlFadeValue(1, 0, 0.5)).toBe(0.5);
    expect(controlFadeValue(1, 0, -1)).toBe(1);
    expect(controlFadeValue(1, 0, 2)).toBe(0);
    expect(controlFadeValue(4, 1, 0)).toBe(1);
  });
});
