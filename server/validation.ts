import {
  ADAPTIVE_ANALYSIS_ALGORITHM,
  type FadeAnalysis,
  type FadeReason,
  type Settings,
  type ShortTermGainEnvelope,
  type Track,
} from "../shared/types.ts";
import type { HistoryCandidate } from "../shared/history.ts";
import { isContentHash } from "./content-hash.ts";
import { HttpError } from "./errors.ts";
import type { PlayHistoryInput } from "./history.ts";

export interface TrackPatch {
  title?: string;
  artist?: string;
  duration?: number | null;
  volume?: number | null;
  fadeInSeconds?: number | null;
  analysis?: FadeAnalysis | null;
}

export type SettingsPatch = Partial<Settings>;

type Body = Record<string, unknown>;

export function requireObject(value: unknown): Body {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new HttpError(400, "JSON body must be an object");
  }
  return value as Body;
}

function rejectUnknownKeys(body: Body, allowed: readonly string[]): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      throw new HttpError(400, `Unknown field: ${key}`);
    }
  }
}

function required(body: Body, key: string): unknown {
  if (!(key in body)) throw new HttpError(400, `Missing field: ${key}`);
  return body[key];
}

function stringValue(value: unknown, field: string, allowEmpty = false): string {
  if (typeof value !== "string") {
    throw new HttpError(400, `${field} must be a string`);
  }
  const result = value.trim();
  if (!allowEmpty && result.length === 0) {
    throw new HttpError(400, `${field} must not be empty`);
  }
  return result;
}

function numberValue(
  value: unknown,
  field: string,
  minimum: number,
  maximum: number | null,
): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < minimum ||
    (maximum !== null && value > maximum)
  ) {
    const range = maximum === null
      ? `at least ${minimum}`
      : `between ${minimum} and ${maximum}`;
    throw new HttpError(400, `${field} must be ${range}`);
  }
  return value;
}

function nullableNumber(
  value: unknown,
  field: string,
  minimum: number,
  maximum: number | null,
): number | null {
  return value === null ? null : numberValue(value, field, minimum, maximum);
}

function booleanValue(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new HttpError(400, `${field} must be a boolean`);
  }
  return value;
}

export function validateSettingsPatch(input: unknown): SettingsPatch {
  const body = requireObject(input);
  const keys = [
    "globalVolume",
    "fadeInSeconds",
    "gapSeconds",
    "mode",
    "audioEnhancementEnabled",
    "shortTermLeveling",
    "busCompression",
    "multibandDynamics",
    "deEsser",
    "subsonicHighPass",
    "stereoWidth",
  ] as const;
  rejectUnknownKeys(body, keys);
  const patch: SettingsPatch = {};
  for (const key of [
    "audioEnhancementEnabled",
    "shortTermLeveling",
    "busCompression",
    "multibandDynamics",
    "deEsser",
    "subsonicHighPass",
    "stereoWidth",
  ] as const) {
    if (key in body) patch[key] = booleanValue(body[key], key);
  }


  if ("globalVolume" in body) {
    patch.globalVolume = numberValue(body.globalVolume, "globalVolume", 0, 1);
  }
  if ("fadeInSeconds" in body) {
    patch.fadeInSeconds = numberValue(body.fadeInSeconds, "fadeInSeconds", 0, 30);
  }
  if ("gapSeconds" in body) {
    patch.gapSeconds = numberValue(body.gapSeconds, "gapSeconds", 0, 15);
  }
  if ("mode" in body) {
    if (body.mode !== "loop" && body.mode !== "sequence" && body.mode !== "shuffle") {
      throw new HttpError(400, "mode must be loop, sequence, or shuffle");
    }
    patch.mode = body.mode;
  }
  return patch;
}

const FADE_REASONS = new Set<FadeReason>([
  "energetic",
  "balanced",
  "natural",
  "trailing-silence",
  "fallback",
]);

const MAX_SHORT_TERM_GAIN_VALUES = 32_768;

