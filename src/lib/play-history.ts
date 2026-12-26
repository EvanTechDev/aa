import type {
  HistoryCandidate,
  HistoryDuplicateMatch,
  PlayHistoryEntry,
  PlaySource,
} from "@shared/history";
import type { Track } from "@shared/types";
import { api } from "@/lib/api";

export const HISTORY_CHECK_BATCH_SIZE = 100;

type HistoryChecker = (
  candidates: readonly HistoryCandidate[],
) => Promise<{ matches: HistoryDuplicateMatch[] }>;

export async function checkHistoryMatches(
  candidates: readonly (string | HistoryCandidate)[],
  check: HistoryChecker = api.checkHistory,
): Promise<HistoryDuplicateMatch[]> {
  const matches: HistoryDuplicateMatch[] = [];
  for (let index = 0; index < candidates.length; index += HISTORY_CHECK_BATCH_SIZE) {
    const batch = candidates
      .slice(index, index + HISTORY_CHECK_BATCH_SIZE)
      .map((candidate) => typeof candidate === "string"
        ? { fileName: candidate }
        : {
          fileName: candidate.fileName,
          filePath: candidate.filePath,
          contentHash: candidate.contentHash ?? null,
        });
    const result = await check(batch);
    matches.push(...result.matches);
  }
  return matches;
}

export function historyInputForTrack(track: Track): HistoryCandidate & {
  filePath: string;
  source: PlaySource;
} {
  return {
    fileName: track.originalName,
    filePath: track.sourcePath ?? track.originalName,
    source: "playlist",
    contentHash: track.contentHash ?? null,
  };
}

export function appendHistoryEntry(
  entries: readonly PlayHistoryEntry[],
  entry: PlayHistoryEntry,
): PlayHistoryEntry[] {
  return [...entries.filter((item) => item.id !== entry.id), entry].sort(
    (left, right) => Date.parse(left.startedAt) - Date.parse(right.startedAt),
  );
}
