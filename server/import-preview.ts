import { readdir, realpath, stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import type { HistoryCandidate } from "../shared/history.ts";
import { MAX_IMPORT_PATHS, SUPPORTED_EXTENSIONS } from "./constants.ts";
import { sha256FileOrNull } from "./content-hash.ts";
import { HttpError, messageFromError } from "./errors.ts";

const PREVIEW_SUPPORTED_EXTENSIONS = new Set(
  [...SUPPORTED_EXTENSIONS].filter((extension) => extension !== ".kgm"),
);

export type ImportPreviewInput =
  | { path: string; directory?: boolean }
  | { paths: string[] }
  | { folder: string };

export function validateImportPreview(input: unknown): ImportPreviewInput {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new HttpError(400, "JSON body must be an object");
  }
  const body = input as Record<string, unknown>;
  if ("path" in body) {
    if (Object.keys(body).some((key) => key !== "path" && key !== "directory")) {
      throw new HttpError(400, "Preview body must contain only path and directory");
    }
    if (typeof body.path !== "string" || body.path.trim() === "") {
      throw new HttpError(400, "path must be a non-empty string");
    }
    if (body.directory !== undefined && typeof body.directory !== "boolean") {
      throw new HttpError(400, "directory must be a boolean");
    }
    return { path: body.path.trim(), directory: body.directory === true };
  }
  if (Object.keys(body).some((key) => key !== "paths" && key !== "folder")) {
    throw new HttpError(400, "Preview body must contain only paths or folder");
  }
  const hasPaths = "paths" in body;
  const hasFolder = "folder" in body;
  if (hasPaths === hasFolder) {
    throw new HttpError(400, "Preview body must contain exactly one of paths or folder");
  }

  if (hasFolder) {
    if (typeof body.folder !== "string" || body.folder.trim() === "") {
      throw new HttpError(400, "folder must be a non-empty string");
    }
    return { folder: body.folder.trim() };
  }

  if (!Array.isArray(body.paths) || body.paths.length === 0) {
    throw new HttpError(400, "paths must be a non-empty array");
  }
  if (body.paths.length > MAX_IMPORT_PATHS) {
    throw new HttpError(
      400,
      `paths must contain no more than ${MAX_IMPORT_PATHS} entries`,
    );
  }
  const paths = body.paths.map((path) => {
    if (typeof path !== "string" || path.trim() === "") {
      throw new HttpError(400, "paths must contain only non-empty strings");
    }
    return path.trim();
  });
  return { paths };
}

export interface ImportPreviewCandidate extends HistoryCandidate {
  contentHash: string | null;
}

export async function previewImportCandidates(
  input: ImportPreviewInput,
): Promise<ImportPreviewCandidate[]> {
  const candidates: ImportPreviewCandidate[] = [];
  const seenPaths = new Set<string>();

  async function add(path: string, fileName: string): Promise<void> {
    if (seenPaths.has(path)) return;
    seenPaths.add(path);
    candidates.push({
      fileName,
      filePath: path,
      contentHash: await sha256FileOrNull(path),
    });
  }

  async function walk(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
      } else if (
        entry.isFile() &&
        PREVIEW_SUPPORTED_EXTENSIONS.has(extname(entry.name).toLowerCase())
      ) {
        await add(path, entry.name);
      }
    }
  }

  const roots = "path" in input
    ? [{ path: input.path, directoryOnly: input.directory === true }]
    : "folder" in input
      ? [{ path: input.folder, directoryOnly: true }]
      : input.paths.map((path) => ({ path, directoryOnly: false }));

  for (const root of roots) {
    try {
      const canonicalPath = await realpath(resolve(root.path));
      const info = await stat(canonicalPath);
      if (root.directoryOnly && !info.isDirectory()) {
        throw new Error("Path is not a directory");
      }
      if (info.isDirectory()) {
        await walk(canonicalPath);
      } else if (info.isFile()) {
        if (PREVIEW_SUPPORTED_EXTENSIONS.has(extname(canonicalPath).toLowerCase())) {
          await add(canonicalPath, basename(canonicalPath));
        }
      } else {
        throw new Error("Path is not a file or directory");
      }
    } catch (error) {
      throw new HttpError(
        400,
        `Cannot preview ${root.directoryOnly ? "folder" : "path"} ${root.path}: ${messageFromError(error)}`,
      );
    }
  }

  return candidates.sort((left, right) => {
    const byName = left.fileName < right.fileName ? -1 : left.fileName > right.fileName ? 1 : 0;
    if (byName !== 0) return byName;
    return (left.contentHash ?? "").localeCompare(right.contentHash ?? "");
  });
}
