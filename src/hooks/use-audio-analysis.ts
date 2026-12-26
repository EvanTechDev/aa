import { useCallback, useEffect, useRef } from "react";
import { api } from "@/lib/api";
import {
  analyzeAudioUrlOffloaded,
  AudioAnalysisWorkerClient,
} from "@/lib/audio-analysis-offload";
import { ADAPTIVE_ANALYSIS_ALGORITHM, type FadeAnalysis, type Track } from "@shared/types";

interface AnalysisResult {
  duration: number;
  analysis: FadeAnalysis;
}

export function useAudioAnalysis(
  tracks: Track[],
  enabled: boolean,
  acceptAnalysis: (id: string, duration: number, analysis: FadeAnalysis) => void,
) {
  const contextRef = useRef<AudioContext | null>(null);
  const analysisClientRef = useRef<AudioAnalysisWorkerClient | null>(null);
  const tasksRef = useRef(new Map<string, Promise<AnalysisResult>>());
  const acceptRef = useRef(acceptAnalysis);
  acceptRef.current = acceptAnalysis;

  const analyze = useCallback((track: Track): Promise<AnalysisResult> => {
    if (track.analysis?.algorithm === ADAPTIVE_ANALYSIS_ALGORITHM && track.duration) {
      return Promise.resolve({ duration: track.duration, analysis: track.analysis });
    }
    const existing = tasksRef.current.get(track.id);
    if (existing) return existing;

    const task = (async () => {
      if (!contextRef.current) contextRef.current = new AudioContext();
      if (!analysisClientRef.current) analysisClientRef.current = new AudioAnalysisWorkerClient();
      const result = await analyzeAudioUrlOffloaded(
        `/api/media/${track.id}`,
        contextRef.current,
        analysisClientRef.current,
      );
      acceptRef.current(track.id, result.duration, result.analysis);
      try {
        await api.saveAnalysis(track.id, result.duration, result.analysis);
      } catch (cause) {
        console.warn("智能分析已在本次会话生效，但保存失败", cause);
      }
      return result;
    })();

    tasksRef.current.set(track.id, task);
    try {
      task.catch(() => tasksRef.current.delete(track.id));
      return task;
    } catch {
      tasksRef.current.delete(track.id);
      throw task;
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const pending = tracks.filter((track) => (
      track.analysis?.algorithm !== ADAPTIVE_ANALYSIS_ALGORITHM || !track.duration
    ));
    void (async () => {
      for (const track of pending) {
        if (cancelled) return;
        try {
          await analyze(track);
        } catch (cause) {
          console.warn(`无法分析 ${track.originalName}`, cause);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [analyze, enabled, tracks]);

  useEffect(() => () => {
    analysisClientRef.current?.terminate();
    analysisClientRef.current = null;
    void contextRef.current?.close();
  }, []);

  return analyze;
}
