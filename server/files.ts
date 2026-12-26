import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Track } from "../shared/types.ts";
import { AUDIO_MIME_TYPES } from "./constants.ts";
import { HttpError } from "./errors.ts";
import { parseByteRange } from "./range.ts";

export function resolveInside(root: string, candidate: string): string {
  const absoluteRoot = resolve(root);
  const path = resolve(absoluteRoot, candidate);
  const relation = relative(absoluteRoot, path);
  if (
    relation === ".." ||
    relation.startsWith(`..${sep}`) ||
    isAbsolute(relation)
  ) {
    throw new HttpError(400, "Path traversal is not allowed");
  }
  return path;
}

function insideRealRoot(root: string, candidate: string): boolean {
  const relation = relative(root, candidate);
  return !(
    relation === ".." ||
    relation.startsWith(`..${sep}`) ||
    isAbsolute(relation)
  );
}

async function fileStat(path: string) {
  try {
    const info = await stat(path);
    return info.isFile() ? info : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function mediaResponse(
  request: Request,
  track: Track,
  musicDir: string,
): Promise<Response> {
  let path: string;
  if (track.source === "local") {
    if (
      track.sourcePath === undefined ||
      !isAbsolute(track.sourcePath) ||
      track.sourcePath.includes("\0")
    ) {
      throw new HttpError(404, "Media file not found");
    }
    path = track.sourcePath;
  } else {
    path = resolveInside(musicDir, track.storedName);
  }
  return mediaFileResponse(request, path, `.${track.format.toLowerCase()}`);
}

export async function mediaFileResponse(
  request: Request,
  path: string,
  extension: string,
): Promise<Response> {
  const info = await fileStat(path);
  if (!info) throw new HttpError(404, "Media file not found");

  const file = Bun.file(path);
  const contentType = AUDIO_MIME_TYPES[extension.toLowerCase()] ?? "application/octet-stream";
  const baseHeaders: Record<string, string> = {
    "Accept-Ranges": "bytes",
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
  };
  const range = parseByteRange(request.headers.get("range"), info.size);

  if (range.kind === "invalid") {
    throw new HttpError(400, "Invalid Range header", { "Accept-Ranges": "bytes" });
  }
  if (range.kind === "unsatisfiable") {
    throw new HttpError(416, "Requested range is not satisfiable", {
      "Accept-Ranges": "bytes",
      "Content-Range": `bytes */${info.size}`,
    });
  }

  if (range.kind === "range") {
    const { start, end } = range.range;
    const headers = {
      ...baseHeaders,
      "Content-Length": String(end - start + 1),
      "Content-Range": `bytes ${start}-${end}/${info.size}`,
    };
    return new Response(
      request.method === "HEAD" ? null : file.slice(start, end + 1),
      { status: 206, headers },
    );
  }

  return new Response(request.method === "HEAD" ? null : file, {
    headers: { ...baseHeaders, "Content-Length": String(info.size) },
  });
}

async function realFile(path: string): Promise<{ path: string; size: number } | null> {
  try {
    const canonicalPath = await realpath(path);
    const info = await stat(canonicalPath);
    return info.isFile() ? { path: canonicalPath, size: info.size } : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function fileResponse(
  request: Request,
  file: { path: string; size: number },
): Response {
  if (request.method === "HEAD") {
    return new Response(null, {
      headers: {
        "Content-Type": Bun.file(file.path).type,
        "Content-Length": String(file.size),
      },
    });
  }
  return new Response(Bun.file(file.path));
}

export async function staticResponse(
  request: Request,
  distDir: string,
): Promise<Response | null> {
  const index = await realFile(resolveInside(distDir, "index.html"));
  if (!index) return null;

  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(request.url).pathname);
  } catch {
    throw new HttpError(400, "Invalid URL encoding");
  }
  if (pathname.includes("\0") || pathname.includes("\\")) {
    throw new HttpError(400, "Invalid static file path");
  }

  const canonicalRoot = await realpath(distDir);
  const candidate = resolveInside(distDir, `.${pathname}`);
  const requestedFile = await realFile(candidate);
  if (
    requestedFile &&
    insideRealRoot(canonicalRoot, requestedFile.path)
  ) {
    return fileResponse(request, requestedFile);
  }

  if (!insideRealRoot(canonicalRoot, index.path)) {
    throw new HttpError(500, "Invalid static index path");
  }
  return fileResponse(request, index);
}
