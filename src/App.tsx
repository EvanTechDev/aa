import { useCallback, useEffect, useRef, useState } from "react";
import type { HistoryCandidate, PlayHistoryEntry } from "@shared/history";
import type { Settings, Track } from "@shared/types";
import { AppHeader } from "@/components/app-header";
import type { Page } from "@/components/app-header";
import { HistoryPage } from "@/components/history-page";
import { LibraryPage } from "@/components/library-page";
import { StudioPage } from "@/components/studio-page";
import { TemporaryPlayerCard } from "@/components/temporary-player-card";
import { Button } from "@/components/ui/button";
import { useAudioAnalysis } from "@/hooks/use-audio-analysis";
import { useBroadcastPlayer } from "@/hooks/use-broadcast-player";
import { useDuplicateConfirmation } from "@/hooks/use-duplicate-confirmation";
import { useRadioState } from "@/hooks/use-radio-state";
import { useTemporaryPlayer } from "@/hooks/use-temporary-player";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { appendHistoryEntry, historyInputForTrack } from "@/lib/play-history";
import { isDesktopApp } from "@/lib/runtime";

const EMPTY_TRACKS: Track[] = [];
const DEFAULT_SETTINGS: Settings = {
  globalVolume: 0.8,
  fadeInSeconds: 3,
  gapSeconds: 3,
  audioEnhancementEnabled: true,
  shortTermLeveling: false,
  busCompression: false,
  multibandDynamics: false,
  deEsser: false,
  subsonicHighPass: false,
  stereoWidth: false,
  mode: "loop",
};

