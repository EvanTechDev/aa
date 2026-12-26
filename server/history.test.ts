import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PlayHistoryEntry } from "../shared/history.ts";
import {
  findBestHistoryMatch,
  HISTORY_MATCH_THRESHOLD,
  historyNameSimilarity,
  isInCurrentLocalWeek,
  normalizeHistoryFileName,
  PlayHistoryStore,
  startOfLocalWeek,
} from "./history.ts";

const temporaryDirectories: string[] = [];

async function makeTemporaryDirectory(): Promise<string> {
  const root = await mkdtemp(join(import.meta.dir, ".tmp-history-"));
  temporaryDirectories.push(root);
  return root;
}

function entry(
  fileName: string,
  startedAt: Date,
  id = fileName,
  contentHash?: string | null,
): PlayHistoryEntry {
  return {
    id,
    fileName,
    filePath: `/music/${id}`,
    startedAt: startedAt.toISOString(),
    source: "playlist",
    ...(contentHash === undefined ? {} : { contentHash }),
    duplicateOf: null,
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("history name matching", () => {
  test("matches extensions, title/artist order, short titles, and formatting", () => {
    const names = ["稻香周杰伦.mp3", "周杰伦-稻香.mp4", "稻香.flac"];
    for (let left = 0; left < names.length; left += 1) {
      for (let right = left + 1; right < names.length; right += 1) {
        expect(historyNameSimilarity(names[left], names[right]))
          .toBeGreaterThanOrEqual(HISTORY_MATCH_THRESHOLD);
      }
    }

    expect(normalizeHistoryFileName("01. ＪＡＹ_周杰伦 - 稻香.MP3")).toBe("jay周杰伦稻香");
    expect(normalizeHistoryFileName("[02] 稻香.flac")).toBe("稻香");
    expect(historyNameSimilarity("/first/稻香.flac", "C:\\other\\周杰伦-稻香.mp4"))
      .toBeGreaterThanOrEqual(HISTORY_MATCH_THRESHOLD);
  });

  test("uses conservative similarity and rejects different song names", () => {
    expect(historyNameSimilarity("My_Song.mp3", "my song.flac")).toBe(1);
    expect(historyNameSimilarity("周杰伦-晴天.mp3", "周杰伦-稻香.mp3"))
      .toBeLessThan(HISTORY_MATCH_THRESHOLD);
    expect(historyNameSimilarity("晴天.mp3", "七里香.mp3"))
      .toBeLessThan(HISTORY_MATCH_THRESHOLD);
    expect(historyNameSimilarity("童话.mp3", "童话镇.mp3"))
      .toBeLessThan(HISTORY_MATCH_THRESHOLD);
    expect(historyNameSimilarity("月亮.mp3", "月亮代表我的心.mp3"))
      .toBeLessThan(HISTORY_MATCH_THRESHOLD);
    expect(historyNameSimilarity("周杰伦-稻香.mp3", "完全无关的歌.mp3"))
      .toBeLessThan(HISTORY_MATCH_THRESHOLD);
  });

  test("selects the best current-week match using names only", () => {
    const now = new Date(2026, 11, 25, 12);
    const entries = [
      entry("周杰伦-稻香.mp3", new Date(2026, 11, 22, 10), "reversed"),
      entry("稻香.flac", new Date(2026, 11, 23, 10), "short"),
      entry("稻香.mp3", new Date(2026, 11, 20, 23, 59), "last-week"),
    ];

    const match = findBestHistoryMatch("稻香周杰伦.mp4", entries, now);
    expect(match?.fileName).toBe("稻香周杰伦.mp4");
    expect(match?.entry.id).toBe("reversed");
    expect(match?.similarity).toBe(1);
    expect(findBestHistoryMatch("周杰伦-稻香.mp3", [entries[2]], now)).toBeNull();
  });
});

describe("history content hash fallback", () => {
  const now = new Date(2026, 11, 25, 12);
  const sameBytes = "a".repeat(64);
  const differentBytes = "b".repeat(64);

  test("matches identical hashes only when names do not match in the current week", () => {
    const played = entry("original-name.mp3", new Date(2026, 11, 23, 10), "played", sameBytes);
    const match = findBestHistoryMatch(
      { fileName: "completely-different-name.mp4", contentHash: sameBytes },
      [played],
      now,
    );
    expect(match?.matchType).toBe("hash");
    expect(match?.entry.id).toBe("played");
    expect(match?.similarity).toBe(1);

    expect(findBestHistoryMatch(
      { fileName: "another-different-name.mp4", contentHash: differentBytes },
      [played],
      now,
    )).toBeNull();
    expect(findBestHistoryMatch(
      { fileName: "renamed-again.mp3", contentHash: sameBytes },
      [entry("old-source.mp3", new Date(2026, 11, 20, 23, 59), "last-week", sameBytes)],
      now,
    )).toBeNull();
  });

  test("does not invent hash matches for legacy entries or missing hashes", () => {
    const legacy = entry("old-name.mp3", new Date(2026, 11, 23, 10), "legacy");
    expect(legacy.contentHash).toBeUndefined();
    expect(findBestHistoryMatch(
      { fileName: "new-name.mp3", contentHash: sameBytes },
      [legacy],
      now,
    )).toBeNull();
    expect(findBestHistoryMatch(
      { fileName: "new-name.mp3", contentHash: null },
      [entry("other-old-name.mp3", new Date(2026, 11, 23, 10), "null-hash", sameBytes)],
      now,
    )).toBeNull();
  });

  test("always prefers the fuzzy name result over an exact hash fallback", () => {
    const hashEntry = entry("unrelated.mp3", new Date(2026, 11, 22, 10), "hash", sameBytes);
    const nameEntry = entry("周杰伦-稻香.mp3", new Date(2026, 11, 23, 10), "name", differentBytes);
    const match = findBestHistoryMatch(
      { fileName: "稻香周杰伦.mp4", contentHash: sameBytes },
      [hashEntry, nameEntry],
      now,
    );
    expect(match?.matchType).toBe("name");
    expect(match?.entry.id).toBe("name");
    expect(match?.similarity).toBe(1);
  });
});

describe("local calendar weeks", () => {
  test("starts Monday at local midnight and handles Sunday and Monday boundaries", () => {
    const monday = new Date(2026, 11, 21, 0, 0, 0, 0);
    const sunday = new Date(2026, 11, 27, 23, 59, 59, 999);
    expect(startOfLocalWeek(sunday)).toEqual(monday);
    expect(isInCurrentLocalWeek(monday.toISOString(), sunday)).toBe(true);
    expect(isInCurrentLocalWeek(sunday.toISOString(), sunday)).toBe(true);

    const nextMonday = new Date(2026, 11, 28, 0, 0, 0, 0);
    expect(isInCurrentLocalWeek(sunday.toISOString(), nextMonday)).toBe(false);
    expect(isInCurrentLocalWeek(nextMonday.toISOString(), nextMonday)).toBe(true);
    expect(isInCurrentLocalWeek(new Date(2026, 11, 20, 23, 59, 59, 999).toISOString(), monday))
      .toBe(false);
    expect(isInCurrentLocalWeek(new Date(2026, 11, 21, 0, 0, 0, 1).toISOString(), monday))
      .toBe(false);
  });
});

describe("PlayHistoryStore", () => {
  test("persists start events, records duplicate snapshots, and survives reopening", async () => {
    const root = await makeTemporaryDirectory();
    const now = new Date(2026, 11, 25, 12);
    const store = await PlayHistoryStore.open(root, () => new Date(now));

    const first = await store.append({
      fileName: "周杰伦-稻香.mp3",
      filePath: "/first/original.mp3",
      source: "playlist",
    });
    expect(first).toEqual({
      id: first.id,
      fileName: "周杰伦-稻香.mp3",
      filePath: "/first/original.mp3",
      startedAt: now.toISOString(),
      source: "playlist",
      contentHash: null,
      duplicateOf: null,
    });
    expect("completedAt" in first).toBe(false);

    const second = await store.append({
      fileName: "稻香周杰伦.mp4",
      filePath: "D:\\different\\copy.mp4",
      source: "temporary",
    });
    expect(second.duplicateOf).toEqual({
      id: first.id,
      fileName: first.fileName,
      filePath: first.filePath,
      startedAt: first.startedAt,
    });

    expect(store.check(["/elsewhere/稻香.flac", "夜曲.mp3"])).toHaveLength(1);
    const reopened = await PlayHistoryStore.open(root, () => new Date(now));
    expect(reopened.snapshot()).toEqual([first, second]);
    expect(JSON.parse(await readFile(join(root, "history.json"), "utf8")))
      .toEqual({ entries: [first, second], whitelist: [] });
    expect((await readdir(root)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  test("persists hash snapshots and uses hashes for duplicateOf after name matching fails", async () => {
    const root = await makeTemporaryDirectory();
    const now = new Date(2026, 11, 25, 12);
    const store = await PlayHistoryStore.open(root, () => new Date(now));
    const contentHash = "0123456789abcdef".repeat(4);

    const first = await store.append({
      fileName: "first-name.mp3",
      filePath: "/first.mp3",
      source: "playlist",
      contentHash,
    });
    const second = await store.append({
      fileName: "unrelated-second-name.mp4",
      filePath: "/second.mp4",
      source: "temporary",
      contentHash,
    });
    const different = await store.append({
      fileName: "another-unique-name.mp3",
      filePath: "/different.mp3",
      source: "playlist",
      contentHash: "fedcba9876543210".repeat(4),
    });

    expect(first.contentHash).toBe(contentHash);
    expect(second.contentHash).toBe(contentHash);
    expect(second.duplicateOf).toEqual({
      id: first.id,
      fileName: first.fileName,
      filePath: first.filePath,
      startedAt: first.startedAt,
    });
    expect("contentHash" in (second.duplicateOf ?? {})).toBe(false);
    expect(different.duplicateOf).toBeNull();
    expect(store.check([{ fileName: "renamed-copy.wav", contentHash }])[0]?.matchType)
      .toBe("hash");
    expect(store.check([{ fileName: "different-name-and-content.wav", contentHash: different.contentHash }]))
      .toHaveLength(1);
    expect(store.check([{ fileName: "no-same-content.wav", contentHash: "f".repeat(64) }]))
      .toHaveLength(0);

    const reopened = await PlayHistoryStore.open(root, () => new Date(now));
    expect(reopened.snapshot()).toEqual([first, second, different]);
  });

  test("migrates legacy files on open and keeps legacy entries matchable", async () => {
    const root = await makeTemporaryDirectory();
    const now = new Date(2026, 11, 25, 12);
    const legacy = {
      id: "legacy",
      fileName: "Legacy Song.mp3",
      filePath: "/legacy/song.mp3",
      startedAt: new Date(2026, 11, 24, 12).toISOString(),
      source: "playlist",
    } as PlayHistoryEntry;
    await writeFile(join(root, "history.json"), JSON.stringify({ entries: [legacy] }));

    const store = await PlayHistoryStore.open(root, () => new Date(now));
    expect(store.snapshot()).toEqual([legacy]);
    expect(store.check(["Legacy Song.flac"])[0]?.entry).toEqual(legacy);
    expect(JSON.parse(await readFile(join(root, "history.json"), "utf8"))).toEqual({
      entries: [legacy],
      whitelist: [],
    });

    const appended = await store.append({
      fileName: "New Song.mp3",
      filePath: "/new/song.mp3",
      source: "temporary",
      contentHash: "a".repeat(64),
    });
    expect(appended.duplicateOf).toBeNull();
    expect(JSON.parse(await readFile(join(root, "history.json"), "utf8"))).toEqual({
      entries: [legacy, appended],
      whitelist: [],
    });
    expect((await PlayHistoryStore.open(root, () => new Date(now))).snapshot())
      .toEqual([legacy, appended]);
  });

  test("skips checks and duplicateOf for actual whitelisted paths but still logs hashes", async () => {
    const root = await makeTemporaryDirectory();
    const now = new Date(2026, 11, 25, 12);
    const contentHash = "0123456789abcdef".repeat(4);
    const original = entry(
      "Original Song.mp3",
      new Date(2026, 11, 24, 12),
      "original",
      contentHash,
    );
    const whitelist = [
      "C:\\Music\\",
      "/srv/Whitelisted",
      "",
      "relative/path",
      "C:Music",
    ];
    await writeFile(
      join(root, "history.json"),
      JSON.stringify({ entries: [original], whitelist }),
    );
    const store = await PlayHistoryStore.open(root, () => new Date(now));

    const directCandidate = {
      fileName: "original song.mp4",
      filePath: "c:/music/temporary/../direct.mp4",
      contentHash: "b".repeat(64),
    };
    const importCandidate = {
      fileName: "totally-renamed-import.wav",
      filePath: "/srv/Whitelisted/nested/import.wav",
      contentHash,
    };
    expect(store.check([directCandidate, importCandidate])).toEqual([]);

    const uploadMatch = store.check([{
      fileName: "totally-renamed-browser-upload.wav",
      contentHash,
    }]);
    expect(uploadMatch).toHaveLength(1);
    expect(uploadMatch[0].matchType).toBe("hash");
    expect(store.check(["C:\\Music\\Original Song.mp3"])).toHaveLength(1);

    const direct = await store.append({
      ...directCandidate,
      source: "temporary",
    });
    const imported = await store.append({
      ...importCandidate,
      source: "playlist",
    });
    expect(direct.duplicateOf).toBeNull();
    expect(imported.duplicateOf).toBeNull();
    expect(direct.contentHash).toBe(directCandidate.contentHash);
    expect(imported.contentHash).toBe(contentHash);

    const outside = await store.append({
      fileName: "Original Song.flac",
      filePath: "C:\\Music2\\outside.flac",
      source: "temporary",
      contentHash: "c".repeat(64),
    });
    expect(outside.duplicateOf?.id).toBe(original.id);
    expect(store.check([{
      fileName: "Original Song.ogg",
      filePath: "C:\\Music2\\outside.ogg",
    }])).toHaveLength(1);

    expect(store.snapshot()).toHaveLength(4);
    expect(JSON.parse(await readFile(join(root, "history.json"), "utf8"))).toEqual({
      entries: [original, direct, imported, outside],
      whitelist,
    });
  });

  test("serializes concurrent appends and returns entries oldest first", async () => {
    const root = await makeTemporaryDirectory();
    const times = [
      new Date(2026, 11, 23, 12),
      new Date(2026, 11, 21, 12),
      new Date(2026, 11, 22, 12),
      new Date(2026, 11, 24, 12),
    ];
    let call = 0;
    const store = await PlayHistoryStore.open(
      root,
      () => new Date(times[Math.min(call++, times.length - 1)]),
    );

    const appended = await Promise.all([
      store.append({ fileName: "Song C.mp3", filePath: "/c", source: "playlist" }),
      store.append({ fileName: "Song A.mp3", filePath: "/a", source: "playlist" }),
      store.append({ fileName: "Song B.mp3", filePath: "/b", source: "temporary" }),
      store.append({ fileName: "Song D.mp3", filePath: "/d", source: "playlist" }),
    ]);
    expect(new Set(appended.map((item) => item.id)).size).toBe(4);
    expect(store.snapshot().map((item) => item.fileName)).toEqual([
      "Song A.mp3",
      "Song B.mp3",
      "Song C.mp3",
      "Song D.mp3",
    ]);
    expect(JSON.parse(await readFile(join(root, "history.json"), "utf8")).entries)
      .toHaveLength(4);
  });
});
