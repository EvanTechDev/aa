import { describe, expect, test } from "bun:test";
import {
  BroadcastDsp,
  DEFAULT_BROADCAST_DSP_CONFIG,
} from "./broadcast-dsp";

const SAMPLE_RATE = 48_000;
const BLOCK_SIZE = 128;

function render(
  dsp: BroadcastDsp,
  input: readonly Float32Array[],
  tailSamples = 2_048,
) {
  const inputFrames = input[0]?.length ?? 0;
  const channelCount = Math.max(2, input.length);
  const left = new Float32Array(inputFrames + tailSamples);
  const right = new Float32Array(inputFrames + tailSamples);
  const outputs = [left, right];
  for (let start = 0; start < inputFrames + tailSamples; start += BLOCK_SIZE) {
    const frameCount = Math.min(BLOCK_SIZE, inputFrames + tailSamples - start);
    const blockOutputs = outputs.map((channel) => channel.subarray(start, start + frameCount));
    const blockInputs = input.map((channel) => channel.subarray(start, Math.min(start + frameCount, inputFrames)));
    dsp.process(start < inputFrames ? blockInputs : [], blockOutputs);
  }
  expect(channelCount).toBe(2);
  return outputs;
}

function sine(frequency: number, amplitude: number, frames: number, phase = 0) {
  const result = new Float32Array(frames);
  for (let index = 0; index < frames; index += 1) {
    result[index] = amplitude * Math.sin(phase + 2 * Math.PI * frequency * index / SAMPLE_RATE);
  }
  return result;
}

function randomChannel(frames: number, seed: number, amplitude = 1) {
  const result = new Float32Array(frames);
  let state = seed >>> 0;
  for (let index = 0; index < frames; index += 1) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    result[index] = amplitude * (2 * state / 0xffff_ffff - 1);
  }
  return result;
}

function sinc(value: number) {
  return Math.abs(value) < 1e-12 ? 1 : Math.sin(Math.PI * value) / (Math.PI * value);
}

// Independent, non-causal 4x windowed-sinc measurement; production code is not reused here.
function truePeak4x(channel: Float32Array) {
  const radius = 20;
  const weights = Array.from({ length: 4 }, (_, phase) => {
    const values = Array.from({ length: radius * 2 + 1 }, (_, index) => {
      const offset = index - radius;
      const window = 0.42
        + 0.5 * Math.cos(Math.PI * offset / radius)
        + 0.08 * Math.cos(2 * Math.PI * offset / radius);
      return sinc(offset + phase / 4) * window;
    });
    const sum = values.reduce((total, value) => total + value, 0);
    return values.map((value) => value / sum);
  });
  let peak = 0;
  for (let index = 0; index < channel.length; index += 1) {
    for (let phase = 0; phase < 4; phase += 1) {
      let value = 0;
      for (let tap = 0; tap <= radius * 2; tap += 1) {
        value += (channel[index + tap - radius] ?? 0) * weights[phase][tap];
      }
      peak = Math.max(peak, Math.abs(value));
    }
  }
  return peak;
}

describe("广播 DSP 配置", () => {
  test("可选处理默认关闭，真峰值保护默认使用 -1 dBTP", () => {
    const dsp = new BroadcastDsp(48_000);
    expect(dsp.config).toEqual(DEFAULT_BROADCAST_DSP_CONFIG);
    expect(dsp.config).toEqual({
      busCompression: false,
      multiband: false,
      deEsser: false,
      highPassHz: 0,
      widthGainDb: 0,
      truePeakCeilingDbtp: -1,
    });
  });

  test("配置会合并更新，并钳制不安全或无效的数值", () => {
    const dsp = new BroadcastDsp(48_000);
    dsp.configure({
      busCompression: true,
      widthGainDb: 8,
      highPassHz: -20,
      truePeakCeilingDbtp: Number.NaN,
    });
    expect(dsp.config).toEqual({
      ...DEFAULT_BROADCAST_DSP_CONFIG,
      busCompression: true,
      widthGainDb: 1,
    });

    dsp.configure({ widthGainDb: -2, highPassHz: 20, truePeakCeilingDbtp: 4 });
    expect(dsp.config.widthGainDb).toBe(0);
    expect(dsp.config.highPassHz).toBe(20);
    expect(dsp.config.truePeakCeilingDbtp).toBe(0);

    dsp.configure({ highPassHz: Number.POSITIVE_INFINITY, truePeakCeilingDbtp: -100 });
    expect(dsp.config.highPassHz).toBe(0);
    expect(dsp.config.truePeakCeilingDbtp).toBe(-12);
  });
});

