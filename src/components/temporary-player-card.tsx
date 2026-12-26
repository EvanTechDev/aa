import { Pause, Play, Repeat2, Square } from "lucide-react";
import type { TemporaryPlayerSnapshot } from "@/hooks/use-temporary-player";
import { Button } from "@/components/ui/button";
import { CommittedSlider } from "@/components/ui/committed-slider";
import { cn, formatTime } from "@/lib/utils";

interface TemporaryPlayerCardProps extends TemporaryPlayerSnapshot {
  onPause: () => void;
  onResume: () => Promise<void>;
  onStop: () => void;
  onSeek: (time: number) => void;
  onToggleRepeat: () => void;
}

const STATUS_LABELS = {
  idle: "准备就绪",
  loading: "正在打开",
  playing: "正在播放",
  paused: "已暂停",
  ended: "播放完毕",
  error: "播放失败",
} as const;

export function TemporaryPlayerCard({
  status,
  current,
  currentTime,
  duration,
  repeat,
  error,
  notice,
  onPause,
  onResume,
  onStop,
  onSeek,
  onToggleRepeat,
}: TemporaryPlayerCardProps) {
  const playing = status === "playing";
  const canResume = current !== null && status !== "loading" && status !== "playing";

  return (
    <section className="mb-8 rounded-xl border border-border bg-card p-4 shadow-card sm:p-5" aria-label="临时文件播放">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">临时文件 · {STATUS_LABELS[status]}</p>
          <h2 className="mt-1 break-words text-base font-medium">
            {current?.fileName ?? "正在读取文件…"}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">不加入播放列表 · 原始音质播放</p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label={repeat ? "关闭单曲循环" : "开启单曲循环"}
          aria-pressed={repeat}
          title="单曲循环"
          onClick={onToggleRepeat}
          className={cn("shrink-0", repeat && "bg-accent text-foreground")}
        >
          <Repeat2 />
        </Button>
      </div>

      <div className="mt-5">
        <CommittedSlider
          value={currentTime}
          max={Math.max(0.1, duration)}
          step={0.1}
          onCommit={onSeek}
          disabled={!current || status === "loading"}
          aria-label="临时文件播放进度"
        />
        <div className="mt-2 flex justify-between text-xs tabular-nums text-muted-foreground">
          <span>{formatTime(currentTime)}</span>
          <span>{formatTime(duration)}</span>
        </div>
      </div>

      <div className="mt-4 flex items-center gap-2">
        <Button
          size="icon"
          aria-label={playing ? "暂停临时文件" : "播放临时文件"}
          disabled={!playing && !canResume}
          onClick={() => { if (playing) onPause(); else void onResume(); }}
        >
          {playing ? <Pause /> : <Play className="ml-0.5" />}
        </Button>
        <Button variant="outline" onClick={onStop} disabled={status === "idle"}>
          <Square />停止
        </Button>
      </div>

      {notice ? <p role="status" className="mt-4 text-xs text-muted-foreground">{notice}</p> : null}
      {error ? <p role="alert" className="mt-4 text-sm text-destructive">{error}</p> : null}
    </section>
  );
}
