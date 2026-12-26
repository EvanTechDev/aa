import type { PlayHistoryEntry } from "@shared/history";

export interface HistoryTimelineItem {
  entry: PlayHistoryEntry;
  startedAt: Date | null;
}

export interface HistoryTimelineDay {
  key: string;
  date: Date | null;
  label: string;
  entries: PlayHistoryEntry[];
  items: HistoryTimelineItem[];
}

export interface HistoryTimelineWeek {
  key: string;
  startDate: Date | null;
  endDate: Date | null;
  label: string;
  entries: PlayHistoryEntry[];
  days: HistoryTimelineDay[];
}

interface SortableItem extends HistoryTimelineItem {
  index: number;
  timestamp: number | null;
}

interface WeekBuilder extends HistoryTimelineWeek {
  daysByKey: Map<string, HistoryTimelineDay>;
}

function localDayKey(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatDayLabel(date: Date | null): string {
  if (date === null) return "时间未知";
  const weekday = "日一二三四五六"[date.getDay()];
  return `${date.getMonth() + 1}月${date.getDate()}日 周${weekday}`;
}

function formatWeekLabel(startDate: Date | null, endDate: Date | null): string {
  if (startDate === null || endDate === null) return "时间未知";
  const format = (date: Date) => `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
  return `${format(startDate)} – ${format(endDate)}`;
}

export function formatFullDateTime(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "时间未知";
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
  return `${localDayKey(date).replaceAll("-", "/")} ${time}`;
}

function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function startOfLocalWeek(date: Date): Date {
  const start = startOfLocalDay(date);
  const daysSinceMonday = (start.getDay() + 6) % 7;
  start.setDate(start.getDate() - daysSinceMonday);
  start.setHours(0, 0, 0, 0);
  return start;
}

/**
 * Groups valid timestamps into ascending Monday–Sunday local-time weeks.
 * Invalid timestamps retain their input order in a final undated group.
 */
export function groupHistoryByWeek(entries: readonly PlayHistoryEntry[]): HistoryTimelineWeek[] {
  const sorted = entries.map((entry, index): SortableItem => {
    const startedAt = new Date(entry.startedAt);
    const value = startedAt.getTime();
    const valid = Number.isFinite(value);
    return {
      entry,
      startedAt: valid ? startedAt : null,
      timestamp: valid ? value : null,
      index,
    };
  }).sort((a, b) => {
    if (a.timestamp === null || b.timestamp === null) {
      if (a.timestamp === b.timestamp) return a.index - b.index;
      return a.timestamp === null ? 1 : -1;
    }
    return b.timestamp - a.timestamp || a.index - b.index;
  });

  const weeks = new Map<string, WeekBuilder>();
  const undatedItems: HistoryTimelineItem[] = [];

  for (const { entry, startedAt, timestamp } of sorted) {
    const item = { entry, startedAt };
    if (startedAt === null || timestamp === null) {
      undatedItems.push(item);
      continue;
    }

    const weekStart = startOfLocalWeek(startedAt);
    const weekKey = localDayKey(weekStart);
    let week = weeks.get(weekKey);
    if (!week) {
      const weekEnd = new Date(weekStart);
      weekEnd.setDate(weekEnd.getDate() + 6);
      weekEnd.setHours(0, 0, 0, 0);
      week = {
        key: weekKey,
        startDate: weekStart,
        endDate: weekEnd,
        label: formatWeekLabel(weekStart, weekEnd),
        entries: [],
        days: [],
        daysByKey: new Map(),
      };
      weeks.set(weekKey, week);
    }

    const dayDate = startOfLocalDay(startedAt);
    const dayKey = localDayKey(dayDate);
    let day = week.daysByKey.get(dayKey);
    if (!day) {
      day = {
        key: dayKey,
        date: dayDate,
        label: formatDayLabel(dayDate),
        entries: [],
        items: [],
      };
      week.daysByKey.set(dayKey, day);
      week.days.push(day);
    }
    day.items.push(item);
    day.entries.push(entry);
    week.entries.push(entry);
  }

  const result = [...weeks.values()]
    .sort((a, b) => (b.startDate?.getTime() ?? 0) - (a.startDate?.getTime() ?? 0))
    .map(({ daysByKey: _daysByKey, ...week }) => ({
      ...week,
      days: [...week.days].sort((a, b) => (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0)),
    }));

  if (undatedItems.length > 0) {
    result.push({
      key: "undated",
      startDate: null,
      endDate: null,
      label: formatWeekLabel(null, null),
      entries: undatedItems.map((item) => item.entry),
      days: [{
        key: "undated",
        date: null,
        label: formatDayLabel(null),
        entries: undatedItems.map((item) => item.entry),
        items: undatedItems,
      }],
    });
  }

  return result;
}
