import type { PlayHistoryEntry } from "@shared/history";
import { Badge } from "@/components/ui/badge";
import { groupHistoryByWeek } from "@/lib/history-timeline";
import { formatFullDateTime } from "@/lib/history-timeline";

function duplicateTime(value: string): string {
  return formatFullDateTime(value).slice(0, 16);
}

export function HistoryPage({ entries }: { entries: PlayHistoryEntry[] }) {
  const weeks = groupHistoryByWeek(entries);

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <header>
        <h2 className="text-2xl font-semibold">播放记录</h2>
        <p className="mt-1 text-sm text-muted-foreground">按播放顺序向上延续；最新记录显示在最上方。</p>
      </header>

      {weeks.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border px-6 py-16 text-center">
          <p className="font-medium">还没有播放记录</p>
          <p className="mt-2 text-sm text-muted-foreground">歌曲真正开始播放后，会按时间顺序出现在这里。</p>
        </div>
      ) : (
        <div className="space-y-6">
          {weeks.map((week) => (
            <section key={week.key} aria-labelledby={`history-week-${week.key}`} className="space-y-3">
              <div className="border-b border-border pb-2">
                <h3 id={`history-week-${week.key}`} className="text-sm font-semibold">{week.label}</h3>
                <p className="mt-0.5 text-xs text-muted-foreground">{week.entries.length} 条播放记录</p>
              </div>

              <div className="space-y-4">
                {week.days.map((day) => (
                  <section key={day.key} aria-labelledby={`history-day-${day.key}`} className="space-y-2">
                    <div className="flex items-baseline justify-between gap-3">
                      <h4 id={`history-day-${day.key}`} className="text-xs font-medium text-muted-foreground">{day.label}</h4>
                      <span className="font-mono text-[11px] text-muted-foreground">{day.entries.length} 条</span>
                    </div>

                    <ol className="ml-1 mt-2 space-y-2 border-l border-border">
                      {day.entries.map((entry) => (
                        <li key={entry.id} className="relative pl-4 sm:pl-5">
                          <span aria-hidden="true" className="absolute -left-[4px] top-5 size-[7px] rounded-full bg-muted-foreground" />
                          <article
                            id={`history-entry-${entry.id}`}
                            className="scroll-mt-24 rounded-lg border border-border bg-card p-3 transition-colors target:border-primary target:ring-1 target:ring-primary/30"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <h5 className="min-w-0 break-words text-sm font-medium">{entry.fileName}</h5>
                              <Badge className="shrink-0 bg-secondary text-[11px] font-normal text-secondary-foreground">
                                {entry.source === "temporary" ? "临时播放" : "播放列表"}
                              </Badge>
                            </div>

                            <dl className="mt-2 space-y-1 text-[11px] leading-5">
                              <div className="grid grid-cols-[4rem_minmax(0,1fr)] gap-2">
                                <dt className="text-muted-foreground">播放时间</dt>
                                <dd className="font-mono tabular-nums">{formatFullDateTime(entry.startedAt)}</dd>
                              </div>
                              <div className="grid grid-cols-[4rem_minmax(0,1fr)] gap-2">
                                <dt className="text-muted-foreground">歌曲路径</dt>
                                <dd className="break-all text-muted-foreground">{entry.filePath}</dd>
                              </div>
                            </dl>

                            {entry.duplicateOf ? (
                              <p className="mt-2 border-t border-border pt-2 text-[11px] text-muted-foreground">
                                <a
                                  href={`#history-entry-${entry.duplicateOf.id}`}
                                  className="rounded-sm text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                  aria-label={`跳转到本周重复歌曲：${entry.duplicateOf.fileName}`}
                                >
                                  与本周《{entry.duplicateOf.fileName}》重复
                                </a>
                                <span className="mt-0.5 block font-mono tabular-nums">{duplicateTime(entry.duplicateOf.startedAt)}</span>
                              </p>
                            ) : null}
                          </article>
                        </li>
                      ))}
                    </ol>
                  </section>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