function shortTermGainValue(value: unknown, effectiveEnd: number): ShortTermGainEnvelope {
  const body = requireObject(value);
  const keys = ["stepSeconds", "startAt", "values"] as const;
  rejectUnknownKeys(body, keys);
  for (const key of keys) required(body, key);
  if (!Array.isArray(body.values) || body.values.length === 0) {
    throw new HttpError(400, "analysis.shortTermGain.values must be a non-empty array");
  }
  if (body.values.length > MAX_SHORT_TERM_GAIN_VALUES) {
    throw new HttpError(
      400,
      `analysis.shortTermGain.values must contain no more than ${MAX_SHORT_TERM_GAIN_VALUES} entries`,
    );
  }
  const stepSeconds = numberValue(
    body.stepSeconds,
    "analysis.shortTermGain.stepSeconds",
    0.1,
    5,
  );
  const startAt = numberValue(
    body.startAt,
    "analysis.shortTermGain.startAt",
    0,
    effectiveEnd,
  );
  const values = body.values.map((gain, index) =>
    numberValue(gain, `analysis.shortTermGain.values[${index}]`, -1.5, 1.5)
  );
  const lastValueAt = startAt + (values.length - 1) * stepSeconds;
  if (!Number.isFinite(lastValueAt) || lastValueAt > effectiveEnd + 1e-6) {
    throw new HttpError(400, "analysis.shortTermGain extends beyond analysis.effectiveEnd");
  }
  return { stepSeconds, startAt, values };
}

function analysisValue(value: unknown): FadeAnalysis {
  const body = requireObject(value);
  const requiredKeys = [
    "effectiveEnd",
    "fadeOutSeconds",
    "trailingSilence",
    "endingRms",
    "reason",
    "analyzedAt",
  ] as const;
  rejectUnknownKeys(body, [
    ...requiredKeys,
    "algorithm",
    "energyTrend",
    "startAt",
    "suggestedFadeInSeconds",
    "bpm",
    "beatAligned",
    "integratedLufs",
    "truePeakDbtp",
    "loudnessRange",
    "loudnessGainDb",
    "shortTermGain",
    "subsonicHighPassHz",
    "audioLogoStart",
    "audioLogoEnd",
  ]);
  for (const key of requiredKeys) required(body, key);
  if (body.algorithm !== undefined && body.algorithm !== ADAPTIVE_ANALYSIS_ALGORITHM) {
    throw new HttpError(400, "analysis.algorithm is invalid");
  }

  if (typeof body.reason !== "string" || !FADE_REASONS.has(body.reason as FadeReason)) {
    throw new HttpError(400, "analysis.reason is invalid");
  }
  const analyzedAt = stringValue(body.analyzedAt, "analysis.analyzedAt");
  if (!Number.isFinite(Date.parse(analyzedAt))) {
    throw new HttpError(400, "analysis.analyzedAt must be a valid date");
  }
  const effectiveEnd = numberValue(body.effectiveEnd, "analysis.effectiveEnd", 0, null);

  return {
    effectiveEnd,
    fadeOutSeconds: numberValue(
      body.fadeOutSeconds,
      "analysis.fadeOutSeconds",
      0,
      null,
    ),
    trailingSilence: numberValue(
      body.trailingSilence,
      "analysis.trailingSilence",
      0,
      null,
    ),
    endingRms: numberValue(body.endingRms, "analysis.endingRms", 0, null),
    energyTrend: body.energyTrend === undefined
      ? undefined
      : numberValue(body.energyTrend, "analysis.energyTrend", -120, 120),
    startAt: body.startAt === undefined
      ? undefined
      : numberValue(body.startAt, "analysis.startAt", 0, null),
    suggestedFadeInSeconds: body.suggestedFadeInSeconds === undefined
      ? undefined
      : numberValue(body.suggestedFadeInSeconds, "analysis.suggestedFadeInSeconds", 0.1, 30),
    bpm: body.bpm === undefined
      ? undefined
      : nullableNumber(body.bpm, "analysis.bpm", 40, 240),
    beatAligned: body.beatAligned === undefined
      ? undefined
      : booleanValue(body.beatAligned, "analysis.beatAligned"),
    integratedLufs: body.integratedLufs === undefined
      ? undefined
      : nullableNumber(body.integratedLufs, "analysis.integratedLufs", -120, 20),
    truePeakDbtp: body.truePeakDbtp === undefined
      ? undefined
      : nullableNumber(body.truePeakDbtp, "analysis.truePeakDbtp", -120, 20),
    loudnessRange: body.loudnessRange === undefined
      ? undefined
      : nullableNumber(body.loudnessRange, "analysis.loudnessRange", 0, 100),
    loudnessGainDb: body.loudnessGainDb === undefined
      ? undefined
      : numberValue(body.loudnessGainDb, "analysis.loudnessGainDb", -18, 4),
    shortTermGain: body.shortTermGain === undefined || body.shortTermGain === null
      ? body.shortTermGain
      : shortTermGainValue(body.shortTermGain, effectiveEnd),
    subsonicHighPassHz: body.subsonicHighPassHz === undefined
      ? undefined
      : nullableNumber(body.subsonicHighPassHz, "analysis.subsonicHighPassHz", 20, 20),
    audioLogoStart: body.audioLogoStart === undefined
      ? undefined
      : nullableNumber(body.audioLogoStart, "analysis.audioLogoStart", 0, null),
    audioLogoEnd: body.audioLogoEnd === undefined
      ? undefined
      : nullableNumber(body.audioLogoEnd, "analysis.audioLogoEnd", 0, null),
    reason: body.reason as FadeReason,
    analyzedAt,
    algorithm: body.algorithm === ADAPTIVE_ANALYSIS_ALGORITHM
      ? ADAPTIVE_ANALYSIS_ALGORITHM
      : undefined,
  };
}

