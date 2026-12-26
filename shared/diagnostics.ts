export interface AudioGraphDiagnostic {
  event: "audio.graph";
  state: "running" | "suspended" | "closed" | "interrupted";
  sampleRate: number;
  baseLatency: number | null;
  outputLatency: number | null;
}

export interface AudioWorkletDiagnostic {
  event: "audio.worklet";
  sampleRate: number;
}

export type AudioFallbackReason =
  | "worklet-unavailable"
  | "worklet-load-failed"
  | "worklet-connection-failed";

export interface AudioFallbackDiagnostic {
  event: "audio.fallback";
  reason: AudioFallbackReason;
  message?: string;
  sampleRate: number;
}

export interface AudioConfigDiagnostic {
  event: "audio.config";
  trackId: string;
  fileName: string;
  audioEnhancementEnabled: boolean;
  shortTermLeveling: boolean;
  busCompression: boolean;
  multiband: boolean;
  deEsser: boolean;
  highPassHz: number;
  widthGainDb: number;
  truePeakCeilingDbtp: number;
  latencySamples: number;
  latencyMs: number;
  sampleRate: number;
}

export interface AudioShortTermGainDiagnostic {
  event: "audio.shortTermGain";
  trackId: string;
  fileName: string;
  points: number;
  minGainDb: number;
  maxGainDb: number;
  startTrackTime: number;
  endTrackTime: number;
}

export interface DspMetricsDiagnostic {
  event: "dsp.metrics";
  trackId: string | null;
  fileName?: string;
  reason: "interval" | "reset";
  sampleRate: number;
  frames: number;
  limiterGainReductionDb: number;
  limiterMaxGainReductionDb: number;
  limiterActiveFrames?: number;
  busGainReductionDb: number;
  busMaxGainReductionDb?: number;
  busActiveFrames?: number;
  multibandGainReductionDb: number;
  multibandMaxGainReductionDb?: number;
  multibandActiveFrames?: number;
  deEsserGainReductionDb: number;
  deEsserMaxGainReductionDb?: number;
  deEsserActiveFrames?: number;
  truePeakCeilingDbtp?: number;
  outputPeakDbfs: number;
  outputOverFullScaleFrames: number;
}

export interface AudioSeekDiagnostic {
  event: "audio.seek";
  trackId: string;
  time: number;
}

export type ClientDiagnostic =
  | AudioGraphDiagnostic
  | AudioWorkletDiagnostic
  | AudioFallbackDiagnostic
  | AudioConfigDiagnostic
  | AudioShortTermGainDiagnostic
  | DspMetricsDiagnostic
  | AudioSeekDiagnostic;
