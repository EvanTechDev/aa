import type { ClientDiagnostic, DspMetricsDiagnostic } from "../shared/diagnostics.ts";
import { HttpError } from "./errors.ts";
import type { Logger } from "./logger.ts";

type Body = Record<string, unknown>;

function objectBody(input: unknown, allowed: readonly string[]): Body {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new HttpError(400, "Diagnostic body must be an object");
  }
  const body = input as Body;
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw new HttpError(400, `Unknown diagnostic field: ${key}`);
  }
  return body;
}

function booleanValue(body: Body, key: string): boolean {
  if (typeof body[key] !== "boolean") {
    throw new HttpError(400, `${key} must be a boolean`);
  }
  return body[key];
}

function numberValue(
  body: Body,
  key: string,
  minimum: number,
  maximum: number,
  integer = false,
): number {
  const value = body[key];
  if (
    typeof value !== "number" || !Number.isFinite(value) ||
    value < minimum || value > maximum || (integer && !Number.isInteger(value))
  ) {
    throw new HttpError(400, `${key} is outside the allowed diagnostic range`);
  }
  return value;
}

function optionalNumber(
  body: Body,
  key: string,
  minimum: number,
  maximum: number,
  integer = false,
): number | undefined {
  return body[key] === undefined
    ? undefined
    : numberValue(body, key, minimum, maximum, integer);
}

function nullableNumber(body: Body, key: string): number | null {
  if (body[key] === null) return null;
  return numberValue(body, key, 0, 1);
}

function enumValue<T extends string>(body: Body, key: string, allowed: readonly T[]): T {
  const value = body[key];
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new HttpError(400, `${key} is not an allowed diagnostic value`);
  }
  return value as T;
}

function stringValue(body: Body, key: string, maximum: number): string {
  const value = body[key];
  if (
    typeof value !== "string" || value.length === 0 || value.length > maximum ||
    /[\x00-\x1f\x7f]/.test(value)
  ) {
    throw new HttpError(400, `${key} is not a valid diagnostic string`);
  }
  return value;
}

function trackId(body: Body): string {
  const value = stringValue(body, "trackId", 64);
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new HttpError(400, "trackId contains unsupported characters");
  }
  return value;
}

function fileName(body: Body): string {
  const value = stringValue(body, "fileName", 260);
  if (/[\\/]/.test(value)) throw new HttpError(400, "fileName must not contain a path");
  return value;
}

function optionalMessage(body: Body): string | undefined {
  return body.message === undefined ? undefined : stringValue(body, "message", 160);
}

function sampleRate(body: Body): number {
  return numberValue(body, "sampleRate", 8_000, 192_000);
}

const configKeys = [
  "event", "trackId", "fileName", "audioEnhancementEnabled", "shortTermLeveling",
  "busCompression", "multiband", "deEsser", "highPassHz", "widthGainDb",
  "truePeakCeilingDbtp", "latencySamples", "latencyMs", "sampleRate",
] as const;

const metricsKeys = [
  "event", "trackId", "fileName", "reason", "sampleRate", "frames",
  "limiterGainReductionDb", "limiterMaxGainReductionDb", "limiterActiveFrames",
  "busGainReductionDb", "busMaxGainReductionDb", "busActiveFrames",
  "multibandGainReductionDb", "multibandMaxGainReductionDb", "multibandActiveFrames",
  "deEsserGainReductionDb", "deEsserMaxGainReductionDb", "deEsserActiveFrames",
  "truePeakCeilingDbtp", "outputPeakDbfs", "outputOverFullScaleFrames",
] as const;

