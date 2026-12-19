import { describe, expect, test } from "bun:test";
import { alignFadeStartToBeat, analyzeBeats, analyzeIntro } from "./intro-beats";

describe("开头与节拍分析", () => {
  test("从能量包络估计 100 BPM 并优先对齐四拍乐句", () => {
    const sampleRate = 20;
    const envelope = Array.from({ length: sampleRate * 60 }, (_, index) => 0.02 + Math.sin(index * 0.17) * 0.003);
    for (let beat = 0; beat < 100; beat += 1) {
      const index = Math.round(beat * 0.6 * sampleRate);
      envelope[index] = beat % 4 === 0 ? 1 : 0.75;
      envelope[index + 1] = 0.35;
      envelope[index + 2] = 0.12;
    }
    const beats = analyzeBeats(envelope, sampleRate);
    expect(beats.bpm).not.toBeNull();
    expect(beats.bpm!).toBeGreaterThan(97);
    expect(beats.bpm!).toBeLessThan(103);
    expect(beats.confidence).toBeGreaterThan(0.18);
    const aligned = alignFadeStartToBeat(10.1, beats);
    expect(aligned.aligned).toBe(true);
    expect(Math.abs(aligned.start - 9.6)).toBeLessThan(0.15);
  });

  test("只跳过开头空白，缓慢前奏使用较长淡入", () => {
    const sampleRate = 20;
    const envelope = Array.from({ length: sampleRate * 30 }, () => 0.04);
    envelope.fill(0, 0, sampleRate);
    for (let time = 9; time < 30; time += 0.6) {
      const index = Math.round(time * sampleRate);
      envelope[index] = 1;
      envelope[index + 1] = 0.35;
    }
    const intro = analyzeIntro(envelope, sampleRate);
    expect(intro.startAt).toBeGreaterThanOrEqual(0.9);
    expect(intro.startAt).toBeLessThan(1.2);
    expect(intro.suggestedFadeInSeconds).toBeGreaterThanOrEqual(2.5);
    expect(intro.suggestedFadeInSeconds).toBeLessThanOrEqual(6);
  });

  test("直接以高能量开始的歌曲使用短淡入", () => {
    const envelope = Array.from({ length: 400 }, (_, index) => 0.8 + Math.sin(index) * 0.05);
    const intro = analyzeIntro(envelope, 20);
    expect(intro.startAt).toBe(0);
    expect(intro.suggestedFadeInSeconds).toBeLessThanOrEqual(0.8);
  });
});
