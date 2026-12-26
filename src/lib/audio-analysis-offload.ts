import type { FadeAnalysis } from "@shared/types";

export type OffloadedAudioAnalysis = Omit<FadeAnalysis, "analyzedAt">;

export interface AudioAnalysisWorkerRequest {
  id: number;
  channels: ArrayBuffer[];
  sampleRate: number;
  duration: number;
}

export type AudioAnalysisWorkerResponse =
  | { type: "result"; id: number; result: OffloadedAudioAnalysis }
  | { type: "error"; id: number; error: string };

export function createAudioAnalysisWorker(): Worker {
  return new Worker(new URL("../workers/audio-analysis.worker.ts", import.meta.url), {
    type: "module",
  });
}

interface PendingAnalysis {
  resolve: (result: OffloadedAudioAnalysis) => void;
  reject: (error: Error) => void;
}

export class AudioAnalysisWorkerClient {
  private worker: Worker | null = null;
  private nextRequestId = 1;
  private terminated = false;
  private readonly pending = new Map<number, PendingAnalysis>();

  constructor(private readonly workerFactory: () => Worker = createAudioAnalysisWorker) {}

  analyzePcm(
    channels: Float32Array[],
    sampleRate: number,
    duration = channels[0] ? channels[0].length / sampleRate : 0,
  ): Promise<OffloadedAudioAnalysis> {
    return new Promise((resolve, reject) => {
      const id = this.nextRequestId++;
      try {
        if (this.terminated) throw new Error("音频分析 Worker 已终止");
        const worker = this.getWorker();
        // AudioBuffer channel data remains owned by the caller. Transfer copies so
        // postMessage cannot detach memory that playback or decoding still uses.
        const channelBuffers = channels.map((channel) => {
          const copy = new Float32Array(channel.length);
          copy.set(channel);
          return copy.buffer;
        });
        this.pending.set(id, { resolve, reject });
        const request: AudioAnalysisWorkerRequest = {
          id,
          channels: channelBuffers,
          sampleRate,
          duration,
        };
        worker.postMessage(request, channelBuffers);
      } catch (cause) {
        this.pending.delete(id);
        reject(cause instanceof Error ? cause : new Error(String(cause)));
      }
    });
  }

  terminate() {
    if (this.terminated) return;
    this.terminated = true;
    this.disposeWorker(new Error("音频分析 Worker 已终止"));
  }

  private getWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = this.workerFactory();
    this.worker = worker;
    worker.onmessage = (event: MessageEvent<AudioAnalysisWorkerResponse>) => {
      if (worker !== this.worker) return;
      const message = event.data;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.type === "result") {
        pending.resolve(message.result);
      } else {
        pending.reject(new Error(message.error));
      }
    };
    worker.onerror = (event) => {
      const message = (event as ErrorEvent).message;
      this.failWorker(worker, new Error(message || "音频分析 Worker 运行失败"));
    };
    worker.onmessageerror = () => {
      this.failWorker(worker, new Error("无法读取音频分析 Worker 的消息"));
    };
    return worker;
  }

  private failWorker(worker: Worker, error: Error) {
    if (worker !== this.worker) return;
    this.disposeWorker(error);
  }

  private disposeWorker(error: Error) {
    const worker = this.worker;
    this.worker = null;
    if (worker) {
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    }
    const pending = Array.from(this.pending.values());
    this.pending.clear();
    for (const request of pending) request.reject(error);
  }
}

export async function analyzeAudioUrlOffloaded(
  url: string,
  context: BaseAudioContext,
  client: AudioAnalysisWorkerClient,
) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("无法读取音频，智能结尾分析已取消");
  const bytes = await response.arrayBuffer();
  const buffer = await context.decodeAudioData(bytes.slice(0));
  const channels = Array.from(
    { length: buffer.numberOfChannels },
    (_, index) => buffer.getChannelData(index),
  );
  const analysis = await client.analyzePcm(channels, buffer.sampleRate, buffer.duration);
  return {
    duration: buffer.duration,
    analysis: {
      ...analysis,
      analyzedAt: new Date().toISOString(),
    },
  };
}
