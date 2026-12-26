import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { TemporaryMediaStore } from "./temporary-media.ts";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const root = await mkdtemp(join(import.meta.dir, ".tmp-temporary-media-"));
  temporaryDirectories.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("TemporaryMediaStore", () => {
  test("opens a real file and returns an unguessable random ID", async () => {
    const root = await temporaryDirectory();
    const filePath = join(root, "Artist - 本地 歌曲 #100%.mp3");
    await writeFile(filePath, "temporary media");
    const store = new TemporaryMediaStore();

    const media = await store.open(filePath);

    expect(media).toEqual({
      id: expect.any(String),
      fileName: "Artist - 本地 歌曲 #100%.mp3",
      filePath: await realpath(filePath),
      contentHash: createHash("sha256").update("temporary media").digest("hex"),
    });
    expect(media.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(store.get(media.id)).toEqual(media);
    expect((await store.open(filePath)).id).not.toBe(media.id);
  });

  test("accepts every supported extension case-insensitively", async () => {
    const root = await temporaryDirectory();
    const store = new TemporaryMediaStore();

    for (const extension of ["MP3", "WAV", "OGG", "FLAC", "M4A", "AAC", "OPUS", "MP4"]) {
      const fileName = `track.${extension}`;
      const filePath = join(root, fileName);
      await writeFile(filePath, extension);
      const media = await store.open(filePath);
      expect(media.fileName).toBe(fileName);
      expect(store.get(media.id)).toEqual(media);
    }
  });

  test("rejects empty paths and unsupported extensions including kgm", async () => {
    const root = await temporaryDirectory();
    const store = new TemporaryMediaStore();
    const kgmPath = join(root, "locked.kgm");
    const textPath = join(root, "notes.txt");
    await writeFile(kgmPath, "encoded media");
    await writeFile(textPath, "not media");

    await expect(store.open("")).rejects.toThrow("File path must not be empty");
    await expect(store.open("  \t")).rejects.toThrow("File path must not be empty");
    await expect(store.open(kgmPath)).rejects.toThrow("Unsupported file extension: .kgm");
    await expect(store.open(textPath)).rejects.toThrow("Unsupported file extension: .txt");
  });

  test("rejects missing files and directories", async () => {
    const root = await temporaryDirectory();
    const store = new TemporaryMediaStore();
    const directoryPath = join(root, "directory.mp3");
    await mkdir(directoryPath);

    await expect(store.open(join(root, "missing.mp3"))).rejects.toThrow(
      "Cannot open media file",
    );
    await expect(store.open(directoryPath)).rejects.toThrow("Path is not a file");
  });

  test("returns null for unknown IDs and for records in a new store", async () => {
    const root = await temporaryDirectory();
    const filePath = join(root, "song.mp3");
    await writeFile(filePath, "media");
    const store = new TemporaryMediaStore();
    const media = await store.open(filePath);

    expect(store.get("unknown-id")).toBeNull();
    expect(new TemporaryMediaStore().get(media.id)).toBeNull();
  });

  test("does not create files or modify the opened file", async () => {
    const root = await temporaryDirectory();
    const filePath = join(root, "song.mp4");
    await writeFile(filePath, "original bytes");
    const before = await readdir(root);
    const store = new TemporaryMediaStore();

    await store.open(filePath);

    expect(await readdir(root)).toEqual(before);
    expect(await readFile(filePath, "utf8")).toBe("original bytes");
  });
});
