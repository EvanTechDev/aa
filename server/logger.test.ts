import { describe, expect, test } from "bun:test";
import {
  createLogger,
  displayFileName,
  formatLogLine,
  normalizeLogLevel,
  type LogLevel,
} from "./logger.ts";

const now = () => new Date("2026-12-26T04:00:00.000Z");

describe("structured server logger", () => {
  test("filters levels and treats invalid values as info", () => {
    const cases: [LogLevel, string[]][] = [
      ["debug", ["DEBUG", "INFO", "WARN", "ERROR"]],
      ["info", ["INFO", "WARN", "ERROR"]],
      ["warn", ["WARN", "ERROR"]],
      ["error", ["ERROR"]],
      ["silent", []],
    ];
    for (const [level, expected] of cases) {
      const lines: string[] = [];
      const logger = createLogger({ level, now, sink: (line) => lines.push(line) });
      logger.debug("test.event");
      logger.info("test.event");
      logger.warn("test.event");
      logger.error("test.event");
      expect(lines.map((line) => /\]\[([A-Z]+)\]\[/.exec(line)?.[1])).toEqual(expected);
    }

    const lines: string[] = [];
    const fallback = createLogger({ level: "verbose", now, sink: (line) => lines.push(line) });
    fallback.debug("hidden");
    fallback.info("visible");
    expect(fallback.level).toBe("info");
    expect(normalizeLogLevel(" ERROR ")).toBe("error");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("[INFO][visible]");
  });

  test("formats one ISO timestamped line with compact fields", () => {
    expect(formatLogLine(now(), "info", "analysis.saved", {
      fileName: "Artist - Song.mp3",
      effectiveEnd: 118.25,
      enabled: { busCompression: true },
    })).toBe(
      '[2026-12-26T04:00:00.000Z][INFO][analysis.saved] fileName="Artist - Song.mp3" effectiveEnd=118.25 enabled={"busCompression":true}',
    );
    expect(displayFileName("C:\\Music\\Artist - Song.mp3")).toBe("Artist - Song.mp3");
    expect(displayFileName("/srv/music/Song.flac")).toBe("Song.flac");
    expect(formatLogLine(now(), "warn", "http.request", {
      message: "Cannot open /srv/private/Song.mp3: permission denied",
    })).toContain('message="Cannot open Song.mp3: permission denied"');
  });

  test("never serializes bodies, credentials, PCM, or long arrays", () => {
    const lines: string[] = [];
    const logger = createLogger({ level: "debug", now, sink: (line) => lines.push(line) });
    logger.info("diagnostic.test", {
      body: { token: "body-secret", text: "x".repeat(10_000) },
      requestHeaders: { authorization: "Bearer header-secret" },
      accessToken: "token-secret",
      pcm: [0.1, 0.2],
      nested: { samples: [1, 2, 3], cookie: "cookie-secret" },
      gains: Array.from({ length: 10_000 }, () => 0.123456),
      message: "line one\nline two",
    });
    const line = lines[0];
    expect(line).toContain('gains="[10000 items]"');
    expect(line).toContain('message="line one\\nline two"');
    expect(line).not.toContain("body-secret");
    expect(line).not.toContain("header-secret");
    expect(line).not.toContain("token-secret");
    expect(line).not.toContain("cookie-secret");
    expect(line).not.toContain("0.123456");
    expect(line).not.toContain("authorization");
    expect(line.split("\n")).toHaveLength(1);
  });
});
