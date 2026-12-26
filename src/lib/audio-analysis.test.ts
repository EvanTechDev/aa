import { describe, expect, test } from "bun:test";
import { ADAPTIVE_ANALYSIS_ALGORITHM } from "@shared/types";
import { analyzePcm } from "./audio-analysis";
import { measureLoudness } from "./loudness";

function synthesizeSections(sections: Array<{ seconds: number; amplitude: number }>) {
  const sampleRate = 2000;
  const duration = sections.reduce((sum, section) => sum + section.seconds, 0);
  const samples = new Float32Array(duration * sampleRate);
  for (let index = 0; index < samples.length; index += 1) {
    const time = index / sampleRate;
    let sectionStart = 0;
    let amplitude = sections.at(-1)?.amplitude ?? 0;
    for (const section of sections) {
      if (time < sectionStart + section.seconds) {
        amplitude = section.amplitude;
        break;
      }
      sectionStart += section.seconds;
    }
    samples[index] = amplitude * Math.sin(2 * Math.PI * 100 * time);
  }
  return { channels: [samples], sampleRate, duration };
}

function synthesizeWithLowBand(options: {
  lowFrequency?: number;
  lowAmplitude?: number;
  lowStart?: number;
  lowEnd?: number;
  dc?: number;
  musicAmplitude?: number;
  duration?: number;
} = {}) {
  const sampleRate = 2000;
  const duration = options.duration ?? 24;
  const lowFrequency = options.lowFrequency ?? 8;
  const lowAmplitude = options.lowAmplitude ?? 0.12;
  const lowStart = options.lowStart ?? 0;
  const lowEnd = options.lowEnd ?? duration;
  const dc = options.dc ?? 0;
  const musicAmplitude = options.musicAmplitude ?? 0.25;
  const samples = new Float32Array(duration * sampleRate);
  for (let index = 0; index < samples.length; index += 1) {
    const time = index / sampleRate;
    const low = time >= lowStart && time < lowEnd
      ? lowAmplitude * Math.sin(2 * Math.PI * lowFrequency * time)
      : 0;
    samples[index] = dc + low + musicAmplitude * Math.sin(2 * Math.PI * 100 * time);
  }
  return { channels: [samples], sampleRate };
}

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

  test("完整分析在水印前结束且不把水印计入响度", () => {
    const sampleRate = 1000;
    const duration = 12;
    const left = new Float32Array(duration * sampleRate);
    const right = new Float32Array(left.length);
    for (let index = 0; index < left.length; index += 1) {
      const time = index / sampleRate;
      if (time < 9.5) {
        left[index] = 0.2 * Math.sin(index * 0.08);
        right[index] = 0.16 * Math.sin(index * 0.08 + 0.01);
      } else if (time >= 10.5 && time < 11.5) {
        left[index] = 0.5 * Math.sin(index * 0.2);
        right[index] = left[index];
      }
    }
    const result = analyzePcm([left, right], sampleRate);
    expect(result.audioLogoStart).toBe(10.5);
    expect(result.audioLogoEnd).toBe(11.5);
    expect(result.effectiveEnd).toBeLessThan(result.audioLogoStart ?? 0);
    const contentEndSample = Math.floor(result.effectiveEnd * sampleRate);
    const expected = measureLoudness(
      [left.slice(0, contentEndSample), right.slice(0, contentEndSample)],
      sampleRate,
    );
    expect(result.integratedLufs).toBeCloseTo(expected.integratedLufs ?? -70, 6);
    expect(result.truePeakDbtp).toBeCloseTo(expected.truePeakDbtp ?? -70, 6);
  });
});

