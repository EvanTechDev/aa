import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import type { TemporaryMediaDescriptor } from "../shared/types.ts";
import { sha256FileOrNull } from "./content-hash.ts";
import { HttpError, messageFromError } from "./errors.ts";

export type TemporaryMedia = TemporaryMediaDescriptor;

const SUPPORTED_EXTENSIONS = new Set([
  ".mp3",
  ".wav",
  ".ogg",
  ".flac",
  ".m4a",
  ".aac",
  ".opus",
  ".mp4",
]);

export class TemporaryMediaStore {
  private readonly records = new Map<string, TemporaryMedia>();

  async open(filePath: string): Promise<TemporaryMedia> {
    if (typeof filePath !== "string" || filePath.trim() === "") {
      throw new HttpError(400, "File path must not be empty");
    }

    let canonicalPath: string;
    try {
      canonicalPath = await realpath(filePath);
      const info = await stat(canonicalPath);
      if (!info.isFile()) throw new HttpError(400, "Path is not a file");
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, `Cannot open media file: ${messageFromError(error)}`);
    }

    const extension = extname(canonicalPath).toLowerCase();
    if (!SUPPORTED_EXTENSIONS.has(extension)) {
      throw new HttpError(400, `Unsupported file extension: ${extension || "(none)"}`);
    }

    const record: TemporaryMedia = Object.freeze({
      id: randomUUID(),
      fileName: basename(canonicalPath),
      filePath: canonicalPath,
      contentHash: await sha256FileOrNull(canonicalPath),
    });
    this.records.set(record.id, record);
    return record;
  }

  get(id: string): TemporaryMedia | null {
    return this.records.get(id) ?? null;
  }
}
