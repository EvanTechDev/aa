import { afterEach, describe, expect, test } from "bun:test";
import { ADAPTIVE_ANALYSIS_ALGORITHM } from "@shared/types";
import {
  AudioAnalysisWorkerClient,
  createAudioAnalysisWorker,
} from "./audio-analysis-offload";

const clients = new Set<AudioAnalysisWorkerClient>();

function makeClient(workerFactory: () => Worker = createAudioAnalysisWorker) {
  const client = new AudioAnalysisWorkerClient(workerFactory);
  clients.add(client);
  return client;
}

function synthesize(duration: number, sampleRate = 1000) {
  const samples = new Float32Array(duration * sampleRate);
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = 0.5 * Math.sin(index * 0.08);
  }
  return { channels: [samples], sampleRate, duration };
}

afterEach(() => {
  for (const client of clients) client.terminate();
  clients.clear();
});

describe("AudioAnalysisWorkerClient", () => {
  test("真实 Worker 计算 adaptive-v6，且不会 detach 调用方 PCM", async () => {
    const client = makeClient();
    const input = synthesize(12);
    const originalBytes = input.channels[0].buffer.byteLength;
    const originalFirstSample = input.channels[0][0];

    const pending = client.analyzePcm(input.channels, input.sampleRate, input.duration);
    expect(input.channels[0].buffer.byteLength).toBe(originalBytes);
    const result = await pending;

    expect(result.algorithm).toBe(ADAPTIVE_ANALYSIS_ALGORITHM);
    expect(result.reason).toBe("energetic");
    expect(result.effectiveEnd).toBe(input.duration);
    expect(result.integratedLufs).not.toBeNull();
    expect(input.channels[0].buffer.byteLength).toBe(originalBytes);
    expect(input.channels[0][0]).toBe(originalFirstSample);
  });

  test("并发请求按 id 路由各自结果", async () => {
    const client = makeClient();
    const first = synthesize(11);
    const second = synthesize(13);

    const [firstResult, secondResult] = await Promise.all([
      client.analyzePcm(first.channels, first.sampleRate, first.duration),
      client.analyzePcm(second.channels, second.sampleRate, second.duration),
    ]);

    expect(firstResult.effectiveEnd).toBe(first.duration);
    expect(secondResult.effectiveEnd).toBe(second.duration);
    expect(firstResult.algorithm).toBe(ADAPTIVE_ANALYSIS_ALGORITHM);
    expect(secondResult.algorithm).toBe(ADAPTIVE_ANALYSIS_ALGORITHM);
  });

  test("Worker error 拒绝所有 pending，并允许后续 lazy 重建", async () => {
    let worker: Worker | null = null;
    let workerCount = 0;
    const client = makeClient(() => {
      workerCount += 1;
      worker = createAudioAnalysisWorker();
      return worker;
    });
    const input = synthesize(20);
    const pending = client.analyzePcm(input.channels, input.sampleRate, input.duration);
    expect(workerCount).toBe(1);

    worker!.dispatchEvent(new Event("error"));
    await expect(pending).rejects.toThrow("音频分析 Worker 运行失败");

    const next = await client.analyzePcm(input.channels, input.sampleRate, input.duration);
    expect(next.algorithm).toBe(ADAPTIVE_ANALYSIS_ALGORITHM);
    expect(workerCount).toBe(2);
  });

  test("messageerror 拒绝 pending", async () => {
    let worker: Worker | null = null;
    const client = makeClient(() => {
      worker = createAudioAnalysisWorker();
      return worker;
    });
    const input = synthesize(20);
    const pending = client.analyzePcm(input.channels, input.sampleRate, input.duration);

    worker!.dispatchEvent(new Event("messageerror"));
    await expect(pending).rejects.toThrow("无法读取音频分析 Worker 的消息");
  });

  test("terminate 拒绝 pending 及后续请求", async () => {
    const client = makeClient();
    const input = synthesize(20);
    const pending = client.analyzePcm(input.channels, input.sampleRate, input.duration);

    client.terminate();
    await expect(pending).rejects.toThrow("音频分析 Worker 已终止");
    await expect(
      client.analyzePcm(input.channels, input.sampleRate, input.duration),
    ).rejects.toThrow("音频分析 Worker 已终止");
  });
});