export function validateDiagnostic(input: unknown): ClientDiagnostic {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new HttpError(400, "Diagnostic body must be an object");
  }
  const event = (input as Body).event;
  if (typeof event !== "string") throw new HttpError(400, "Diagnostic event is required");

  switch (event) {
    case "audio.graph": {
      const body = objectBody(input, [
        "event", "state", "sampleRate", "baseLatency", "outputLatency",
      ]);
      return {
        event,
        state: enumValue(body, "state", ["running", "suspended", "closed", "interrupted"]),
        sampleRate: sampleRate(body),
        baseLatency: nullableNumber(body, "baseLatency"),
        outputLatency: nullableNumber(body, "outputLatency"),
      };
    }
    case "audio.worklet": {
      const body = objectBody(input, ["event", "sampleRate"]);
      return { event, sampleRate: sampleRate(body) };
    }
    case "audio.fallback": {
      const body = objectBody(input, ["event", "reason", "message", "sampleRate"]);
      const message = optionalMessage(body);
      return {
        event,
        reason: enumValue(body, "reason", [
          "worklet-unavailable", "worklet-load-failed", "worklet-connection-failed",
        ]),
        ...(message === undefined ? {} : { message }),
        sampleRate: sampleRate(body),
      };
    }
    case "audio.config": {
      const body = objectBody(input, configKeys);
      return {
        event,
        trackId: trackId(body),
        fileName: fileName(body),
        audioEnhancementEnabled: booleanValue(body, "audioEnhancementEnabled"),
        shortTermLeveling: booleanValue(body, "shortTermLeveling"),
        busCompression: booleanValue(body, "busCompression"),
        multiband: booleanValue(body, "multiband"),
        deEsser: booleanValue(body, "deEsser"),
        highPassHz: numberValue(body, "highPassHz", 0, 200),
        widthGainDb: numberValue(body, "widthGainDb", 0, 1),
        truePeakCeilingDbtp: numberValue(body, "truePeakCeilingDbtp", -12, 0),
        latencySamples: numberValue(body, "latencySamples", 0, 192_000, true),
        latencyMs: numberValue(body, "latencyMs", 0, 2_000),
        sampleRate: sampleRate(body),
      };
    }
    case "audio.shortTermGain": {
      const body = objectBody(input, [
        "event", "trackId", "fileName", "points", "minGainDb", "maxGainDb",
        "startTrackTime", "endTrackTime",
      ]);
      const minGainDb = numberValue(body, "minGainDb", -120, 120);
      const maxGainDb = numberValue(body, "maxGainDb", -120, 120);
      const startTrackTime = numberValue(body, "startTrackTime", 0, 86_400);
      const endTrackTime = numberValue(body, "endTrackTime", 0, 86_400);
      if (minGainDb > maxGainDb || startTrackTime > endTrackTime) {
        throw new HttpError(400, "Short-term gain diagnostic ranges are inconsistent");
      }
      return {
        event,
        trackId: trackId(body),
        fileName: fileName(body),
        points: numberValue(body, "points", 1, 40_000, true),
        minGainDb,
        maxGainDb,
        startTrackTime,
        endTrackTime,
      };
    }
    case "dsp.metrics": {
      const body = objectBody(input, metricsKeys);
      const id = body.trackId === null ? null : trackId(body);
      const name = body.fileName === undefined ? undefined : fileName(body);
      const frames = numberValue(body, "frames", 0, 1_000_000_000_000, true);
      const outputOverFullScaleFrames = numberValue(
        body,
        "outputOverFullScaleFrames",
        0,
        1_000_000_000_000,
        true,
      );
      const limiterActiveFrames = optionalNumber(body, "limiterActiveFrames", 0, 1_000_000_000_000, true);
      const busActiveFrames = optionalNumber(body, "busActiveFrames", 0, 1_000_000_000_000, true);
      const multibandActiveFrames = optionalNumber(body, "multibandActiveFrames", 0, 1_000_000_000_000, true);
      const deEsserActiveFrames = optionalNumber(body, "deEsserActiveFrames", 0, 1_000_000_000_000, true);
      if (
        outputOverFullScaleFrames > frames ||
        [limiterActiveFrames, busActiveFrames, multibandActiveFrames, deEsserActiveFrames]
          .some((active) => active !== undefined && active > frames)
      ) {
        throw new HttpError(400, "Diagnostic activity frames cannot exceed total frames");
      }
      const busMaxGainReductionDb = optionalNumber(body, "busMaxGainReductionDb", 0, 120);
      const multibandMaxGainReductionDb = optionalNumber(body, "multibandMaxGainReductionDb", 0, 120);
      const deEsserMaxGainReductionDb = optionalNumber(body, "deEsserMaxGainReductionDb", 0, 120);
      const truePeakCeilingDbtp = optionalNumber(body, "truePeakCeilingDbtp", -12, 0);
      return {
        event,
        trackId: id,
        ...(name === undefined ? {} : { fileName: name }),
        reason: enumValue(body, "reason", ["interval", "reset"]),
        sampleRate: sampleRate(body),
        frames,
        limiterGainReductionDb: numberValue(body, "limiterGainReductionDb", 0, 120),
        limiterMaxGainReductionDb: numberValue(body, "limiterMaxGainReductionDb", 0, 120),
        ...(limiterActiveFrames === undefined ? {} : { limiterActiveFrames }),
        busGainReductionDb: numberValue(body, "busGainReductionDb", 0, 120),
        ...(busMaxGainReductionDb === undefined ? {} : { busMaxGainReductionDb }),
        ...(busActiveFrames === undefined ? {} : { busActiveFrames }),
        multibandGainReductionDb: numberValue(body, "multibandGainReductionDb", 0, 120),
        ...(multibandMaxGainReductionDb === undefined ? {} : { multibandMaxGainReductionDb }),
        ...(multibandActiveFrames === undefined ? {} : { multibandActiveFrames }),
        deEsserGainReductionDb: numberValue(body, "deEsserGainReductionDb", 0, 120),
        ...(deEsserMaxGainReductionDb === undefined ? {} : { deEsserMaxGainReductionDb }),
        ...(deEsserActiveFrames === undefined ? {} : { deEsserActiveFrames }),
        ...(truePeakCeilingDbtp === undefined ? {} : { truePeakCeilingDbtp }),
        outputPeakDbfs: numberValue(body, "outputPeakDbfs", -120, 60),
        outputOverFullScaleFrames,
      };
    }
    case "audio.seek": {
      const body = objectBody(input, ["event", "trackId", "time"]);
      return {
        event,
        trackId: trackId(body),
        time: numberValue(body, "time", 0, 86_400),
      };
    }
    default:
      throw new HttpError(400, "Unsupported diagnostic event");
  }
}

