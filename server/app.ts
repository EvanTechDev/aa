import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import type {
  Playlist,
  Schedule,
  Track,
} from "../shared/types.ts";
import { MAX_IMPORT_PATHS } from "./constants.ts";
import { HttpError, errorResponse } from "./errors.ts";
import { mediaResponse, staticResponse } from "./files.ts";
import { createKgmDecoder } from "./kgm.ts";
import { LibraryImporter } from "./library.ts";
import { StateStore } from "./store.ts";
import {
  requireObject,
  validatePlaylistCreate,
  validatePlaylistPatch,
  validateScheduleCreate,
  validateSchedulePatch,
  validateSettingsPatch,
  validateTrackOrder,
  validateTrackPatch,
} from "./validation.ts";

export interface ApplicationOptions {
  dataDir?: string;
  distDir?: string;
  toolsDir?: string;
  decoderPath?: string;
  platform?: NodeJS.Platform;
  sessionLibrary?: boolean;
}

export interface Application {
  fetch(request: Request): Promise<Response>;
  store: StateStore;
}

function method(request: Request, ...allowed: string[]): void {
  if (!allowed.includes(request.method)) {
    throw new HttpError(405, "Method not allowed", {
      Allow: allowed.join(", "),
    });
  }
}

async function jsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, "Request body must contain valid JSON");
  }
}

function routeId(pathname: string, resource: string): string | null {
  const match = new RegExp(`^/api/${resource}/([^/]+)$`).exec(pathname);
  return match?.[1] ?? null;
}

function findTrack(stateTracks: Track[], id: string): Track {
  const track = stateTracks.find((item) => item.id === id);
  if (!track) throw new HttpError(404, "Track not found");
  return track;
}

function findPlaylist(playlists: Playlist[], id: string): Playlist {
  const playlist = playlists.find((item) => item.id === id);
  if (!playlist) throw new HttpError(404, "Playlist not found");
  return playlist;
}

function findSchedule(schedules: Schedule[], id: string): Schedule {
  const schedule = schedules.find((item) => item.id === id);
  if (!schedule) throw new HttpError(404, "Schedule not found");
  return schedule;
}