describe("末端真峰值保护", () => {
  test("4x 独立后测证明正弦、近 Nyquist 随机样本和双声道瞬态均低于 ceiling", () => {
    const frames = 4_096;
    const quiet = sine(1_000, 0.08, frames);
    const hotSine = sine(3_000, 1.35, frames);
    const nearNyquist = sine(17_000, 1.2, frames, 0.37);
    const randomLeft = randomChannel(frames, 0x12345678, 1.35);
    const randomRight = randomChannel(frames, 0x87654321, 1.15);
    const impulse = new Float32Array(frames);
    impulse[117] = 1.8;
    impulse[119] = -1.7;
    impulse[1_333] = 1.5;
    const descending = new Float32Array(frames);
    for (let index = 0; index < frames; index += 1) {
      descending[index] = 1.5 - 0.9 * index / (frames - 1);
    }

    for (const channels of [
      [hotSine, hotSine],
      [nearNyquist, impulse],
      [randomLeft, randomRight],
      [descending, descending],
      [quiet, quiet],
    ]) {
      const dsp = new BroadcastDsp(SAMPLE_RATE);
      const [left, right] = render(dsp, channels);
      const ceiling = 10 ** (-1 / 20);
      expect(Number.isFinite(truePeak4x(left))).toBe(true);
      expect(Number.isFinite(truePeak4x(right))).toBe(true);
      expect(Math.max(truePeak4x(left), truePeak4x(right))).toBeLessThanOrEqual(ceiling + 0.001);
    }
  });

  test("base-rate 样本未越界但 4x 样本间峰越界时仍会衰减", () => {
    const ceiling = 10 ** (-1 / 20);
    const input = sine(12_000, ceiling * 1.15, 4_096, Math.PI / 4);
    let samplePeak = 0;
    for (const sample of input) samplePeak = Math.max(samplePeak, Math.abs(sample));
    expect(samplePeak).toBeLessThan(ceiling);
    expect(truePeak4x(input)).toBeGreaterThan(ceiling);

    const dsp = new BroadcastDsp(SAMPLE_RATE);
    const [left, right] = render(dsp, [input, input]);
    expect(Math.max(truePeak4x(left), truePeak4x(right))).toBeLessThanOrEqual(ceiling + 0.001);
  });

  test("自定义 ceiling 仍由 4x 后测约束", () => {
    const left = sine(17_000, 1.25, 2_048, 0.41);
    const right = randomChannel(2_048, 0xabcdef01, 1.4);
    for (const ceilingDbtp of [-12, -6, -3, 0]) {
      const dsp = new BroadcastDsp(SAMPLE_RATE);
      dsp.configure({ truePeakCeilingDbtp: ceilingDbtp });
      const [outputLeft, outputRight] = render(dsp, [left, right], 1_024);
      const ceiling = 10 ** (ceilingDbtp / 20);
      expect(Math.max(truePeak4x(outputLeft), truePeak4x(outputRight)))
        .toBeLessThanOrEqual(ceiling + 0.001);
    }
  });

  test("低于阈值时不做 makeup，立体声始终共享同一个增益", () => {
    const left = sine(700, 0.04, 2_048);
    const right = sine(700, 0.16, 2_048);
    const dsp = new BroadcastDsp(SAMPLE_RATE);
    const [outputLeft, outputRight] = render(dsp, [left, right]);
    let peakRatioError = 0;
    let lowLevelMakeupError = 0;
    for (let index = 400; index < 1_500; index += 1) {
      if (Math.abs(outputLeft[index]) > 1e-5) {
        peakRatioError = Math.max(peakRatioError, Math.abs(outputRight[index] / outputLeft[index] - 4));
      }
      if (Math.abs(left[index - dsp.latencySamples]) > 1e-5) {
        lowLevelMakeupError = Math.max(
          lowLevelMakeupError,
          Math.abs(outputLeft[index] - left[index - dsp.latencySamples]),
        );
      }
    }
    expect(peakRatioError).toBeLessThan(1e-4);
    expect(lowLevelMakeupError).toBeLessThan(2e-5);

    const hotLeft = sine(900, 0.3, 2_048);
    const hotRight = sine(900, 1.2, 2_048);
    const limited = new BroadcastDsp(SAMPLE_RATE);
    const [limitedLeft, limitedRight] = render(limited, [hotLeft, hotRight]);
    let linkedRatioError = 0;
    for (let index = 400; index < 1_500; index += 1) {
      if (Math.abs(limitedLeft[index]) > 1e-4) {
        linkedRatioError = Math.max(
          linkedRatioError,
          Math.abs(limitedRight[index] / limitedLeft[index] - 4),
        );
      }
    }
    expect(linkedRatioError).toBeLessThan(1e-4);
  });
});

