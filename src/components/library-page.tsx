import { useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  FolderInput,
  GripVertical,
  ListPlus,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import type { DecoderStatus, ImportResult, Playlist, Settings, Track } from "@shared/types";
import { api } from "@/lib/api";
import { isDesktopApp } from "@/lib/runtime";
import { errorMessage } from "@/lib/error-message";
import { estimatePlaybackDuration } from "@/lib/playback-duration";
import { reorderTrackIds } from "@/lib/playlist-order";
import { cn, formatTime } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";

interface LibraryPageProps {
  tracks: Track[];
  playlists: Playlist[];
  settings: Settings;
  decoder: DecoderStatus | null;
  onRefresh: () => Promise<void>;
  onSettings: (patch: Partial<Settings>) => Promise<void>;
  onPlay: (track: Track) => Promise<void>;
  onOpenStudio: () => void;
}

function ImportDialog({ decoder, onRefresh }: Pick<LibraryPageProps, "decoder" | "onRefresh">) {
  const desktop = isDesktopApp();
  const [open, setOpen] = useState(false);
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState<"upload" | "scan" | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const finish = async (next: ImportResult) => {
    setResult(next);
    await onRefresh();
    if (fileRef.current) fileRef.current.value = "";
  };

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy("upload");
    setError(null);
    try {
      await finish(await api.upload(files));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "上传失败");
    } finally {
      setBusy(null);
    }
  };

  const scan = async () => {
    if (!folder.trim()) return;
    setBusy("scan");
    setError(null);
    try {
      await finish(await api.scan(folder.trim()));
      setFolder("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "扫描失败");
    } finally {
      setBusy(null);
    }
  };

  const chooseNative = async (directory: boolean) => {
    setBusy(directory ? "scan" : "upload");
    setError(null);
    try {
      const { open: showOpenDialog } = await import("@tauri-apps/plugin-dialog");
      const selection = await showOpenDialog(directory
        ? { directory: true, multiple: false, title: "选择音乐文件夹" }
        : {
            multiple: true,
            title: "选择音频文件",
            filters: [{ name: "音频", extensions: ["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "kgm"] }],
          });
      const paths = selection === null ? [] : Array.isArray(selection) ? selection : [selection];
      if (paths.length === 0) return;
      await finish(directory ? await api.scan(paths[0]) : await api.importPaths(paths));
    } catch (cause) {
      setError(`读取本地文件失败：${errorMessage(cause, "未知错误")}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button><Plus />导入音乐</Button></DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>导入音乐</DialogTitle>
          <DialogDescription>{desktop ? "直接读取本地文件，曲目仅在本次运行保留。" : "上传音频，或展开下方选项扫描文件夹。"}</DialogDescription>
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
              <p className="text-xs text-muted-foreground sm:col-span-2">普通音频不复制，移除曲目不会删除源文件。</p>
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <label className="flex items-center justify-between text-sm font-medium">
                  <span>选择音频文件</span>
                  {busy === "upload" ? <span className="text-xs font-normal text-muted-foreground">正在导入…</span> : null}
                </label>
                <Input ref={fileRef} type="file" multiple accept=".mp3,.wav,.ogg,.flac,.m4a,.aac,.opus,.kgm" onChange={(event) => void upload(event.target.files)} disabled={busy !== null} />
                <p className="text-xs text-muted-foreground">支持常见音频格式，单个文件不超过 200 MB。</p>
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
    </Dialog>
  );
}

function TrackEditor({ track, settings, onRefresh }: { track: Track; settings: Settings; onRefresh: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(track.title);
  const [artist, setArtist] = useState(track.artist);
  const [overrideVolume, setOverrideVolume] = useState(track.volume !== null);
  const [volume, setVolume] = useState(track.volume ?? settings.globalVolume);
  const [fadeIn, setFadeIn] = useState(String(track.fadeInSeconds ?? ""));
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setError(null);
    try {
      await api.updateTrack(track.id, {
        title: title.trim() || track.originalName,
        artist: artist.trim(),
        volume: overrideVolume ? volume : null,
        fadeInSeconds: fadeIn.trim() ? Number(fadeIn) : null,
      });
      await onRefresh();
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败");
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button variant="ghost" size="icon" aria-label={`编辑${track.title}`}><Pencil /></Button></DialogTrigger>
      <DialogContent>
        <DialogHeader><DialogTitle>编辑歌曲</DialogTitle><DialogDescription>修改歌曲信息，或展开调整播放。</DialogDescription></DialogHeader>
        <div className="space-y-4">
          <label className="block space-y-1.5 text-sm"><span className="text-muted-foreground">标题</span><Input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} /></label>
          <label className="block space-y-1.5 text-sm"><span className="text-muted-foreground">艺术家</span><Input value={artist} onChange={(event) => setArtist(event.target.value)} maxLength={200} /></label>

          <details className="rounded-lg border border-border px-4 py-3">
            <summary className="w-fit cursor-pointer rounded-md text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/30">音量与淡入</summary>
            <div className="mt-4 space-y-5 border-t border-border pt-4">
              <div>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={overrideVolume} onChange={(event) => setOverrideVolume(event.target.checked)} className="size-4 accent-primary" />使用单曲音量</label>
                {overrideVolume ? (
                  <div className="mt-4 flex items-center gap-3"><Slider value={[volume * 100]} max={100} onValueChange={([value]) => setVolume(value / 100)} /><span className="w-12 text-xs tabular-nums">{Math.round(volume * 100)}%</span></div>
                ) : <p className="mt-2 text-xs text-muted-foreground">跟随全局音量</p>}
              </div>
              <label className="block space-y-1.5 text-sm">
                <span className="text-muted-foreground">淡入秒数</span>
                <Input type="number" min={0} max={30} step={0.5} value={fadeIn} onChange={(event) => setFadeIn(event.target.value)} placeholder="自动" />
                <span className="block text-xs text-muted-foreground">留空自动匹配歌曲开头</span>
              </label>
              <p className="text-xs leading-5 text-muted-foreground">
                {track.analysis ? "音量、开头和结尾会自动优化。" : "首次播放时会自动优化音量、开头和结尾。"}
              </p>
            </div>
          </details>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        </div>
        <DialogFooter><Button variant="outline" onClick={() => setOpen(false)}>取消</Button><Button onClick={() => void save()}>保存</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function LibraryPage({ tracks, playlists, settings, decoder, onRefresh, onSettings, onPlay, onOpenStudio }: LibraryPageProps) {
  const desktop = isDesktopApp();
  const [selectedId, setSelectedId] = useState("all");
  const [query, setQuery] = useState("");
  const [newPlaylist, setNewPlaylist] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const selected = playlists.find((playlist) => playlist.id === selectedId) ?? null;
  const canReorder = selected !== null || tracks.length > 1;
  const visibleTracks = useMemo(() => selected
    ? selected.trackIds.map((id) => tracks.find((track) => track.id === id)).filter((track): track is Track => Boolean(track))
    : tracks, [selected, tracks]);
  const trackPositions = useMemo(
    () => new Map(visibleTracks.map((track, index) => [track.id, index])),
    [visibleTracks],
  );
  const selectedTracks = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return normalized
      ? visibleTracks.filter((track) => `${track.title} ${track.artist}`.toLowerCase().includes(normalized))
      : visibleTracks;
  }, [query, visibleTracks]);
  const durationSummary = useMemo(
    () => estimatePlaybackDuration(visibleTracks, settings.gapSeconds),
    [settings.gapSeconds, visibleTracks],
  );

  const run = async (action: () => Promise<unknown>) => {
    setError(null);
    try {
      await action();
      await onRefresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败");
    }
  };

  const createPlaylist = () => run(async () => {
    if (!newPlaylist.trim()) return;
    await api.createPlaylist(newPlaylist.trim());
    setNewPlaylist("");
  });

  const addToPlaylist = (track: Track, playlistId: string) => {
    if (!playlistId) return;
    const playlist = playlists.find((item) => item.id === playlistId);
    if (playlist && !playlist.trackIds.includes(track.id)) {
      void run(() => api.updatePlaylist(playlist.id, { trackIds: [...playlist.trackIds, track.id] }));
    }
  };

  const updateOrder = (trackIds: string[]) => selected
    ? api.updatePlaylist(selected.id, { trackIds })
    : api.updateTrackOrder(trackIds);

  const move = (trackId: string, direction: -1 | 1) => {
    const currentIds = selected ? selected.trackIds : tracks.map((track) => track.id);
    const index = currentIds.indexOf(trackId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= currentIds.length) return;
    const trackIds = [...currentIds];
    [trackIds[index], trackIds[target]] = [trackIds[target], trackIds[index]];
    void run(() => updateOrder(trackIds));
  };

  const reorder = (targetId: string) => {
    if (!draggedId) return;
    const sourceId = draggedId;
    setDraggedId(null);
    setDragOverId(null);
    const currentIds = selected ? selected.trackIds : tracks.map((track) => track.id);
    const trackIds = reorderTrackIds(currentIds, sourceId, targetId);
    if (trackIds === currentIds) return;
    void run(() => updateOrder(trackIds));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="font-display text-2xl font-semibold">曲库</h1>
          <p className="mt-1 text-sm text-muted-foreground">{tracks.length} 首音乐 · {playlists.length} 个列表{desktop ? " · 仅本次运行" : ""}</p>
        </div>
        <ImportDialog decoder={decoder} onRefresh={onRefresh} />
      </div>

      <div className="grid gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
        <aside className="space-y-4">
          <div>
            <button onClick={() => setSelectedId("all")} className={cn("flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/30", selectedId === "all" ? "bg-secondary font-medium" : "text-muted-foreground hover:bg-accent")}>
              <span>全部音乐</span><span className="text-xs tabular-nums">{tracks.length}</span>
            </button>
            <div className="mb-2 mt-4 flex items-center justify-between px-3">
              <h2 className="text-xs font-medium text-muted-foreground">播放列表</h2>
              <span className="text-xs text-muted-foreground">{playlists.length}</span>
            </div>
            <div className="space-y-0.5">
              {playlists.map((playlist) => (
                <button key={playlist.id} onClick={() => setSelectedId(playlist.id)} className={cn("flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/30", selectedId === playlist.id ? "bg-secondary font-medium" : "text-muted-foreground hover:bg-accent")}>
                  <span className="truncate">{playlist.name}</span><span className="ml-2 text-xs tabular-nums">{playlist.trackIds.length}</span>
                </button>
              ))}
            </div>
            {playlists.length === 0 ? <p className="px-3 py-2 text-xs text-muted-foreground">按节目创建自己的歌曲列表。</p> : null}
          </div>

          <div className="flex gap-2">
            <Input value={newPlaylist} onChange={(event) => setNewPlaylist(event.target.value)} placeholder="新列表名称" maxLength={60} onKeyDown={(event) => { if (event.key === "Enter") void createPlaylist(); }} />
            <Button variant="outline" size="icon" onClick={() => void createPlaylist()} disabled={!newPlaylist.trim()} aria-label="创建播放列表"><ListPlus /></Button>
          </div>

          {selected ? (
            <div className="flex gap-2">
              <Button className="min-w-0 flex-1" onClick={() => { void onSettings({ activePlaylistId: selected.id }).then(onOpenStudio); }}><Play />播出列表</Button>
              <Button variant="ghost" size="icon" className="text-destructive" onClick={() => { if (window.confirm(`删除列表“${selected.name}”？歌曲会保留。`)) { void run(async () => { await api.deletePlaylist(selected.id); if (settings.activePlaylistId === selected.id) await api.updateSettings({ activePlaylistId: "all" }); }).then(() => setSelectedId("all")); } }} aria-label={`删除列表${selected.name}`}><Trash2 /></Button>
            </div>
          ) : <Button variant="outline" className="w-full" onClick={() => { void onSettings({ activePlaylistId: "all" }).then(onOpenStudio); }}><Play />播出全部音乐</Button>}
        </aside>

        <section className="min-w-0 space-y-3" aria-label="歌曲列表">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索标题或艺术家" aria-label="搜索标题或艺术家" className="pl-9" />
          </div>

          <div className="flex items-center justify-between gap-3 px-1 text-xs text-muted-foreground">
            <span>
              共 {visibleTracks.length} 首 · 预计 {formatTime(durationSummary.seconds)}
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
                  ><GripVertical /></Button><Button variant="ghost" size="icon" onClick={() => move(track.id, -1)} disabled={trackPositions.get(track.id) === 0} aria-label={`上移${track.title}`}><ArrowUp /></Button><Button variant="ghost" size="icon" onClick={() => move(track.id, 1)} disabled={trackPositions.get(track.id) === visibleTracks.length - 1} aria-label={`下移${track.title}`}><ArrowDown /></Button></> : null}
                  <TrackEditor key={track.id} track={track} settings={settings} onRefresh={onRefresh} />
                  {selected ? <Button variant="ghost" size="icon" onClick={() => void run(() => api.updatePlaylist(selected.id, { trackIds: selected.trackIds.filter((id) => id !== track.id) }))} aria-label={`从列表移除${track.title}`}><Trash2 /></Button> : <>
                    {playlists.length ? <select aria-label={`把${track.title}加入列表`} value="" onChange={(event) => addToPlaylist(track, event.target.value)} className="h-8 w-28 rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/30"><option value="">加入列表</option>{playlists.map((playlist) => <option key={playlist.id} value={playlist.id}>{playlist.name}</option>)}</select> : null}
                    <Button variant="ghost" size="icon" onClick={() => { if (window.confirm(desktop ? `从本次列表移除“${track.title}”？不会删除源文件。` : `删除“${track.title}”及其本地音频？`)) void run(() => api.deleteTrack(track.id)); }} aria-label={`${desktop ? "移除" : "删除"}${track.title}`}><Trash2 className="text-destructive" /></Button>
                  </>}
                </div>
              </div>
            ))}
            {selectedTracks.length === 0 ? <div className="px-6 py-14 text-center"><p className="text-sm font-medium">{query ? "没有匹配的歌曲" : "这个列表还没有音乐"}</p><p className="mt-1 text-xs text-muted-foreground">{query ? "试试其他标题或艺术家。" : "点击“导入音乐”添加歌曲。"}</p></div> : null}
          </div>
        </section>
      </div>
      {error ? <div role="alert" className="rounded-lg border border-destructive/25 bg-destructive/5 px-4 py-3 text-sm text-destructive">{error}</div> : null}
    </div>
  );
}
