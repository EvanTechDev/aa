import { extname, join, resolve } from "node:path";
import type { Track } from "../shared/types.ts";
import { MAX_IMPORT_PATHS } from "./constants.ts";
import { logDiagnostic, validateDiagnostic } from "./diagnostics.ts";
import { HttpError, errorResponse, messageFromError } from "./errors.ts";
import { mediaFileResponse, mediaResponse, staticResponse } from "./files.ts";
import { PlayHistoryStore } from "./history.ts";
import { previewImportCandidates, validateImportPreview } from "./import-preview.ts";
import { createKgmDecoder } from "./kgm.ts";
import { LibraryImporter } from "./library.ts";
import { createLogger, displayFileName, type Logger } from "./logger.ts";
import { StateStore } from "./store.ts";
import { TemporaryMediaStore } from "./temporary-media.ts";
import {
  requireObject,
  validateHistoryCheck,
  validateHistoryEntry,
  validateSettingsPatch,
  validateTrackOrder,
  validateTrackPatch,
  type SettingsPatch,
} from "./validation.ts";

export interface ApplicationOptions {
  dataDir?: string;
  distDir?: string;
  toolsDir?: string;
  decoderPath?: string;
  platform?: NodeJS.Platform;
  sessionLibrary?: boolean;
  logger?: Logger;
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

async function jsonBody(request: Request, maximumBytes?: number): Promise<unknown> {
  try {
    if (maximumBytes === undefined) return await request.json();
    const declaredLength = Number(request.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) {
      throw new HttpError(413, "Diagnostic request is too large");
    }
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > maximumBytes) {
      throw new HttpError(413, "Diagnostic request is too large");
    }
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "Request body must contain valid JSON");
  }
}

const enhancementSettingKeys = new Set([
  "audioEnhancementEnabled",
  "shortTermLeveling",
  "busCompression",
  "multibandDynamics",
  "deEsser",
  "subsonicHighPass",
  "stereoWidth",
]);

function logSettingsUpdated(logger: Logger, patch: SettingsPatch): void {
  const fields = Object.keys(patch);
  const enhancement: Record<string, unknown> = {};
  const changes: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    (enhancementSettingKeys.has(key) ? enhancement : changes)[key] = value;
  }
  logger.info("settings.updated", {
    fields: fields.length > 0 ? fields.join(",") : "(none)",
    ...(Object.keys(changes).length > 0 ? { changes } : {}),
    ...(Object.keys(enhancement).length > 0 ? { enhancement } : {}),
  });
}

