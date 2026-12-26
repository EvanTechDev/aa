import { describe, expect, test } from "bun:test";
import { detectTrailingAudioLogo } from "./audio-watermark";

const SAMPLE_RATE = 1000;

function synthesize({
  logoSeconds = 0.8,
  monoLogo = true,
  music = true,
}: {
  logoSeconds?: number;
  monoLogo?: boolean;
  music?: boolean;
} = {}) {
  const logoStart = 6.5;
  const logoEnd = logoStart + logoSeconds;
  const duration = Math.max(8, logoEnd + 0.5);
  const count = duration * SAMPLE_RATE;
  const left = new Float32Array(count);
  const right = new Float32Array(count);
  for (let index = 0; index < count; index += 1) {
    const time = index / SAMPLE_RATE;
    if (music && time < 6) {
      const fade = time > 5 ? 6 - time : 1;
      left[index] = Math.sin(Math.PI * 2 * 110 * time) * 0.1 * fade;
      right[index] = Math.sin(Math.PI * 2 * 173 * time) * 0.08 * fade;
    }
    if (time >= logoStart && time < logoEnd) {
      left[index] = Math.sin(Math.PI * 2 * 440 * time) * 0.09;
      right[index] = monoLogo
        ? left[index]
        : Math.sin(Math.PI * 2 * 440 * time + Math.PI / 2) * 0.09;
    }
  }
  return { channels: [left, right], duration };
}

describe("尾部平台音效检测", () => {
  test("识别静音间隔后的短单声道音效", () => {
    const input = synthesize();
    const result = detectTrailingAudioLogo({
      ...input,
      sampleRate: SAMPLE_RATE,
      referenceRms: 0.08,
    });
    expect(result?.start).toBeCloseTo(6.5, 5);
    expect(result?.duration).toBeCloseTo(0.8, 5);
  });

  test("不会裁剪持续播放到结尾的正常音乐", () => {
    const count = 8 * SAMPLE_RATE;
    const left = new Float32Array(count);
    const right = new Float32Array(count);
    for (let index = 0; index < count; index += 1) {
      left[index] = Math.sin(index * 0.1) * 0.1;
      right[index] = Math.sin(index * 0.13) * 0.1;
    }
    expect(detectTrailingAudioLogo({
      channels: [left, right],
      sampleRate: SAMPLE_RATE,
      duration: 8,
      referenceRms: 0.07,
    })).toBeNull();
  });

  test("不会把宽立体声尾音当成平台音效", () => {
    const input = synthesize({ monoLogo: false });
    expect(detectTrailingAudioLogo({
      ...input,
      sampleRate: SAMPLE_RATE,
      referenceRms: 0.08,
    })).toBeNull();
  });

  test("不会裁剪较长的结尾音符", () => {
    const input = synthesize({ logoSeconds: 2 });
    expect(detectTrailingAudioLogo({
      ...input,
      sampleRate: SAMPLE_RATE,
      referenceRms: 0.08,
    })).toBeNull();
  });

  test("前面没有音乐内容时不误判", () => {
    const input = synthesize({ music: false });
    expect(detectTrailingAudioLogo({
      ...input,
      sampleRate: SAMPLE_RATE,
      referenceRms: 0.08,
    })).toBeNull();
  });

  test("支持 48kHz 单声道音频的尾部水印", () => {
    const sampleRate = 48000;
    const duration = 8;
    const samples = new Float32Array(sampleRate * duration);
    for (let index = 0; index < samples.length; index += 1) {
      const time = index / sampleRate;
      if (time < 6) samples[index] = Math.sin(Math.PI * 2 * 110 * time) * 0.1;
      if (time >= 6.5 && time < 7.3) {
        samples[index] = Math.sin(Math.PI * 2 * 440 * time) * 0.09;
      }
    }
    const result = detectTrailingAudioLogo({
      channels: [samples],
      sampleRate,
      duration,
      referenceRms: 0.08,
    });
    expect(result?.start).toBeCloseTo(6.5, 5);
    expect(result?.end).toBeCloseTo(7.3, 5);
  });
});
