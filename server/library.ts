import { randomUUID } from "node:crypto";
import {
  constants as fsConstants,
  copyFile,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import {
  basename,
  extname,
  join,
  normalize,
  parse,
  resolve,
} from "node:path";
import type {
  AppState,
  ImportResult,
  Track,
} from "../shared/types.ts";
import {
  MAX_IMPORT_PATHS,
  MAX_UPLOAD_FILE_BYTES,
  SUPPORTED_EXTENSIONS,
} from "./constants.ts";
import { sha256FileOrNull } from "./content-hash.ts";
import { HttpError, messageFromError } from "./errors.ts";
import { resolveInside } from "./files.ts";
import {
  decodedFileCandidates,
  type KgmDecoder,
} from "./kgm.ts";
import { StateStore } from "./store.ts";
import { parseAudioFileName } from "./validation.ts";

interface ImportDirectories {
  musicDir: string;
  originalsDir: string;
  sessionCacheDir?: string;
}

interface SourceFile {
  path: string;
  originalName: string;
}

interface CollectedFiles {
  files: SourceFile[];
  errors: ImportResult["errors"];
}

function emptyResult(): ImportResult {
  return { imported: [], skipped: [], errors: [] };
}

export function normalizeSourcePath(path: string): string {
  return normalize(resolve(path));
}

export function sourcePathKey(
  path: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const normalized = normalizeSourcePath(path);
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

function uploadDisplayName(name: string): string {
  const base = basename(name.replaceAll("\\", "/"))
    .replace(/[\x00-\x1f\x7f]/g, "")
    .trim();
  return base || "untitled";
}

function trackFromFile(
  originalName: string,
  storedName: string,
  extension: string,
  size: number,
  source: Track["source"],
  sourcePath: string | undefined,
  decodedFromKgm: boolean,
  contentHash: string | null,
): Track {
  const metadata = parseAudioFileName(originalName);
  return {
    id: randomUUID(),
    ...metadata,
    originalName,
    storedName,
    format: extension.slice(1).toLowerCase(),
    size,
    source,
    ...(sourcePath === undefined ? {} : { sourcePath }),
    decodedFromKgm,
    contentHash,
    addedAt: new Date().toISOString(),
    duration: null,
    volume: null,
    fadeInSeconds: null,
    analysis: null,
  };
}

async function removePaths(paths: Iterable<string>): Promise<void> {
  await Promise.allSettled(
    [...paths].map((path) => rm(path, { force: true })),
  );
}

async function collectFiles(root: string): Promise<CollectedFiles> {
  const files: SourceFile[] = [];
  const errors: ImportResult["errors"] = [];

  async function walk(directory: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      errors.push({ name: directory, message: messageFromError(error) });
      return;
    }

    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await walk(path);
      } else if (entry.isFile() && SUPPORTED_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        files.push({ path, originalName: entry.name });
      }
    }
  }

  await walk(root);
  return { files, errors };
}

export class LibraryImporter {
  constructor(
    private readonly store: StateStore,
    private readonly decoder: KgmDecoder,
    private readonly directories: ImportDirectories,
    private readonly direct = false,
  ) {}

  async initialize(): Promise<void> {
    if (this.direct) {
      await rm(this.sessionCacheDir(), { recursive: true, force: true });
      await mkdir(this.sessionCacheDir(), { recursive: true });
    }
    await Promise.all([
      mkdir(this.directories.musicDir, { recursive: true }),
      mkdir(this.directories.originalsDir, { recursive: true }),
    ]);
  }

  async importUploads(files: File[]): Promise<ImportResult> {
    if (files.length === 0) throw new HttpError(400, "No files were uploaded");
    return this.runImport(async (state, result, created) => {
      for (const file of files) {
        const originalName = uploadDisplayName(file.name);
        try {
          if (file.size > MAX_UPLOAD_FILE_BYTES) {
            throw new Error("File exceeds the 200 MiB per-file upload limit");
          }
          if (file.size === 0) throw new Error("File is empty");
          const track = await this.importOne(
            state,
            originalName,
            "upload",
            undefined,
            async (destination) => {
              await Bun.write(destination, file);
            },
            created,
          );
          result.imported.push(track);
        } catch (error) {
          result.errors.push({ name: originalName, message: messageFromError(error) });
        }
      }
      return result;
    });
  }