function metricNumber(value: number): string {
  return String(Number(value.toFixed(2)));
}

export function summarizeDspActions(
  diagnostic: DspMetricsDiagnostic,
): { actions?: string; idle?: string } {
  const actions: string[] = [];
  const idle: string[] = [];
  const modules = [
    {
      label: "limiter",
      maximum: diagnostic.limiterMaxGainReductionDb,
      activeFrames: diagnostic.limiterActiveFrames,
    },
    {
      label: "bus",
      maximum: diagnostic.busMaxGainReductionDb,
      activeFrames: diagnostic.busActiveFrames,
    },
    {
      label: "multiband",
      maximum: diagnostic.multibandMaxGainReductionDb,
      activeFrames: diagnostic.multibandActiveFrames,
    },
    {
      label: "deEsser",
      maximum: diagnostic.deEsserMaxGainReductionDb,
      activeFrames: diagnostic.deEsserActiveFrames,
    },
  ];

  for (const module of modules) {
    // Old clients remain valid, but their zero current GR is not treated as proof of inactivity.
    if (module.maximum === undefined || module.activeFrames === undefined) continue;
    if (module.maximum > 0.01 && module.activeFrames > 0) {
      const seconds = module.activeFrames / diagnostic.sampleRate;
      actions.push(
        `${module.label} max ${metricNumber(module.maximum)}dB/${metricNumber(seconds)}s`,
      );
    } else if (module.label === "limiter") {
      idle.push(
        diagnostic.limiterMaxGainReductionDb <= 0.01 &&
          diagnostic.limiterActiveFrames === 0 &&
          diagnostic.truePeakCeilingDbtp !== undefined &&
          diagnostic.outputPeakDbfs < diagnostic.truePeakCeilingDbtp
          ? "limiter 未达到限幅阈值"
          : "limiter 未记录到有效衰减",
      );
    } else {
      idle.push(`${module.label} 未达到阈值`);
    }
  }
  return {
    ...(actions.length > 0 ? { actions: actions.join("; ") } : {}),
    ...(idle.length > 0 ? { idle: idle.join("; ") } : {}),
  };
}

