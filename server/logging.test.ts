import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ImportResult } from "../shared/types.ts";
import { createApplication } from "./app.ts";
import { createLogger } from "./logger.ts";

const temporaryDirectories: string[] = [];

function jsonRequest(path: string, method: string, body: unknown): Request {
  return new Request(`http://radio.test${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("meaningful default server events", () => {
  test("logs persisted analysis, browser play starts, and compact setting changes", async () => {
    const root = await mkdtemp(join(import.meta.dir, ".tmp-logging-"));
    temporaryDirectories.push(root);
    const lines: string[] = [];
    const app = await createApplication({
      dataDir: join(root, "data"),
      distDir: join(root, "dist"),
      toolsDir: join(root, "tools"),
      decoderPath: "",
      logger: createLogger({
        level: "info",
        now: () => new Date("2026-12-26T04:00:00.000Z"),
        sink: (line) => lines.push(line),
      }),
    });

    const form = new FormData();
    form.append("files", new File([new Uint8Array([1, 2, 3])], "Artist - Song.mp3"));
    const imported = await (await app.fetch(new Request("http://radio.test/api/upload", {
      method: "POST",
      body: form,
    }))).json() as ImportResult;
    const track = imported.imported[0];
    lines.length = 0;

    const analysisResponse = await app.fetch(jsonRequest(`/api/tracks/${track.id}`, "PATCH", {
      duration: 120,
      analysis: {
        effectiveEnd: 118,
        fadeOutSeconds: 3,
        trailingSilence: 1,
        endingRms: 0.02,
        reason: "natural",
        analyzedAt: new Date().toISOString(),
        algorithm: "adaptive-v6",
        integratedLufs: -17.2,
        loudnessGainDb: 1.2,
        truePeakDbtp: -2.1,
        audioLogoStart: 110,
        audioLogoEnd: 111,
        shortTermGain: {
          stepSeconds: 5,
          startAt: 100,
          values: [0.5, -0.5, 0],
        },
        subsonicHighPassHz: 20,
      },
    }));
    expect(analysisResponse.status).toBe(200);
    const analysisLine = lines.find((line) => line.includes("[analysis.saved]"));
    expect(analysisLine).toContain('fileName="Artist - Song.mp3"');
    expect(analysisLine).toContain('algorithm="adaptive-v6"');
    expect(analysisLine).toContain("effectiveEnd=118");
    expect(analysisLine).toContain("integratedLufs=-17.2");
    expect(analysisLine).toContain("loudnessGainDb=1.2");
    expect(analysisLine).toContain("truePeakDbtp=-2.1");
    expect(analysisLine).toContain("audioLogoStart=110");
    expect(analysisLine).toContain("shortTermGainPoints=3");
    expect(analysisLine).toContain("subsonicHighPassHz=20");
    expect(analysisLine).not.toContain('"values"');

    for (const [fileName, source] of [
      ["Original Song.mp3", "playlist"],
      ["Original Song.flac", "temporary"],
    ] as const) {
      const response = await app.fetch(jsonRequest("/api/history", "POST", {
        fileName,
        filePath: `/music/${fileName}`,
        source,
      }));
      expect(response.status).toBe(200);
    }
    const playLines = lines.filter((line) => line.includes("[history.playStarted]"));
    expect(playLines).toHaveLength(2);
    expect(playLines[0]).toContain('source="playlist"');
    expect(playLines[1]).toContain('source="temporary"');
    expect(playLines[1]).toContain('duplicateOf="Original Song.mp3"');
    expect(playLines[1]).toContain("浏览器报告播放已开始");
    expect(playLines.join("\n")).not.toContain("播放完成");

    const settingsResponse = await app.fetch(jsonRequest("/api/settings", "PATCH", {
      globalVolume: 0.4,
      audioEnhancementEnabled: false,
      shortTermLeveling: true,
      busCompression: true,
      multibandDynamics: true,
      deEsser: true,
      subsonicHighPass: true,
      stereoWidth: true,
    }));
    expect(settingsResponse.status).toBe(200);
    const settingsLine = lines.find((line) => line.includes("[settings.updated]"));
    expect(settingsLine).toContain('changes={"globalVolume":0.4}');
    expect(settingsLine).toContain('enhancement={"audioEnhancementEnabled":false');
    expect(settingsLine).toContain('"shortTermLeveling":true');
    expect(settingsLine).toContain('"stereoWidth":true');
    expect(settingsLine).not.toContain('"fadeInSeconds"');

    const count = lines.length;
    for (const path of ["/api/state", "/api/decoder", "/api/capabilities", "/api/history"]) {
      expect((await app.fetch(new Request(`http://radio.test${path}`))).status).toBe(200);
    }
    expect(lines).toHaveLength(count);
  });
});
