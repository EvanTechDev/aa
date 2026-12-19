import { describe, expect, test } from "bun:test";
import { normalizeSourcePath, sourcePathKey } from "./library.ts";

describe("source path identity", () => {
  test("preserves the original path casing", () => {
    const path = process.platform === "win32"
      ? "D:\\Music\\Artist - Live.FLAC"
      : "/tmp/Music/Artist - Live.FLAC";
    expect(normalizeSourcePath(path)).toBe(path);
  });

  test("uses a case-insensitive deduplication key only on Windows", () => {
    const upper = "/tmp/Music/Artist - Live.FLAC";
    const lower = "/tmp/music/artist - live.flac";
    expect(sourcePathKey(upper, "win32")).toBe(sourcePathKey(lower, "win32"));
    expect(sourcePathKey(upper, "linux")).not.toBe(sourcePathKey(lower, "linux"));
  });
});