function metricsLogFields(diagnostic: DspMetricsDiagnostic): Record<string, unknown> {
  const hasCumulativeMetrics = diagnostic.limiterActiveFrames !== undefined ||
    diagnostic.busMaxGainReductionDb !== undefined ||
    diagnostic.multibandMaxGainReductionDb !== undefined ||
    diagnostic.deEsserMaxGainReductionDb !== undefined;
  return {
    trackId: diagnostic.trackId,
    ...(diagnostic.fileName === undefined ? {} : { fileName: diagnostic.fileName }),
    reason: diagnostic.reason,
    sampleRate: diagnostic.sampleRate,
    frames: diagnostic.frames,
    current: {
      limiter: diagnostic.limiterGainReductionDb,
      bus: diagnostic.busGainReductionDb,
      multiband: diagnostic.multibandGainReductionDb,
      deEsser: diagnostic.deEsserGainReductionDb,
    },
    ...summarizeDspActions(diagnostic),
    ...(hasCumulativeMetrics ? {} : { cumulative: "旧版客户端未提供累计指标" }),
    ...(diagnostic.truePeakCeilingDbtp === undefined
      ? {}
      : { truePeakCeilingDbtp: diagnostic.truePeakCeilingDbtp }),
    outputPeakDbfs: diagnostic.outputPeakDbfs,
    outputOverFullScaleFrames: diagnostic.outputOverFullScaleFrames,
  };
}

export function logDiagnostic(logger: Logger, diagnostic: ClientDiagnostic): void {
  switch (diagnostic.event) {
    case "audio.graph":
    case "audio.worklet": {
      const { event, ...fields } = diagnostic;
      logger.info(event, fields);
      return;
    }
    case "audio.fallback": {
      const { event, ...fields } = diagnostic;
      logger.warn(event, fields);
      return;
    }
    case "audio.config":
      logger.info("audio.config", {
        trackId: diagnostic.trackId,
        fileName: diagnostic.fileName,
        enabled: {
          audioEnhancementEnabled: diagnostic.audioEnhancementEnabled,
          shortTermLeveling: diagnostic.shortTermLeveling,
          busCompression: diagnostic.busCompression,
          multiband: diagnostic.multiband,
          deEsser: diagnostic.deEsser,
        },
        truePeakCeilingDbtp: diagnostic.truePeakCeilingDbtp,
        highPassHz: diagnostic.highPassHz,
        widthGainDb: diagnostic.widthGainDb,
        processing: [
          diagnostic.widthGainDb > 0
            ? `声宽 +${metricNumber(diagnostic.widthGainDb)}dB 已应用`
            : "声宽旁通",
          diagnostic.highPassHz > 0
            ? `高通 ${metricNumber(diagnostic.highPassHz)}Hz 已启用`
            : "高通未启用（关闭或无异常次声建议）",
        ].join("; "),
        latencySamples: diagnostic.latencySamples,
        latencyMs: diagnostic.latencyMs,
        sampleRate: diagnostic.sampleRate,
      });
      return;
    case "audio.shortTermGain": {
      const { event, ...fields } = diagnostic;
      const meaningful = diagnostic.points > 1 &&
        (diagnostic.minGainDb !== 0 || diagnostic.maxGainDb !== 0);
      if (meaningful) logger.info(event, fields);
      else logger.debug(event, fields);
      return;
    }
    case "dsp.metrics": {
      const fields = metricsLogFields(diagnostic);
      const currentlyActive = diagnostic.limiterGainReductionDb > 0.01 ||
        diagnostic.busGainReductionDb > 0.01 ||
        diagnostic.multibandGainReductionDb > 0.01 ||
        diagnostic.deEsserGainReductionDb > 0.01;
      if (diagnostic.reason === "reset") logger.info("dsp.metrics", fields);
      else if (diagnostic.outputOverFullScaleFrames > 0) logger.warn("dsp.metrics", fields);
      else if (currentlyActive) logger.info("dsp.metrics", fields);
      else logger.debug("dsp.metrics", fields);
      return;
    }
    case "audio.seek": {
      const { event, ...fields } = diagnostic;
      logger.debug(event, fields);
    }
  }
}
