import { useCallback, useEffect, useRef, useState } from "react";
import type { PlayHistoryEntry } from "@shared/history";
import type { TemporaryMediaDescriptor } from "@shared/types";
import { api } from "@/lib/api";
import { CONTROL_FADE_SECONDS, controlFadeValue } from "@/lib/control-fade";

export type TemporaryPlayerStatus = "idle" | "loading" | "playing" | "paused" | "ended" | "error";

export type TemporaryMedia = TemporaryMediaDescriptor;

export interface TemporaryPlayerSnapshot {
  status: TemporaryPlayerStatus;
  current: TemporaryMedia | null;
  currentTime: number;
  duration: number;
  repeat: boolean;
  error: string | null;
  notice: string | null;
}

const INITIAL_SNAPSHOT: TemporaryPlayerSnapshot = {
  status: "idle",
  current: null,
  currentTime: 0,
  duration: 0,
  repeat: false,
  error: null,
  notice: null,
};

function getErrorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

function getDuration(audio: HTMLAudioElement): number {
  return Number.isFinite(audio.duration) ? audio.duration : 0;
}

function unloadAudio(audio: HTMLAudioElement | null): void {
  if (!audio) return;
  audio.pause();
  audio.volume = 1;
  audio.removeAttribute("src");
  audio.load();
}

