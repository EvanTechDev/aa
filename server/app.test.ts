import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  AppState,
  ImportResult,
  Playlist,
  Schedule,
  Track,
} from "../shared/types.ts";
import { createApplication, type Application } from "./app.ts";

const temporaryDirectories: string[] = [];

async function makeApplication(options: {
  sessionLibrary?: boolean;
  decoderPath?: string;
} = {}): Promise<{
  root: string;
  app: Application;
}> {
  const root = await mkdtemp(join(import.meta.dir, ".tmp-app-"));
  temporaryDirectories.push(root);
  const app = await createApplication({
    dataDir: join(root, "data"),
    distDir: join(root, "dist"),
    toolsDir: join(root, "tools"),
    decoderPath: options.decoderPath ?? "",
    sessionLibrary: options.sessionLibrary,
  });
  return { root, app };
}

function request(path: string, init?: RequestInit): Request {
  return new Request(`http://radio.test${path}`, init);
}

function jsonRequest(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

async function upload(
  app: Application,
  name = "Artist - Song.mp3",
  bytes = new Uint8Array([0, 1, 2, 3, 4, 5]),
): Promise<ImportResult> {
  const form = new FormData();
  form.append("files", new File([bytes], name));
  const response = await app.fetch(request("/api/upload", { method: "POST", body: form }));
  expect(response.status).toBe(200);
  return await response.json() as ImportResult;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("HTTP API", () => {
  test("returns default state and validates settings", async () => {
    const { app } = await makeApplication();
    const stateResponse = await app.fetch(request("/api/state"));
    expect(stateResponse.status).toBe(200);
    const state = await stateResponse.json() as AppState;
    expect(state.settings.globalVolume).toBe(0.8);
    expect(state.settings.activePlaylistId).toBe("all");

    const updatedResponse = await app.fetch(
      request(
        "/api/settings",
        jsonRequest("PATCH", {
          globalVolume: 0.4,
          fadeInSeconds: 2,
          gapSeconds: 1,
          mode: "sequence",
          schedulingEnabled: false,
        }),
      ),
    );
    expect(updatedResponse.status).toBe(200);
    expect(app.store.snapshot().settings.globalVolume).toBe(0.4);
    expect(app.store.snapshot().settings.mode).toBe("sequence");

    const invalidResponse = await app.fetch(
      request("/api/settings", jsonRequest("PATCH", { globalVolume: 2 })),
    );
    expect(invalidResponse.status).toBe(400);
    expect(await invalidResponse.json()).toEqual({
      error: "globalVolume must be between 0 and 1",
    });
  });

  test("reports direct access capabilities and gates path imports", async () => {
    const { app } = await makeApplication();
    expect(await (await app.fetch(request("/api/capabilities"))).json()).toEqual({
      sessionLibrary: false,
      directFileAccess: false,
    });
    const forbidden = await app.fetch(
      request("/api/import/paths", jsonRequest("POST", { paths: ["/song.mp3"] })),
    );
    expect(forbidden.status).toBe(403);
    expect((await forbidden.json()).error).toContain("session library mode");

    const { app: sessionApp } = await makeApplication({ sessionLibrary: true });
    expect(await (await sessionApp.fetch(request("/api/capabilities"))).json()).toEqual({
      sessionLibrary: true,
      directFileAccess: true,
    });
    const empty = await sessionApp.fetch(
      request("/api/import/paths", jsonRequest("POST", { paths: [] })),
    );
    expect(empty.status).toBe(400);
    const invalid = await sessionApp.fetch(
      request("/api/import/paths", jsonRequest("POST", { paths: [""] })),
    );
    expect(invalid.status).toBe(400);
    const tooMany = await sessionApp.fetch(
      request(
        "/api/import/paths",
        jsonRequest("POST", { paths: Array.from({ length: 1_001 }, () => "/song.mp3") }),
      ),
    );
    expect(tooMany.status).toBe(400);
  });

  test("uploads audio, serves ranges, and updates track metadata", async () => {
    const { root, app } = await makeApplication();
    const result = await upload(app);
    expect(result.errors).toEqual([]);
    expect(result.imported).toHaveLength(1);
    const track = result.imported[0];
    expect(track.title).toBe("Song");
    expect(track.artist).toBe("Artist");
    expect(track.originalName).toBe("Artist - Song.mp3");
    expect(track.storedName).not.toBe(track.originalName);
    expect(track.format).toBe("mp3");

    const stored = await readFile(join(root, "data", "music", track.storedName));
    expect([...stored]).toEqual([0, 1, 2, 3, 4, 5]);

    const fullResponse = await app.fetch(request(`/api/media/${track.id}`));
    expect(fullResponse.status).toBe(200);
    expect(fullResponse.headers.get("content-type")).toBe("audio/mpeg");
    expect(fullResponse.headers.get("accept-ranges")).toBe("bytes");
    expect(fullResponse.headers.get("content-length")).toBe("6");

    const rangeResponse = await app.fetch(
      request(`/api/media/${track.id}`, { headers: { Range: "bytes=1-3" } }),
    );
    expect(rangeResponse.status).toBe(206);
    expect(rangeResponse.headers.get("content-range")).toBe("bytes 1-3/6");
    expect(rangeResponse.headers.get("content-length")).toBe("3");
    expect([...new Uint8Array(await rangeResponse.arrayBuffer())]).toEqual([1, 2, 3]);

    const suffixResponse = await app.fetch(
      request(`/api/media/${track.id}`, { headers: { Range: "bytes=-2" } }),
    );
    expect(suffixResponse.status).toBe(206);
    expect([...new Uint8Array(await suffixResponse.arrayBuffer())]).toEqual([4, 5]);

    const invalidRange = await app.fetch(
      request(`/api/media/${track.id}`, { headers: { Range: "bytes=20-" } }),
    );
    expect(invalidRange.status).toBe(416);
    expect(invalidRange.headers.get("content-range")).toBe("bytes */6");

    const patch = {
      title: "Edited",
      duration: 120,
      volume: 0.7,
      fadeInSeconds: 1,
      analysis: {
        effectiveEnd: 118,
        fadeOutSeconds: 3,
        trailingSilence: 1,
        endingRms: 0.02,
        reason: "natural",
        analyzedAt: new Date().toISOString(),
      },
    };
    const patchResponse = await app.fetch(
      request(`/api/tracks/${track.id}`, jsonRequest("PATCH", patch)),
    );
    expect(patchResponse.status).toBe(200);
    const patched = await patchResponse.json() as Track;
    expect(patched.title).toBe("Edited");
    expect(patched.analysis?.fadeOutSeconds).toBe(3);
  });

  test("reorders all tracks without changing track metadata", async () => {
    const { app } = await makeApplication();
    const first = (await upload(app, "Artist - First.mp3")).imported[0];
    const second = (await upload(app, "Artist - Second.mp3")).imported[0];
    const third = (await upload(app, "Artist - Third.mp3")).imported[0];
    const before = app.store.snapshot().tracks;

    const response = await app.fetch(
      request(
        "/api/tracks/order",
        jsonRequest("PUT", { trackIds: [third.id, first.id, second.id] }),
      ),
    );

    expect(response.status).toBe(200);
    const ordered = await response.json() as Track[];
    expect(ordered.map((track) => track.id)).toEqual([third.id, first.id, second.id]);
    expect(app.store.snapshot().tracks).toEqual([before[2], before[0], before[1]]);
  });

  test("rejects invalid full track orders without changing the library", async () => {
    const { app } = await makeApplication();
    const first = (await upload(app, "Artist - First.mp3")).imported[0];
    const second = (await upload(app, "Artist - Second.mp3")).imported[0];
    const third = (await upload(app, "Artist - Third.mp3")).imported[0];
    const before = app.store.snapshot().tracks;
    const invalidOrders: unknown[] = [
      first.id,
      [first.id, second.id],
      [first.id, first.id, third.id],
      [first.id, second.id, "missing"],
      [first.id, second.id, 3],
    ];

    for (const trackIds of invalidOrders) {
      const response = await app.fetch(
        request("/api/tracks/order", jsonRequest("PUT", { trackIds })),
      );
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBeTruthy();
      expect(app.store.snapshot().tracks).toEqual(before);
    }
  });

  test("imports local paths without copying, serves ranges, deduplicates, and preserves sources", async () => {
    const { root, app } = await makeApplication({ sessionLibrary: true });
    const sourceDirectory = join(root, "source");
    await mkdir(sourceDirectory, { recursive: true });
    const sourcePath = join(sourceDirectory, "Artist - Local.mp3");
    const sourceBytes = new Uint8Array([10, 11, 12, 13, 14, 15]);
    await writeFile(sourcePath, sourceBytes);

    const importResponse = await app.fetch(
      request(
        "/api/import/paths",
        jsonRequest("POST", {
          paths: [sourcePath, join(sourceDirectory, ".", "Artist - Local.mp3")],
        }),
      ),
    );
    expect(importResponse.status).toBe(200);
    const result = await importResponse.json() as ImportResult;
    expect(result.errors).toEqual([]);
    expect(result.imported).toHaveLength(1);
    expect(result.skipped).toEqual([sourcePath]);
    const track = result.imported[0];
    expect(track.source).toBe("local");
    expect(track.sourcePath).toBe(sourcePath);
    expect(track.storedName).toBe("Artist - Local.mp3");
    expect(await readdir(join(root, "data", "music"))).toEqual([]);

    const rangeResponse = await app.fetch(
      request(`/api/media/${track.id}`, { headers: { Range: "bytes=2-4" } }),
    );
    expect(rangeResponse.status).toBe(206);
    expect(rangeResponse.headers.get("content-type")).toBe("audio/mpeg");
    expect(rangeResponse.headers.get("content-range")).toBe("bytes 2-4/6");
    expect([...new Uint8Array(await rangeResponse.arrayBuffer())]).toEqual([12, 13, 14]);

    const deleteResponse = await app.fetch(
      request(`/api/tracks/${track.id}`, { method: "DELETE" }),
    );
    expect(deleteResponse.status).toBe(200);
    expect([...new Uint8Array(await readFile(sourcePath))]).toEqual([...sourceBytes]);
    expect((await app.fetch(request(`/api/media/${track.id}`))).status).toBe(404);
  });

  test("direct directory scans create local tracks without copying", async () => {
    const { root, app } = await makeApplication({ sessionLibrary: true });
    const nested = join(root, "source", "nested");
    await mkdir(nested, { recursive: true });
    const sourcePath = join(nested, "Band - Session.flac");
    await writeFile(sourcePath, new Uint8Array([5, 4, 3, 2]));
    await writeFile(join(nested, "notes.txt"), "not audio");

    const response = await app.fetch(
      request("/api/scan", jsonRequest("POST", { path: join(root, "source") })),
    );
    expect(response.status).toBe(200);
    const result = await response.json() as ImportResult;
    expect(result.errors).toEqual([]);
    expect(result.imported).toHaveLength(1);
    expect(result.imported[0].source).toBe("local");
    expect(result.imported[0].sourcePath).toBe(sourcePath);
    expect(result.imported[0].storedName).toBe("Band - Session.flac");
    expect(await readdir(join(root, "data", "music"))).toEqual([]);
    expect(await (await app.fetch(request(`/api/media/${result.imported[0].id}`))).arrayBuffer())
      .toEqual(new Uint8Array([5, 4, 3, 2]).buffer);
  });

  test("session application reopen clears library state but keeps settings", async () => {
    const { root, app } = await makeApplication({ sessionLibrary: true });
    const sourcePath = join(root, "Session.mp3");
    await writeFile(sourcePath, new Uint8Array([1, 2, 3]));
    const imported = await (await app.fetch(
      request("/api/import/paths", jsonRequest("POST", { paths: [sourcePath] })),
    )).json() as ImportResult;
    const track = imported.imported[0];
    const playlist = await (await app.fetch(
      request(
        "/api/playlists",
        jsonRequest("POST", { name: "Temporary", trackIds: [track.id] }),
      ),
    )).json() as Playlist;
    await app.fetch(
      request(
        "/api/schedules",
        jsonRequest("POST", {
          name: "Temporary schedule",
          playlistId: playlist.id,
          days: [1],
          start: "08:00",
          end: "09:00",
          enabled: true,
        }),
      ),
    );
    await app.fetch(
      request(
        "/api/settings",
        jsonRequest("PATCH", { globalVolume: 0.35, activePlaylistId: playlist.id }),
      ),
    );
    await writeFile(join(root, "data", "session-cache", "stale.mp3"), "stale");

    const reopened = await createApplication({
      dataDir: join(root, "data"),
      distDir: join(root, "dist"),
      toolsDir: join(root, "tools"),
      decoderPath: "",
      sessionLibrary: true,
    });
    const state = reopened.store.snapshot();
    expect(state.tracks).toEqual([]);
    expect(state.playlists).toEqual([]);
    expect(state.schedules).toEqual([]);
    expect(state.settings.globalVolume).toBe(0.35);
    expect(state.settings.activePlaylistId).toBe("all");
    expect(await readdir(join(root, "data", "session-cache"))).toEqual([]);

    const persisted = JSON.parse(
      await readFile(join(root, "data", "state.json"), "utf8"),
    ) as AppState;
    expect(persisted.tracks).toEqual([]);
    expect(persisted.playlists).toEqual([]);
    expect(persisted.schedules).toEqual([]);
    expect(persisted.settings.activePlaylistId).toBe("all");
  });

  test("manages playlists and schedules and removes deleted track references", async () => {
    const { app } = await makeApplication();
    const track = (await upload(app)).imported[0];
    const playlistResponse = await app.fetch(
      request(
        "/api/playlists",
        jsonRequest("POST", { name: "Daily", trackIds: [track.id] }),
      ),
    );
    expect(playlistResponse.status).toBe(201);
    const playlist = await playlistResponse.json() as Playlist;

    const scheduleResponse = await app.fetch(
      request(
        "/api/schedules",
        jsonRequest("POST", {
          name: "Overnight",
          playlistId: playlist.id,
          days: [5, 6],
          start: "23:00",
          end: "02:00",
          enabled: true,
        }),
      ),
    );
    expect(scheduleResponse.status).toBe(201);
    const schedule = await scheduleResponse.json() as Schedule;
    expect(schedule.start).toBe("23:00");

    const schedulePatch = await app.fetch(
      request(
        `/api/schedules/${schedule.id}`,
        jsonRequest("PATCH", { enabled: false, days: [0, 1, 2] }),
      ),
    );
    expect(schedulePatch.status).toBe(200);
    expect(app.store.snapshot().schedules[0].enabled).toBe(false);

    const deleteTrack = await app.fetch(
      request(`/api/tracks/${track.id}`, { method: "DELETE" }),
    );
    expect(deleteTrack.status).toBe(200);
    expect(app.store.snapshot().playlists[0].trackIds).toEqual([]);
    expect((await app.fetch(request(`/api/media/${track.id}`))).status).toBe(404);

    const deletePlaylist = await app.fetch(
      request(`/api/playlists/${playlist.id}`, { method: "DELETE" }),
    );
    expect(deletePlaylist.status).toBe(200);
    expect(app.store.snapshot().playlists).toEqual([]);
    expect(app.store.snapshot().schedules).toEqual([]);
  });

  test("recursively scans, deduplicates source paths, and preserves source files", async () => {
    const { root, app } = await makeApplication();
    const sourceDirectory = join(root, "source", "nested");
    await mkdir(sourceDirectory, { recursive: true });
    const sourcePath = join(sourceDirectory, "Band - Live.FLAC");
    const sourceBytes = new Uint8Array([9, 8, 7, 6]);
    await writeFile(sourcePath, sourceBytes);
    await writeFile(join(sourceDirectory, "notes.txt"), "not audio");

    const scan = () => app.fetch(
      request("/api/scan", jsonRequest("POST", { path: join(root, "source") })),
    );
    const firstResponse = await scan();
    expect(firstResponse.status).toBe(200);
    const first = await firstResponse.json() as ImportResult;
    expect(first.imported).toHaveLength(1);
    expect(first.imported[0].source).toBe("folder");
    expect(first.imported[0].sourcePath).toBe(sourcePath);

    const second = await (await scan()).json() as ImportResult;
    expect(second.imported).toHaveLength(0);
    expect(second.skipped).toEqual([sourcePath]);
    expect([...new Uint8Array(await readFile(sourcePath))]).toEqual([...sourceBytes]);

    await app.fetch(request(`/api/tracks/${first.imported[0].id}`, { method: "DELETE" }));
    expect([...new Uint8Array(await readFile(sourcePath))]).toEqual([...sourceBytes]);
  });

  test("reports unavailable KGM decoding without creating a track", async () => {
    const { root, app } = await makeApplication();
    const statusResponse = await app.fetch(request("/api/decoder"));
    expect(statusResponse.status).toBe(200);
    expect((await statusResponse.json()).available).toBe(false);

    const result = await upload(app, "encrypted.kgm", new Uint8Array([1, 2, 3]));
    expect(result.imported).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].message).toContain("decoder not found");
    expect(app.store.snapshot().tracks).toEqual([]);
    expect(await readdir(join(root, "data", "originals"))).toEqual([]);
  });

  test("decodes direct KGM imports into session cache without touching the source", async () => {
    const root = await mkdtemp(join(import.meta.dir, ".tmp-app-"));
    temporaryDirectories.push(root);
    const decoderPath = process.execPath;
    const app = await createApplication({
      dataDir: join(root, "data"),
      distDir: join(root, "dist"),
      toolsDir: join(root, "tools"),
      decoderPath,
      sessionLibrary: true,
    });
    const sourceDirectory = join(root, "source");
    await mkdir(sourceDirectory);
    const sourcePath = join(sourceDirectory, "encrypted.kgm");
    const sourceBytes = new TextEncoder().encode(
      'import { writeFileSync } from "node:fs";\n' +
      'writeFileSync(process.argv[1].replace(/\\.kgm$/i, ".mp3"), "decoded-audio");\n',
    );
    await writeFile(sourcePath, sourceBytes);

    const response = await app.fetch(
      request("/api/import/paths", jsonRequest("POST", { paths: [sourcePath] })),
    );
    expect(response.status).toBe(200);
    const result = await response.json() as ImportResult;
    expect(result.errors).toEqual([]);
    expect(result.imported).toHaveLength(1);
    const track = result.imported[0];
    expect(track.source).toBe("folder");
    expect(track.decodedFromKgm).toBe(true);
    expect(track.sourcePath).toBe(sourcePath);
    expect(track.storedName.endsWith(".mp3")).toBe(true);
    expect(await readdir(join(root, "data", "session-cache"))).toEqual([track.storedName]);
    expect(await readdir(join(root, "data", "music"))).toEqual([]);
    expect(await readdir(join(root, "data", "originals"))).toEqual([]);
    expect(await readdir(sourceDirectory)).toEqual(["encrypted.kgm"]);

    const media = await app.fetch(request(`/api/media/${track.id}`));
    expect(media.status).toBe(200);
    expect(media.headers.get("content-type")).toBe("audio/mpeg");
    expect(await media.text()).toBe("decoded-audio");

    const deleted = await app.fetch(
      request(`/api/tracks/${track.id}`, { method: "DELETE" }),
    );
    expect(deleted.status).toBe(200);
    expect(await readdir(join(root, "data", "session-cache"))).toEqual([]);
    expect([...new Uint8Array(await readFile(sourcePath))]).toEqual([...sourceBytes]);
  });

  test("serves dist assets and SPA fallback without allowing traversal", async () => {
    const { root, app } = await makeApplication();
    await mkdir(join(root, "dist", "assets"), { recursive: true });
    await writeFile(join(root, "dist", "index.html"), "<main>radio</main>");
    await writeFile(join(root, "dist", "assets", "app.js"), "console.log('radio')");
    await writeFile(join(root, "secret.txt"), "secret");

    expect(await (await app.fetch(request("/"))).text()).toBe("<main>radio</main>");
    expect(await (await app.fetch(request("/assets/app.js"))).text()).toContain("radio");
    expect(await (await app.fetch(request("/client/route"))).text()).toBe("<main>radio</main>");

    const traversal = await app.fetch(
      request("/%2e%2e%2f%2e%2e%2fsecret.txt"),
    );
    expect(traversal.status).toBe(400);
    expect(await traversal.text()).not.toContain("secret");
    expect((await app.fetch(request("/api/not-found"))).status).toBe(404);
  });
});
