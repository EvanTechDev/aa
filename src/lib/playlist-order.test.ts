import { describe, expect, test } from "bun:test";
import { reorderTrackIds } from "./playlist-order";

describe("播放列表拖拽排序", () => {
  test("向前和向后拖动都移动到目标位置", () => {
    expect(reorderTrackIds(["a", "b", "c", "d"], "a", "c")).toEqual(["b", "c", "a", "d"]);
    expect(reorderTrackIds(["a", "b", "c", "d"], "d", "b")).toEqual(["a", "d", "b", "c"]);
  });

  test("原地放下或无效歌曲不会修改顺序", () => {
    const ids = ["a", "b", "c"];
    expect(reorderTrackIds(ids, "a", "a")).toBe(ids);
    expect(reorderTrackIds(ids, "missing", "b")).toBe(ids);
    expect(ids).toEqual(["a", "b", "c"]);
  });
});
