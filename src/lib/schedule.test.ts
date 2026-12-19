import { describe, expect, test } from "bun:test";
import { getActiveSchedule, isScheduleActive } from "./schedule";
import type { Schedule } from "@shared/types";

const base: Schedule = {
  id: "morning",
  name: "早间",
  playlistId: "all",
  days: [1, 2, 3, 4, 5],
  start: "07:30",
  end: "08:00",
  enabled: true,
};

describe("节目单时间判断", () => {
  test("工作日时段内激活", () => {
    expect(isScheduleActive(base, new Date(2026, 0, 5, 7, 45))).toBe(true);
    expect(isScheduleActive(base, new Date(2026, 0, 5, 8, 0))).toBe(false);
    expect(isScheduleActive(base, new Date(2026, 0, 4, 7, 45))).toBe(false);
  });

  test("跨午夜时使用前一天的星期", () => {
    const overnight = { ...base, days: [5], start: "22:00", end: "02:00" };
    expect(isScheduleActive(overnight, new Date(2026, 0, 9, 23, 0))).toBe(true);
    expect(isScheduleActive(overnight, new Date(2026, 0, 10, 1, 0))).toBe(true);
    expect(isScheduleActive(overnight, new Date(2026, 0, 10, 2, 0))).toBe(false);
    expect(isScheduleActive(overnight, new Date(2026, 0, 11, 1, 0))).toBe(false);
  });

  test("开始结束相同表示选定日期全天", () => {
    const allDay = { ...base, days: [0], start: "00:00", end: "00:00" };
    expect(isScheduleActive(allDay, new Date(2026, 0, 4, 12, 0))).toBe(true);
    expect(isScheduleActive(allDay, new Date(2026, 0, 5, 12, 0))).toBe(false);
  });

  test("排在前面的规则优先", () => {
    expect(getActiveSchedule([base, { ...base, id: "second" }], new Date(2026, 0, 5, 7, 45))?.id).toBe("morning");
  });
});
