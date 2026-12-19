import {
  ADAPTIVE_ANALYSIS_ALGORITHM,
  type FadeAnalysis,
  type FadeReason,
  type Playlist,
  type Schedule,
  type Settings,
  type Track,
} from "../shared/types.ts";
import { HttpError } from "./errors.ts";

export interface TrackPatch {
  title?: string;
  artist?: string;
  duration?: number | null;
  volume?: number | null;
  fadeInSeconds?: number | null;
  analysis?: FadeAnalysis | null;
}

export type SettingsPatch = Partial<Settings>;
export type PlaylistPatch = Partial<Pick<Playlist, "name" | "trackIds">>;
export type SchedulePatch = Partial<
  Pick<Schedule, "name" | "playlistId" | "days" | "start" | "end" | "enabled">
>;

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

function validatePlaylistReference(
  value: unknown,
  playlists: Playlist[],
): string {
  const playlistId = stringValue(value, "playlistId");
  if (
    playlistId !== "all" &&
    !playlists.some((playlist) => playlist.id === playlistId)
  ) {
    throw new HttpError(400, "playlistId must be 'all' or an existing playlist");
  }
  return playlistId;
}

export function validateSettingsPatch(
  input: unknown,
  playlists: Playlist[],
): SettingsPatch {
  const body = requireObject(input);
  const keys = [
    "globalVolume",
    "fadeInSeconds",
    "gapSeconds",
    "mode",
    "activePlaylistId",
    "schedulingEnabled",
  ] as const;
  rejectUnknownKeys(body, keys);
  const patch: SettingsPatch = {};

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
  if ("activePlaylistId" in body) {
    patch.activePlaylistId = validatePlaylistReference(
      body.activePlaylistId,
      playlists,
    );
  }
  if ("schedulingEnabled" in body) {
    patch.schedulingEnabled = booleanValue(
      body.schedulingEnabled,
      "schedulingEnabled",
    );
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

  return {
    effectiveEnd: numberValue(body.effectiveEnd, "analysis.effectiveEnd", 0, null),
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

export function validatePlaylistCreate(
  input: unknown,
  tracks: Track[],
): Required<PlaylistPatch> {
  const body = requireObject(input);
  rejectUnknownKeys(body, ["name", "trackIds"]);
  return {
    name: stringValue(required(body, "name"), "name"),
    trackIds: trackIdsValue(required(body, "trackIds"), tracks),
  };
}

export function validatePlaylistPatch(
  input: unknown,
  tracks: Track[],
): PlaylistPatch {
  const body = requireObject(input);
  rejectUnknownKeys(body, ["name", "trackIds"]);
  const patch: PlaylistPatch = {};
  if ("name" in body) patch.name = stringValue(body.name, "name");
  if ("trackIds" in body) {
    patch.trackIds = trackIdsValue(body.trackIds, tracks);
  }
  return patch;
}

function daysValue(value: unknown): number[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new HttpError(400, "days must be a non-empty array");
  }
  const days = value.map((day) => {
    if (!Number.isInteger(day) || (day as number) < 0 || (day as number) > 6) {
      throw new HttpError(400, "days must contain integers from 0 through 6");
    }
    return day as number;
  });
  if (new Set(days).size !== days.length) {
    throw new HttpError(400, "days must not contain duplicates");
  }
  return days;
}

function timeValue(value: unknown, field: string): string {
  const time = stringValue(value, field);
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new HttpError(400, `${field} must use 24-hour HH:mm format`);
  }
  return time;
}

export function validateScheduleCreate(
  input: unknown,
  playlists: Playlist[],
): Required<SchedulePatch> {
  const body = requireObject(input);
  const keys = ["name", "playlistId", "days", "start", "end", "enabled"] as const;
  rejectUnknownKeys(body, keys);
  for (const key of keys) required(body, key);
  return {
    name: stringValue(body.name, "name"),
    playlistId: validatePlaylistReference(body.playlistId, playlists),
    days: daysValue(body.days),
    start: timeValue(body.start, "start"),
    end: timeValue(body.end, "end"),
    enabled: booleanValue(body.enabled, "enabled"),
  };
}

export function validateSchedulePatch(
  input: unknown,
  playlists: Playlist[],
): SchedulePatch {
  const body = requireObject(input);
  rejectUnknownKeys(body, ["name", "playlistId", "days", "start", "end", "enabled"]);
  const patch: SchedulePatch = {};
  if ("name" in body) patch.name = stringValue(body.name, "name");
  if ("playlistId" in body) {
    patch.playlistId = validatePlaylistReference(body.playlistId, playlists);
  }
  if ("days" in body) patch.days = daysValue(body.days);
  if ("start" in body) patch.start = timeValue(body.start, "start");
  if ("end" in body) patch.end = timeValue(body.end, "end");
  if ("enabled" in body) patch.enabled = booleanValue(body.enabled, "enabled");
  return patch;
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
