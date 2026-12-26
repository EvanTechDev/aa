import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  HistoryCandidate,
  HistoryDuplicateMatch,
  PlayHistoryEntry,
  PlaySource,
} from "../shared/history.ts";
import { isContentHash } from "./content-hash.ts";
import { isFilePathWhitelisted } from "./path-whitelist.ts";

export const HISTORY_MATCH_THRESHOLD = 0.82;

export interface PlayHistoryInput extends HistoryCandidate {
  filePath: string;
  source: PlaySource;
}

export function normalizeHistoryFileName(fileName: string): string {
  const baseName = fileName.split(/[\\/]/).pop() ?? "";
  const withoutExtension = baseName.replace(/\.[^.]+$/, "");
  const normalized = withoutExtension.normalize("NFKC").toLowerCase().trim();
  const withoutTrackNumber = normalized
    .replace(/^(?:\[\s*\d{1,3}\s*\]|\(\s*\d{1,3}\s*\)|\d{1,3})(?:\s*[.、)）_-]\s*|\s+)+/u, "")
    .replace(/^\d{2}(?=[\u3400-\u9fff])/u, "");
  return withoutTrackNumber.replace(/[\p{P}\p{S}\s_]+/gu, "");
}

function bigramDice(left: string, right: string): number {
  if (left === right) return 1;
  if (left.length < 2 || right.length < 2) return 0;

  const rightBigrams = new Map<string, number>();
  for (let index = 0; index < right.length - 1; index += 1) {
    const bigram = right.slice(index, index + 2);
    rightBigrams.set(bigram, (rightBigrams.get(bigram) ?? 0) + 1);
  }

  let shared = 0;
  for (let index = 0; index < left.length - 1; index += 1) {
    const bigram = left.slice(index, index + 2);
    const count = rightBigrams.get(bigram) ?? 0;
    if (count > 0) {
      shared += 1;
      rightBigrams.set(bigram, count - 1);
    }
  }
  return (2 * shared) / (left.length + right.length - 2);
}

function hasReversedTitleAndArtist(left: string, right: string): boolean {
  if (left.length !== right.length || left.length < 4) return false;
  for (let split = 2; split <= left.length - 2; split += 1) {
    if (right === left.slice(split) + left.slice(0, split)) return true;
  }
  return false;
}

export function historyNameSimilarity(leftFileName: string, rightFileName: string): number {
  const left = normalizeHistoryFileName(leftFileName);
  const right = normalizeHistoryFileName(rightFileName);
  if (left.length === 0 || right.length === 0) return 0;
  if (left === right) return 1;
  if (hasReversedTitleAndArtist(left, right)) return 1;

  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;
  if (shorter.length >= 2 && longer.includes(shorter)) {
    const extraLength = longer.length - shorter.length;
    const coverage = shorter.length / longer.length;
    if (coverage >= 1 / 3 && (extraLength >= 2 || shorter.length >= 4)) {
      return 0.9 + 0.09 * coverage;
    }
  }

  return bigramDice(left, right);
}

export function startOfLocalWeek(now: Date): Date {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const daysSinceMonday = (start.getDay() + 6) % 7;
  start.setDate(start.getDate() - daysSinceMonday);
  return start;
}

export function isInCurrentLocalWeek(startedAt: string, now: Date): boolean {
  const timestamp = Date.parse(startedAt);
  if (!Number.isFinite(timestamp)) return false;
  return timestamp >= startOfLocalWeek(now).getTime() && timestamp <= now.getTime();
}

export function findBestHistoryMatch(
  input: string | HistoryCandidate,
  entries: readonly PlayHistoryEntry[],
  now = new Date(),
): HistoryDuplicateMatch | null {
  const candidate = typeof input === "string" ? { fileName: input } : input;
  let bestNameMatch: HistoryDuplicateMatch | null = null;
  for (const entry of entries) {
    if (!isInCurrentLocalWeek(entry.startedAt, now)) continue;
    const similarity = historyNameSimilarity(candidate.fileName, entry.fileName);
    if (similarity < HISTORY_MATCH_THRESHOLD) continue;
    if (
      bestNameMatch === null ||
      similarity > bestNameMatch.similarity ||
      (similarity === bestNameMatch.similarity && entry.startedAt < bestNameMatch.entry.startedAt)
    ) {
      bestNameMatch = {
        fileName: candidate.fileName,
        entry,
        similarity,
        matchType: "name",
      };
    }
  }
  if (bestNameMatch !== null || !isContentHash(candidate.contentHash)) {
    return bestNameMatch;
  }

  let bestHashMatch: HistoryDuplicateMatch | null = null;
  for (const entry of entries) {
    if (
      !isInCurrentLocalWeek(entry.startedAt, now) ||
      !isContentHash(entry.contentHash) ||
      entry.contentHash !== candidate.contentHash
    ) {
      continue;
    }
    if (bestHashMatch === null || entry.startedAt < bestHashMatch.entry.startedAt) {
      bestHashMatch = {
        fileName: candidate.fileName,
        entry,
        similarity: 1,
        matchType: "hash",
      };
    }
  }
  return bestHashMatch;
}

