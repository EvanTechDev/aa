import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { HistoryDuplicateMatch, PlayHistoryEntry } from "../shared/history.ts";
import type { AppState, ImportResult, Track } from "../shared/types.ts";
import { createApplication, type Application } from "./app.ts";
import { createLogger, type Logger } from "./logger.ts";

const temporaryDirectories: string[] = [];
const silentLogger = createLogger({ level: "silent" });

async function makeApplication(options: {
  sessionLibrary?: boolean;
  decoderPath?: string;
  logger?: Logger;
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
    logger: options.logger ?? silentLogger,
  });
  return { root, app };
}

function request(path: string, init?: RequestInit): Request {
  return new Request(`http://radio.test${path}`, init);
}

function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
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
    expect(state.tracks).toEqual([]);
    expect(state.settings.globalVolume).toBe(0.8);

    const updatedResponse = await app.fetch(
      request(
        "/api/settings",
        jsonRequest("PATCH", {
          globalVolume: 0.4,
          fadeInSeconds: 2,
          gapSeconds: 1,
          mode: "sequence",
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
    expect(track.contentHash).toBe(sha256(new Uint8Array([0, 1, 2, 3, 4, 5])));

    const stored = await readFile(join(root, "data", "music", track.storedName));
    expect([...stored]).toEqual([0, 1, 2, 3, 4, 5]);
    const persisted = JSON.parse(
      await readFile(join(root, "data", "state.json"), "utf8"),
    ) as AppState;
    expect(persisted.tracks[0].contentHash).toBe(track.contentHash);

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

  test("imports MP4 uploads with normalized metadata and serves video ranges", async () => {
    const { root, app } = await makeApplication();
    const bytes = new Uint8Array([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
    ]);
    const result = await upload(app, "Artist - Clip.MP4", bytes);
    expect(result.errors).toEqual([]);
    expect(result.imported).toHaveLength(1);
    const track = result.imported[0];
    expect(track.title).toBe("Clip");
    expect(track.artist).toBe("Artist");
    expect(track.originalName).toBe("Artist - Clip.MP4");
    expect(track.storedName.endsWith(".mp4")).toBe(true);
    expect(track.format).toBe("mp4");
    expect(track.size).toBe(bytes.length);
    expect([...await readFile(join(root, "data", "music", track.storedName))]).toEqual([...bytes]);

    const response = await app.fetch(
      request(`/api/media/${track.id}`, { headers: { Range: "bytes=4-7" } }),
    );
    expect(response.status).toBe(206);
    expect(response.headers.get("content-type")).toBe("video/mp4");
    expect(response.headers.get("content-range")).toBe(`bytes 4-7/${bytes.length}`);
    expect(response.headers.get("content-length")).toBe("4");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes.slice(4, 8));
  });

  test("imports uppercase MP4 paths by reference", async () => {
    const { root, app } = await makeApplication({ sessionLibrary: true });
    const sourcePath = join(root, "Artist - Direct.MP4");
    const bytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
    await writeFile(sourcePath, bytes);

    const response = await app.fetch(
      request("/api/import/paths", jsonRequest("POST", { paths: [sourcePath] })),
    );
    expect(response.status).toBe(200);
    const result = await response.json() as ImportResult;
    expect(result.errors).toEqual([]);
    expect(result.imported).toHaveLength(1);
    expect(result.imported[0].format).toBe("mp4");
    expect(result.imported[0].source).toBe("local");
    expect(result.imported[0].sourcePath).toBe(sourcePath);
    expect(result.imported[0].storedName).toBe("Artist - Direct.MP4");
    expect(result.imported[0].contentHash).toBe(sha256(bytes));
    expect(await readdir(join(root, "data", "music"))).toEqual([]);
    expect([...await readFile(sourcePath)]).toEqual([...bytes]);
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
    expect(imported.imported).toHaveLength(1);
    await app.fetch(
      request(
        "/api/settings",
        jsonRequest("PATCH", { globalVolume: 0.35 }),
      ),
    );
    await writeFile(join(root, "data", "session-cache", "stale.mp3"), "stale");

    const reopened = await createApplication({
      dataDir: join(root, "data"),
      distDir: join(root, "dist"),
      toolsDir: join(root, "tools"),
      decoderPath: "",
      sessionLibrary: true,
      logger: silentLogger,
    });
    const state = reopened.store.snapshot();
    expect(state.tracks).toEqual([]);
    expect(state.settings.globalVolume).toBe(0.35);
    expect(await readdir(join(root, "data", "session-cache"))).toEqual([]);

    const persisted = JSON.parse(
      await readFile(join(root, "data", "state.json"), "utf8"),
    ) as AppState;
    expect(persisted.tracks).toEqual([]);
    expect(persisted.settings.globalVolume).toBe(0.35);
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
      logger: silentLogger,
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
    expect(track.contentHash).toBe(sha256(sourceBytes));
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

describe("play history API", () => {
  async function logPlay(
    app: Application,
    fileName: string,
    filePath: string,
    source: "playlist" | "temporary" = "playlist",
    contentHash?: string | null,
  ): Promise<PlayHistoryEntry> {
    const response = await app.fetch(
      request(
        "/api/history",
        jsonRequest("POST", {
          fileName,
          filePath,
          source,
          ...(contentHash === undefined ? {} : { contentHash }),
        }),
      ),
    );
    expect(response.status).toBe(200);
    const body = await response.json() as { entry: PlayHistoryEntry };
    return body.entry;
  }

  test("records play starts permanently, checks duplicates, and survives session reopen", async () => {
    const { root, app } = await makeApplication({ sessionLibrary: true });
    expect(await (await app.fetch(request("/api/history"))).json()).toEqual({ entries: [] });

    const before = Date.now();
    const first = await logPlay(app, "01. 周杰伦 - 稻香.mp3", "/music/first.mp3");
    const after = Date.now();
    expect(first.id).toBeTruthy();
    expect(Date.parse(first.startedAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(first.startedAt)).toBeLessThanOrEqual(after);
    expect(first).toEqual({
      id: first.id,
      fileName: "01. 周杰伦 - 稻香.mp3",
      filePath: "/music/first.mp3",
      startedAt: first.startedAt,
      source: "playlist",
      contentHash: null,
      duplicateOf: null,
    });
    expect("completedAt" in first).toBe(false);

    const second = await logPlay(
      app,
      "稻香.flac",
      "D:\\another\\稻香.flac",
      "temporary",
    );
    expect(second.duplicateOf).toEqual({
      id: first.id,
      fileName: first.fileName,
      filePath: first.filePath,
      startedAt: first.startedAt,
    });

    const checkResponse = await app.fetch(
      request(
        "/api/history/check",
        jsonRequest("POST", {
          fileNames: ["C:\\copies\\稻香周杰伦.mp4", "晴天.mp3"],
        }),
      ),
    );
    expect(checkResponse.status).toBe(200);
    const matches = (await checkResponse.json()).matches as HistoryDuplicateMatch[];
    expect(matches).toHaveLength(1);
    expect(matches[0].fileName).toBe("C:\\copies\\稻香周杰伦.mp4");
    expect(matches[0].entry.id).toBe(first.id);
    expect(matches[0].matchType).toBe("name");

    const listed = (await (await app.fetch(request("/api/history"))).json()) as {
      entries: PlayHistoryEntry[];
    };
    expect(listed.entries).toEqual([first, second]);

    const reopened = await createApplication({
      dataDir: join(root, "data"),
      distDir: join(root, "dist"),
      toolsDir: join(root, "tools"),
      decoderPath: "",
      sessionLibrary: true,
      logger: silentLogger,
    });
    expect(reopened.store.snapshot().tracks).toEqual([]);
    expect(await (await reopened.fetch(request("/api/history"))).json()).toEqual({
      entries: [first, second],
    });
    expect(JSON.parse(await readFile(join(root, "data", "history.json"), "utf8")))
      .toEqual({ entries: [first, second], whitelist: [] });
    expect((await readdir(join(root, "data"))).filter((name) => name.endsWith(".tmp")))
      .toEqual([]);
  });

  test("checks candidate hashes conservatively and persists them on play records", async () => {
    const { app } = await makeApplication();
    const contentHash = "a".repeat(64);
    const first = await logPlay(
      app,
      "original-file-name.mp3",
      "/music/original.mp3",
      "playlist",
      contentHash,
    );
    const legacy = await logPlay(app, "legacy-file.mp3", "/music/legacy.mp3");
    expect(legacy.contentHash).toBeNull();

    const response = await app.fetch(
      request(
        "/api/history/check",
        jsonRequest("POST", {
          candidates: [
            { fileName: "renamed-copy.mp4", contentHash },
            { fileName: "different-name-and-bytes.mp3", contentHash: "b".repeat(64) },
            { fileName: "zzz-no-legacy-hash.mp3", contentHash: "c".repeat(64) },
            { fileName: "no-hash.mp3", contentHash: null },
          ],
        }),
      ),
    );
    expect(response.status).toBe(200);
    const matches = (await response.json()).matches as HistoryDuplicateMatch[];
    expect(matches).toHaveLength(1);
    expect(matches[0].fileName).toBe("renamed-copy.mp4");
    expect(matches[0].matchType).toBe("hash");
    expect(matches[0].entry.id).toBe(first.id);
    expect(matches[0].similarity).toBe(1);

    const second = await logPlay(
      app,
      "another-renamed-copy.wav",
      "/music/renamed.wav",
      "temporary",
      contentHash,
    );
    expect(second.contentHash).toBe(contentHash);
    expect(second.duplicateOf).toEqual({
      id: first.id,
      fileName: first.fileName,
      filePath: first.filePath,
      startedAt: first.startedAt,
    });
    expect(JSON.parse(await readFile(join(app.store.dataDir, "history.json"), "utf8")).entries)
      .toEqual([first, legacy, second]);
  });

  test("honors whitelist paths in prechecks and server-side writes without disabling logs", async () => {
    const { root, app } = await makeApplication({ sessionLibrary: true });
    const allowedDirectory = join(root, "allowed");
    await mkdir(join(allowedDirectory, "nested"), { recursive: true });
    const sharedBytes = new Uint8Array([1, 2, 3, 4]);
    const contentHash = sha256(sharedBytes);
    const first = await logPlay(
      app,
      "Original Song.mp3",
      "/music/original.mp3",
      "playlist",
      contentHash,
    );
    const whitelist = ["C:\\Music", allowedDirectory];
    await writeFile(
      join(root, "data", "history.json"),
      JSON.stringify({ entries: [first], whitelist }),
    );
    const whitelistedApp = await createApplication({
      dataDir: join(root, "data"),
      distDir: join(root, "dist"),
      toolsDir: join(root, "tools"),
      decoderPath: "",
      sessionLibrary: true,
      logger: silentLogger,
    });

    const directPath = join(allowedDirectory, "Original Song.mp4");
    const importPath = join(allowedDirectory, "nested", "renamed-import.wav");
    await writeFile(directPath, new Uint8Array([9, 8, 7]));
    await writeFile(importPath, sharedBytes);
    const openResponse = await whitelistedApp.fetch(
      request("/api/temporary/open", jsonRequest("POST", { filePath: directPath })),
    );
    expect(openResponse.status).toBe(200);
    const opened = await openResponse.json() as {
      fileName: string;
      filePath: string;
      contentHash: string;
    };
    const directCandidate = {
      fileName: opened.fileName,
      filePath: opened.filePath,
      contentHash: opened.contentHash,
    };
    const previewResponse = await whitelistedApp.fetch(
      request("/api/import/preview", jsonRequest("POST", { paths: [importPath] })),
    );
    expect(previewResponse.status).toBe(200);
    const preview = await previewResponse.json() as {
      candidates: { fileName: string; filePath?: string; contentHash: string | null }[];
    };
    const importCandidate = {
      ...preview.candidates[0],
      filePath: preview.candidates[0].filePath ?? importPath,
    };
    expect(preview.candidates[0]?.filePath).toBe(importPath);
    const windowsCandidate = {
      fileName: "Original Song.flac",
      filePath: "c:/music/subfolder/repeat.flac",
      contentHash: "b".repeat(64),
    };

    const bypassResponse = await whitelistedApp.fetch(
      request(
        "/api/history/check",
        jsonRequest("POST", {
          candidates: [directCandidate, importCandidate, windowsCandidate],
        }),
      ),
    );
    expect(bypassResponse.status).toBe(200);
    expect(await bypassResponse.json()).toEqual({ matches: [] });

    const normalResponse = await whitelistedApp.fetch(
      request(
        "/api/history/check",
        jsonRequest("POST", {
          candidates: [
            { fileName: "renamed-browser-upload.mp3", contentHash },
            { fileName: "Original Song.ogg", filePath: join(root, "outside", "song.ogg") },
          ],
        }),
      ),
    );
    expect(normalResponse.status).toBe(200);
    const normalMatches = (await normalResponse.json()).matches as HistoryDuplicateMatch[];
    expect(normalMatches).toHaveLength(2);
    expect(normalMatches.map((match) => match.matchType)).toEqual(["hash", "name"]);

    const direct = await logPlay(
      whitelistedApp,
      directCandidate.fileName,
      directCandidate.filePath,
      "temporary",
      directCandidate.contentHash,
    );
    const imported = await logPlay(
      whitelistedApp,
      importCandidate.fileName,
      importCandidate.filePath,
      "playlist",
      importCandidate.contentHash,
    );
    expect(direct.duplicateOf).toBeNull();
    expect(imported.duplicateOf).toBeNull();
    expect(direct.contentHash).toBe(directCandidate.contentHash);
    expect(imported.contentHash).toBe(contentHash);

    const outside = await logPlay(
      whitelistedApp,
      "Original Song.flac",
      join(root, "outside", "song.flac"),
      "temporary",
      "c".repeat(64),
    );
    expect(outside.duplicateOf?.id).toBe(first.id);

    expect(await (await whitelistedApp.fetch(request("/api/history"))).json()).toEqual({
      entries: [first, direct, imported, outside],
    });
    expect(JSON.parse(await readFile(join(root, "data", "history.json"), "utf8"))).toEqual({
      entries: [first, direct, imported, outside],
      whitelist,
    });
  });

  test("rejects invalid history requests and unsupported methods", async () => {
    const { app } = await makeApplication();
    const valid = {
      fileName: "Song.mp3",
      filePath: "/music/Song.mp3",
      source: "playlist",
    };
    const invalidEntries: unknown[] = [
      null,
      {},
      { ...valid, source: "finished" },
      { ...valid, fileName: "" },
      { ...valid, filePath: 42 },
      { ...valid, startedAt: new Date().toISOString() },
      { ...valid, completedAt: new Date().toISOString() },
      { ...valid, fileName: "x".repeat(513) },
      { ...valid, contentHash: "not-a-sha256" },
      { ...valid, contentHash: "A".repeat(64) },
    ];
    for (const body of invalidEntries) {
      const response = await app.fetch(request("/api/history", jsonRequest("POST", body)));
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBeTruthy();
    }

    const invalidChecks: unknown[] = [
      {},
      { fileNames: ["Song.mp3", 3] },
      { fileNames: [""] },
      { fileNames: Array.from({ length: 101 }, () => "Song.mp3") },
      { fileNames: ["x".repeat(513)] },
      { fileNames: ["Song.mp3"], extra: true },
      { fileNames: ["Song.mp3"], candidates: [] },
      { candidates: "Song.mp3" },
      { candidates: [{ fileName: "Song.mp3", contentHash: "ABC" }] },
      { candidates: [{ fileName: "Song.mp3", contentHash: "A".repeat(64) }] },
      { candidates: [{ fileName: "Song.mp3", contentHash: null, extra: true }] },
      { candidates: [{ fileName: "Song.mp3", filePath: 42 }] },
      { candidates: [{ fileName: "Song.mp3", filePath: "" }] },
      { candidates: [{ fileName: "Song.mp3", filePath: "x".repeat(4_097) }] },
    ];
    for (const body of invalidChecks) {
      const response = await app.fetch(
        request("/api/history/check", jsonRequest("POST", body)),
      );
      expect(response.status).toBe(400);
    }

    const malformed = await app.fetch(
      request("/api/history", { method: "POST", body: "not-json" }),
    );
    expect(malformed.status).toBe(400);
    const wrongCheckMethod = await app.fetch(request("/api/history/check"));
    expect(wrongCheckMethod.status).toBe(405);
    expect(wrongCheckMethod.headers.get("allow")).toBe("POST");
    const wrongHistoryMethod = await app.fetch(request("/api/history", { method: "PUT" }));
    expect(wrongHistoryMethod.status).toBe(405);
    expect(wrongHistoryMethod.headers.get("allow")).toBe("GET, POST");

    const noMatches = await app.fetch(
      request(
        "/api/history/check",
        jsonRequest("POST", { fileNames: ["No Entries Yet.mp3"] }),
      ),
    );
    expect(noMatches.status).toBe(200);
    expect(await noMatches.json()).toEqual({ matches: [] });
    const emptyCheck = await app.fetch(
      request("/api/history/check", jsonRequest("POST", { fileNames: [] })),
    );
    expect(emptyCheck.status).toBe(200);
    expect(await emptyCheck.json()).toEqual({ matches: [] });
  });
});

describe("import preview API", () => {
  test("returns stable nested file names without writing state, copies, or history", async () => {
    const { root, app } = await makeApplication();
    const source = join(root, "source");
    await mkdir(join(source, "nested", "deep"), { recursive: true });
    await mkdir(join(source, "duplicate"), { recursive: true });
    await writeFile(join(source, "Zeta.flac"), new Uint8Array([1, 2, 3]));
    await writeFile(join(source, "nested", "Alpha.mp3"), new Uint8Array([4, 5, 6]));
    await writeFile(join(source, "nested", "deep", "Beta.MP4"), new Uint8Array([7, 8]));
    await writeFile(join(source, "duplicate", "Alpha.mp3"), new Uint8Array([9]));
    await writeFile(join(source, "nested", "notes.txt"), "not audio");

    await app.fetch(
      request("/api/settings", jsonRequest("PATCH", { globalVolume: 0.42 })),
    );
    const stateBefore = app.store.snapshot();
    const stateFileBefore = await readFile(join(root, "data", "state.json"), "utf8");

    const response = await app.fetch(
      request("/api/import/preview", jsonRequest("POST", { folder: source })),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      fileNames: ["Alpha.mp3", "Beta.MP4", "Zeta.flac"],
      candidates: [
        { fileName: "Alpha.mp3", filePath: expect.any(String), contentHash: sha256(new Uint8Array([9])) },
        { fileName: "Alpha.mp3", filePath: expect.any(String), contentHash: sha256(new Uint8Array([4, 5, 6])) },
        { fileName: "Beta.MP4", filePath: expect.any(String), contentHash: sha256(new Uint8Array([7, 8])) },
        { fileName: "Zeta.flac", filePath: expect.any(String), contentHash: sha256(new Uint8Array([1, 2, 3])) },
      ],
    });
    expect(app.store.snapshot()).toEqual(stateBefore);
    expect(await readFile(join(root, "data", "state.json"), "utf8")).toBe(stateFileBefore);
    expect(await readdir(join(root, "data", "music"))).toEqual([]);
    expect(await readdir(join(root, "data", "originals"))).toEqual([]);
    expect(await readdir(join(root, "data"))).not.toContain("history.json");
    expect([...await readFile(join(source, "nested", "Alpha.mp3"))]).toEqual([4, 5, 6]);
  });

  test("previews files and directories through paths only with direct file access", async () => {
    const { root, app } = await makeApplication();
    const directFile = join(root, "Direct.mp3");
    await writeFile(directFile, new Uint8Array([1]));
    const forbidden = await app.fetch(
      request("/api/import/preview", jsonRequest("POST", { paths: [directFile] })),
    );
    expect(forbidden.status).toBe(403);
    expect((await forbidden.json()).error).toContain("session library mode");

    const session = await makeApplication({ sessionLibrary: true });
    const directory = join(session.root, "selected");
    await mkdir(join(directory, "nested"), { recursive: true });
    await writeFile(join(directory, "nested", "Two.ogg"), new Uint8Array([2]));
    await writeFile(join(directory, "ignored.txt"), "ignored");
    const stateBefore = session.app.store.snapshot();
    const response = await session.app.fetch(
      request(
        "/api/import/preview",
        jsonRequest("POST", {
          paths: [directFile, directory, join(directory, "ignored.txt")],
        }),
      ),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      fileNames: ["Direct.mp3", "Two.ogg"],
      candidates: [
        { fileName: "Direct.mp3", filePath: expect.any(String), contentHash: sha256(new Uint8Array([1])) },
        { fileName: "Two.ogg", filePath: expect.any(String), contentHash: sha256(new Uint8Array([2])) },
      ],
    });
    expect(session.app.store.snapshot()).toEqual(stateBefore);
    expect(await readdir(join(session.root, "data"))).not.toContain("history.json");
  });

  test("returns clear errors for invalid paths and preview bodies", async () => {
    const { root, app } = await makeApplication({ sessionLibrary: true });
    const missing = join(root, "missing");
    const missingFolder = await app.fetch(
      request("/api/import/preview", jsonRequest("POST", { folder: missing })),
    );
    expect(missingFolder.status).toBe(400);
    expect((await missingFolder.json()).error).toContain("Cannot preview folder");

    const missingPath = await app.fetch(
      request("/api/import/preview", jsonRequest("POST", { paths: [missing] })),
    );
    expect(missingPath.status).toBe(400);
    expect((await missingPath.json()).error).toContain("Cannot preview path");

    const invalidBodies: unknown[] = [
      null,
      {},
      { paths: [] },
      { paths: "song.mp3" },
      { paths: [""] },
      { folder: "" },
      { paths: [missing], folder: root },
      { folder: root, extra: true },
    ];
    for (const body of invalidBodies) {
      const response = await app.fetch(
        request("/api/import/preview", jsonRequest("POST", body)),
      );
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBeTruthy();
    }
    expect((await app.fetch(request("/api/import/preview"))).status).toBe(405);
  });

  test("accepts the singular path and directory preview contract", async () => {
    const { root, app } = await makeApplication();
    const source = join(root, "preview-source");
    await mkdir(join(source, "nested"), { recursive: true });
    const directFile = join(source, "nested", "Actual song.MP4");
    const kgmFile = join(source, "nested", "Excluded.kgm");
    await writeFile(directFile, new Uint8Array([1, 2, 3, 4]));
    await writeFile(kgmFile, new Uint8Array([5, 6]));

    const directoryResponse = await app.fetch(
      request(
        "/api/import/preview",
        jsonRequest("POST", { path: source, directory: true }),
      ),
    );
    expect(directoryResponse.status).toBe(200);
    expect(await directoryResponse.json()).toEqual({
      fileNames: ["Actual song.MP4"],
      candidates: [{
        fileName: "Actual song.MP4",
        filePath: expect.any(String),
        contentHash: sha256(new Uint8Array([1, 2, 3, 4])),
      }],
    });

    const directForbidden = await app.fetch(
      request("/api/import/preview", jsonRequest("POST", { path: directFile })),
    );
    expect(directForbidden.status).toBe(403);

    const session = await makeApplication({ sessionLibrary: true });
    const fileResponse = await session.app.fetch(
      request("/api/import/preview", jsonRequest("POST", { path: directFile })),
    );
    expect(fileResponse.status).toBe(200);
    expect(await fileResponse.json()).toEqual({
      fileNames: ["Actual song.MP4"],
      candidates: [{
        fileName: "Actual song.MP4",
        filePath: expect.any(String),
        contentHash: sha256(new Uint8Array([1, 2, 3, 4])),
      }],
    });
    const kgmResponse = await session.app.fetch(
      request("/api/import/preview", jsonRequest("POST", { path: kgmFile })),
    );
    expect(kgmResponse.status).toBe(200);
    expect(await kgmResponse.json()).toEqual({ fileNames: [], candidates: [] });
    expect(session.app.store.snapshot().tracks).toEqual([]);

    const invalid = await session.app.fetch(
      request(
        "/api/import/preview",
        jsonRequest("POST", { path: directFile, directory: "yes" }),
      ),
    );
    expect(invalid.status).toBe(400);
  });
});

describe("temporary media API", () => {
  test("opens direct files only and serves their bytes by random ID with ranges", async () => {
    const { root, app } = await makeApplication({ sessionLibrary: true });
    const filePath = join(root, "Temporary #100%.MP4");
    const bytes = new Uint8Array([0, 1, 2, 3, 4, 5, 6]);
    await writeFile(filePath, bytes);
    const stateBefore = app.store.snapshot();

    const open = () => app.fetch(
      request("/api/temporary/open", jsonRequest("POST", { filePath })),
    );
    const firstResponse = await open();
    expect(firstResponse.status).toBe(200);
    const first = await firstResponse.json() as {
      id: string;
      fileName: string;
      filePath: string;
      contentHash: string;
    };
    expect(first.fileName).toBe("Temporary #100%.MP4");
    expect(first.filePath).toBe(filePath);
    expect(first.contentHash).toBe(sha256(bytes));
    expect(first.id).toMatch(/^[0-9a-f-]{36}$/);
    const second = await (await open()).json() as { id: string };
    expect(second.id).not.toBe(first.id);
    expect(app.store.snapshot()).toEqual(stateBefore);
    expect(await readdir(join(root, "data", "music"))).toEqual([]);

    const range = await app.fetch(
      request(`/api/temporary-media/${first.id}`, { headers: { Range: "bytes=2-4" } }),
    );
    expect(range.status).toBe(206);
    expect(range.headers.get("content-type")).toBe("video/mp4");
    expect(range.headers.get("content-range")).toBe("bytes 2-4/7");
    expect(new Uint8Array(await range.arrayBuffer())).toEqual(bytes.slice(2, 5));

    const head = await app.fetch(request(`/api/temporary-media/${first.id}`, { method: "HEAD" }));
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("7");
    expect(await head.arrayBuffer()).toEqual(new ArrayBuffer(0));
    expect((await app.fetch(request("/api/temporary-media/not-a-real-id"))).status).toBe(404);
    expect((await app.fetch(request(`/api/temporary-media/${encodeURIComponent(filePath)}`))).status).toBe(404);
    expect([...await readFile(filePath)]).toEqual([...bytes]);
  });

  test("rejects web direct access, invalid opens, and unsupported methods", async () => {
    const { root, app } = await makeApplication();
    const filePath = join(root, "song.mp3");
    await writeFile(filePath, "audio");
    const forbidden = await app.fetch(
      request("/api/temporary/open", jsonRequest("POST", { filePath })),
    );
    expect(forbidden.status).toBe(403);

    const session = await makeApplication({ sessionLibrary: true });
    const kgmPath = join(session.root, "locked.kgm");
    await writeFile(kgmPath, "encoded");
    const invalidBodies: unknown[] = [
      null,
      {},
      { filePath: 42 },
      { filePath: kgmPath },
      { filePath, extra: true },
    ];
    for (const body of invalidBodies) {
      const response = await session.app.fetch(
        request("/api/temporary/open", jsonRequest("POST", body)),
      );
      expect(response.status).toBe(400);
    }
    expect((await session.app.fetch(request("/api/temporary/open"))).status).toBe(405);
  });
});
