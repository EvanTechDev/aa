import { expect, test } from "bun:test";
import type { BroadcastDspWorkletOutputMessage } from "./broadcast-dsp";

type WorkletMessage = { data: unknown };
type FakePort = {
  onmessage: ((event: WorkletMessage) => void) | null;
  messages: BroadcastDspWorkletOutputMessage[];
  postMessage(message: BroadcastDspWorkletOutputMessage): void;
};
type ProcessorInstance = {
  port: FakePort;
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
};
type ProcessorConstructor = new () => ProcessorInstance;

let registeredName = "";
let RegisteredProcessor: ProcessorConstructor | undefined;

class FakeAudioWorkletProcessor {
  readonly port: FakePort = {
    onmessage: null,
    messages: [],
    postMessage(message) {
      this.messages.push(message);
    },
  };
}

const globals = globalThis as unknown as Record<string, unknown>;
globals.sampleRate = 48_000;
globals.AudioWorkletProcessor = FakeAudioWorkletProcessor;
globals.registerProcessor = (name: string, constructor: ProcessorConstructor) => {
  registeredName = name;
  RegisteredProcessor = constructor;
};

await import("./broadcast-dsp");

function configure(processor: ProcessorInstance, trackId = "track-1") {
  processor.port.onmessage?.({
    data: {
      type: "configure",
      trackId,
      audioEnhancementEnabled: true,
      shortTermLeveling: true,
      config: {
        busCompression: true,
        multiband: true,
        deEsser: true,
        highPassHz: 20,
        widthGainDb: 0.5,
        truePeakCeilingDbtp: -3,
      },
    },
  });
}

test("AudioWorklet 使用 broadcast-dsp 注册名并始终保活", () => {
  expect(registeredName).toBe("broadcast-dsp");
  expect(RegisteredProcessor).toBeDefined();
  const processor = new RegisteredProcessor!();
  expect(processor.process([], [])).toBe(true);
  expect(processor.process([[]], [[new Float32Array(128), new Float32Array(128)]])).toBe(true);
  expect(processor.process(
    [[new Float32Array(128)]],
    [[new Float32Array(128), new Float32Array(128)]],
  )).toBe(true);
});

test("configure/reset 消息可安全配置并立即清除旧音频状态", () => {
  const processor = new RegisteredProcessor!();
  configure(processor);
  const configured = processor.port.messages[0];
  expect(configured).toMatchObject({
    type: "configured",
    trackId: "track-1",
    audioEnhancementEnabled: true,
    shortTermLeveling: true,
    sampleRate: 48_000,
  });
  const input = new Float32Array(128).fill(1.4);
  const left = new Float32Array(128);
  const right = new Float32Array(128);
  expect(processor.process([[input, input]], [[left, right]])).toBe(true);
  processor.port.onmessage?.({ data: { type: "reset" } });
  const metrics = processor.port.messages.at(-1);
  expect(metrics).toMatchObject({
    type: "metrics",
    reason: "reset",
    trackId: "track-1",
    metrics: { frames: 128 },
  });
  if (metrics?.type !== "metrics") throw new Error("Expected reset metrics");
  expect(metrics.metrics.limiterMaxGainReductionDb).toBeGreaterThan(0);
  expect(metrics.metrics.busMaxGainReductionDb).toBeGreaterThan(0);
  expect(metrics.metrics.multibandMaxGainReductionDb).toBeGreaterThan(0);
  expect(metrics.metrics.deEsserMaxGainReductionDb).toBeGreaterThan(0);
  expect(metrics.metrics.busActiveFrames).toBeGreaterThan(0);
  left.fill(1);
  right.fill(1);
  expect(processor.process([[]], [[left, right]])).toBe(true);
  expect(left.every((sample) => sample === 0)).toBe(true);
  expect(right.every((sample) => sample === 0)).toBe(true);
});

test("音频线程约每三秒只发送一个小型处理摘要", () => {
  const processor = new RegisteredProcessor!();
  configure(processor, "interval-track");
  const input = new Float32Array(128).fill(0.5);
  const left = new Float32Array(128);
  const right = new Float32Array(128);
  for (let block = 0; block < 1_125; block += 1) {
    processor.process([[input, input]], [[left, right]]);
  }
  const interval = processor.port.messages.filter((message) => message.type === "metrics");
  expect(interval).toHaveLength(1);
  expect(interval[0]).toMatchObject({
    type: "metrics",
    reason: "interval",
    trackId: "interval-track",
    metrics: {
      frames: 144_000,
      outputOverFullScaleFrames: 0,
    },
  });
  expect(JSON.stringify(interval[0]).length).toBeLessThan(1_000);
});
