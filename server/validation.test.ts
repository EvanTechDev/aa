import { describe, expect, test } from "bun:test";
import { ADAPTIVE_ANALYSIS_ALGORITHM } from "../shared/types.ts";
import { parseByteRange } from "./range.ts";
import {
  parseAudioFileName,
  validateSettingsPatch,
  validateTrackPatch,
} from "./validation.ts";

describe("audio filename metadata", () => {
  test("splits on the first artist/title separator", () => {
    expect(parseAudioFileName("Artist - Title - Live.FLAC")).toEqual({
      artist: "Artist",
      title: "Title - Live",
    });
  });

  test("uses a useful fallback without a separator", () => {
    expect(parseAudioFileName(" instrumental.ogg ")).toEqual({
      artist: "Unknown Artist",
      title: "instrumental",
    });
  });
});

describe("byte ranges", () => {
  test("parses bounded, open-ended, and suffix ranges", () => {
    expect(parseByteRange("bytes=2-4", 10)).toEqual({
      kind: "range",
      range: { start: 2, end: 4 },
    });
    expect(parseByteRange("bytes=7-", 10)).toEqual({
      kind: "range",
      range: { start: 7, end: 9 },
    });
    expect(parseByteRange("bytes=-3", 10)).toEqual({
      kind: "range",
      range: { start: 7, end: 9 },
    });
    expect(parseByteRange("bytes=2-99", 10)).toEqual({
      kind: "range",
      range: { start: 2, end: 9 },
    });
  });

  test("rejects malformed, multiple, and unsatisfiable ranges", () => {
    expect(parseByteRange("items=0-1", 10).kind).toBe("invalid");
    expect(parseByteRange("bytes=0-1,4-5", 10).kind).toBe("invalid");
    expect(parseByteRange("bytes=4-2", 10).kind).toBe("unsatisfiable");
    expect(parseByteRange("bytes=10-", 10).kind).toBe("unsatisfiable");
    expect(parseByteRange("bytes=-0", 10).kind).toBe("unsatisfiable");
  });
});

describe("settings and track validation", () => {
  test("accepts settings boundaries", () => {
    expect(
      validateSettingsPatch({
        globalVolume: 0,
        fadeInSeconds: 30,
        gapSeconds: 15,
        mode: "shuffle",
      }),
    ).toEqual({
      globalVolume: 0,
      fadeInSeconds: 30,
      gapSeconds: 15,
      mode: "shuffle",
    });
  });

  test("rejects out-of-range and unknown values", () => {
    expect(() => validateSettingsPatch({ globalVolume: 1.01 })).toThrow();
    expect(() => validateSettingsPatch({ gapSeconds: -1 })).toThrow();
    expect(() => validateSettingsPatch({ mode: "random" })).toThrow();
    expect(() => validateSettingsPatch({ activePlaylistId: "all" })).toThrow();
    expect(() => validateSettingsPatch({ schedulingEnabled: true })).toThrow();
    expect(() => validateSettingsPatch({ unexpected: true })).toThrow();
  });

  test("validates nullable track controls and complete fade analysis", () => {
    const analysis = {
      effectiveEnd: 180,
      fadeOutSeconds: 4,
      trailingSilence: 2,
      endingRms: 0.01,
      reason: "natural" as const,
      analyzedAt: new Date().toISOString(),
    };
    expect(
      validateTrackPatch({
        title: "New title",
        artist: "",
        duration: null,
        volume: 0.5,
        fadeInSeconds: null,
        analysis,
      }),
    ).toEqual({
      title: "New title",
      artist: "",
      duration: null,
      volume: 0.5,
      fadeInSeconds: null,
      analysis,
    });
    expect(() => validateTrackPatch({ volume: 2 })).toThrow();
    expect(() => validateTrackPatch({ duration: -1 })).toThrow();
    expect(() =>
      validateTrackPatch({ analysis: { ...analysis, reason: "unknown" } })
    ).toThrow();
  });

  test("accepts adaptive-v6 optional enhancement fields and legacy analyses without them", () => {
    expect(ADAPTIVE_ANALYSIS_ALGORITHM).toBe("adaptive-v6");
    const legacyAnalysis = {
      effectiveEnd: 180,
      fadeOutSeconds: 4,
      trailingSilence: 0,
      endingRms: 0.01,
      reason: "balanced" as const,
      analyzedAt: new Date().toISOString(),
    };
    expect(validateTrackPatch({ analysis: legacyAnalysis }).analysis).toMatchObject(
      legacyAnalysis,
    );

    const analysis = {
      ...legacyAnalysis,
      algorithm: ADAPTIVE_ANALYSIS_ALGORITHM,
      audioLogoStart: null,
      audioLogoEnd: null,
      shortTermGain: {
        stepSeconds: 0.5,
        startAt: 1.5,
        values: [0, 0.125, -0.25],
      },
      subsonicHighPassHz: 20,
    };
    expect(validateTrackPatch({ analysis }).analysis).toMatchObject(analysis);
    expect(
      validateTrackPatch({
        analysis: { ...analysis, shortTermGain: null, subsonicHighPassHz: null },
      }).analysis,
    ).toMatchObject({ shortTermGain: null, subsonicHighPassHz: null });
  });

  test("rejects malformed, non-finite, or oversized enhancement analysis", () => {
    const analysis = {
      effectiveEnd: 180,
      fadeOutSeconds: 4,
      trailingSilence: 0,
      endingRms: 0.01,
      reason: "balanced" as const,
      analyzedAt: new Date().toISOString(),
    };
    const invalidShortTermGains: unknown[] = [
      { stepSeconds: 0, startAt: 0, values: [0] },
      { stepSeconds: Number.NaN, startAt: 0, values: [0] },
      { stepSeconds: 0.5, startAt: Number.POSITIVE_INFINITY, values: [0] },
      { stepSeconds: 0.5, startAt: 0, values: [] },
      { stepSeconds: 0.5, startAt: 0, values: [Number.NaN] },
      { stepSeconds: 0.5, startAt: 0, values: [1.5001] },
      { stepSeconds: 0.5, startAt: 0, values: Array(40_000).fill(0) },
      { stepSeconds: 2, startAt: 179, values: [0, 0] },
      { stepSeconds: 0.5, startAt: 0, values: [0], extra: true },
    ];
    for (const shortTermGain of invalidShortTermGains) {
      expect(() => validateTrackPatch({ analysis: { ...analysis, shortTermGain } })).toThrow();
    }
    for (const subsonicHighPassHz of [0, 20.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        validateTrackPatch({ analysis: { ...analysis, subsonicHighPassHz } })
      ).toThrow();
    }
  });
});
