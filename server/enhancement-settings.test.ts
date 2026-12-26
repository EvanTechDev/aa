import { describe, expect, test } from "bun:test";
import { DEFAULT_SETTINGS } from "./constants";
import { validateSettingsPatch } from "./validation";

describe("音质增强设置", () => {
  test("默认可选效果关闭，真峰值保护不依赖可选总开关", () => {
    expect(DEFAULT_SETTINGS.audioEnhancementEnabled).toBe(true);
    for (const key of [
      "shortTermLeveling",
      "busCompression",
      "multibandDynamics",
      "deEsser",
      "subsonicHighPass",
      "stereoWidth",
    ] as const) {
      expect(DEFAULT_SETTINGS[key]).toBe(false);
    }
  });

  test("接受并保存布尔设置", () => {
    expect(validateSettingsPatch({
      audioEnhancementEnabled: false,
      shortTermLeveling: true,
      multibandDynamics: true,
      stereoWidth: true,
    })).toEqual({
      audioEnhancementEnabled: false,
      shortTermLeveling: true,
      multibandDynamics: true,
      stereoWidth: true,
    });
  });

  test("拒绝非布尔值", () => {
    expect(() => validateSettingsPatch({ deEsser: "true" })).toThrow();
  });
});