function rms(channel: Float32Array, start: number, end: number) {
  let energy = 0;
  for (let index = start; index < end; index += 1) energy += channel[index] ** 2;
  return Math.sqrt(energy / (end - start));
}

describe("轻度总线压缩", () => {
  test("强信号产生适度增益衰减、无 makeup，且左右声道联动", () => {
    const frames = 24_000;
    const left = sine(440, 0.7, frames);
    const right = sine(440, 0.07, frames);
    const bypass = new BroadcastDsp(SAMPLE_RATE);
    const compressed = new BroadcastDsp(SAMPLE_RATE);
    compressed.configure({ busCompression: true });
    const [bypassLeft] = render(bypass, [left, right]);
    const [compressedLeft, compressedRight] = render(compressed, [left, right]);
    const start = 12_000;
    const end = 20_000;
    const gain = rms(compressedLeft, start, end) / rms(bypassLeft, start, end);
    expect(gain).toBeGreaterThan(0.65);
    expect(gain).toBeLessThan(0.9);

    let ratioError = 0;
    for (let index = start; index < end; index += 1) {
      if (Math.abs(compressedLeft[index]) > 1e-4) {
        ratioError = Math.max(ratioError, Math.abs(compressedRight[index] / compressedLeft[index] - 0.1));
      }
    }
    expect(ratioError).toBeLessThan(1e-4);
  });
});

describe("异常次声高通与 M/S 宽度", () => {
  test("highPassHz=0 完全旁通，20Hz 高通只显著衰减次声", () => {
    const frames = 96_000;
    const subsonic = sine(2, 0.2, frames);
    const bypass = new BroadcastDsp(SAMPLE_RATE);
    const highPass = new BroadcastDsp(SAMPLE_RATE);
    highPass.configure({ highPassHz: 20 });
    const [bypassOutput] = render(bypass, [subsonic]);
    const [filteredOutput] = render(highPass, [subsonic]);
    const start = 48_000;
    const end = 96_000;
    expect(rms(filteredOutput, start, end) / rms(bypassOutput, start, end)).toBeLessThan(0.03);

    const alignedError = Math.abs(bypassOutput[20_000] - subsonic[20_000 - bypass.latencySamples]);
    expect(alignedError).toBeLessThan(2e-6);
  });

  test("随机 L/R 的 mono fold-down 在宽度前后逐样本一致，0dB 不做 M/S 运算", () => {
    const left = randomChannel(4_096, 0x10203040, 0.12);
    const right = randomChannel(4_096, 0x50607080, 0.12);
    const narrow = new BroadcastDsp(SAMPLE_RATE);
    const wide = new BroadcastDsp(SAMPLE_RATE);
    wide.configure({ widthGainDb: 0.8 });
    const [narrowLeft, narrowRight] = render(narrow, [left, right]);
    const [wideLeft, wideRight] = render(wide, [left, right]);
    let foldDownError = 0;
    let bypassError = 0;
    let widthDifference = 0;
    for (let index = 0; index < narrowLeft.length; index += 1) {
      const narrowMono = 0.5 * (narrowLeft[index] + narrowRight[index]);
      const wideMono = 0.5 * (wideLeft[index] + wideRight[index]);
      foldDownError = Math.max(foldDownError, Math.abs(narrowMono - wideMono));
      widthDifference = Math.max(widthDifference, Math.abs(narrowLeft[index] - wideLeft[index]));
      const inputIndex = index - narrow.latencySamples;
      if (inputIndex >= 0 && inputIndex < left.length) {
        bypassError = Math.max(
          bypassError,
          Math.abs(narrowLeft[inputIndex + narrow.latencySamples] - left[inputIndex]),
          Math.abs(narrowRight[inputIndex + narrow.latencySamples] - right[inputIndex]),
        );
      }
    }
    expect(widthDifference).toBeGreaterThan(0.005);
    expect(foldDownError).toBeLessThan(2e-7);
    expect(bypassError).toBe(0);
  });
});