interface ParsedHistory {
  entries: PlayHistoryEntry[];
  whitelist: string[];
  shouldPersist: boolean;
}

function parseHistory(input: string, historyPath: string): ParsedHistory {
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to parse ${historyPath}: ${message}`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid history file: expected an object");
  }
  const body = value as Record<string, unknown>;
  if (!Array.isArray(body.entries)) {
    throw new Error("Invalid history file: entries must be an array");
  }
  const whitelist = Array.isArray(body.whitelist)
    ? body.whitelist.filter((folder): folder is string => typeof folder === "string")
    : [];
  return {
    entries: structuredClone(body.entries) as PlayHistoryEntry[],
    whitelist,
    shouldPersist: !Array.isArray(body.whitelist) || whitelist.length !== body.whitelist.length,
  };
}

export class PlayHistoryStore {
  readonly historyPath: string;
  private entries: PlayHistoryEntry[];
  private queue: Promise<void> = Promise.resolve();

  private constructor(
    readonly dataDir: string,
    entries: PlayHistoryEntry[],
    private readonly whitelist: string[],
    private readonly now: () => Date,
  ) {
    this.historyPath = join(dataDir, "history.json");
    this.entries = entries;
  }

  static async open(dataDir: string, now: () => Date = () => new Date()): Promise<PlayHistoryStore> {
    await mkdir(dataDir, { recursive: true });
    const historyPath = join(dataDir, "history.json");
    let parsed: ParsedHistory;
    try {
      parsed = parseHistory(await readFile(historyPath, "utf8"), historyPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      parsed = { entries: [], whitelist: [], shouldPersist: false };
    }
    const store = new PlayHistoryStore(dataDir, parsed.entries, parsed.whitelist, now);
    if (parsed.shouldPersist) await store.persist(parsed.entries);
    return store;
  }

  snapshot(): PlayHistoryEntry[] {
    return structuredClone(this.entries).sort(
      (left, right) => Date.parse(left.startedAt) - Date.parse(right.startedAt),
    );
  }

  summary(): { entries: number; whitelistFolders: number } {
    return { entries: this.entries.length, whitelistFolders: this.whitelist.length };
  }

  isWhitelisted(filePath: unknown): boolean {
    return isFilePathWhitelisted(filePath, this.whitelist);
  }

  check(candidates: readonly (string | HistoryCandidate)[]): HistoryDuplicateMatch[] {
    const now = this.now();
    const matches: HistoryDuplicateMatch[] = [];
    for (const candidate of candidates) {
      if (
        typeof candidate !== "string" &&
        this.isWhitelisted(candidate.filePath)
      ) {
        continue;
      }
      const match = findBestHistoryMatch(candidate, this.entries, now);
      if (match !== null) matches.push(match);
    }
    return matches;
  }

  append(input: PlayHistoryInput): Promise<PlayHistoryEntry> {
    const startedDate = this.now();
    const id = randomUUID();
    const operation = this.queue.then(async () => {
      const match = this.isWhitelisted(input.filePath)
        ? null
        : findBestHistoryMatch(input, this.entries, startedDate);
      const entry: PlayHistoryEntry = {
        id,
        fileName: input.fileName,
        filePath: input.filePath,
        startedAt: startedDate.toISOString(),
        source: input.source,
        contentHash: input.contentHash ?? null,
        duplicateOf: match === null
          ? null
          : {
              id: match.entry.id,
              fileName: match.entry.fileName,
              filePath: match.entry.filePath,
              startedAt: match.entry.startedAt,
            },
      };
      const nextEntries = [...this.entries, entry];
      await this.persist(nextEntries);
      this.entries = nextEntries;
      return structuredClone(entry);
    });

    this.queue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async persist(entries: PlayHistoryEntry[]): Promise<void> {
    const temporaryPath = join(this.dataDir, `.history-${randomUUID()}.tmp`);
    try {
      await writeFile(
        temporaryPath,
        `${JSON.stringify({ entries, whitelist: this.whitelist }, null, 2)}\n`,
        "utf8",
      );
      await rename(temporaryPath, this.historyPath);
    } finally {
      await rm(temporaryPath, { force: true });
    }
  }
}