export async function createApplication(
  options: ApplicationOptions = {},
): Promise<Application> {
  const projectRoot = resolve(import.meta.dir, "..");
  const dataDir = options.dataDir ?? join(projectRoot, "data");
  const distDir = options.distDir ?? join(projectRoot, "dist");
  const musicDir = join(dataDir, "music");
  const originalsDir = join(dataDir, "originals");
  const sessionCacheDir = join(dataDir, "session-cache");
  const sessionLibrary = options.sessionLibrary ?? false;
  const store = await StateStore.open(dataDir, sessionLibrary);
  const decoder = createKgmDecoder({
    toolsDir: options.toolsDir ?? join(projectRoot, "tools"),
    envPath: options.decoderPath === undefined
      ? process.env.KGM_DECODER_PATH
      : options.decoderPath,
    platform: options.platform,
  });
  const importer = new LibraryImporter(
    store,
    decoder,
    { musicDir, originalsDir, sessionCacheDir },
    sessionLibrary,
  );
  await importer.initialize();

  async function route(request: Request): Promise<Response> {
    const pathname = new URL(request.url).pathname;

    if (pathname === "/api/state") {
      method(request, "GET");
      return Response.json(store.snapshot());
    }

    if (pathname === "/api/capabilities") {
      method(request, "GET");
      return Response.json({
        sessionLibrary,
        directFileAccess: sessionLibrary,
      });
    }

    if (pathname === "/api/settings") {
      method(request, "PATCH");
      const body = await jsonBody(request);
      const settings = await store.update((state) => {
        const patch = validateSettingsPatch(body, state.playlists);
        state.settings = { ...state.settings, ...patch };
        return state.settings;
      });
      return Response.json(settings);
    }

    if (pathname === "/api/upload") {
      method(request, "POST");
      let form: FormData;
      try {
        form = await request.formData();
      } catch {
        throw new HttpError(400, "Expected a multipart/form-data upload");
      }
      const entries = form.getAll("files");
      if (entries.some((entry) => !(entry instanceof File))) {
        throw new HttpError(400, "The files field must contain only files");
      }
      return Response.json(await importer.importUploads(entries as File[]));
    }

    if (pathname === "/api/import/paths") {
      method(request, "POST");
      if (!sessionLibrary) {
        throw new HttpError(403, "Direct path import requires session library mode");
      }
      const input = requireObject(await jsonBody(request));
      if (Object.keys(input).some((key) => key !== "paths")) {
        throw new HttpError(400, "Unknown import paths field");
      }
      if (!Array.isArray(input.paths) || input.paths.length === 0) {
        throw new HttpError(400, "paths must be a non-empty array");
      }
      if (input.paths.length > MAX_IMPORT_PATHS) {
        throw new HttpError(
          400,
          `paths must contain no more than ${MAX_IMPORT_PATHS} entries`,
        );
      }
      const paths = input.paths.map((path) => {
        if (typeof path !== "string" || path.trim() === "") {
          throw new HttpError(400, "paths must contain only non-empty strings");
        }
        return path.trim();
      });
      return Response.json(await importer.importPaths(paths));
    }

    if (pathname === "/api/scan") {
      method(request, "POST");
      const input = requireObject(await jsonBody(request));
      if (Object.keys(input).some((key) => key !== "path")) {
        throw new HttpError(400, "Unknown scan field");
      }
      if (typeof input.path !== "string" || input.path.trim() === "") {
        throw new HttpError(400, "path must be a non-empty string");
      }
      return Response.json(await importer.scanDirectory(input.path.trim()));
    }

    if (pathname === "/api/tracks/order") {
      method(request, "PUT");
      const body = await jsonBody(request);
      const orderedTracks = await store.update((state) => {
        const trackIds = validateTrackOrder(body, state.tracks);
        state.tracks = trackIds.map((id) => findTrack(state.tracks, id));
        return state.tracks;
      });
      return Response.json(orderedTracks);
    }

    const trackId = routeId(pathname, "tracks");
    if (trackId !== null) {
      if (request.method === "PATCH") {
        const body = await jsonBody(request);
        const track = await store.update((state) => {
          const current = findTrack(state.tracks, trackId);
          Object.assign(current, validateTrackPatch(body));
          return current;
        });
        return Response.json(track);
      }
      if (request.method === "DELETE") {
        await importer.deleteTrack(trackId);
        return Response.json({ ok: true });
      }
      method(request, "PATCH", "DELETE");
    }

    if (pathname === "/api/playlists") {
      method(request, "POST");
      const body = await jsonBody(request);
      const playlist = await store.update((state) => {
        const value = validatePlaylistCreate(body, state.tracks);
        const created: Playlist = {
          id: randomUUID(),
          name: value.name,
          trackIds: value.trackIds,
          createdAt: new Date().toISOString(),
        };
        state.playlists.push(created);
        return created;
      });
      return Response.json(playlist, { status: 201 });
    }

    const playlistId = routeId(pathname, "playlists");
    if (playlistId !== null) {
      if (request.method === "PATCH") {
        const body = await jsonBody(request);
        const playlist = await store.update((state) => {
          const current = findPlaylist(state.playlists, playlistId);
          Object.assign(current, validatePlaylistPatch(body, state.tracks));
          return current;
        });
        return Response.json(playlist);
      }
      if (request.method === "DELETE") {
        await store.update((state) => {
          findPlaylist(state.playlists, playlistId);
          state.playlists = state.playlists.filter((item) => item.id !== playlistId);
          state.schedules = state.schedules.filter(
            (schedule) => schedule.playlistId !== playlistId,
          );
          if (state.settings.activePlaylistId === playlistId) {
            state.settings.activePlaylistId = "all";
          }
        });
        return Response.json({ ok: true });
      }
      method(request, "PATCH", "DELETE");
    }

    if (pathname === "/api/schedules") {
      method(request, "POST");
      const body = await jsonBody(request);
      const schedule = await store.update((state) => {
        const value = validateScheduleCreate(body, state.playlists);
        const created: Schedule = { id: randomUUID(), ...value };
        state.schedules.push(created);
        return created;
      });
      return Response.json(schedule, { status: 201 });
    }

    const scheduleId = routeId(pathname, "schedules");
    if (scheduleId !== null) {
      if (request.method === "PATCH") {
        const body = await jsonBody(request);
        const schedule = await store.update((state) => {
          const current = findSchedule(state.schedules, scheduleId);
          Object.assign(current, validateSchedulePatch(body, state.playlists));
          return current;
        });
        return Response.json(schedule);
      }
      if (request.method === "DELETE") {
        await store.update((state) => {
          findSchedule(state.schedules, scheduleId);
          state.schedules = state.schedules.filter((item) => item.id !== scheduleId);
        });
        return Response.json({ ok: true });
      }
      method(request, "PATCH", "DELETE");
    }

    const mediaId = routeId(pathname, "media");
    if (mediaId !== null) {
      method(request, "GET", "HEAD");
      const track = findTrack(store.snapshot().tracks, mediaId);
      const mediaDir = sessionLibrary && track.source === "folder" && track.decodedFromKgm
        ? sessionCacheDir
        : musicDir;
      return mediaResponse(request, track, mediaDir);
    }

    if (pathname === "/api/decoder") {
      method(request, "GET");
      return Response.json(await decoder.status());
    }

    if (pathname.startsWith("/api/")) {
      throw new HttpError(404, "API route not found");
    }

    if (request.method === "GET" || request.method === "HEAD") {
      const response = await staticResponse(request, distDir);
      if (response) return response;
    }
    throw new HttpError(404, "Not found");
  }

  return {
    store,
    async fetch(request: Request): Promise<Response> {
      try {
        return await route(request);
      } catch (error) {
        return errorResponse(error);
      }
    },
  };
}
