import type { HistoryDuplicateMatch } from "@shared/history";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export type DuplicateConfirmationKind = "import" | "temporary";

function formatStartedAt(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString("zh-CN", { hour12: false })
    : "时间未知";
}

export function DuplicateConfirmDialog({
  open,
  matches,
  kind,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  matches: HistoryDuplicateMatch[];
  kind: DuplicateConfirmationKind;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const importing = kind === "import";

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) onCancel(); }}>
      <DialogContent aria-describedby="duplicate-confirm-description">
        <DialogHeader>
          <DialogTitle>本周可能已播放过</DialogTitle>
          <DialogDescription id="duplicate-confirm-description">
            {importing
              ? "继续将导入整批候选文件，但不会自动播放；取消则不导入任何文件。"
              : "继续才会临时播放所选文件；取消则不打开任何文件，也不会加入播放列表。"}
          </DialogDescription>
        </DialogHeader>

        <ol className="max-h-72 space-y-3 overflow-y-auto pr-1" aria-label="本周相似播放记录">
          {matches.map((match, index) => (
            <li key={`${match.fileName}-${match.entry.id}-${index}`} className="rounded-lg border border-border p-3 text-sm">
              <p className="break-words font-medium">{match.fileName}</p>
              <p className="mt-1 break-words text-xs leading-5 text-muted-foreground">
                匹配到《{match.entry.fileName}》
              </p>
              <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                {formatStartedAt(match.entry.startedAt)} · {match.matchType === "hash"
                  ? "原始文件字节完全相同（SHA-256）"
                  : `相似度 ${Math.round(match.similarity * 100)}%`}
              </p>
            </li>
          ))}
        </ol>

        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>取消</Button>
          <Button onClick={onConfirm}>{importing ? "仍继续导入" : "继续播放"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
