export type PlaybackMode = "loop" | "sequence" | "shuffle";

export const ADAPTIVE_ANALYSIS_ALGORITHM = "adaptive-v6" as const;

export type FadeReason =
  | "energetic"
  | "balanced"
  | "natural"
  | "trailing-silence"
  | "fallback";

export interface ShortTermGainEnvelope {
  /** Seconds between adjacent gain values. */
  stepSeconds: number;
  /** Track time of the first value, in seconds. */
  startAt: number;
  /** Slow dB trims relative to loudnessGainDb, not another normalization target. */
  values: number[];
}

export interface FadeAnalysis {
  effectiveEnd: number;
  fadeOutSeconds: number;
  trailingSilence: number;
  endingRms: number;
  energyTrend?: number;
  startAt?: number;
  suggestedFadeInSeconds?: number;
  bpm?: number | null;
  beatAligned?: boolean;
  integratedLufs?: number | null;
  truePeakDbtp?: number | null;
  loudnessRange?: number | null;
  loudnessGainDb?: number;
  /** Optional offline loudness trims; playback applies these only when explicitly enabled. */
  shortTermGain?: ShortTermGainEnvelope | null;
  /** A content-driven 20 Hz recommendation; null means no high-pass is justified. */
  subsonicHighPassHz?: number | null;
  /** Detected isolated platform audio logo; playback ends before this range. */
  audioLogoStart?: number | null;
  audioLogoEnd?: number | null;
  reason: FadeReason;
  algorithm?: typeof ADAPTIVE_ANALYSIS_ALGORITHM;
  analyzedAt: string;
}

export interface Track {
  id: string;
  title: string;
  artist: string;
  originalName: string;
  storedName: string;
  format: string;
  size: number;
  source: "upload" | "folder" | "local";
  sourcePath?: string;
  contentHash?: string | null;
  decodedFromKgm: boolean;
  addedAt: string;
  duration: number | null;
  volume: number | null;
  fadeInSeconds: number | null;
  analysis: FadeAnalysis | null;
}

export interface Settings {
  globalVolume: number;
  fadeInSeconds: number;
  gapSeconds: number;
  audioEnhancementEnabled: boolean;
  shortTermLeveling: boolean;
  busCompression: boolean;
  multibandDynamics: boolean;
  deEsser: boolean;
  subsonicHighPass: boolean;
  stereoWidth: boolean;
  mode: PlaybackMode;
}

export interface AppState {
  version: 1;
  tracks: Track[];
  settings: Settings;
}

export interface DecoderStatus {
  available: boolean;
  path: string | null;
  platform: string;
  message: string;
}

export interface TemporaryMediaDescriptor {
  id: string;
  fileName: string;
  filePath: string;
  contentHash?: string | null;
}

export interface ImportFailure {
  name: string;
  message: string;
}

export interface ImportResult {
  imported: Track[];
  skipped: string[];
  errors: ImportFailure[];
}