describe("LR4 三段动态处理", () => {
  test("低电平无动态动作时，各段重构的幅度响应近似平坦", () => {
    for (const frequency of [60, 180, 500, 2_500, 5_000, 12_000]) {
      const input = sine(frequency, 0.002, 18_000, 0.2);
      const bypass = new BroadcastDsp(SAMPLE_RATE);
      const multiband = new BroadcastDsp(SAMPLE_RATE);
      multiband.configure({ multiband: true });
      const [reference] = render(bypass, [input]);
      const [reconstructed] = render(multiband, [input]);
      const ratio = rms(reconstructed, 8_000, 16_000) / rms(reference, 8_000, 16_000);
      expect(ratio).toBeGreaterThan(0.98);
      expect(ratio).toBeLessThan(1.02);
    }
  });

  test("低、中、高三个频段都能轻压缩，且每段 L/R 共享增益", () => {
    for (const frequency of [80, 500, 6_000]) {
      const input = sine(frequency, 0.6, 24_000);
      const bypass = new BroadcastDsp(SAMPLE_RATE);
      const multiband = new BroadcastDsp(SAMPLE_RATE);
      multiband.configure({ multiband: true });
      const [reference] = render(bypass, [input]);
      const [processed] = render(multiband, [input]);
      const ratio = rms(processed, 12_000, 20_000) / rms(reference, 12_000, 20_000);
      expect(ratio).toBeGreaterThan(0.55);
      expect(ratio).toBeLessThan(0.96);
    }

    const left = sine(500, 0.6, 24_000);
    const right = sine(500, 0.06, 24_000);
    const linked = new BroadcastDsp(SAMPLE_RATE);
    linked.configure({ multiband: true });
    const [linkedLeft, linkedRight] = render(linked, [left, right]);
    let ratioError = 0;
    for (let index = 12_000; index < 20_000; index += 1) {
      if (Math.abs(linkedLeft[index]) > 1e-4) {
        ratioError = Math.max(ratioError, Math.abs(linkedRight[index] / linkedLeft[index] - 0.1));
      }
    }
    expect(ratioError).toBeLessThan(1e-4);
  });
});

describe("高频段 de-esser", () => {
  test("强 7kHz 可触发且最多约 2dB，低电平高频不动作", () => {
    const input = sine(7_000, 0.5, 24_000);
    const bypass = new BroadcastDsp(SAMPLE_RATE);
    const deEsser = new BroadcastDsp(SAMPLE_RATE);
    deEsser.configure({ deEsser: true });
    const [reference] = render(bypass, [input]);
    const [processed] = render(deEsser, [input]);
    const ratio = rms(processed, 12_000, 20_000) / rms(reference, 12_000, 20_000);
    expect(ratio).toBeGreaterThan(10 ** (-2.1 / 20));
    expect(ratio).toBeLessThan(0.9);

    const quiet = sine(7_000, 0.002, 18_000);
    const quietBypass = new BroadcastDsp(SAMPLE_RATE);
    const quietDeEsser = new BroadcastDsp(SAMPLE_RATE);
    quietDeEsser.configure({ deEsser: true });
    const [quietReference] = render(quietBypass, [quiet]);
    const [quietProcessed] = render(quietDeEsser, [quiet]);
    const quietRatio = rms(quietProcessed, 8_000, 16_000) / rms(quietReference, 8_000, 16_000);
    expect(quietRatio).toBeGreaterThan(0.99);
    expect(quietRatio).toBeLessThan(1.01);
  });

  test("低频不会触发，也不会被全频增益衰减", () => {
    const input = sine(100, 0.5, 24_000);
    const bypass = new BroadcastDsp(SAMPLE_RATE);
    const deEsser = new BroadcastDsp(SAMPLE_RATE);
    deEsser.configure({ deEsser: true });
    const [reference] = render(bypass, [input]);
    const [processed] = render(deEsser, [input]);
    const ratio = rms(processed, 12_000, 20_000) / rms(reference, 12_000, 20_000);
    expect(ratio).toBeGreaterThan(0.99);
    expect(ratio).toBeLessThan(1.01);
  });
});

