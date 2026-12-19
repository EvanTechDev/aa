import type { Schedule } from "@shared/types";

function minutesAt(date: Date) {
  return date.getHours() * 60 + date.getMinutes();
}

function timeToMinutes(value: string) {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

export function isScheduleActive(schedule: Schedule, date: Date): boolean {
  if (!schedule.enabled || schedule.days.length === 0) return false;
  const start = timeToMinutes(schedule.start);
  const end = timeToMinutes(schedule.end);
  const now = minutesAt(date);
  const today = date.getDay();
  const yesterday = (today + 6) % 7;

  if (start === end) return schedule.days.includes(today);
  if (start < end) {
    return schedule.days.includes(today) && now >= start && now < end;
  }
  return (
    (schedule.days.includes(today) && now >= start) ||
    (schedule.days.includes(yesterday) && now < end)
  );
}

export function getActiveSchedule(schedules: Schedule[], date: Date) {
  return schedules.find((schedule) => isScheduleActive(schedule, date)) ?? null;
}
