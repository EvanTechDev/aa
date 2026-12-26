import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isContentHash, sha256File, sha256FileOrNull } from "./content-hash.ts";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("SHA-256 file hashing", () => {
  test("hashes exact original bytes and returns lowercase hexadecimal", async () => {
    const root = await mkdtemp(join(import.meta.dir, ".tmp-content-hash-"));
    temporaryDirectories.push(root);
    const path = join(root, "bytes.bin");
    await writeFile(path, "abc");

    const hash = await sha256File(path);
    expect(hash).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(isContentHash(hash)).toBe(true);
    expect(isContentHash(hash.toUpperCase())).toBe(false);
    expect(isContentHash(null)).toBe(false);
  });

  test("uses a null hash on read failure instead of throwing or fabricating one", async () => {
    const root = await mkdtemp(join(import.meta.dir, ".tmp-content-hash-"));
    temporaryDirectories.push(root);

    await expect(sha256File(join(root, "missing.mp3"))).rejects.toThrow();
    expect(await sha256FileOrNull(join(root, "missing.mp3"))).toBeNull();
    expect(await sha256FileOrNull(root)).toBeNull();
  });
});
