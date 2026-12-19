export type PlaybackMode = "loop" | "sequence" | "shuffle";

export const ADAPTIVE_ANALYSIS_ALGORITHM = "adaptive-v4" as const;

export type FadeReason =
  | "energetic"
  | "balanced"
  | "natural"
  | "trailing-silence"
  | "fallback";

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
  decodedFromKgm: boolean;
  addedAt: string;
  duration: number | null;
  volume: number | null;
  fadeInSeconds: number | null;
  analysis: FadeAnalysis | null;
}

export interface Playlist {
  id: string;
  name: string;
  trackIds: string[];
  createdAt: string;
}

export interface Schedule {
  id: string;
  name: string;
  playlistId: string;
  days: number[];
  start: string;
  end: string;
  enabled: boolean;
}

export interface Settings {
  globalVolume: number;
  fadeInSeconds: number;
  gapSeconds: number;
  mode: PlaybackMode;
  activePlaylistId: string;
  schedulingEnabled: boolean;
}

export interface AppState {
  version: 1;
  tracks: Track[];
  playlists: Playlist[];
  schedules: Schedule[];
  settings: Settings;
}

export interface DecoderStatus {
  available: boolean;
  path: string | null;
  platform: string;
  message: string;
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
