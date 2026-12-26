import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { historyCandidateForUpload } from "./api";

describe("browser upload history candidates", () => {
  test("hashes the actual File bytes with SHA-256", async () => {
    const bytes = new Uint8Array([0, 1, 2, 3, 254, 255]);
    const candidate = await historyCandidateForUpload(new File([bytes], "renamed.mp3"));

    expect(candidate).toEqual({
      fileName: "renamed.mp3",
      contentHash: createHash("sha256").update(bytes).digest("hex"),
    });
  });

  test("falls back to name-only checking when hashing fails", async () => {
    const file = {
      name: "unreadable.mp3",
      arrayBuffer: async () => {
        throw new Error("read failed");
      },
    } as unknown as File;

    expect(await historyCandidateForUpload(file)).toEqual({
      fileName: "unreadable.mp3",
      contentHash: null,
    });
  });
});
