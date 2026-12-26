import { describe, expect, test } from "bun:test";
import type { FadeAnalysis, Track } from "@shared/types";
import { ENDING_ECHO } from "./ending-echo";
import { estimatePlaybackDuration, formatEstimatedCompletion } from "./playback-duration";

function track(id: string, duration: number | null, analysis: Partial<FadeAnalysis> | null = null): Track {
  return {
    id,
    title: id,
    artist: "",
    originalName: `${id}.mp3`,
    storedName: `${id}.mp3`,
    format: "mp3",
    size: 1,
    source: "local",
    sourcePath: `/${id}.mp3`,
    decodedFromKgm: false,
    addedAt: new Date(0).toISOString(),
    duration,
    volume: null,
    fadeInSeconds: null,
    analysis: analysis ? {
      effectiveEnd: duration ?? 0,
      fadeOutSeconds: 3,
      trailingSilence: 0,
      endingRms: 0.1,
      reason: "balanced",
      analyzedAt: new Date(0).toISOString(),
      ...analysis,
    } : null,
  };
}

describe("当前列表播放总时长", () => {
  test("扣除开头和结尾空白，并包含回声与歌曲之间的间隔", () => {
    const result = estimatePlaybackDuration([
      track("a", 200, { effectiveEnd: 190, startAt: 10 }),
      track("b", 100, { effectiveEnd: 100, startAt: 0 }),
    ], 3);
    expect(result.seconds).toBeCloseTo(180 + 100 + ENDING_ECHO.tailSeconds * 2 + 3, 8);
    expect(result.pending).toBe(0);
  });

  test("自动间隔使用与播放器相同的过渡规则", () => {
    const result = estimatePlaybackDuration([
      track("a", 10, { reason: "energetic", bpm: 100 }),
      track("b", 10, { suggestedFadeInSeconds: 0.6, bpm: 102 }),
    ], 3);
    expect(result.seconds).toBeCloseTo(20 + ENDING_ECHO.tailSeconds * 2 + 2.8, 8);
  });

  test("单首和空列表不添加额外间隔", () => {
    expect(estimatePlaybackDuration([], 3)).toEqual({ seconds: 0, pending: 0 });
    expect(estimatePlaybackDuration([track("a", 10)], 3).seconds)
      .toBeCloseTo(10 + ENDING_ECHO.tailSeconds, 8);
  });

  test("未知时长会标记待分析，同时保留可估算部分", () => {
    const result = estimatePlaybackDuration([track("a", null), track("b", 10)], 3);
    expect(result).toEqual({ seconds: 10 + ENDING_ECHO.tailSeconds + 3, pending: 1 });
  });

  test("显示当天、明天和更晚日期的预计完成时刻", () => {
    const now = new Date(2026, 11, 25, 23, 59, 0);
    expect(formatEstimatedCompletion(30, now)).toBe("23:59");
    expect(formatEstimatedCompletion(120, now)).toBe("明天 00:01");
    expect(formatEstimatedCompletion(3 * 86400, now)).toBe("12月28日 23:59");
    expect(formatEstimatedCompletion(-1, now)).toBe("23:59");
  });
});
