import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  FolderInput,
  GripVertical,
  Play,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import type { DecoderStatus, ImportResult, Settings, Track } from "@shared/types";
import { api, historyCandidateForUpload } from "@/lib/api";
import { isDesktopApp } from "@/lib/runtime";
import { errorMessage } from "@/lib/error-message";
import { useDuplicateConfirmation } from "@/hooks/use-duplicate-confirmation";
import { estimatePlaybackDuration, formatEstimatedCompletion } from "@/lib/playback-duration";
import { reorderTrackIds } from "@/lib/playlist-order";
import { cn, formatTime } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

const IMPORT_FILE_EXTENSIONS = ["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "mp4", "kgm"] as const;
const IMPORT_FILE_ACCEPT = IMPORT_FILE_EXTENSIONS.map((extension) => `.${extension}`).join(",");

interface LibraryPageProps {
  tracks: Track[];
  settings: Settings;
  decoder: DecoderStatus | null;
  onRefresh: () => Promise<void>;
  onPlay: (track: Track) => Promise<void>;
}

function ImportDialog({ decoder, onRefresh }: Pick<LibraryPageProps, "decoder" | "onRefresh">) {
  const desktop = isDesktopApp();
  const [open, setOpen] = useState(false);
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState<"upload" | "scan" | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nativeDragActive, setNativeDragActive] = useState(false);
  const duplicates = useDuplicateConfirmation();
  const fileRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(busy);

  const finish = useCallback(async (next: ImportResult) => {
    setResult(next);
    await onRefresh();
    if (fileRef.current) fileRef.current.value = "";
  }, [onRefresh]);

  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  const importNativePaths = useCallback(async (paths: string[]) => {
    if (paths.length === 0) return;
    setOpen(true);
    if (busyRef.current !== null) {
      setError("已有导入任务正在进行，请完成后再拖入文件。");
      return;
    }
    busyRef.current = "upload";
    setBusy("upload");
    setError(null);
    try {
      const preview = await api.previewImportPaths(paths);
      if (!await duplicates.confirm(preview.candidates, "import")) return;
      await finish(await api.importPaths(paths));
    } catch (cause) {
      setError(`读取本地文件失败：${errorMessage(cause, "未知错误")}`);
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  }, [duplicates.confirm, finish]);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    let unlisten: (() => void) | undefined;

    const register = async () => {
      try {
        const { getCurrentWebview } = await import("@tauri-apps/api/webview");
        const stop = await getCurrentWebview().onDragDropEvent(({ payload }) => {
          if (!active) return;
          if (payload.type === "enter") {
            setNativeDragActive(payload.paths.length > 0);
          } else if (payload.type === "leave") {
            setNativeDragActive(false);
          } else if (payload.type === "drop") {
            setNativeDragActive(false);
            void importNativePaths(payload.paths);
          }
        });
        if (active) unlisten = stop;
        else stop();
      } catch (cause) {
        if (active) {
          setOpen(true);
          setError(`启用文件拖入失败：${errorMessage(cause, "未知错误")}`);
        }
      }
    };

    void register();
    return () => {
      active = false;
      unlisten?.();
    };
  }, [desktop, importNativePaths]);

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy("upload");
    setError(null);
    try {
      const selectedFiles = Array.from(files);
      const candidates = [];
      for (const file of selectedFiles) {
        candidates.push(await historyCandidateForUpload(file));
      }
      if (!await duplicates.confirm(candidates, "import")) return;
      await finish(await api.upload(selectedFiles));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "上传失败");
    } finally {
      if (fileRef.current) fileRef.current.value = "";
      setBusy(null);
    }
  };

  const scan = async () => {
    if (!folder.trim()) return;
    setBusy("scan");
    setError(null);
    try {
      const preview = await api.previewImport(folder.trim(), true);
      if (!await duplicates.confirm(preview.candidates, "import")) return;
      await finish(await api.scan(folder.trim()));
      setFolder("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "扫描失败");
    } finally {
      setBusy(null);
    }
  };

  const chooseNative = async (directory: boolean) => {
    busyRef.current = directory ? "scan" : "upload";
    setBusy(directory ? "scan" : "upload");
    setError(null);
    try {
      const { open: showOpenDialog } = await import("@tauri-apps/plugin-dialog");
      const selection = await showOpenDialog(directory
        ? { directory: true, multiple: false, title: "选择音乐文件夹" }
        : {
            multiple: true,
            title: "选择音频或 MP4 文件",
            filters: [{ name: "音频与 MP4", extensions: [...IMPORT_FILE_EXTENSIONS] }],
          });
      const paths = selection === null ? [] : Array.isArray(selection) ? selection : [selection];
      if (paths.length === 0) return;
      const preview = directory
        ? await api.previewImport(paths[0], true)
        : await api.previewImportPaths(paths);
      if (!await duplicates.confirm(preview.candidates, "import")) return;
      await finish(directory ? await api.scan(paths[0]) : await api.importPaths(paths));
    } catch (cause) {
      setError(`读取本地文件失败：${errorMessage(cause, "未知错误")}`);
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  };

  return (
    <>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button><Plus />导入音乐</Button></DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>导入音乐</DialogTitle>
          <DialogDescription>{desktop ? "直接读取本地文件，播放列表仅在本次运行保留。" : "上传音频或 MP4，也可以展开下方选项扫描文件夹。"}</DialogDescription>
        </DialogHeader>
        <div className="space-y-5 py-2">
          {desktop ? (
            <div className="grid gap-2 sm:grid-cols-2">
              <Button variant="outline" onClick={() => void chooseNative(false)} disabled={busy !== null}>
                <Plus />{busy === "upload" ? "读取中…" : "选择音频文件"}
              </Button>
              <Button variant="outline" onClick={() => void chooseNative(true)} disabled={busy !== null}>
                <FolderInput />{busy === "scan" ? "读取中…" : "选择文件夹"}
              </Button>
              <p className="text-xs text-muted-foreground sm:col-span-2">普通音频和 MP4 不复制，从播放列表移除不会删除源文件。</p>
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <label className="flex items-center justify-between text-sm font-medium">
                  <span>选择音频文件</span>
                  {busy === "upload" ? <span className="text-xs font-normal text-muted-foreground">正在导入…</span> : null}
                </label>
                <Input ref={fileRef} type="file" multiple accept={IMPORT_FILE_ACCEPT} onChange={(event) => void upload(event.target.files)} disabled={busy !== null} />
                <p className="text-xs text-muted-foreground">支持常见音频及 MP4，单个文件不超过 200 MB。</p>
              </div>

              <details className="border-t border-border pt-4">
                <summary className="w-fit cursor-pointer rounded-md text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/30">扫描文件夹</summary>
                <div className="mt-4 space-y-2">
                  <label htmlFor="library-folder" className="text-xs text-muted-foreground">文件夹路径</label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Input id="library-folder" value={folder} onChange={(event) => setFolder(event.target.value)} placeholder="D:\\广播站\\音乐" />
                    <Button variant="outline" onClick={() => void scan()} disabled={!folder.trim() || busy !== null}><FolderInput />{busy === "scan" ? "扫描中" : "扫描"}</Button>
                  </div>
                  <p className="text-xs text-muted-foreground">只读取音频，不修改源文件。</p>
                </div>
              </details>
            </>
          )}

          <details className="border-t border-border pt-4 text-xs">
            <summary className="flex w-fit cursor-pointer items-center gap-2 rounded-md font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/30">
              <span className={cn("size-1.5 rounded-full", decoder?.available ? "bg-primary" : "bg-muted-foreground")} />
              KGM {decoder?.available ? "已就绪" : "待安装"}
            </summary>
            <div className="mt-3 space-y-2 leading-5 text-muted-foreground">
              <p>{decoder?.available ? "可直接导入 KGM，原文件会保留。" : "如需导入 KGM，请先安装解码器并重启播放服务。"}</p>
              {!decoder?.available ? <code className="block w-fit rounded bg-secondary px-2 py-1 text-secondary-foreground">bun run setup:kgm</code> : null}
              {decoder?.message ? <p>{decoder.message}</p> : null}
              <p>只导入你有权使用的文件。</p>
            </div>
          </details>

          {result ? (
            <div role="status" className="border-t border-border pt-4 text-sm">
              <p>已导入 {result.imported.length} 首{result.skipped.length ? `，跳过 ${result.skipped.length} 个重复文件` : ""}。</p>
              {result.errors.map((item) => <p key={`${item.name}-${item.message}`} className="mt-1 text-destructive">{item.name}：{item.message}</p>)}
            </div>
          ) : null}
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        </div>
        <DialogFooter><Button variant="outline" onClick={() => setOpen(false)}>完成</Button></DialogFooter>
      </DialogContent>
      {nativeDragActive ? (
        <div role="status" className="pointer-events-none fixed inset-3 z-[60] flex items-center justify-center rounded-xl border-2 border-dashed border-foreground bg-background/95">
          <p className="text-sm font-medium">松开以导入音频或 MP4</p>
        </div>
      ) : null}
    </Dialog>
    {duplicates.dialog}
    </>
  );
}

export function LibraryPage({
  tracks,
  settings,
  decoder,
  onRefresh,
  onPlay,
}: LibraryPageProps) {
  const desktop = isDesktopApp();
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const canReorder = tracks.length > 1;
  const trackPositions = useMemo(
    () => new Map(tracks.map((track, index) => [track.id, index])),
    [tracks],
  );
  const selectedTracks = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return normalized
      ? tracks.filter((track) => `${track.title} ${track.artist}`.toLowerCase().includes(normalized))
      : tracks;
  }, [query, tracks]);
  const durationSummary = useMemo(
    () => estimatePlaybackDuration(tracks, settings.gapSeconds),
    [settings.gapSeconds, tracks],
  );
  const estimatedCompletion = durationSummary.pending === 0 && tracks.length > 0
    ? formatEstimatedCompletion(durationSummary.seconds)
    : null;

  const run = async (action: () => Promise<unknown>) => {
    setError(null);
    try {
      await action();
      await onRefresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败");
    }
  };

  const move = (trackId: string, direction: -1 | 1) => {
    const trackIds = tracks.map((track) => track.id);
    const index = trackIds.indexOf(trackId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= trackIds.length) return;
    [trackIds[index], trackIds[target]] = [trackIds[target], trackIds[index]];
    void run(() => api.updateTrackOrder(trackIds));
  };

  const reorder = (targetId: string) => {
    if (!draggedId) return;
    const sourceId = draggedId;
    setDraggedId(null);
    setDragOverId(null);
    const currentIds = tracks.map((track) => track.id);
    const trackIds = reorderTrackIds(currentIds, sourceId, targetId);
    if (trackIds === currentIds) return;
    void run(() => api.updateTrackOrder(trackIds));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="font-display text-2xl font-semibold">曲库</h1>
          <p className="mt-1 text-sm text-muted-foreground">{tracks.length} 首音乐{desktop ? " · 仅本次运行" : ""}</p>
        </div>
        <ImportDialog decoder={decoder} onRefresh={onRefresh} />
      </div>

      <section className="min-w-0 space-y-3" aria-label="歌曲列表">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索标题或艺术家" aria-label="搜索标题或艺术家" className="pl-9" />
          </div>

          <div className="flex items-center justify-between gap-3 px-1 text-xs text-muted-foreground">
            <span>
              共 {tracks.length} 首 · 预计 {formatTime(durationSummary.seconds)}
              {estimatedCompletion ? ` · 约 ${estimatedCompletion} 完成` : ""}
              {durationSummary.pending > 0 ? ` · ${durationSummary.pending} 首待分析` : ""}
            </span>
            {canReorder ? <span className="hidden sm:inline">拖拽手柄排序</span> : null}
          </div>

          <div className="overflow-hidden rounded-xl border border-border bg-card">
            <div className="hidden grid-cols-[36px_minmax(180px,1fr)_64px_230px] gap-3 border-b border-border px-4 py-2.5 text-xs text-muted-foreground md:grid">
              <span /><span>歌曲</span><span>时长</span><span className="text-right">操作</span>
            </div>
            {selectedTracks.map((track) => (
              <div
                key={track.id}
                onDragOver={canReorder ? (event) => {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  if (dragOverId !== track.id) setDragOverId(track.id);
                } : undefined}
                onDrop={canReorder ? (event) => {
                  event.preventDefault();
                  reorder(track.id);
                } : undefined}
                className={cn(
                  "grid grid-cols-[36px_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2 border-b border-border px-3 py-3 last:border-0 sm:px-4 md:grid-cols-[36px_minmax(180px,1fr)_64px_230px] md:gap-3",
                  draggedId === track.id && "opacity-45",
                  dragOverId === track.id && draggedId !== track.id && "bg-accent",
                )}
              >
                <Button variant="ghost" size="icon" onClick={() => void onPlay(track)} aria-label={`播放${track.title}`} className="row-span-2 self-start text-primary md:row-span-1 md:self-center"><Play /></Button>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{track.title}</p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">{track.artist || "未知艺术家"}</p>
                </div>
                <span className="text-xs tabular-nums text-muted-foreground">{formatTime(track.duration)}</span>
                <div className="col-span-2 col-start-2 flex flex-wrap items-center justify-start gap-0.5 md:col-span-1 md:col-start-auto md:justify-end">
                  {canReorder ? <><Button
                    variant="ghost"
                    size="icon"
                    draggable
                    onDragStart={(event) => {
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/plain", track.id);
                      setDraggedId(track.id);
                    }}
                    onDragEnd={() => {
                      setDraggedId(null);
                      setDragOverId(null);
                    }}
                    className="cursor-grab text-muted-foreground active:cursor-grabbing"
                    aria-label={`拖拽排序${track.title}`}
                    title="拖拽排序"
                  ><GripVertical /></Button><Button variant="ghost" size="icon" onClick={() => move(track.id, -1)} disabled={trackPositions.get(track.id) === 0} aria-label={`上移${track.title}`}><ArrowUp /></Button><Button variant="ghost" size="icon" onClick={() => move(track.id, 1)} disabled={trackPositions.get(track.id) === tracks.length - 1} aria-label={`下移${track.title}`}><ArrowDown /></Button></> : null}
                  <Button variant="ghost" size="icon" onClick={() => { if (window.confirm(desktop ? `从本次播放列表移除“${track.title}”？不会删除源文件。` : `删除“${track.title}”及其本地音频？`)) void run(() => api.deleteTrack(track.id)); }} aria-label={`${desktop ? "移除" : "删除"}${track.title}`}><Trash2 className="text-destructive" /></Button>
                </div>
              </div>
            ))}
            {selectedTracks.length === 0 ? <div className="px-6 py-14 text-center"><p className="text-sm font-medium">{query ? "没有匹配的歌曲" : "还没有音乐"}</p><p className="mt-1 text-xs text-muted-foreground">{query ? "试试其他标题或艺术家。" : "点击“导入音乐”添加歌曲。"}</p></div> : null}
          </div>
      </section>
      {error ? <div role="alert" className="rounded-lg border border-destructive/25 bg-destructive/5 px-4 py-3 text-sm text-destructive">{error}</div> : null}
    </div>
  );
}