function logImportFinished(
  logger: Logger,
  method: "upload" | "paths" | "scan",
  result: { imported: unknown[]; skipped: unknown[]; errors: unknown[] },
): void {
  logger.info("import.finished", {
    method,
    imported: result.imported.length,
    skipped: result.skipped.length,
    failed: result.errors.length,
  });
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

export async function createApplication(
  options: ApplicationOptions = {},
): Promise<Application> {
  const logger = options.logger ?? createLogger();
  const projectRoot = resolve(import.meta.dir, "..");
  const dataDir = options.dataDir ?? join(projectRoot, "data");
  const distDir = options.distDir ?? join(projectRoot, "dist");
  const musicDir = join(dataDir, "music");
  const originalsDir = join(dataDir, "originals");
  const sessionCacheDir = join(dataDir, "session-cache");
  const sessionLibrary = options.sessionLibrary ?? false;
  const store = await StateStore.open(dataDir, sessionLibrary);
  const history = await PlayHistoryStore.open(dataDir);
  const temporaryMedia = new TemporaryMediaStore();
  const decoder = createKgmDecoder({
    toolsDir: options.toolsDir ?? join(projectRoot, "tools"),
    envPath: options.decoderPath === undefined
      ? process.env.KGM_DECODER_PATH
      : options.decoderPath,
    platform: options.platform,
    logger,
  });
  const importer = new LibraryImporter(
    store,
    decoder,
    { musicDir, originalsDir, sessionCacheDir },
    sessionLibrary,
  );
  await importer.initialize();

  const decoderStatus = await decoder.status();
  const decoderFields = {
    available: decoderStatus.available,
    platform: decoderStatus.platform,
    ...(decoderStatus.path ? { decoder: displayFileName(decoderStatus.path) } : {}),
    reason: decoderStatus.available
      ? decoderStatus.message
      : "not found; run 'bun run setup:kgm' or set KGM_DECODER_PATH",
  };
  if (decoderStatus.available) logger.info("decoder.status", decoderFields);
  else logger.warn("decoder.status", decoderFields);
  logger.info("history.loaded", history.summary());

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

    if (pathname === "/api/diagnostics") {
      method(request, "POST");
      const diagnostic = validateDiagnostic(await jsonBody(request, 4_096));
      logDiagnostic(logger, diagnostic);
      return new Response(null, { status: 204 });
    }

    if (pathname === "/api/temporary/open") {
      method(request, "POST");
      if (!sessionLibrary) {
        throw new HttpError(403, "Temporary file access requires session library mode");
      }
      const input = requireObject(await jsonBody(request));
      if (Object.keys(input).some((key) => key !== "filePath")) {
        throw new HttpError(400, "Unknown temporary file field");
      }
      if (typeof input.filePath !== "string") {
        throw new HttpError(400, "filePath must be a string");
      }
      const media = await temporaryMedia.open(input.filePath);
      logger.info("temporary.open", {
        fileName: displayFileName(media.fileName),
        note: "临时打开，不代表已播放",
      });
      return Response.json(media);
    }

    const temporaryMediaId = routeId(pathname, "temporary-media");
    if (temporaryMediaId !== null) {
      method(request, "GET", "HEAD");
      const media = temporaryMedia.get(temporaryMediaId);
      if (!media) throw new HttpError(404, "Temporary media not found");
      return mediaFileResponse(request, media.filePath, extname(media.fileName));
    }

    if (pathname === "/api/history/check") {
      method(request, "POST");
      const candidates = validateHistoryCheck(await jsonBody(request));
      for (const candidate of candidates) {
        if (typeof candidate !== "string" && candidate.filePath && history.isWhitelisted(candidate.filePath)) {
          logger.debug("history.whitelistSkipped", {
            fileName: displayFileName(candidate.fileName),
          });
        }
      }
      const matches = history.check(candidates);
      for (const match of matches) {
        logger.info("history.duplicate", {
          fileName: displayFileName(match.fileName),
          matchType: match.matchType,
          similarity: Number(match.similarity.toFixed(3)),
          duplicateOf: displayFileName(match.entry.fileName),
        });
      }
      return Response.json({ matches });
    }

    if (pathname === "/api/history") {
      method(request, "GET", "POST");
      if (request.method === "GET") {
        return Response.json({ entries: history.snapshot() });
      }
      const input = validateHistoryEntry(await jsonBody(request));
      const entry = await history.append(input);
      logger.info("history.playStarted", {
        source: entry.source,
        fileName: displayFileName(entry.fileName),
        ...(entry.duplicateOf
          ? { duplicateOf: displayFileName(entry.duplicateOf.fileName) }
          : {}),
        note: "浏览器报告播放已开始",
      });
      return Response.json({ entry });
    }

    if (pathname === "/api/settings") {
      method(request, "PATCH");
      const body = await jsonBody(request);
      let patch: SettingsPatch = {};
      const settings = await store.update((state) => {
        patch = validateSettingsPatch(body);
        state.settings = { ...state.settings, ...patch };
        return state.settings;
      });
      logSettingsUpdated(logger, patch);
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
      logger.info("import.started", { method: "upload", upload: entries.length });
      const result = await importer.importUploads(entries as File[]);
      logImportFinished(logger, "upload", result);
      return Response.json(result);
    }

    if (pathname === "/api/import/preview") {
      method(request, "POST");
      const input = validateImportPreview(await jsonBody(request));
      if (
        ("paths" in input || ("path" in input && input.directory !== true)) &&
        !sessionLibrary
      ) {
        throw new HttpError(403, "Direct path preview requires session library mode");
      }
      const candidates = await previewImportCandidates(input);
      const fileNames = [...new Set(candidates.map((candidate) => candidate.fileName))];
      const previewFields = {
        method: "folder" in input ? "scan" : "paths",
        candidates: candidates.length,
        fileNames: fileNames.length,
      };
      if (candidates.length > 0) logger.info("import.preview", previewFields);
      else logger.debug("import.preview", previewFields);
      return Response.json({ fileNames, candidates });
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
      logger.info("import.started", { method: "paths", paths: paths.length });
      const result = await importer.importPaths(paths);
      logImportFinished(logger, "paths", result);
      return Response.json(result);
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
      const directory = input.path.trim();
      logger.info("import.started", {
        method: "scan",
        directory: displayFileName(directory),
      });
      const result = await importer.scanDirectory(directory);
      logImportFinished(logger, "scan", result);
      return Response.json(result);
    }

    if (pathname === "/api/tracks/order") {
      method(request, "PUT");
      const body = await jsonBody(request);
      const orderedTracks = await store.update((state) => {
        const trackIds = validateTrackOrder(body, state.tracks);
        state.tracks = trackIds.map((id) => findTrack(state.tracks, id));
        return state.tracks;
      });
      logger.info("track.reordered", { tracks: orderedTracks.length });
      return Response.json(orderedTracks);
    }

    const trackId = routeId(pathname, "tracks");
    if (trackId !== null) {
      if (request.method === "PATCH") {
        const body = await jsonBody(request);
        let savedAnalysis: Track["analysis"] | undefined;
        const track = await store.update((state) => {
          const current = findTrack(state.tracks, trackId);
          const patch = validateTrackPatch(body);
          savedAnalysis = patch.analysis;
          Object.assign(current, patch);
          return current;
        });
        if (savedAnalysis) {
          const analysis = savedAnalysis;
          logger.info("analysis.saved", {
            trackId: track.id,
            fileName: displayFileName(track.originalName),
            algorithm: analysis.algorithm ?? "unspecified",
            effectiveEnd: analysis.effectiveEnd,
            integratedLufs: analysis.integratedLufs ?? null,
            loudnessGainDb: analysis.loudnessGainDb ?? null,
            truePeakDbtp: analysis.truePeakDbtp ?? null,
            ...(analysis.audioLogoStart !== undefined && analysis.audioLogoStart !== null
              ? { audioLogoStart: analysis.audioLogoStart }
              : {}),
            shortTermGainPoints: analysis.shortTermGain?.values.length ?? 0,
            ...(analysis.subsonicHighPassHz !== undefined && analysis.subsonicHighPassHz !== null
              ? { subsonicHighPassHz: analysis.subsonicHighPassHz }
              : {}),
          });
        }
        return Response.json(track);
      }
      if (request.method === "DELETE") {
        const track = findTrack(store.snapshot().tracks, trackId);
        await importer.deleteTrack(trackId);
        logger.info("track.deleted", {
          trackId,
          fileName: displayFileName(track.originalName),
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
      const startedAt = performance.now();
      const pathname = new URL(request.url).pathname;
      let failure: unknown;
      let response: Response;
      try {
        response = await route(request);
      } catch (error) {
        failure = error;
        response = errorResponse(error);
      }

      const fields = {
        method: request.method,
        path: pathname,
        status: response.status,
        durationMs: Math.round((performance.now() - startedAt) * 10) / 10,
      };
      if (response.status >= 400) {
        const message = failure !== undefined
          ? messageFromError(failure)
          : response.statusText || `HTTP ${response.status}`;
        const errorFields = { ...fields, message };
        if (response.status >= 500) {
          if (failure !== undefined && !(failure instanceof HttpError)) {
            logger.error("server.error", errorFields);
          } else {
            logger.error("http.request", errorFields);
          }
        } else {
          logger.warn("http.request", errorFields);
        }
      } else {
        // Successful requests are debug-only; media streaming and polling stay quiet by default.
        logger.debug("http.request", fields);
      }
      return response;
    },
  };
}