  async importPaths(paths: string[]): Promise<ImportResult> {
    if (!this.direct) {
      throw new HttpError(403, "Direct path import requires session library mode");
    }
    if (paths.length === 0) throw new HttpError(400, "No paths were provided");
    if (paths.length > MAX_IMPORT_PATHS) {
      throw new HttpError(400, `No more than ${MAX_IMPORT_PATHS} paths can be imported at once`);
    }

    return this.runImport(async (state, result, created) => {
      for (const path of paths) {
        await this.importDirectSource(
          state,
          { path, originalName: basename(path) },
          result,
          created,
        );
      }
      return result;
    });
  }

  async scanDirectory(inputPath: string): Promise<ImportResult> {
    let root: string;
    try {
      root = await realpath(resolve(inputPath));
      const info = await stat(root);
      if (!info.isDirectory()) throw new Error("Path is not a directory");
    } catch (error) {
      throw new HttpError(400, `Cannot scan directory: ${messageFromError(error)}`);
    }

    const collected = await collectFiles(root);
    if (this.direct) {
      return this.runImport(async (state, result, created) => {
        result.errors.push(...collected.errors);
        for (const source of collected.files) {
          await this.importDirectSource(state, source, result, created);
        }
        return result;
      });
    }

    return this.runImport(async (state, result, created) => {
      result.errors.push(...collected.errors);
      for (const source of collected.files) {
        let canonicalSource = source.path;
        try {
          canonicalSource = normalizeSourcePath(await realpath(source.path));
          if (
            state.tracks.some(
              (track) =>
                track.sourcePath !== undefined &&
                sourcePathKey(track.sourcePath) === sourcePathKey(canonicalSource),
            )
          ) {
            result.skipped.push(canonicalSource);
            continue;
          }

          const track = await this.importOne(
            state,
            source.originalName,
            "folder",
            canonicalSource,
            async (destination) => {
              await copyFile(source.path, destination, fsConstants.COPYFILE_EXCL);
            },
            created,
          );
          result.imported.push(track);
        } catch (error) {
          result.errors.push({
            name: canonicalSource,
            message: messageFromError(error),
          });
        }
      }
      return result;
    });
  }

  async deleteTrack(id: string): Promise<void> {
    const track = this.store.snapshot().tracks.find((item) => item.id === id);
    if (!track) throw new HttpError(404, "Track not found");
    let pathsToRemove: string[] = [];
    if (this.direct && track.source === "folder" && track.decodedFromKgm) {
      pathsToRemove = [resolveInside(this.sessionCacheDir(), track.storedName)];
    } else if (track.source !== "local") {
      const mediaPath = resolveInside(this.directories.musicDir, track.storedName);
      const originalPath = track.decodedFromKgm
        ? resolveInside(
            this.directories.originalsDir,
            `${parse(track.storedName).name}.kgm`,
          )
        : null;
      pathsToRemove = originalPath ? [mediaPath, originalPath] : [mediaPath];
    }

    await this.store.update((state) => {
      const current = state.tracks.find((item) => item.id === id);
      if (!current) throw new HttpError(404, "Track not found");
      state.tracks = state.tracks.filter((item) => item.id !== id);
    });
    await removePaths(pathsToRemove);
  }

  private async runImport(
    operation: (
      state: AppState,
      result: ImportResult,
      created: Set<string>,
    ) => Promise<ImportResult>,
  ): Promise<ImportResult> {
    const created = new Set<string>();
    try {
      return await this.store.update((state) =>
        operation(state, emptyResult(), created)
      );
    } catch (error) {
      await removePaths(created);
      throw error;
    }
  }

  private sessionCacheDir(): string {
    return this.directories.sessionCacheDir ??
      resolve(this.directories.musicDir, "..", "session-cache");
  }

  private async importDirectSource(
    state: AppState,
    source: SourceFile,
    result: ImportResult,
    created: Set<string>,
  ): Promise<void> {
    let canonicalSource = source.path;
    try {
      if (source.path.trim() === "") throw new Error("Path must not be empty");
      canonicalSource = normalizeSourcePath(await realpath(resolve(source.path.trim())));
      if (
        state.tracks.some(
          (track) =>
            track.sourcePath !== undefined &&
            sourcePathKey(track.sourcePath) === sourcePathKey(canonicalSource),
        )
      ) {
        result.skipped.push(canonicalSource);
        return;
      }

      const track = await this.importDirectOne(state, canonicalSource, created);
      result.imported.push(track);
    } catch (error) {
      result.errors.push({
        name: canonicalSource || "(empty path)",
        message: messageFromError(error),
      });
    }
  }

