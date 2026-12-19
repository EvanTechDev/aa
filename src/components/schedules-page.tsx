import { useState } from "react";
import { CalendarClock, Plus, Trash2 } from "lucide-react";
import type { Playlist, Schedule, Settings } from "@shared/types";
import { api } from "@/lib/api";
import { isScheduleActive } from "@/lib/schedule";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

const WEEK_DAYS = [
  { value: 1, label: "一" },
  { value: 2, label: "二" },
  { value: 3, label: "三" },
  { value: 4, label: "四" },
  { value: 5, label: "五" },
  { value: 6, label: "六" },
  { value: 0, label: "日" },
];

interface SchedulesPageProps {
  schedules: Schedule[];
  playlists: Playlist[];
  settings: Settings;
  onSettings: (patch: Partial<Settings>) => Promise<void>;
  onChange: () => Promise<void>;
}

export function SchedulesPage({ schedules, playlists, settings, onSettings, onChange }: SchedulesPageProps) {
  const [name, setName] = useState("早间广播");
  const [playlistId, setPlaylistId] = useState("all");
  const [days, setDays] = useState([1, 2, 3, 4, 5]);
  const [start, setStart] = useState("07:30");
  const [end, setEnd] = useState("08:00");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await onChange();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败");
    } finally {
      setBusy(false);
    }
  };

  const create = () => run(async () => {
    if (!name.trim()) throw new Error("请填写节目名称");
    if (days.length === 0) throw new Error("至少选择一个星期");
    await api.createSchedule({ name: name.trim(), playlistId, days, start, end, enabled: true });
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">定时节目单</h1>
          <p className="mt-2 text-sm text-muted-foreground">到点自动切换列表；跨午夜时段同样适用，多个规则同时命中时最上方优先。</p>
        </div>
        <label className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm">
          <span>启用定时切换</span>
          <Switch checked={settings.schedulingEnabled} onCheckedChange={(checked) => void onSettings({ schedulingEnabled: checked })} />
        </label>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(300px,0.75fr)_minmax(0,1.25fr)]">
        <Card>
          <CardHeader>
            <CardTitle>新增播出规则</CardTitle>
            <CardDescription>例如工作日 07:30 自动播放早间节目</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <label className="block space-y-1.5 text-sm">
              <span className="text-muted-foreground">节目名称</span>
              <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={60} />
            </label>
            <label className="block space-y-1.5 text-sm">
              <span className="text-muted-foreground">播放列表</span>
              <select value={playlistId} onChange={(event) => setPlaylistId(event.target.value)} className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <option value="all">全部音乐</option>
                {playlists.map((playlist) => <option key={playlist.id} value={playlist.id}>{playlist.name}（{playlist.trackIds.length} 首）</option>)}
              </select>
            </label>
            <div className="space-y-2">
              <span className="text-sm text-muted-foreground">播出星期</span>
              <div className="grid grid-cols-7 gap-1">
                {WEEK_DAYS.map((day) => (
                  <button
                    key={day.value}
                    type="button"
                    aria-pressed={days.includes(day.value)}
                    onClick={() => setDays((current) => current.includes(day.value) ? current.filter((value) => value !== day.value) : [...current, day.value])}
                    className={cn("aspect-square rounded-lg border border-border text-sm outline-none transition focus-visible:ring-2 focus-visible:ring-ring", days.includes(day.value) ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-accent")}
                  >
                    {day.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1.5 text-sm"><span className="text-muted-foreground">开始</span><Input type="time" value={start} onChange={(event) => setStart(event.target.value)} /></label>
              <label className="block space-y-1.5 text-sm"><span className="text-muted-foreground">结束</span><Input type="time" value={end} onChange={(event) => setEnd(event.target.value)} /></label>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">开始与结束时间相同时，表示在选定日期全天播出。</p>
            <Button onClick={() => void create()} disabled={busy} className="w-full"><Plus />添加播出规则</Button>
          </CardContent>
        </Card>

        <div className="space-y-3">
          {schedules.length ? schedules.map((schedule, index) => {
            const active = settings.schedulingEnabled && isScheduleActive(schedule, new Date());
            const playlistName = schedule.playlistId === "all" ? "全部音乐" : playlists.find((item) => item.id === schedule.playlistId)?.name ?? "列表已删除";
            return (
              <Card key={schedule.id} className={cn(active && "border-primary")}>
                <CardContent className="p-5">
                  <div className="flex items-start gap-3">
                    <span className={cn("flex size-10 shrink-0 items-center justify-center rounded-lg", active ? "bg-primary text-primary-foreground" : "bg-secondary text-secondary-foreground")}>
                      <CalendarClock className="size-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="font-semibold">{schedule.name}</h2>
                        {active ? <Badge className="border-primary bg-primary text-primary-foreground">正在播出</Badge> : null}
                        {!schedule.enabled ? <Badge>已停用</Badge> : null}
                      </div>
                      <p className="mt-1 text-sm text-muted-foreground">{playlistName} · 优先级 {index + 1}</p>
                      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
                        <span className="font-mono text-xl tabular-nums">{schedule.start}–{schedule.end}</span>
                        <div className="flex gap-1">
                          {WEEK_DAYS.map((day) => <span key={day.value} className={cn("flex size-6 items-center justify-center rounded-md text-xs", schedule.days.includes(day.value) ? "bg-secondary font-semibold text-foreground" : "text-muted-foreground/45")}>{day.label}</span>)}
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Switch checked={schedule.enabled} onCheckedChange={(enabled) => void run(() => api.updateSchedule(schedule.id, { enabled }))} aria-label={`${schedule.enabled ? "停用" : "启用"}${schedule.name}`} />
                      <Button variant="ghost" size="icon" onClick={() => void run(() => api.deleteSchedule(schedule.id))} aria-label={`删除${schedule.name}`}><Trash2 className="text-destructive" /></Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          }) : (
            <Card className="border-dashed">
              <CardContent className="flex min-h-64 flex-col items-center justify-center text-center">
                <CalendarClock className="mb-3 size-8 text-muted-foreground" />
                <p className="font-medium">还没有定时规则</p>
                <p className="mt-1 text-sm text-muted-foreground">添加第一条规则，让广播到点自动换节目。</p>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
      {error ? <div role="alert" className="rounded-xl border border-destructive/25 bg-destructive/5 px-4 py-3 text-sm text-destructive">{error}</div> : null}
    </div>
  );
}
