import type { Settings } from "../shared/types.ts";

export const MAX_UPLOAD_FILE_BYTES = 200 * 1024 * 1024;
export const MAX_REQUEST_BODY_BYTES = 1024 * 1024 * 1024;
export const MAX_IMPORT_PATHS = 1_000;
export const DECODER_TIMEOUT_MS = 120_000;

export const DECODED_AUDIO_EXTENSIONS = [
  ".mp3",
  ".wav",
  ".ogg",
  ".flac",
  ".m4a",
  ".aac",
  ".opus",
] as const;

export const SUPPORTED_EXTENSIONS = new Set<string>([
  ...DECODED_AUDIO_EXTENSIONS,
  ".kgm",
]);

export const AUDIO_MIME_TYPES: Readonly<Record<string, string>> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".opus": "audio/opus",
};

export const DEFAULT_SETTINGS: Readonly<Settings> = {
  globalVolume: 0.8,
  fadeInSeconds: 3,
  gapSeconds: 3,
  mode: "loop",
  activePlaylistId: "all",
  schedulingEnabled: true,
};
