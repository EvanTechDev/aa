import { describe, expect, test } from "bun:test";
import type { PlayHistoryEntry } from "@shared/history";
import { groupHistoryByWeek, startOfLocalWeek } from "./history-timeline";

function entry(id: string, startedAt: string, fileName = `${id}.mp3`): PlayHistoryEntry {
  return {
    id,
    fileName,
    filePath: `C:\\Music\\${fileName}`,
    startedAt,
    source: "playlist",
    duplicateOf: null,
  };
}

describe("播放日志时间轴", () => {
  test("周一是一周开始，无效日期放在最后", () => {
    expect(startOfLocalWeek(new Date(2026, 11, 25, 12)).getDay()).toBe(1);
    expect(startOfLocalWeek(new Date(2026, 11, 25, 12)).getHours()).toBe(0);

    const result = groupHistoryByWeek([
      entry("bad", "not-a-date"),
      entry("good", "2026-12-25T08:00:00.000Z"),
    ]);
    expect(result[0]?.days[0]?.entries[0]?.id).toBe("good");
    expect(result.at(-1)?.days[0]?.entries[0]?.id).toBe("bad");
  });

  test("星期和日期按最新在上排列", () => {
    const weeks = groupHistoryByWeek([
      entry("上周", new Date(2026, 11, 17, 8).toISOString()),
      entry("下一年", new Date(2026, 11, 28, 8).toISOString()),
      entry("本周一晚些", new Date(2026, 11, 21, 9).toISOString()),
      entry("本周一开始", new Date(2026, 11, 21, 8).toISOString()),
      entry("本周日", new Date(2026, 11, 27, 8).toISOString()),
    ]);
    expect(weeks.map((week) => week.key)).toEqual([
      "2026-12-28",
      "2026-12-21",
      "2026-12-14",
    ]);
    expect(weeks[1]?.days.map((day) => day.key)).toEqual([
      "2026-12-27",
      "2026-12-21",
    ]);
    expect(weeks[1]?.days[1]?.entries.map((entry) => entry.id)).toEqual([
      "本周一晚些",
      "本周一开始",
    ]);
  });

  test("全局保持播放时间降序，最新在最上方", () => {
    const entries = [
      entry("较早", new Date(2026, 11, 24, 8).toISOString()),
      entry("最早", new Date(2026, 11, 23, 8).toISOString()),
      entry("中间", new Date(2026, 11, 25, 8).toISOString()),
      entry("最新", new Date(2026, 11, 26, 8).toISOString()),
    ];
    const orderedIds = groupHistoryByWeek(entries).flatMap((week) =>
      week.days.flatMap((day) => day.entries.map((entry) => entry.id)),
    );
    expect(orderedIds).toEqual(["最新", "中间", "较早", "最早"]);
    expect(entries.map((entry) => entry.id)).toEqual(["较早", "最早", "中间", "最新"]);
  });

  test("同一时间的有效记录保持输入稳定顺序，随后排列无效记录", () => {
    const entries = [
      entry("无效先输入", "bad-first"),
      entry("同时先输入", "2026-12-25T08:00:00.000Z"),
      entry("无效后输入", "bad-second"),
      entry("更早", "2026-12-24T08:00:00.000Z"),
      entry("同时后输入", "2026-12-25T08:00:00.000Z"),
    ];
    const flattened = groupHistoryByWeek(entries).flatMap((week) =>
      week.days.flatMap((day) => day.entries),
    );
    expect(flattened.map((entry) => entry.id)).toEqual([
      "同时先输入",
      "同时后输入",
      "更早",
      "无效先输入",
      "无效后输入",
    ]);
  });
});