describe("状态复位与异常输入", () => {
  test("空输入、单声道、静音及非有限样本都安全，输出保持有限且不越界", () => {
    const dsp = new BroadcastDsp(SAMPLE_RATE);
    dsp.configure({
      busCompression: true,
      multiband: true,
      deEsser: true,
      highPassHz: 20,
      widthGainDb: 1,
      truePeakCeilingDbtp: -6,
    });
    expect(() => dsp.process([], [])).not.toThrow();
    const input = new Float32Array(512);
    input[0] = Number.NaN;
    input[1] = Number.POSITIVE_INFINITY;
    input[2] = Number.NEGATIVE_INFINITY;
    input[3] = 1e100;
    input[4] = -1e100;
    const [left, right] = render(dsp, [input]);
    for (let index = 0; index < left.length; index += 1) {
      expect(Number.isFinite(left[index])).toBe(true);
      expect(Number.isFinite(right[index])).toBe(true);
      expect(Math.abs(left[index])).toBeLessThanOrEqual(10 ** (-6 / 20) + 1e-5);
      expect(Math.abs(right[index])).toBeLessThanOrEqual(10 ** (-6 / 20) + 1e-5);
    }

    const emptyLeft = new Float32Array(128);
    const emptyRight = new Float32Array(128);
    expect(() => dsp.process([], [emptyLeft, emptyRight])).not.toThrow();
  });

  test("reset 清除滤波器、包络和 lookahead，切歌后与全新实例逐样本一致", () => {
    const config = {
      busCompression: true,
      multiband: true,
      deEsser: true,
      highPassHz: 20,
      widthGainDb: 0.7,
      truePeakCeilingDbtp: -3,
    };
    const reused = new BroadcastDsp(SAMPLE_RATE);
    reused.configure(config);
    const oldLeft = randomChannel(2_048, 0x11112222, 1.4);
    const oldRight = randomChannel(2_048, 0x33334444, 1.2);
    const scratchLeft = new Float32Array(2_048);
    const scratchRight = new Float32Array(2_048);
    reused.process([oldLeft, oldRight], [scratchLeft, scratchRight]);
    reused.reset();

    const nextLeft = sine(7_000, 0.7, 4_096);
    const nextRight = randomChannel(4_096, 0x55556666, 0.6);
    const [reusedLeft, reusedRight] = render(reused, [nextLeft, nextRight]);
    const fresh = new BroadcastDsp(SAMPLE_RATE);
    fresh.configure(config);
    const [freshLeft, freshRight] = render(fresh, [nextLeft, nextRight]);
    expect(reusedLeft).toEqual(freshLeft);
    expect(reusedRight).toEqual(freshRight);
  });
});