export function useTemporaryPlayer(onHistoryRecorded?: (entry: PlayHistoryEntry) => void) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const currentRef = useRef<TemporaryMedia | null>(null);
  const generationRef = useRef(0);
  const playbackLogRef = useRef({ logged: false });
  const volumeFadeRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const repeatRef = useRef(false);
  const snapshotRef = useRef<TemporaryPlayerSnapshot>(INITIAL_SNAPSHOT);
  const [snapshot, setSnapshot] = useState<TemporaryPlayerSnapshot>(INITIAL_SNAPSHOT);

  const update = useCallback((patch: Partial<TemporaryPlayerSnapshot>) => {
    snapshotRef.current = { ...snapshotRef.current, ...patch };
    setSnapshot(snapshotRef.current);
  }, []);

  const clearVolumeFade = useCallback(() => {
    if (volumeFadeRef.current !== null) clearInterval(volumeFadeRef.current);
    volumeFadeRef.current = null;
  }, []);

  const fadeVolume = useCallback((target: number, onComplete?: () => void) => {
    clearVolumeFade();
    const audio = audioRef.current;
    if (!audio) {
      onComplete?.();
      return;
    }
    const from = Math.min(1, Math.max(0, audio.volume));
    const to = Math.min(1, Math.max(0, target));
    if (from === to) {
      audio.volume = to;
      onComplete?.();
      return;
    }
    const startedAt = performance.now();
    const timer = setInterval(() => {
      if (audioRef.current !== audio) {
        clearInterval(timer);
        if (volumeFadeRef.current === timer) volumeFadeRef.current = null;
        return;
      }
      const progress = (performance.now() - startedAt) / (CONTROL_FADE_SECONDS * 1000);
      audio.volume = controlFadeValue(from, to, progress);
      if (progress >= 1) {
        clearInterval(timer);
        if (volumeFadeRef.current === timer) volumeFadeRef.current = null;
        audio.volume = to;
        onComplete?.();
      }
    }, 16);
    volumeFadeRef.current = timer;
  }, [clearVolumeFade]);

  const logPlayback = useCallback((
    media: TemporaryMedia,
    logState: { logged: boolean },
    generation: number,
  ) => {
    if (logState.logged) return;
    logState.logged = true;

    void (async () => {
      try {
        const entry = await api.logPlayback({
          fileName: media.fileName,
          filePath: media.filePath,
          source: "temporary",
          contentHash: media.contentHash ?? null,
        });
        onHistoryRecorded?.(entry);
      } catch (cause) {
        if (generation !== generationRef.current) return;
        update({
          notice: `播放记录保存失败：${getErrorMessage(cause, "未知错误")}`,
        });
      }
    })();
  }, [onHistoryRecorded, update]);

  const open = useCallback(async (filePath: string) => {
    clearVolumeFade();
    const generation = ++generationRef.current;
    playbackLogRef.current = { logged: false };
    currentRef.current = null;
    unloadAudio(audioRef.current);
    update({
      ...INITIAL_SNAPSHOT,
      status: "loading",
      repeat: repeatRef.current,
    });

    try {
      const media = await api.openTemporary(filePath);
      if (generation !== generationRef.current) return;

      const audio = audioRef.current;
      if (!audio) throw new Error("播放器尚未准备好");

      currentRef.current = media;
      update({ current: media });
      audio.src = `/api/temporary-media/${media.id}`;
      audio.volume = 1;
      audio.playbackRate = 1;
      audio.loop = repeatRef.current;
      audio.load();
      const logState = playbackLogRef.current;
      await audio.play();
      logPlayback(media, logState, generation);
      if (generation !== generationRef.current || currentRef.current !== media) return;

      update({
        status: audio.paused ? "paused" : "playing",
        currentTime: audio.currentTime,
        duration: getDuration(audio),
        error: null,
      });
    } catch (cause) {
      if (generation !== generationRef.current) return;
      update({
        status: "error",
        error: getErrorMessage(cause, "临时音频播放失败"),
      });
    }
  }, [clearVolumeFade, logPlayback, update]);

  const pause = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !currentRef.current) return;
    if (snapshotRef.current.status === "ended" || snapshotRef.current.status === "error") {
      audio.pause();
      return;
    }
    update({ status: "paused", currentTime: audio.currentTime });
    fadeVolume(0, () => {
      audio.pause();
    });
  }, [fadeVolume, update]);

  const resume = useCallback(async () => {
    const audio = audioRef.current;
    const media = currentRef.current;
    if (!audio || !media) return;
    clearVolumeFade();
    if (audio.paused) audio.volume = 0;
    const generation = generationRef.current;
    if (snapshotRef.current.status === "ended") {
      playbackLogRef.current = { logged: false };
    }
    const logState = playbackLogRef.current;

    try {
      audio.playbackRate = 1;
      audio.loop = repeatRef.current;
      await audio.play();
      logPlayback(media, logState, generation);
      if (generation !== generationRef.current || currentRef.current !== media) return;

      update({
        status: audio.paused ? "paused" : "playing",
        currentTime: audio.currentTime,
        duration: getDuration(audio),
        error: null,
      });
      fadeVolume(1);
    } catch (cause) {
      if (generation !== generationRef.current) return;
      update({
        status: "error",
        error: getErrorMessage(cause, "恢复播放失败"),
      });
    }
  }, [clearVolumeFade, fadeVolume, logPlayback, update]);

  const stop = useCallback(() => {
    clearVolumeFade();
    generationRef.current += 1;
    currentRef.current = null;
    unloadAudio(audioRef.current);
    update({
      ...INITIAL_SNAPSHOT,
      repeat: repeatRef.current,
    });
  }, [clearVolumeFade, update]);

  const seek = useCallback((time: number) => {
    const audio = audioRef.current;
    if (!audio || !currentRef.current) return;
    const duration = getDuration(audio);
    const requestedTime = Number.isFinite(time) ? time : 0;
    audio.currentTime = Math.min(Math.max(0, requestedTime), duration);
    update({ currentTime: audio.currentTime });
  }, [update]);

  const toggleRepeat = useCallback(() => {
    const repeat = !repeatRef.current;
    repeatRef.current = repeat;
    if (audioRef.current) audioRef.current.loop = repeat;
    update({ repeat });
  }, [update]);

  useEffect(() => {
    const audio = new Audio();
    audio.preload = "auto";
    audio.volume = 1;
    audio.playbackRate = 1;
    audio.loop = repeatRef.current;
    audioRef.current = audio;

    const onTimeUpdate = () => {
      if (!currentRef.current) return;
      update({ currentTime: audio.currentTime, duration: getDuration(audio) });
    };
    const onLoadedMetadata = () => {
      if (!currentRef.current) return;
      update({ currentTime: audio.currentTime, duration: getDuration(audio) });
    };
    const onEnded = () => {
      if (!currentRef.current || audio.loop) return;
      clearVolumeFade();
      audio.volume = 1;
      update({
        status: "ended",
        currentTime: audio.currentTime,
        duration: getDuration(audio),
      });
    };
    const onError = () => {
      if (!currentRef.current) return;
      clearVolumeFade();
      audio.volume = 1;
      update({ status: "error", error: "临时音频读取失败" });
    };

    audio.addEventListener("timeupdate", onTimeUpdate);
    audio.addEventListener("durationchange", onLoadedMetadata);
    audio.addEventListener("loadedmetadata", onLoadedMetadata);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);

    return () => {
      generationRef.current += 1;
      currentRef.current = null;
      clearVolumeFade();
      audio.removeEventListener("timeupdate", onTimeUpdate);
      audio.removeEventListener("durationchange", onLoadedMetadata);
      audio.removeEventListener("loadedmetadata", onLoadedMetadata);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
      unloadAudio(audio);
      audioRef.current = null;
    };
  }, [clearVolumeFade, update]);

  return {
    ...snapshot,
    open,
    pause,
    resume,
    stop,
    seek,
    toggleRepeat,
  };
}
