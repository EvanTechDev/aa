import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { AudioConfigDiagnostic, DspMetricsDiagnostic } from "../shared/diagnostics.ts";
import { createApplication } from "./app.ts";
import { logDiagnostic, summarizeDspActions, validateDiagnostic } from "./diagnostics.ts";
import { createLogger } from "./logger.ts";

const temporaryDirectories: string[] = [];

const config: AudioConfigDiagnostic = {
  event: "audio.config",
  trackId: "track-1",
  fileName: "Artist - Song.mp3",
  audioEnhancementEnabled: true,
  shortTermLeveling: true,
  busCompression: true,
  multiband: true,
  deEsser: true,
  highPassHz: 20,
  widthGainDb: 1,
  truePeakCeilingDbtp: -1,
  latencySamples: 256,
  latencyMs: 5.333,
  sampleRate: 48_000,
};

function metrics(reason: "interval" | "reset" = "reset"): DspMetricsDiagnostic {
  return {
    event: "dsp.metrics",
    trackId: "track-1",
    fileName: "Artist - Song.mp3",
    reason,
    sampleRate: 48_000,
    frames: 144_000,
    limiterGainReductionDb: 0,
    limiterMaxGainReductionDb: 2.1,
    limiterActiveFrames: 48_000,
    busGainReductionDb: 0,
    busMaxGainReductionDb: 1.2,
    busActiveFrames: 110_400,
    multibandGainReductionDb: 0,
    multibandMaxGainReductionDb: 0,
    multibandActiveFrames: 0,
    deEsserGainReductionDb: 0,
    deEsserMaxGainReductionDb: 0.8,
    deEsserActiveFrames: 19_200,
    truePeakCeilingDbtp: -1,
    outputPeakDbfs: -2.883,
    outputOverFullScaleFrames: 0,
  };
}