describe("adaptive-v6 离线短期响度微调", () => {
  test("输出相对整曲静态增益的慢速限幅包络", () => {
    const input = synthesizeSections([
      { seconds: 12, amplitude: 0.25 },
      { seconds: 16, amplitude: 0.5 },
      { seconds: 16, amplitude: 0.25 },
      { seconds: 16, amplitude: 0.125 },
      { seconds: 12, amplitude: 0.25 },
    ]);
    const result = analyzePcm(input.channels, input.sampleRate);
    const envelope = result.shortTermGain;
    expect(envelope).not.toBeNull();
    expect(envelope?.stepSeconds).toBe(0.5);
    expect(envelope?.startAt).toBeGreaterThanOrEqual(result.startAt ?? 0);
    expect(envelope?.values.some((value) => value < -0.05)).toBe(true);
    expect(envelope?.values.some((value) => value > 0.05)).toBe(true);
    if (!envelope) return;
    const lastValueAt = envelope.startAt + (envelope.values.length - 1) * envelope.stepSeconds;
    expect(lastValueAt).toBeLessThanOrEqual(result.effectiveEnd + 1e-6);
    for (let index = 0; index < envelope.values.length; index += 1) {
      const value = envelope.values[index];
      expect(Number.isFinite(value)).toBe(true);
      expect(Math.abs(value)).toBeLessThanOrEqual(1.5);
      if (index > 0) {
        expect(Math.abs(value - envelope.values[index - 1])).toBeLessThanOrEqual(0.125 + 1e-9);
      }
    }
  });

  test("刻意弱奏回归零增益且首尾淡变不被追逐", () => {
    const input = synthesizeSections([
      { seconds: 12, amplitude: 0.25 },
      { seconds: 16, amplitude: 0.5 },
      { seconds: 24, amplitude: 0.015625 },
      { seconds: 20, amplitude: 0.25 },
    ]);
    const result = analyzePcm(input.channels, input.sampleRate);
    const envelope = result.shortTermGain;
    expect(envelope).not.toBeNull();
    if (!envelope) return;
    const weakValues = envelope.values.filter((_, index) => {
      const time = envelope.startAt + index * envelope.stepSeconds;
      return time >= 40 && time <= 48;
    });
    expect(weakValues.length).toBeGreaterThan(0);
    expect(weakValues.every((value) => Math.abs(value) <= 0.001)).toBe(true);
    expect(envelope.values[0]).toBe(0);
    expect(Math.abs(envelope.values.at(-1) ?? 1)).toBeLessThanOrEqual(0.1);
  });

  test("短音频、静音和空输入安全返回空包络", () => {
    const short = synthesizeSections([{ seconds: 8, amplitude: 0.25 }]);
    expect(analyzePcm(short.channels, short.sampleRate).shortTermGain).toBeNull();
    const silence = new Float32Array(20 * 2000);
    expect(analyzePcm([silence], 2000).shortTermGain).toBeNull();
    expect(analyzePcm([], 44100, 0).shortTermGain).toBeNull();
  });
});

describe("adaptive-v6 条件次声高通建议", () => {
  test("持续异常次声或 DC 占用峰值余量时只建议 20Hz", () => {
    const subsonic = synthesizeWithLowBand();
    expect(analyzePcm(subsonic.channels, subsonic.sampleRate).subsonicHighPassHz).toBe(20);
    const dc = synthesizeWithLowBand({ lowAmplitude: 0, dc: 0.08 });
    expect(analyzePcm(dc.channels, dc.sampleRate).subsonicHighPassHz).toBe(20);
  });

  test("正常音乐、单纯强 bass 和孤立低频次声不触发", () => {
    const normal = synthesizeWithLowBand({ lowAmplitude: 0 });
    expect(analyzePcm(normal.channels, normal.sampleRate).subsonicHighPassHz).toBeNull();
    const strongBass = synthesizeWithLowBand({
      lowFrequency: 35,
      lowAmplitude: 0.65,
      musicAmplitude: 0.15,
    });
    expect(analyzePcm(strongBass.channels, strongBass.sampleRate).subsonicHighPassHz).toBeNull();
    const briefSubsonic = synthesizeWithLowBand({ lowStart: 10, lowEnd: 13 });
    expect(
      analyzePcm(briefSubsonic.channels, briefSubsonic.sampleRate).subsonicHighPassHz,
    ).toBeNull();
    expect(analyzePcm([], 44100, 0).subsonicHighPassHz).toBeNull();
  });
});