export function validateTrackPatch(input: unknown): TrackPatch {
  const body = requireObject(input);
  const keys = [
    "title",
    "artist",
    "duration",
    "volume",
    "fadeInSeconds",
    "analysis",
  ] as const;
  rejectUnknownKeys(body, keys);
  const patch: TrackPatch = {};

  if ("title" in body) patch.title = stringValue(body.title, "title");
  if ("artist" in body) patch.artist = stringValue(body.artist, "artist", true);
  if ("duration" in body) {
    patch.duration = nullableNumber(body.duration, "duration", 0, null);
  }
  if ("volume" in body) {
    patch.volume = nullableNumber(body.volume, "volume", 0, 1);
  }
  if ("fadeInSeconds" in body) {
    patch.fadeInSeconds = nullableNumber(
      body.fadeInSeconds,
      "fadeInSeconds",
      0,
      30,
    );
  }
  if ("analysis" in body) {
    patch.analysis = body.analysis === null ? null : analysisValue(body.analysis);
  }
  return patch;
}

function trackIdsValue(value: unknown, tracks: Track[]): string[] {
  if (!Array.isArray(value) || value.some((id) => typeof id !== "string")) {
    throw new HttpError(400, "trackIds must be an array of track IDs");
  }
  const known = new Set(tracks.map((track) => track.id));
  for (const id of value as string[]) {
    if (!known.has(id)) throw new HttpError(400, `Unknown track ID: ${id}`);
  }
  return [...value] as string[];
}

export function validateTrackOrder(input: unknown, tracks: Track[]): string[] {
  const body = requireObject(input);
  rejectUnknownKeys(body, ["trackIds"]);
  const trackIds = trackIdsValue(required(body, "trackIds"), tracks);
  if (new Set(trackIds).size !== trackIds.length) {
    throw new HttpError(400, "trackIds must not contain duplicates");
  }
  if (trackIds.length !== tracks.length) {
    throw new HttpError(400, "trackIds must contain every track exactly once");
  }
  return trackIds;
}

