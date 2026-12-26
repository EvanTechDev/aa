import type {
  HistoryCandidate,
  HistoryDuplicateMatch,
  PlayHistoryEntry,
  PlaySource,
} from "@shared/history";
import type {
  AppState,
  DecoderStatus,
  FadeAnalysis,
  ImportResult,
  Settings,
  TemporaryMediaDescriptor,
  Track,
} from "@shared/types";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: init?.body instanceof FormData
      ? init.headers
      : { "Content-Type": "application/json", ...init?.headers },
  });
  const contentType = response.headers.get("content-type") ?? "";
  const body = contentType.includes("application/json")
    ? await response.json()
    : await response.text();
  if (!response.ok) {
    const message = typeof body === "object" && body
      ? body.message ?? body.error ?? `请求失败（${response.status}）`
      : body || `请求失败（${response.status}）`;
    throw new Error(String(message));
  }
  return body as T;
}

export interface ImportPreviewResult {
  fileNames: string[];
  candidates: (HistoryCandidate & { contentHash: string | null })[];
}

export async function historyCandidateForUpload(file: File): Promise<HistoryCandidate> {
  try {
    if (!globalThis.crypto?.subtle) throw new Error("Web Crypto is unavailable");
    const bytes = await file.arrayBuffer();
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    const contentHash = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0")
    ).join("");
    return { fileName: file.name, contentHash };
  } catch {
    return { fileName: file.name, contentHash: null };
  }
}

async function recordHistory(input: HistoryCandidate & {
  filePath: string;
  source: PlaySource;
}): Promise<PlayHistoryEntry> {
  const response = await request<{ entry: PlayHistoryEntry }>("/api/history", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return response.entry;
}

export const api = {
  state: () => request<AppState>("/api/state"),
  decoder: () => request<DecoderStatus>("/api/decoder"),
  capabilities: () => request<{ sessionLibrary: boolean; directFileAccess: boolean }>("/api/capabilities"),
  openTemporary: (filePath: string) => request<TemporaryMediaDescriptor>("/api/temporary/open", {
    method: "POST",
    body: JSON.stringify({ filePath }),
  }),
  history: () => request<{ entries: PlayHistoryEntry[] }>("/api/history"),
  checkHistory: (candidates: readonly HistoryCandidate[]) => request<{ matches: HistoryDuplicateMatch[] }>("/api/history/check", {
    method: "POST",
    body: JSON.stringify({ candidates }),
  }),
  recordHistory,
  logPlayback: recordHistory,
  previewImport: (path: string, directory = false) => request<ImportPreviewResult>("/api/import/preview", {
    method: "POST",
    body: JSON.stringify({ path, directory }),
  }),
  previewImportPaths: (paths: string[]) => request<ImportPreviewResult>("/api/import/preview", {
    method: "POST",
    body: JSON.stringify({ paths }),
  }),
  importPaths: (paths: string[]) => request<ImportResult>("/api/import/paths", {
    method: "POST",
    body: JSON.stringify({ paths }),
  }),
  upload: (files: FileList | File[]) => {
    const form = new FormData();
    for (const file of files) form.append("files", file);
    return request<ImportResult>("/api/upload", { method: "POST", body: form });
  },
  scan: (path: string) => request<ImportResult>("/api/scan", {
    method: "POST",
    body: JSON.stringify({ path }),
  }),
  updateTrack: (id: string, patch: Partial<Pick<Track,
    "title" | "artist" | "duration" | "volume" | "fadeInSeconds" | "analysis"
  >>) => request(`/api/tracks/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  updateTrackOrder: (trackIds: string[]) => request<Track[]>("/api/tracks/order", {
    method: "PUT",
    body: JSON.stringify({ trackIds }),
  }),
  deleteTrack: (id: string) => request(`/api/tracks/${id}`, { method: "DELETE" }),
  saveAnalysis: (id: string, duration: number, analysis: FadeAnalysis) =>
    request(`/api/tracks/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ duration, analysis }),
    }),
  updateSettings: (patch: Partial<Settings>) => request("/api/settings", {
    method: "PATCH",
    body: JSON.stringify(patch),
  }),
};
