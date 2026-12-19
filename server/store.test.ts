import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Track } from "../shared/types.ts";
import { createDefaultState, StateStore } from "./store.ts";

const temporaryDirectories: string[] = [];

async function temporaryStore(): Promise<{ root: string; store: StateStore }> {
  const root = await mkdtemp(join(import.meta.dir, ".tmp-store-"));
  temporaryDirectories.push(root);
  return { root, store: await StateStore.open(join(root, "data")) };
}

function makeTrack(id: string): Track {
  return {
    id,
    title: id,
    artist: "Artist",
    originalName: `${id}.mp3`,
    storedName: `${id}.mp3`,
    format: "mp3",
    size: 1,
    source: "upload",
    decodedFromKgm: false,
    addedAt: new Date(0).toISOString(),
    duration: null,
    volume: null,
    fadeInSeconds: null,
    analysis: null,
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("StateStore", () => {
  test("provides the required defaults", () => {
    expect(createDefaultState()).toEqual({
      version: 1,
      tracks: [],
      playlists: [],
      schedules: [],
      settings: {
        globalVolume: 0.8,
        fadeInSeconds: 3,
        gapSeconds: 3,
        mode: "loop",
        activePlaylistId: "all",
        schedulingEnabled: true,
      },
    });
  });

  test("persists mutations and reloads them", async () => {
    const { root, store } = await temporaryStore();
    await store.update((state) => {
      state.tracks.push(makeTrack("one"));
      state.settings.globalVolume = 0.25;
    });

    const reloaded = await StateStore.open(join(root, "data"));
    expect(reloaded.snapshot().tracks.map((track) => track.id)).toEqual(["one"]);
    expect(reloaded.snapshot().settings.globalVolume).toBe(0.25);
    expect((await readdir(join(root, "data"))).some((name) => name.endsWith(".tmp"))).toBe(false);
  });

  test("serializes concurrent mutations without losing tracks", async () => {
    const { root, store } = await temporaryStore();
    await Promise.all(
      Array.from({ length: 16 }, (_, index) =>
        store.update(async (state) => {
          await new Promise((resolve) => setTimeout(resolve, index % 3));
          state.tracks.push(makeTrack(String(index)));
        })
      ),
    );

    expect(store.snapshot().tracks).toHaveLength(16);
    expect(new Set(store.snapshot().tracks.map((track) => track.id)).size).toBe(16);
    const reloaded = await StateStore.open(join(root, "data"));
    expect(reloaded.snapshot().tracks).toHaveLength(16);
  });

  test("session-only reopen keeps settings but clears library state", async () => {
    const root = await mkdtemp(join(import.meta.dir, ".tmp-store-"));
    temporaryDirectories.push(root);
    const dataDir = join(root, "data");
    const store = await StateStore.open(dataDir, true);

    await store.update((state) => {
      state.tracks.push(makeTrack("session-track"));
      state.playlists.push({
        id: "session-playlist",
        name: "Session",
        trackIds: ["session-track"],
        createdAt: new Date(0).toISOString(),
      });
      state.schedules.push({
        id: "session-schedule",
        name: "Session schedule",
        playlistId: "session-playlist",
        days: [1],
        start: "08:00",
        end: "09:00",
        enabled: true,
      });
      state.settings.globalVolume = 0.15;
      state.settings.mode = "sequence";
      state.settings.activePlaylistId = "session-playlist";
    });

    expect(store.snapshot().tracks).toHaveLength(1);
    expect(store.snapshot().settings.activePlaylistId).toBe("session-playlist");
    const persisted = JSON.parse(await readFile(join(dataDir, "state.json"), "utf8"));
    expect(persisted.tracks).toEqual([]);
    expect(persisted.playlists).toEqual([]);
    expect(persisted.schedules).toEqual([]);
    expect(persisted.settings.activePlaylistId).toBe("all");

    const reloaded = await StateStore.open(dataDir, true);
    expect(reloaded.snapshot().tracks).toEqual([]);
    expect(reloaded.snapshot().playlists).toEqual([]);
    expect(reloaded.snapshot().schedules).toEqual([]);
    expect(reloaded.snapshot().settings.globalVolume).toBe(0.15);
    expect(reloaded.snapshot().settings.mode).toBe("sequence");
    expect(reloaded.snapshot().settings.activePlaylistId).toBe("all");
  });

  test("session-only open immediately erases stale library metadata", async () => {
    const { root, store } = await temporaryStore();
    const dataDir = join(root, "data");
    await store.update((state) => {
      state.tracks.push(makeTrack("stale-track"));
      state.settings.globalVolume = 0.42;
    });

    const session = await StateStore.open(dataDir, true);
    expect(session.snapshot().tracks).toEqual([]);
    expect(session.snapshot().settings.globalVolume).toBe(0.42);
    const persisted = JSON.parse(await readFile(join(dataDir, "state.json"), "utf8"));
    expect(persisted.tracks).toEqual([]);
    expect(persisted.playlists).toEqual([]);
    expect(persisted.schedules).toEqual([]);
    expect(persisted.settings.globalVolume).toBe(0.42);
  });

  test("does not expose mutable internal state", async () => {
    const { store } = await temporaryStore();
    const snapshot = store.snapshot();
    snapshot.settings.globalVolume = 0;
    snapshot.tracks.push(makeTrack("outside"));
    expect(store.snapshot().settings.globalVolume).toBe(0.8);
    expect(store.snapshot().tracks).toHaveLength(0);
  });
});
