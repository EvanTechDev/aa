import type { Track } from "@shared/types";
import { ENDING_ECHO } from "./ending-echo";
import { planAutoGap } from "./transition";

export interface PlaybackDurationEstimate {
  seconds: number;
  pending: number;
}

function effectiveTrackSeconds(track: Track): number | null {
  const end = track.analysis?.effectiveEnd ?? track.duration;
  if (end === null || end === undefined || !Number.isFinite(end) || end < 0) return null;
  const start = Math.min(end, Math.max(0, track.analysis?.startAt ?? 0));
  return Math.max(0, end - start) + ENDING_ECHO.tailSeconds;
}

export function estimatePlaybackDuration(tracks: Track[], gapSeconds: number): PlaybackDurationEstimate {
  let seconds = 0;
  let pending = 0;
  for (let index = 0; index < tracks.length; index += 1) {
    const track = tracks[index];
    const duration = effectiveTrackSeconds(track);
    if (duration === null) pending += 1;
    else seconds += duration;
    if (index < tracks.length - 1) {
      seconds += planAutoGap(track, tracks[index + 1], gapSeconds);
    }
  }
  return { seconds, pending };
}

export function formatEstimatedCompletion(seconds: number, from = new Date()): string {
  const safeSeconds = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const finish = new Date(from.getTime() + safeSeconds * 1000);
  const time = `${String(finish.getHours()).padStart(2, "0")}:${String(finish.getMinutes()).padStart(2, "0")}`;
  const startDay = new Date(from.getFullYear(), from.getMonth(), from.getDate()).getTime();
  const finishDay = new Date(finish.getFullYear(), finish.getMonth(), finish.getDate()).getTime();
  const daysLater = Math.round((finishDay - startDay) / 86_400_000);
  if (daysLater <= 0) return time;
  if (daysLater === 1) return `明天 ${time}`;
  return `${finish.getMonth() + 1}月${finish.getDate()}日 ${time}`;
}
