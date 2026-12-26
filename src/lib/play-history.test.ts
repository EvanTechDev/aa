import { expect, test } from "bun:test";
import type { HistoryCandidate } from "@shared/history";
import { checkHistoryMatches } from "./play-history";

test("本周重复预检保留文件路径供白名单判断", async () => {
  let received: readonly HistoryCandidate[] = [];
  const candidates: HistoryCandidate[] = [{
    fileName: "稻香.flac",
    filePath: "C:\\Broadcast\\白名单\\周杰伦-稻香.mp4",
    contentHash: null,
  }];

  const result = await checkHistoryMatches(candidates, async (batch) => {
    received = batch;
    return { matches: [] };
  });

  expect(received).toEqual(candidates);
  expect(received[0]?.filePath).toBe("C:\\Broadcast\\白名单\\周杰伦-稻香.mp4");
  expect(result).toEqual([]);
});