export const MAX_HISTORY_FILE_NAMES = 100;
export const MAX_HISTORY_FILE_NAME_LENGTH = 512;
export const MAX_HISTORY_FILE_PATH_LENGTH = 4_096;

function boundedHistoryString(value: unknown, field: string, maximum: number): string {
  const result = stringValue(value, field);
  if (result.length > maximum) {
    throw new HttpError(400, `${field} must contain no more than ${maximum} characters`);
  }
  if (result.includes("\0")) {
    throw new HttpError(400, `${field} must not contain null characters`);
  }
  return result;
}

function historyContentHash(value: unknown, field: string): string | null {
  if (value === null) return null;
  if (!isContentHash(value)) {
    throw new HttpError(400, `${field} must be a 64-character lowercase SHA-256 hex string or null`);
  }
  return value;
}

function validateHistoryCandidate(value: unknown, index: number): HistoryCandidate {
  const body = requireObject(value);
  rejectUnknownKeys(body, ["fileName", "filePath", "contentHash"]);
  return {
    fileName: boundedHistoryString(
      required(body, "fileName"),
      `candidates[${index}].fileName`,
      MAX_HISTORY_FILE_NAME_LENGTH,
    ),
    ...(body.filePath === undefined
      ? {}
      : {
          filePath: boundedHistoryString(
            body.filePath,
            `candidates[${index}].filePath`,
            MAX_HISTORY_FILE_PATH_LENGTH,
          ),
        }),
    contentHash: body.contentHash === undefined
      ? null
      : historyContentHash(body.contentHash, `candidates[${index}].contentHash`),
  };
}

export function validateHistoryCheck(input: unknown): (string | HistoryCandidate)[] {
  const body = requireObject(input);
  rejectUnknownKeys(body, ["fileNames", "candidates"]);
  const hasFileNames = "fileNames" in body;
  const hasCandidates = "candidates" in body;
  if (hasFileNames === hasCandidates) {
    throw new HttpError(400, "History check must contain exactly one of fileNames or candidates");
  }

  const key = hasCandidates ? "candidates" : "fileNames";
  const values = required(body, key);
  if (!Array.isArray(values)) {
    throw new HttpError(400, `${key} must be an array`);
  }
  if (values.length > MAX_HISTORY_FILE_NAMES) {
    throw new HttpError(
      400,
      `${key} must contain no more than ${MAX_HISTORY_FILE_NAMES} entries`,
    );
  }
  if (hasCandidates) {
    return values.map((candidate, index) => validateHistoryCandidate(candidate, index));
  }
  return values.map((fileName, index) =>
    boundedHistoryString(fileName, `fileNames[${index}]`, MAX_HISTORY_FILE_NAME_LENGTH)
  );
}

export function validateHistoryEntry(input: unknown): PlayHistoryInput {
  const body = requireObject(input);
  rejectUnknownKeys(body, ["fileName", "filePath", "source", "contentHash"]);
  const source = required(body, "source");
  if (source !== "playlist" && source !== "temporary") {
    throw new HttpError(400, "source must be playlist or temporary");
  }
  return {
    fileName: boundedHistoryString(
      required(body, "fileName"),
      "fileName",
      MAX_HISTORY_FILE_NAME_LENGTH,
    ),
    filePath: boundedHistoryString(
      required(body, "filePath"),
      "filePath",
      MAX_HISTORY_FILE_PATH_LENGTH,
    ),
    source,
    contentHash: body.contentHash === undefined
      ? null
      : historyContentHash(body.contentHash, "contentHash"),
  };
}

export function parseAudioFileName(originalName: string): {
  title: string;
  artist: string;
} {
  const extension = /\.[^.]+$/.exec(originalName)?.[0] ?? "";
  const baseName = originalName.slice(0, originalName.length - extension.length).trim();
  const match = /^(.+?)\s+-\s+(.+)$/.exec(baseName);
  if (match) {
    return { artist: match[1].trim(), title: match[2].trim() };
  }
  return {
    artist: "Unknown Artist",
    title: baseName || "Untitled",
  };
}
