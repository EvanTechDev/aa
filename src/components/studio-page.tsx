import { useEffect, useState } from "react";
import { CircleStop, Pause, Play, SkipForward } from "lucide-react";
import type { Settings, Track } from "@shared/types";
import type { PlayerSnapshot } from "@/hooks/use-broadcast-player";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { CommittedSlider } from "@/components/ui/committed-slider";
import { cn, formatTime } from "@/lib/utils";

interface StudioPageProps {
  tracks: Track[];
  queue: Track[];
  settings: Settings;
  player: PlayerSnapshot & {
    playTrack: (track: Track) => Promise<void>;
    pause: () => void;
    resume: () => Promise<void>;
    seek: (time: number) => void;
    stop: () => void;
    skip: () => void;
  };
  onSettings: (patch: Partial<Settings>) => Promise<void>;
}

function VolumeControl({ settings, onSettings }: Pick<StudioPageProps, "settings" | "onSettings">) {
  const [volume, setVolume] = useState(settings.globalVolume);
  useEffect(() => setVolume(settings.globalVolume), [settings.globalVolume]);

  return (
    <div className="flex items-center gap-3">
      <span className="shrink-0 text-sm text-muted-foreground">音量</span>
      <Slider
        value={[volume * 100]}
        max={100}
        step={1}
        onValueChange={([value]) => setVolume(value / 100)}
        onValueCommit={([value]) => void onSettings({ globalVolume: value / 100 })}
        className="min-w-20 flex-1"
      />
      <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">{Math.round(volume * 100)}%</span>
    </div>
  );
}

const ENHANCEMENT_OPTIONS = [
  { key: "shortTermLeveling", label: "短期响度微调", description: "缓慢缩小极端段落落差" },
  { key: "busCompression", label: "轻度总线压缩", description: "约 1.3:1，保留音乐动态" },
  { key: "multibandDynamics", label: "多频段动态", description: "低／中／高频独立轻控制" },
  { key: "deEsser", label: "De-esser", description: "只减弱过强齿音，最多约 2 dB" },
  { key: "subsonicHighPass", label: "异常次声高通", description: "仅在分析发现异常时启用" },
  { key: "stereoWidth", label: "轻微立体声宽度", description: "Side 最多 +1 dB，保持单声道兼容" },
] as const;