describe("低开销处理摘要", () => {
  test("累计帧数、实际增益衰减和输出峰值，并在 reset 后清零", () => {
    const dsp = new BroadcastDsp(SAMPLE_RATE);
    dsp.configure({
      busCompression: true,
      multiband: true,
      deEsser: true,
      truePeakCeilingDbtp: -6,
    });
    const input = sine(7_000, 1.2, 2_048);
    const [left, right] = render(dsp, [input, input], 0);
    expect(left).toHaveLength(2_048);
    expect(right).toHaveLength(2_048);

    const summary = dsp.processingSummary;
    expect(summary.frames).toBe(2_048);
    expect(summary.limiterMaxGainReductionDb).toBeGreaterThan(0);
    expect(summary.limiterMaxGainReductionDb).toBeGreaterThanOrEqual(
      summary.limiterGainReductionDb,
    );
    expect(summary.limiterActiveFrames).toBeGreaterThan(0);
    expect(summary.busGainReductionDb).toBeGreaterThan(0);
    expect(summary.busMaxGainReductionDb).toBeGreaterThan(0);
    expect(summary.busActiveFrames).toBeGreaterThan(0);
    expect(summary.multibandGainReductionDb).toBeGreaterThan(0);
    expect(summary.multibandMaxGainReductionDb).toBeGreaterThan(0);
    expect(summary.multibandActiveFrames).toBeGreaterThan(0);
    expect(summary.deEsserGainReductionDb).toBeGreaterThan(0);
    expect(summary.deEsserMaxGainReductionDb).toBeGreaterThan(0);
    expect(summary.deEsserActiveFrames).toBeGreaterThan(0);
    expect(summary.truePeakCeilingDbtp).toBe(-6);
    expect(summary.outputPeakDbfs).toBeLessThanOrEqual(-5.9);
    expect(summary.outputPeakDbfs).toBeGreaterThan(-120);
    expect(summary.outputOverFullScaleFrames).toBe(0);
    expect(Object.values(summary).every(Number.isFinite)).toBe(true);

    dsp.reset();
    expect(dsp.processingSummary).toEqual({
      frames: 0,
      limiterGainReductionDb: 0,
      limiterMaxGainReductionDb: 0,
      limiterActiveFrames: 0,
      busGainReductionDb: 0,
      busMaxGainReductionDb: 0,
      busActiveFrames: 0,
      multibandGainReductionDb: 0,
      multibandMaxGainReductionDb: 0,
      multibandActiveFrames: 0,
      deEsserGainReductionDb: 0,
      deEsserMaxGainReductionDb: 0,
      deEsserActiveFrames: 0,
      truePeakCeilingDbtp: -6,
      outputPeakDbfs: -120,
      outputOverFullScaleFrames: 0,
    });
  });

  test("release 回到 0 后仍保留本段 max/active，reset 才不串到下一首", () => {
    const dsp = new BroadcastDsp(SAMPLE_RATE);
    dsp.configure({ busCompression: true, multiband: true, deEsser: true });
    const hot = sine(7_000, 1.1, 24_000);
    render(dsp, [hot, hot], 96_000);
    const released = dsp.processingSummary;

    for (const current of [
      released.limiterGainReductionDb,
      released.busGainReductionDb,
      released.multibandGainReductionDb,
      released.deEsserGainReductionDb,
    ]) {
      expect(current).toBeLessThan(0.01);
    }
    for (const maximum of [
      released.limiterMaxGainReductionDb,
      released.busMaxGainReductionDb,
      released.multibandMaxGainReductionDb,
      released.deEsserMaxGainReductionDb,
    ]) {
      expect(maximum).toBeGreaterThan(0.01);
    }
    for (const active of [
      released.limiterActiveFrames,
      released.busActiveFrames,
      released.multibandActiveFrames,
      released.deEsserActiveFrames,
    ]) {
      expect(active).toBeGreaterThan(0);
      expect(active).toBeLessThanOrEqual(released.frames);
    }

    dsp.reset();
    const next = dsp.processingSummary;
    expect(next.limiterMaxGainReductionDb).toBe(0);
    expect(next.busMaxGainReductionDb).toBe(0);
    expect(next.multibandMaxGainReductionDb).toBe(0);
    expect(next.deEsserMaxGainReductionDb).toBe(0);
    expect(next.limiterActiveFrames).toBe(0);
    expect(next.busActiveFrames).toBe(0);
    expect(next.multibandActiveFrames).toBe(0);
    expect(next.deEsserActiveFrames).toBe(0);
  });

  test("安静信号明确保持未触发状态", () => {
    const dsp = new BroadcastDsp(SAMPLE_RATE);
    dsp.configure({ busCompression: true, multiband: true, deEsser: true });
    const quiet = sine(7_000, 0.002, 4_096);
    render(dsp, [quiet, quiet], 0);
    const summary = dsp.processingSummary;
    expect(summary.limiterMaxGainReductionDb).toBe(0);
    expect(summary.busMaxGainReductionDb).toBe(0);
    expect(summary.multibandMaxGainReductionDb).toBe(0);
    expect(summary.deEsserMaxGainReductionDb).toBe(0);
    expect(summary.limiterActiveFrames).toBe(0);
    expect(summary.busActiveFrames).toBe(0);
    expect(summary.multibandActiveFrames).toBe(0);
    expect(summary.deEsserActiveFrames).toBe(0);
  });
});
