import { describe, expect, test } from "bun:test";
import type {
  AudioConfigDiagnostic,
  ClientDiagnostic,
  DspMetricsDiagnostic,
} from "@shared/diagnostics";
import {
  createAudioDiagnosticReporter,
  diagnosticFileName,
} from "./audio-diagnostics";

const config: AudioConfigDiagnostic = {
  event: "audio.config",
  trackId: "track-1",
  fileName: "Song.mp3",
  audioEnhancementEnabled: true,
  shortTermLeveling: true,
  busCompression: true,
  multiband: false,
  deEsser: true,
  highPassHz: 20,
  widthGainDb: 1,
  truePeakCeilingDbtp: -1,
  latencySamples: 256,
  latencyMs: 5.333,
  sampleRate: 48_000,
};

function metrics(reason: "interval" | "reset" = "interval"): DspMetricsDiagnostic {
  return {
    event: "dsp.metrics",
    trackId: "track-1",
    fileName: "Song.mp3",
    reason,
    sampleRate: 48_000,
    frames: 144_000,
    limiterGainReductionDb: 0.5,
    limiterMaxGainReductionDb: 2,
    limiterActiveFrames: 48_000,
    busGainReductionDb: 0.2,
    busMaxGainReductionDb: 1.1,
    busActiveFrames: 72_000,
    multibandGainReductionDb: 0,
    multibandMaxGainReductionDb: 0.8,
    multibandActiveFrames: 24_000,
    deEsserGainReductionDb: 0.1,
    deEsserMaxGainReductionDb: 0.7,
    deEsserActiveFrames: 12_000,
    truePeakCeilingDbtp: -1,
    outputPeakDbfs: -1.35,
    outputOverFullScaleFrames: 0,
  };
}

describe("浏览器音频诊断上报", () => {
  test("重复配置不重复发请求，真实配置变化仍会上报", () => {
    const sent: ClientDiagnostic[] = [];
    const reporter = createAudioDiagnosticReporter({
      post: (diagnostic) => {
        sent.push(diagnostic);
      },
    });
    expect(reporter.report(config)).toBe(true);
    expect(reporter.report(config)).toBe(false);
    expect(reporter.report({ ...config, highPassHz: 0 })).toBe(true);
    expect(sent).toHaveLength(2);
  });

  test("周期 metrics 在主线程限频，reset 摘要始终优先发送", () => {
    let now = 0;
    const sent: ClientDiagnostic[] = [];
    const reporter = createAudioDiagnosticReporter({
      now: () => now,
      post: (diagnostic) => {
        sent.push(diagnostic);
      },
    });
    expect(reporter.report(metrics())).toBe(true);
    now = 1_000;
    expect(reporter.report(metrics())).toBe(false);
    now = 2_600;
    expect(reporter.report(metrics())).toBe(true);
    now = 2_700;
    expect(reporter.report(metrics("reset"))).toBe(true);
    now = 2_800;
    expect(reporter.report(metrics())).toBe(false);
    expect(sent.map((diagnostic) => diagnostic.event)).toEqual([
      "dsp.metrics", "dsp.metrics", "dsp.metrics",
    ]);
  });

  test("传输失败被完全吞掉，不影响调用方", async () => {
    const rejected = createAudioDiagnosticReporter({
      post: async () => {
        throw new Error("offline");
      },
    });
    expect(() => rejected.report(config)).not.toThrow();
    await Promise.resolve();

    const synchronous = createAudioDiagnosticReporter({
      post: () => {
        throw new Error("unsupported");
      },
    });
    expect(() => synchronous.report(config)).not.toThrow();
  });

  test("只发送 basename 并移除控制字符", () => {
    expect(diagnosticFileName("C:\\Music\\Artist - Song.mp3")).toBe("Artist - Song.mp3");
    expect(diagnosticFileName("/music/bad\nname.mp3")).toBe("badname.mp3");
  });
});
