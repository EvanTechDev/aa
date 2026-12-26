import { describe, expect, test } from "bun:test";
import type { Settings } from "@shared/types";
import {
  AUDIO_WORKLET_FALLBACK_NOTICE,
  BROADCAST_DSP_WORKLET_URL,
  createBroadcastDspSettings,
  loadBroadcastDspNodeOrNull,
  planShortTermAutomation,
} from "./audio-enhancement";

const settings: Settings = {
  globalVolume: 0.8,
  fadeInSeconds: 3,
  gapSeconds: 2,
  audioEnhancementEnabled: true,
  shortTermLeveling: false,
  busCompression: false,
  multibandDynamics: false,
  deEsser: false,
  subsonicHighPass: false,
  stereoWidth: false,
  mode: "loop",
};

const envelope = {
  startAt: 10,
  stepSeconds: 2,
  values: [0, 6, -6],
};

describe("播放列表 DSP 配置", () => {
  test("master 关闭时所有可选处理和高通、声宽都旁通，真峰值上限仍为 -1", () => {
    expect(createBroadcastDspSettings({
      ...settings,
      audioEnhancementEnabled: false,
      busCompression: true,
      multibandDynamics: true,
      deEsser: true,
      subsonicHighPass: true,
      stereoWidth: true,
    }, { subsonicHighPassHz: 20 })).toEqual({
      busCompression: false,
      multiband: false,
      deEsser: false,
      highPassHz: 0,
      widthGainDb: 0,
      truePeakCeilingDbtp: -1,
    });
  });

  test("master 开启时压缩、多频段和去齿音分别映射", () => {
    expect(createBroadcastDspSettings({
      ...settings,
      busCompression: true,
      multibandDynamics: false,
      deEsser: true,
    }, null)).toMatchObject({
      busCompression: true,
      multiband: false,
      deEsser: true,
      truePeakCeilingDbtp: -1,
    });
    expect(createBroadcastDspSettings({
      ...settings,
      multibandDynamics: true,
    }, null).multiband).toBe(true);
  });

  test("高通只在 master、单项及有效分析建议同时存在时启用", () => {
    const enabled = { ...settings, subsonicHighPass: true };
    expect(createBroadcastDspSettings(enabled, { subsonicHighPassHz: 20 }).highPassHz).toBe(20);
    expect(createBroadcastDspSettings(enabled, { subsonicHighPassHz: null }).highPassHz).toBe(0);
    expect(createBroadcastDspSettings(enabled, null).highPassHz).toBe(0);
    expect(createBroadcastDspSettings(settings, { subsonicHighPassHz: 20 }).highPassHz).toBe(0);
    expect(createBroadcastDspSettings(enabled, { subsonicHighPassHz: Number.NaN }).highPassHz).toBe(0);
    expect(createBroadcastDspSettings(enabled, { subsonicHighPassHz: -20 }).highPassHz).toBe(0);
  });

  test("声宽严格输出 0 或 1 dB", () => {
    expect(createBroadcastDspSettings({ ...settings, stereoWidth: true }, null).widthGainDb).toBe(1);
    expect(createBroadcastDspSettings(settings, null).widthGainDb).toBe(0);
  });
});