export function StudioPage({ tracks, queue, settings, player, onSettings }: StudioPageProps) {
  const current = tracks.find((track) => track.id === player.currentTrackId)
    ?? queue[0]
    ?? null;
  const currentIndex = current ? queue.findIndex((track) => track.id === current.id) : -1;
  const next = settings.mode === "shuffle" || queue.length === 0
    ? null
    : currentIndex < 0
      ? queue[0]
      : currentIndex === queue.length - 1 && settings.mode === "sequence"
        ? null
        : queue[(currentIndex + 1) % queue.length];
  const effectiveAnalysis = current?.analysis ?? null;
  const playing = player.status === "playing";
  const isBusy = player.status === "analyzing" || player.status === "stopping";
  const currentTime = current && player.currentTrackId === current.id ? player.currentTime : 0;
  const duration = Math.max(0.1, effectiveAnalysis?.effectiveEnd ?? (player.duration || current?.duration || 1));
  const status = player.status === "gap"
    ? `${player.gapRemaining.toFixed(1)} 秒后继续`
    : {
        idle: "准备就绪",
        analyzing: "正在准备播放",
        playing: "正在播放",
        paused: "已暂停",
        stopping: "正在停止",
      }[player.status];

  const togglePlayback = () => {
    if (!current) return;
    if (playing) player.pause();
    else if (player.status === "paused") void player.resume();
    else void player.playTrack(current);
  };

  return (
    <div className="mx-auto max-w-3xl py-2 sm:py-6">
      {current ? (
        <section aria-label="当前播放">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <span className={cn("size-1.5 shrink-0 rounded-full bg-muted-foreground/45", playing && "on-air-dot bg-primary")} />
            <p>{status}</p>
          </div>

          <div className="mt-8 sm:mt-10">
            <h1 className="break-words text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">{current.title}</h1>
            <p className="mt-2 text-base text-muted-foreground">{current.artist || "未知艺术家"}</p>
          </div>

          <div className="mt-10">
            <CommittedSlider
              value={currentTime}
              max={duration}
              step={0.1}
              onCommit={player.seek}
              aria-label="播放进度"
            />
            <div className="mt-2 flex justify-between text-xs tabular-nums text-muted-foreground">
              <span>{formatTime(currentTime)}</span>
              <span>{formatTime(duration)}</span>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-2">
            <Button size="icon-lg" onClick={togglePlayback} disabled={isBusy} aria-label={playing ? "暂停" : "播放"}>
              {playing ? <Pause className="size-5" /> : <Play className="ml-0.5 size-5" />}
            </Button>
            <Button variant="outline" size="icon-lg" onClick={player.skip} disabled={queue.length < 2 || isBusy} aria-label="下一首">
              <SkipForward className="size-5" />
            </Button>
             <Button variant="ghost" onClick={player.stop} disabled={player.status === "idle" || isBusy} className="ml-1">
              <CircleStop />
              1 秒停止
            </Button>
          </div>

          <div className="mt-7 border-t border-border pt-5">
            <VolumeControl settings={settings} onSettings={onSettings} />
          </div>
        </section>
      ) : (
        <section className="flex min-h-64 flex-col justify-center py-12">
          <h1 className="text-xl font-semibold">还没有音乐</h1>
          <p className="mt-2 text-sm text-muted-foreground">先到播放列表页面导入音频，再开始播放。</p>
        </section>
      )}

      {!player.enabled && current ? (
        <div className="mt-8 flex flex-col gap-4 rounded-lg border border-border bg-muted/50 p-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-muted-foreground">首次播放需要允许浏览器播放声音。</p>
          <Button onClick={() => void player.playTrack(current)} className="shrink-0">
            <Play />
            启用自动播放
          </Button>
        </div>
      ) : null}

      {player.notice ? <div className="mt-5 rounded-lg border border-border bg-muted/50 px-4 py-3 text-sm text-foreground">{player.notice}</div> : null}
      {player.error ? <div role="alert" className="mt-5 rounded-lg border border-destructive/25 bg-destructive/5 px-4 py-3 text-sm text-destructive">{player.error}</div> : null}

      {current ? (
        <div className="mt-9 space-y-5">
          <section className="border-t border-border pt-5" aria-label="下一首">
            <h2 className="text-xs font-medium text-muted-foreground">下一首</h2>
            {settings.mode === "shuffle" ? (
              <p className="mt-2 text-sm">随机选择</p>
            ) : next ? (
              <div className="mt-2 flex min-w-0 items-baseline justify-between gap-4">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{next.title}</p>
                  <p className="mt-1 truncate text-xs text-muted-foreground">{next.artist || "未知艺术家"}</p>
                </div>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{formatTime(next.duration)}</span>
              </div>
            ) : (
              <p className="mt-2 text-sm text-muted-foreground">播完后停止</p>
            )}
          </section>

          <details className="border-t border-border pt-4 text-sm">
            <summary className="w-fit cursor-pointer rounded-md px-1 py-1 text-muted-foreground outline-none transition hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">播放设置</summary>
            <div className="mt-5 grid gap-5 sm:grid-cols-3">
              <label className="block space-y-2">
                <span className="text-xs text-muted-foreground">播放顺序</span>
                <select
                  value={settings.mode}
                  onChange={(event) => void onSettings({ mode: event.target.value as Settings["mode"] })}
                  className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="loop">列表循环</option>
                  <option value="sequence">顺序播完停止</option>
                  <option value="shuffle">随机播放</option>
                </select>
              </label>
              <label className="block space-y-3">
                <span className="flex justify-between text-xs text-muted-foreground"><span>默认间隔</span><span className="tabular-nums">{settings.gapSeconds} 秒</span></span>
                <CommittedSlider value={settings.gapSeconds} min={2} max={4} step={0.1} onCommit={(value) => void onSettings({ gapSeconds: value })} aria-label="默认歌曲间隔秒数" />
              </label>
              <label className="block space-y-3">
                <span className="flex justify-between text-xs text-muted-foreground"><span>默认淡入</span><span className="tabular-nums">{settings.fadeInSeconds} 秒</span></span>
                <CommittedSlider value={settings.fadeInSeconds} min={0} max={15} step={0.5} onCommit={(value) => void onSettings({ fadeInSeconds: value })} aria-label="开始淡入秒数" />
              </label>
            </div>
          </details>

          <details className="border-t border-border pt-4 text-sm">
            <summary className="w-fit cursor-pointer list-none rounded-md px-1 py-1 font-medium outline-none transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background [&::-webkit-details-marker]:hidden">音质增强</summary>
            <div className="mt-5 grid gap-5 sm:grid-cols-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-muted-foreground">启用可选增强</span>
                <Switch aria-label="启用可选增强" checked={settings.audioEnhancementEnabled} onCheckedChange={(checked) => onSettings({ audioEnhancementEnabled: checked })} />
              </div>
              {ENHANCEMENT_OPTIONS.map((option) => (
                <div key={option.key} className="flex items-start justify-between gap-3">
                  <span>
                    <span className="block text-xs text-muted-foreground">{option.label}</span>
                    <span className="mt-1 block text-[11px] leading-4 text-muted-foreground/70">{option.description}</span>
                  </span>
                  <Switch
                    aria-label={option.label}
                    checked={settings[option.key]}
                    disabled={!settings.audioEnhancementEnabled}
                    onCheckedChange={(checked) => onSettings({ [option.key]: checked } as Partial<Settings>)}
                  />
                </div>
              ))}
              <p className="col-span-full text-[11px] leading-4 text-muted-foreground/70">真峰值保护始终启用；可选效果默认关闭。</p>
            </div>
          </details>
        </div>
      ) : null}
    </div>
  );
}