  private async importDirectOne(
    state: AppState,
    sourcePath: string,
    created: Set<string>,
  ): Promise<Track> {
    const info = await stat(sourcePath);
    if (!info.isFile()) throw new Error("Path is not a file");
    const originalName = basename(sourcePath);
    const extension = extname(originalName).toLowerCase();
    if (!SUPPORTED_EXTENSIONS.has(extension)) {
      throw new Error(`Unsupported file extension: ${extension || "(none)"}`);
    }

    if (extension !== ".kgm") {
      if (info.size === 0) throw new Error("File is empty");
      const track = trackFromFile(
        originalName,
        originalName,
        extension,
        info.size,
        "local",
        sourcePath,
        false,
        await sha256FileOrNull(sourcePath),
      );
      state.tracks.push(track);
      return track;
    }

    const storageName = `${randomUUID()}${extension}`;
    const stagedPath = join(this.sessionCacheDir(), storageName);
    let mediaPath: string | null = null;
    try {
      await copyFile(sourcePath, stagedPath, fsConstants.COPYFILE_EXCL);
      created.add(stagedPath);
      const decoded = await this.decoder.decode(stagedPath, originalName);
      created.add(decoded.path);
      mediaPath = join(
        this.sessionCacheDir(),
        `${parse(storageName).name}${decoded.extension}`,
      );
      await rename(decoded.path, mediaPath);
      created.add(mediaPath);
      const decodedInfo = await stat(mediaPath);
      const track = trackFromFile(
        originalName,
        basename(mediaPath),
        decoded.extension,
        decodedInfo.size,
        "folder",
        sourcePath,
        true,
        await sha256FileOrNull(stagedPath),
      );
      await rm(stagedPath, { force: true });
      state.tracks.push(track);
      return track;
    } catch (error) {
      await removePaths([
        stagedPath,
        ...(mediaPath ? [mediaPath] : []),
        ...decodedFileCandidates(stagedPath),
      ]);
      throw error;
    }
  }

  private async importOne(
    state: AppState,
    originalName: string,
    source: Track["source"],
    sourcePath: string | undefined,
    stage: (destination: string) => Promise<void>,
    created: Set<string>,
  ): Promise<Track> {
    const extension = extname(originalName).toLowerCase();
    if (!SUPPORTED_EXTENSIONS.has(extension)) {
      throw new Error(`Unsupported file extension: ${extension || "(none)"}`);
    }

    const storageName = `${randomUUID()}${extension}`;
    if (extension === ".kgm") {
      const originalPath = join(this.directories.originalsDir, storageName);
      let mediaPath: string | null = null;
      try {
        await stage(originalPath);
        created.add(originalPath);
        const decoded = await this.decoder.decode(originalPath, originalName);
        created.add(decoded.path);
        mediaPath = join(
          this.directories.musicDir,
          `${parse(storageName).name}${decoded.extension}`,
        );
        await rename(decoded.path, mediaPath);
        created.add(mediaPath);
        const info = await stat(mediaPath);
        const track = trackFromFile(
          originalName,
          basename(mediaPath),
          decoded.extension,
          info.size,
          source,
          sourcePath,
          true,
          await sha256FileOrNull(originalPath),
        );
        state.tracks.push(track);
        return track;
      } catch (error) {
        await removePaths([
          originalPath,
          ...(mediaPath ? [mediaPath] : []),
          ...decodedFileCandidates(originalPath),
        ]);
        throw error;
      }
    }

    const mediaPath = join(this.directories.musicDir, storageName);
    try {
      await stage(mediaPath);
      created.add(mediaPath);
      const info = await stat(mediaPath);
      if (info.size === 0) throw new Error("File is empty");
      const track = trackFromFile(
        originalName,
        storageName,
        extension,
        info.size,
        source,
        sourcePath,
        false,
        await sha256FileOrNull(mediaPath),
      );
      state.tracks.push(track);
      return track;
    } catch (error) {
      await removePaths([mediaPath]);
      throw error;
    }
  }
}