function legacyMetrics(): DspMetricsDiagnostic {
  const value = metrics();
  return {
    event: value.event,
    trackId: value.trackId,
    fileName: value.fileName,
    reason: value.reason,
    sampleRate: value.sampleRate,
    frames: value.frames,
    limiterGainReductionDb: value.limiterGainReductionDb,
    limiterMaxGainReductionDb: value.limiterMaxGainReductionDb,
    busGainReductionDb: value.busGainReductionDb,
    multibandGainReductionDb: value.multibandGainReductionDb,
    deEsserGainReductionDb: value.deEsserGainReductionDb,
    outputPeakDbfs: value.outputPeakDbfs,
    outputOverFullScaleFrames: value.outputOverFullScaleFrames,
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("audio diagnostic validation", () => {
  test("accepts only the documented event shape and bounded values", () => {
    expect(validateDiagnostic(config)).toEqual(config);
    expect(validateDiagnostic(metrics())).toEqual(metrics());
    expect(validateDiagnostic(legacyMetrics())).toEqual(legacyMetrics());
    expect(validateDiagnostic({
      event: "audio.fallback",
      reason: "worklet-load-failed",
      message: "module unavailable",
      sampleRate: 48_000,
    })).toMatchObject({ reason: "worklet-load-failed" });
  });

  test("rejects unknown events, fields, paths, control text, and inconsistent metrics", () => {
    const invalid: unknown[] = [
      { event: "console.log", message: "arbitrary" },
      { ...config, extra: true },
      { ...config, fileName: "/private/path/Song.mp3" },
      { ...config, highPassHz: Number.NaN },
      { ...config, latencySamples: 1.5 },
      {
        event: "audio.fallback",
        reason: "worklet-load-failed",
        message: "x".repeat(161),
        sampleRate: 48_000,
      },
      {
        event: "audio.fallback",
        reason: "worklet-load-failed",
        message: "first line\nsecond line",
        sampleRate: 48_000,
      },
      { ...metrics(), outputOverFullScaleFrames: 144_001 },
      { ...metrics(), limiterActiveFrames: 144_001 },
      { ...metrics(), busActiveFrames: 1.5 },
      { ...metrics(), busMaxGainReductionDb: Number.POSITIVE_INFINITY },
      { ...metrics(), truePeakCeilingDbtp: 1 },
      { ...metrics(), limiterGainReductionDb: -1 },
    ];
    for (const value of invalid) expect(() => validateDiagnostic(value)).toThrow();
  });

  test("interval metrics are debug-only while reset summaries and fallbacks are visible at info", () => {
    const lines: string[] = [];
    const logger = createLogger({ level: "info", sink: (line) => lines.push(line) });
    logDiagnostic(logger, config);
    logDiagnostic(logger, metrics("interval"));
    logDiagnostic(logger, metrics("reset"));
    logDiagnostic(logger, {
      event: "audio.fallback",
      reason: "worklet-connection-failed",
      sampleRate: 48_000,
    });
    expect(lines.filter((line) => line.includes("[audio.config]"))).toHaveLength(1);
    expect(lines.filter((line) => line.includes("[dsp.metrics]"))).toHaveLength(1);
    expect(lines[1]).toContain('reason="reset"');
    expect(lines[1]).toContain(
      'actions="limiter max 2.1dB/1s; bus max 1.2dB/2.3s; deEsser max 0.8dB/0.4s"',
    );
    expect(lines[1]).toContain('idle="multiband 未达到阈值"');
    expect(lines[1]).toContain('current={"limiter":0,"bus":0,"multiband":0,"deEsser":0}');
    expect(lines.at(-1)).toContain("[WARN][audio.fallback]");
    expect(lines[0]).toContain('enabled={"audioEnhancementEnabled":true');
    expect(lines[0]).toContain("声宽 +1dB 已应用");
    expect(lines[0]).toContain("高通 20Hz 已启用");
  });

  test("只有 current 正在衰减的 interval 升为 info，reset 始终保留累计动作", () => {
    const lines: string[] = [];
    const logger = createLogger({ level: "info", sink: (line) => lines.push(line) });
    logDiagnostic(logger, { ...metrics("interval"), busGainReductionDb: 0.02 });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("[INFO][dsp.metrics]");
    expect(lines[0]).toContain('"bus":0.02');

    logDiagnostic(logger, {
      ...metrics("reset"),
      limiterMaxGainReductionDb: 0,
      limiterActiveFrames: 0,
      busMaxGainReductionDb: 0,
      busActiveFrames: 0,
      deEsserMaxGainReductionDb: 0,
      deEsserActiveFrames: 0,
      outputPeakDbfs: -20,
    });
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("[INFO][dsp.metrics]");
    expect(lines[1]).toContain("limiter 未达到限幅阈值");
    expect(lines[1]).toContain("bus 未达到阈值");
    expect(lines[1]).toContain("deEsser 未达到阈值");
  });

  test("current=0 不会抹去 max/active，旧客户端则明确缺少累计指标", () => {
    expect(summarizeDspActions(metrics()).actions).toContain("bus max 1.2dB/2.3s");
    const lines: string[] = [];
    const logger = createLogger({ level: "info", sink: (line) => lines.push(line) });
    logDiagnostic(logger, legacyMetrics());
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("旧版客户端未提供累计指标");
    expect(lines[0]).not.toContain("bus 未达到阈值");
  });
});

describe("POST /api/diagnostics", () => {
  test("logs bounded events without persisting diagnostic payloads", async () => {
    const root = await mkdtemp(join(import.meta.dir, ".tmp-diagnostics-"));
    temporaryDirectories.push(root);
    const lines: string[] = [];
    const app = await createApplication({
      dataDir: join(root, "data"),
      distDir: join(root, "dist"),
      toolsDir: join(root, "tools"),
      decoderPath: "",
      logger: createLogger({ level: "info", sink: (line) => lines.push(line) }),
    });
    const before = await readdir(join(root, "data"));
    lines.length = 0;

    const response = await app.fetch(new Request("http://radio.test/api/diagnostics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(metrics()),
    }));
    expect(response.status).toBe(204);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("[INFO][dsp.metrics]");
    expect(lines[0]).toContain('fileName="Artist - Song.mp3"');
    expect(lines[0]).toContain("frames=144000");
    expect(await readdir(join(root, "data"))).toEqual(before);

    lines.length = 0;
    const quiet = await app.fetch(new Request("http://radio.test/api/diagnostics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(metrics("interval")),
    }));
    expect(quiet.status).toBe(204);
    expect(lines).toEqual([]);
  });

  test("rejects arbitrary or oversized payloads with a warning, not a log injection", async () => {
    const root = await mkdtemp(join(import.meta.dir, ".tmp-diagnostics-"));
    temporaryDirectories.push(root);
    const lines: string[] = [];
    const app = await createApplication({
      dataDir: join(root, "data"),
      distDir: join(root, "dist"),
      toolsDir: join(root, "tools"),
      decoderPath: "",
      logger: createLogger({ level: "info", sink: (line) => lines.push(line) }),
    });
    lines.length = 0;

    const invalid = await app.fetch(new Request("http://radio.test/api/diagnostics", {
      method: "POST",
      body: JSON.stringify({ event: "arbitrary", message: "secret-body\nforged-line" }),
    }));
    expect(invalid.status).toBe(400);
    const oversized = await app.fetch(new Request("http://radio.test/api/diagnostics", {
      method: "POST",
      body: JSON.stringify({ event: "audio.worklet", sampleRate: 48_000, padding: "x".repeat(5_000) }),
    }));
    expect(oversized.status).toBe(413);
    expect(lines).toHaveLength(2);
    expect(lines.every((line) => line.includes("[WARN][http.request]"))).toBe(true);
    expect(lines.join("\n")).not.toContain("secret-body");
    expect(lines.join("\n")).not.toContain("forged-line");
    expect(lines.join("\n")).not.toContain("xxxx");
  });
});
