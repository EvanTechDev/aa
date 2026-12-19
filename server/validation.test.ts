import { describe, expect, test } from "bun:test";
import type { Playlist, Track } from "../shared/types.ts";
import { parseByteRange } from "./range.ts";
import {
  parseAudioFileName,
  validatePlaylistCreate,
  validateScheduleCreate,
  validateSettingsPatch,
  validateTrackPatch,
} from "./validation.ts";

const playlist: Playlist = {
  id: "playlist-1",
  name: "Morning",
  trackIds: [],
  createdAt: new Date(0).toISOString(),
};

const track: Track = {
  id: "track-1",
  title: "Song",
  artist: "Artist",
  originalName: "Artist - Song.mp3",
  storedName: "stored.mp3",
  format: "mp3",
  size: 6,
  source: "upload",
  decodedFromKgm: false,
  addedAt: new Date(0).toISOString(),
  duration: null,
  volume: null,
  fadeInSeconds: null,
  analysis: null,
};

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
  test("accepts settings boundaries and an existing active playlist", () => {
    expect(
      validateSettingsPatch(
        {
          globalVolume: 0,
          fadeInSeconds: 30,
          gapSeconds: 15,
          mode: "shuffle",
          activePlaylistId: playlist.id,
          schedulingEnabled: false,
        },
        [playlist],
      ),
    ).toEqual({
      globalVolume: 0,
      fadeInSeconds: 30,
      gapSeconds: 15,
      mode: "shuffle",
      activePlaylistId: playlist.id,
      schedulingEnabled: false,
    });
  });

  test("rejects out-of-range and unknown values", () => {
    expect(() => validateSettingsPatch({ globalVolume: 1.01 }, [])).toThrow();
    expect(() => validateSettingsPatch({ gapSeconds: -1 }, [])).toThrow();
    expect(() => validateSettingsPatch({ mode: "random" }, [])).toThrow();
    expect(() => validateSettingsPatch({ activePlaylistId: "missing" }, [])).toThrow();
    expect(() => validateSettingsPatch({ unexpected: true }, [])).toThrow();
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
});

describe("playlist and schedule validation", () => {
  test("checks track references", () => {
    expect(
      validatePlaylistCreate({ name: "List", trackIds: [track.id] }, [track]),
    ).toEqual({ name: "List", trackIds: [track.id] });
    expect(() =>
      validatePlaylistCreate({ name: "List", trackIds: ["missing"] }, [track])
    ).toThrow("Unknown track ID");
  });

  test("accepts a cross-midnight schedule", () => {
    const value = {
      name: "Overnight",
      playlistId: "all",
      days: [0, 6],
      start: "23:30",
      end: "02:15",
      enabled: true,
    };
    expect(validateScheduleCreate(value, [])).toEqual(value);
  });

  test("rejects invalid times, days, and playlist references", () => {
    const value = {
      name: "Schedule",
      playlistId: "all",
      days: [1],
      start: "08:00",
      end: "09:00",
      enabled: true,
    };
    expect(() =>
      validateScheduleCreate({ ...value, start: "24:00" }, [])
    ).toThrow("HH:mm");
    expect(() => validateScheduleCreate({ ...value, days: [7] }, [])).toThrow();
    expect(() =>
      validateScheduleCreate({ ...value, days: [1, 1] }, [])
    ).toThrow("duplicates");
    expect(() =>
      validateScheduleCreate({ ...value, playlistId: "missing" }, [])
    ).toThrow("playlistId");
  });
});
