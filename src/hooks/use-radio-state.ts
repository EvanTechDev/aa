import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { AppState, DecoderStatus, FadeAnalysis, Settings } from "@shared/types";

export function useRadioState() {
  const [state, setState] = useState<AppState | null>(null);
  const [decoder, setDecoder] = useState<DecoderStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [nextState, nextDecoder] = await Promise.all([api.state(), api.decoder()]);
      setState(nextState);
      setDecoder(nextDecoder);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法连接本地播放服务");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const updateSettings = useCallback(async (patch: Partial<Settings>) => {
    setState((current) => current
      ? { ...current, settings: { ...current.settings, ...patch } }
      : current);
    try {
      await api.updateSettings(patch);
    } catch (cause) {
      await refresh();
      throw cause;
    }
  }, [refresh]);

  const acceptAnalysis = useCallback((id: string, duration: number, analysis: FadeAnalysis) => {
    setState((current) => current ? {
      ...current,
      tracks: current.tracks.map((track) => track.id === id
        ? { ...track, duration, analysis }
        : track),
    } : current);
  }, []);

  return {
    state,
    setState,
    decoder,
    loading,
    error,
    refresh,
    updateSettings,
    acceptAnalysis,
  };
}
