export type PlaySource = "playlist" | "temporary";
export type HistoryMatchType = "name" | "hash";

export interface HistoryCandidate {
  fileName: string;
  filePath?: string;
  contentHash?: string | null;
}

export interface HistoryDuplicate {
  id: string;
  fileName: string;
  filePath: string;
  startedAt: string;
}

export interface PlayHistoryEntry {
  id: string;
  fileName: string;
  filePath: string;
  startedAt: string;
  source: PlaySource;
  contentHash?: string | null;
  duplicateOf: HistoryDuplicate | null;
}

export interface HistoryDuplicateMatch {
  fileName: string;
  entry: PlayHistoryEntry;
  similarity: number;
  matchType: HistoryMatchType;
}
