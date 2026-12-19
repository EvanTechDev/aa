import { describe, expect, test } from "bun:test";
import type { FadeAnalysis, Track } from "@shared/types";
import { planAutoGap } from "./transition";

function track(analysis: Partial<FadeAnalysis> | null): Track {
  return {
    id: crypto.randomUUID(),
    title: "Test",
    artist: "",
    originalName: "test.wav",
    storedName: "test.wav",
    format: "wav",
    size: 1,
    source: "upload",
    decodedFromKgm: false,
    addedAt: new Date(0).toISOString(),
    duration: 100,
    volume: null,
    fadeInSeconds: null,
    analysis: analysis ? {
      effectiveEnd: 100,
      fadeOutSeconds: 3,
      trailingSilence: 0,
      endingRms: 0.1,
      reason: "balanced",
      analyzedAt: new Date(0).toISOString(),
      ...analysis,
    } : null,
  };
}

describe("自动歌曲间隔", () => {
  test("有力结尾接慢前奏会稍微加快衔接", () => {
    const current = track({ reason: "energetic", bpm: 120 });
    const next = track({ suggestedFadeInSeconds: 3.2, bpm: 122 });
    expect(planAutoGap(current, next, 3)).toBe(2.3);
  });

  test("自然渐弱接直接重拍会保留呼吸空间", () => {
    const current = track({ reason: "natural" });
    const next = track({ suggestedFadeInSeconds: 0.4 });
    expect(planAutoGap(current, next, 3)).toBe(3.6);
  });

  test("没有分析时保留默认间隔并限制安全范围", () => {
    expect(planAutoGap(null, track(null), 3)).toBe(3);
    expect(planAutoGap(track({ reason: "natural" }), track({ suggestedFadeInSeconds: 0.4 }), 15)).toBe(4);
  });
});
