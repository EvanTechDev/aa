import type {
  AppState,
  DecoderStatus,
  FadeAnalysis,
  ImportResult,
  Playlist,
  Schedule,
  Settings,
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

export const api = {
  state: () => request<AppState>("/api/state"),
  decoder: () => request<DecoderStatus>("/api/decoder"),
  capabilities: () => request<{ sessionLibrary: boolean; directFileAccess: boolean }>("/api/capabilities"),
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
  createPlaylist: (name: string) => request<Playlist>("/api/playlists", {
    method: "POST",
    body: JSON.stringify({ name, trackIds: [] }),
  }),
  updatePlaylist: (id: string, patch: Partial<Pick<Playlist, "name" | "trackIds">>) =>
    request(`/api/playlists/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deletePlaylist: (id: string) => request(`/api/playlists/${id}`, { method: "DELETE" }),
  createSchedule: (schedule: Omit<Schedule, "id">) => request<Schedule>("/api/schedules", {
    method: "POST",
    body: JSON.stringify(schedule),
  }),
  updateSchedule: (id: string, patch: Partial<Omit<Schedule, "id">>) =>
    request(`/api/schedules/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteSchedule: (id: string) => request(`/api/schedules/${id}`, { method: "DELETE" }),
};
