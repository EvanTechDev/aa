import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, RefreshCw } from "lucide-react";
import type { Settings } from "@shared/types";
import { AppHeader, type Page } from "@/components/app-header";
import { LibraryPage } from "@/components/library-page";
import { SchedulesPage } from "@/components/schedules-page";
import { StudioPage } from "@/components/studio-page";
import { Button } from "@/components/ui/button";
import { useAudioAnalysis } from "@/hooks/use-audio-analysis";
import { useBroadcastPlayer } from "@/hooks/use-broadcast-player";
import { useRadioState } from "@/hooks/use-radio-state";
import { getActiveSchedule } from "@/lib/schedule";

const DEFAULT_SETTINGS: Settings = {
  globalVolume: 0.8,
  fadeInSeconds: 3,
  gapSeconds: 3,
  mode: "loop",
  activePlaylistId: "all",
  schedulingEnabled: true,
};

export default function App() {
  const [page, setPage] = useState<Page>("studio");
  const [pageError, setPageError] = useState<string | null>(null);
  const [clock, setClock] = useState(new Date());
  const {
    state,
    decoder,
    loading,
    error,
    refresh,
    updateSettings,
    acceptAnalysis,
  } = useRadioState();
  const tracks = useMemo(() => state?.tracks ?? [], [state]);
  const playlists = useMemo(() => state?.playlists ?? [], [state]);
  const schedules = useMemo(() => state?.schedules ?? [], [state]);
  const settings = state?.settings ?? DEFAULT_SETTINGS;
  const analyze = useAudioAnalysis(tracks, true, acceptAnalysis);
  const queue = useMemo(() => {
    if (settings.activePlaylistId === "all") return tracks;
    const playlist = playlists.find((item) => item.id === settings.activePlaylistId);
    if (!playlist) return tracks;
    return playlist.trackIds
      .map((id) => tracks.find((track) => track.id === id))
      .filter((track): track is (typeof tracks)[number] => Boolean(track));
  }, [playlists, settings.activePlaylistId, tracks]);
  const player = useBroadcastPlayer(queue, settings, analyze);
  const scheduleControlledRef = useRef(false);
  const previousPlaylistRef = useRef<string | null>(null);

  const activeSchedule = settings.schedulingEnabled
    ? getActiveSchedule(schedules, clock)
    : null;
  const activeScheduleId = activeSchedule?.id ?? null;
  const scheduledPlaylistId = activeSchedule?.playlistId ?? null;
  const automationRunning = player.status === "playing"
    || player.status === "gap"
    || player.status === "analyzing";

  useEffect(() => {
    const timer = setInterval(() => setClock(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!state) return;
    if (scheduledPlaylistId) {
      scheduleControlledRef.current = true;
      if (settings.activePlaylistId !== scheduledPlaylistId) {
        void updateSettings({ activePlaylistId: scheduledPlaylistId }).catch((cause) => {
          setPageError(cause instanceof Error ? cause.message : "节目单切换失败");
        });
      }
    } else if (scheduleControlledRef.current) {
      scheduleControlledRef.current = false;
      if (settings.activePlaylistId !== "all") {
        void updateSettings({ activePlaylistId: "all" }).catch(() => undefined);
      }
    }
  }, [activeScheduleId, scheduledPlaylistId, settings.activePlaylistId, state, updateSettings]);

  useEffect(() => {
    if (!state) return;
    if (previousPlaylistRef.current === null) {
      previousPlaylistRef.current = settings.activePlaylistId;
      return;
    }
    if (previousPlaylistRef.current !== settings.activePlaylistId) {
      previousPlaylistRef.current = settings.activePlaylistId;
      if (automationRunning && queue[0]) void player.playTrack(queue[0]);
    }
  }, [automationRunning, queue, settings.activePlaylistId, state]);

  const onSettings = async (patch: Partial<Settings>) => {
    setPageError(null);
    try {
      await updateSettings(patch);
    } catch (cause) {
      setPageError(cause instanceof Error ? cause.message : "设置保存失败");
      throw cause;
    }
  };

  if (loading) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <div className="text-center">
          <span className="mx-auto mb-4 flex size-12 items-center justify-center rounded-xl bg-primary text-primary-foreground"><RefreshCw className="size-5 animate-spin" /></span>
          <p className="text-lg font-semibold">正在加载播放器</p>
          <p className="mt-1 text-sm text-muted-foreground">读取本地曲库与播出规则</p>
        </div>
      </main>
    );
  }

  if (!state) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <div className="max-w-md rounded-xl border border-destructive/25 bg-card p-6 text-center shadow-card">
          <AlertCircle className="mx-auto mb-3 size-8 text-destructive" />
          <h1 className="text-lg font-semibold">无法连接本地播放服务</h1>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">{error ?? "请确认 Bun 服务已经启动。"}</p>
          <p className="mt-3 rounded-lg bg-secondary p-3 font-mono text-xs">bun run dev</p>
          <Button className="mt-4" onClick={() => void refresh()}><RefreshCw />重新连接</Button>
        </div>
      </main>
    );
  }

  return (
    <div className="min-h-screen">
      <AppHeader page={page} onPage={setPage} decoder={decoder} />
      <main className="mx-auto max-w-[1500px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        {pageError || error ? (
          <div role="alert" className="mb-5 flex items-center gap-2 rounded-xl border border-destructive/25 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            <AlertCircle className="size-4 shrink-0" />{pageError ?? error}
          </div>
        ) : null}
        {page === "studio" ? (
          <StudioPage
            tracks={tracks}
            queue={queue}
            playlists={playlists}
            schedules={schedules}
            settings={settings}
            player={player}
            onSettings={onSettings}
          />
        ) : null}
        {page === "library" ? (
          <LibraryPage
            tracks={tracks}
            playlists={playlists}
            settings={settings}
            decoder={decoder}
            onRefresh={refresh}
            onSettings={onSettings}
            onPlay={async (track) => {
              await player.playTrack(track);
              setPage("studio");
            }}
            onOpenStudio={() => setPage("studio")}
          />
        ) : null}
        {page === "schedules" ? (
          <SchedulesPage
            schedules={schedules}
            playlists={playlists}
            settings={settings}
            onSettings={onSettings}
            onChange={refresh}
          />
        ) : null}
      </main>
      <footer className="mx-auto flex max-w-[1500px] flex-col gap-1 px-4 pb-6 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
        <span>声音只在此控制台打开时播出；建议使用固定窗口并关闭系统自动休眠。</span>
        <span className="font-mono">Bun · local-first · v0.1.0</span>
      </footer>
    </div>
  );
}
