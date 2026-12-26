import {
  BroadcastDsp,
  type BroadcastDspConfig,
  type BroadcastDspProcessingSummary,
} from "../lib/dsp/broadcast-dsp";

export type BroadcastDspWorkletMessage =
  | {
    type: "configure";
    config: Partial<BroadcastDspConfig>;
    trackId?: string | null;
    audioEnhancementEnabled?: boolean;
    shortTermLeveling?: boolean;
  }
  | { type: "reset" };

export type BroadcastDspWorkletOutputMessage =
  | {
    type: "configured";
    trackId: string | null;
    audioEnhancementEnabled: boolean;
    shortTermLeveling: boolean;
    sampleRate: number;
    latencySamples: number;
    config: BroadcastDspConfig;
  }
  | {
    type: "metrics";
    reason: "interval" | "reset";
    trackId: string | null;
    sampleRate: number;
    metrics: BroadcastDspProcessingSummary;
  };

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor();
}
declare function registerProcessor(
  name: string,
  processor: typeof AudioWorkletProcessor,
): void;

const METRICS_INTERVAL_SECONDS = 3;

export class BroadcastDspProcessor extends AudioWorkletProcessor {
  private readonly dsp = new BroadcastDsp(sampleRate);
  private readonly metricsIntervalFrames = Math.max(1, Math.round(sampleRate * METRICS_INTERVAL_SECONDS));
  private framesSinceMetrics = 0;
  private trackId: string | null = null;
  private audioEnhancementEnabled = false;
  private shortTermLeveling = false;

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent<BroadcastDspWorkletMessage>) => {
      const message = event.data;
      if (message?.type === "configure") {
        this.trackId = typeof message.trackId === "string" ? message.trackId : null;
        this.audioEnhancementEnabled = message.audioEnhancementEnabled === true;
        this.shortTermLeveling = message.shortTermLeveling === true;
        this.dsp.configure(message.config ?? {});
        this.port.postMessage({
          type: "configured",
          trackId: this.trackId,
          audioEnhancementEnabled: this.audioEnhancementEnabled,
          shortTermLeveling: this.shortTermLeveling,
          sampleRate,
          latencySamples: this.dsp.latencySamples,
          config: this.dsp.config,
        } satisfies BroadcastDspWorkletOutputMessage);
      } else if (message?.type === "reset") {
        if (this.dsp.processingSummary.frames > 0) this.postMetrics("reset");
        this.dsp.reset();
        this.framesSinceMetrics = 0;
      }
    };
  }

  private postMetrics(reason: "interval" | "reset") {
    this.port.postMessage({
      type: "metrics",
      reason,
      trackId: this.trackId,
      sampleRate,
      metrics: this.dsp.processingSummary,
    } satisfies BroadcastDspWorkletOutputMessage);
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    const output = outputs[0];
    if (output && output.length > 0) {
      this.dsp.process(inputs[0] ?? [], output);
      this.framesSinceMetrics += output[0]?.length ?? 0;
      if (this.framesSinceMetrics >= this.metricsIntervalFrames) {
        this.framesSinceMetrics %= this.metricsIntervalFrames;
        this.postMetrics("interval");
      }
    }
    return true;
  }
}

registerProcessor("broadcast-dsp", BroadcastDspProcessor);