describe("短期响度自动化", () => {
  test("按绝对曲目时间在相邻 dB 值间插值并转换成线性增益", () => {
    const points = planShortTermAutomation({
      settings: { audioEnhancementEnabled: true, shortTermLeveling: true },
      envelope,
      currentTime: 11,
      effectiveEnd: 13,
    });
    expect(points.map((point) => point.trackTime)).toEqual([11, 12, 13]);
    expect(points[0].gain).toBeCloseTo(10 ** (3 / 20));
    expect(points[1].gain).toBeCloseTo(10 ** (6 / 20));
    expect(points[2].gain).toBeCloseTo(1);
  });

  test("排程覆盖当前位置到 effectiveEnd，并保留范围内的原始节点", () => {
    const points = planShortTermAutomation({
      settings: { audioEnhancementEnabled: true, shortTermLeveling: true },
      envelope,
      currentTime: 8,
      effectiveEnd: 16,
    });
    expect(points.map((point) => point.trackTime)).toEqual([8, 10, 12, 14, 16]);
    expect(points.at(-1)?.gain).toBeCloseTo(10 ** (-6 / 20));
  });

  test("master 或短期响度单项关闭以及无包络时回退到单位增益", () => {
    for (const options of [
      { audioEnhancementEnabled: false, shortTermLeveling: true },
      { audioEnhancementEnabled: true, shortTermLeveling: false },
    ]) {
      expect(planShortTermAutomation({
        settings: options,
        envelope,
        currentTime: 11,
        effectiveEnd: 13,
      })).toEqual([{ trackTime: 11, gain: 1 }]);
    }
    expect(planShortTermAutomation({
      settings: { audioEnhancementEnabled: true, shortTermLeveling: true },
      envelope: null,
      currentTime: 11,
      effectiveEnd: 13,
    })).toEqual([{ trackTime: 11, gain: 1 }]);
  });

  test("包络范围外保持最近端点，播放区间异常时回退到单位增益", () => {
    const enabled = { audioEnhancementEnabled: true, shortTermLeveling: true };
    const before = planShortTermAutomation({
      settings: enabled,
      envelope: { ...envelope, values: [6, 0, -6] },
      currentTime: 2,
      effectiveEnd: 4,
    });
    expect(before.every((point) => point.gain === 10 ** (6 / 20))).toBe(true);
    const after = planShortTermAutomation({ settings: enabled, envelope, currentTime: 20, effectiveEnd: 22 });
    expect(after.every((point) => point.gain === 10 ** (-6 / 20))).toBe(true);
    expect(planShortTermAutomation({ settings: enabled, envelope, currentTime: 12, effectiveEnd: 12 }))
      .toEqual([{ trackTime: 12, gain: 1 }]);
  });

  test("非法包络、时间或增益值不会进入 AudioParam 排程", () => {
    const enabled = { audioEnhancementEnabled: true, shortTermLeveling: true };
    for (const invalid of [
      { ...envelope, stepSeconds: 0 },
      { ...envelope, startAt: Number.NaN },
      { ...envelope, values: [0, Number.NaN, 1] },
      { ...envelope, values: [10000] },
      { ...envelope, values: [] },
    ]) {
      expect(planShortTermAutomation({
        settings: enabled,
        envelope: invalid,
        currentTime: 11,
        effectiveEnd: 13,
      })).toEqual([{ trackTime: 11, gain: 1 }]);
    }
    expect(planShortTermAutomation({
      settings: enabled,
      envelope,
      currentTime: Number.NaN,
      effectiveEnd: 13,
    })).toEqual([{ trackTime: 0, gain: 1 }]);
  });
});

describe("AudioWorklet 不可用的回退选择", () => {
  test("缺少 audioWorklet 时明确选择回退，且提示不宣称真峰值保护", async () => {
    let reason = "";
    expect(await loadBroadcastDspNodeOrNull({} as AudioContext, (value) => {
      reason = value;
    })).toBeNull();
    expect(reason).toBe("worklet-unavailable");
    expect(AUDIO_WORKLET_FALLBACK_NOTICE).toContain("回退");
    expect(AUDIO_WORKLET_FALLBACK_NOTICE).toContain("不提供真峰值保护");
  });

  test("addModule 失败时选择回退而不是抛出导致无声", async () => {
    let loadedUrl = "";
    const context = {
      audioWorklet: {
        addModule: async (url: string) => {
          loadedUrl = url;
          throw new Error("missing worklet");
        },
      },
    } as unknown as AudioContext;
    let reason = "";
    expect(await loadBroadcastDspNodeOrNull(context, (value) => {
      reason = value;
    })).toBeNull();
    expect(reason).toBe("worklet-load-failed");
    expect(loadedUrl).toBe(BROADCAST_DSP_WORKLET_URL);
  });
});