export default function App() {
  const [page, setPage] = useState<Page>("studio");
  const [historyEntries, setHistoryEntries] = useState<PlayHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { state, loading, error, refresh, decoder, updateSettings, acceptAnalysis } = useRadioState();
  const tracks = state?.tracks ?? EMPTY_TRACKS;
  const settings = state?.settings ?? DEFAULT_SETTINGS;
  const analyze = useAudioAnalysis(tracks, true, acceptAnalysis);

  const appendHistory = useCallback((entry: PlayHistoryEntry) => {
    setHistoryEntries((current) => appendHistoryEntry(current, entry));
  }, []);

  const recordPlaylistPlayback = useCallback(async (track: Track) => {
    try {
      const entry = await api.logPlayback(historyInputForTrack(track));
      appendHistory(entry);
    } catch (cause) {
      setNotice(`播放记录保存失败：${errorMessage(cause, "未知错误")}`);
    }
  }, [appendHistory]);

  const player = useBroadcastPlayer(tracks, settings, analyze, recordPlaylistPlayback);
  const temporaryPlayer = useTemporaryPlayer(appendHistory);
  const duplicates = useDuplicateConfirmation();
  const enabledRef = useRef(player.enabled);
  const temporaryQueueRef = useRef<Promise<void>>(Promise.resolve());
  const initialFilesRequestedRef = useRef(false);
  enabledRef.current = player.enabled;

  const refreshHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const result = await api.history();
      setHistoryEntries(result.entries);
      setHistoryError(null);
    } catch (cause) {
      setHistoryError(`播放记录读取失败：${errorMessage(cause, "无法连接本地播放服务")}`);
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshHistory();
  }, [refreshHistory]);

  useEffect(() => {
    if (page === "history") void refreshHistory();
  }, [page, refreshHistory]);

  const processTemporaryPaths = useCallback(async (paths: string[]) => {
    const candidates: (HistoryCandidate & { filePath: string })[] = [];
    for (const filePath of paths) {
      try {
        const preview = await api.previewImportPaths([filePath]);
        if (preview.candidates.length === 0) {
          setNotice(`无法临时播放：${filePath} 不是支持的音频或 MP4 文件`);
          continue;
        }
        candidates.push({ filePath, ...preview.candidates[0] });
      } catch (cause) {
        setNotice(`临时文件预检失败：${errorMessage(cause, "未知错误")}`);
      }
    }
    if (candidates.length === 0) return;
    if (!await duplicates.confirm(candidates, "temporary")) return;

    player.stop();
    setPage("studio");
    for (const candidate of candidates) {
      await temporaryPlayer.open(candidate.filePath);
    }
  }, [duplicates.confirm, player.stop, temporaryPlayer.open]);

  const enqueueTemporaryPaths = useCallback((paths: string[]) => {
    if (paths.length === 0) return;
    temporaryQueueRef.current = temporaryQueueRef.current
      .then(() => processTemporaryPaths(paths))
      .catch((cause) => {
        setNotice(`临时文件打开失败：${errorMessage(cause, "未知错误")}`);
      });
  }, [processTemporaryPaths]);

  useEffect(() => {
    if (!isDesktopApp()) return;
    let active = true;
    let unlisten: (() => void) | undefined;

    const register = async () => {
      try {
        const [{ invoke }, { listen }] = await Promise.all([
          import("@tauri-apps/api/core"),
          import("@tauri-apps/api/event"),
        ]);
        if (!active) return;
        const stopListening = await listen<string[]>("open-files", (event) => {
          if (active) enqueueTemporaryPaths(event.payload);
        });
        if (!active) {
          stopListening();
          return;
        }
        unlisten = stopListening;

        if (!initialFilesRequestedRef.current) {
          initialFilesRequestedRef.current = true;
          const paths = await invoke<string[]>("take_pending_files");
          enqueueTemporaryPaths(paths);
        }
      } catch (cause) {
        if (active) setNotice(`文件关联初始化失败：${errorMessage(cause, "未知错误")}`);
      }
    };

    void register();
    return () => {
      active = false;
      unlisten?.();
    };
  }, [enqueueTemporaryPaths]);

  useEffect(() => {
    if (!state || !enabledRef.current) return;
    const current = state.tracks.find((track) => track.id === player.currentTrackId);
    if (current) return;
    if (state.tracks.length === 0 || player.status === "gap") {
      player.stop();
    } else if (player.status !== "idle") {
      void player.playTrack(state.tracks[0]);
    }
  }, [state?.tracks]);

  if (loading && !state) {
    return <div className="flex min-h-screen items-center justify-center bg-background text-sm text-muted-foreground">播放器载入中…</div>;
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <AppHeader page={page} onPage={setPage} decoder={decoder} />
      <main className="mx-auto max-w-6xl px-4 py-5 sm:px-6 sm:py-8">
        {error ? <div className="mb-4 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">{error}<button className="ml-3 underline" onClick={() => void refresh()}>重试</button></div> : null}
        {notice ? <div role="status" className="mb-4 rounded-lg border border-border bg-muted/50 px-4 py-3 text-sm">{notice}</div> : null}

        {page === "studio" && (temporaryPlayer.current || temporaryPlayer.status !== "idle") ? (
          <TemporaryPlayerCard
            {...temporaryPlayer}
            onPause={temporaryPlayer.pause}
            onResume={temporaryPlayer.resume}
            onStop={temporaryPlayer.stop}
            onSeek={temporaryPlayer.seek}
            onToggleRepeat={temporaryPlayer.toggleRepeat}
          />
        ) : null}

        {page === "studio" ? (
          <StudioPage
            tracks={tracks}
            queue={tracks}
            settings={settings}
            player={player}
            onSettings={updateSettings}
          />
        ) : page === "library" ? (
          <LibraryPage
            tracks={tracks}
            settings={settings}
            decoder={decoder}
            onRefresh={refresh}
            onPlay={player.playTrack}
          />
        ) : (
          <div className="mx-auto max-w-4xl">
            <div className="mb-5 flex items-center justify-between gap-4">
              <p className="text-xs text-muted-foreground">日志永久保存在本机，未听完或停止也会保留。</p>
              <Button variant="outline" size="sm" onClick={() => void refreshHistory()} disabled={historyLoading}>
                {historyLoading ? "刷新中…" : "刷新"}
              </Button>
            </div>
            {historyError ? (
              <div role="alert" className="mb-4 rounded-lg border border-destructive/25 bg-destructive/5 px-4 py-3 text-sm text-destructive">
                {historyError}<button className="ml-3 underline" onClick={() => void refreshHistory()}>重试</button>
              </div>
            ) : null}
            {historyLoading && historyEntries.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-6 py-14 text-center text-sm text-muted-foreground">播放记录载入中…</p>
            ) : (
              <HistoryPage entries={historyEntries} />
            )}
          </div>
        )}
      </main>
      {duplicates.dialog}
    </div>
  );
}
