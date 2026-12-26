import { useCallback, useEffect, useRef, useState } from "react";
import type { HistoryCandidate, HistoryDuplicateMatch } from "@shared/history";
import {
  DuplicateConfirmDialog,
  type DuplicateConfirmationKind,
} from "@/components/duplicate-confirm-dialog";
import { checkHistoryMatches } from "@/lib/play-history";

interface PendingConfirmation {
  matches: HistoryDuplicateMatch[];
  kind: DuplicateConfirmationKind;
  resolve: (confirmed: boolean) => void;
}

export function useDuplicateConfirmation() {
  const [pending, setPending] = useState<PendingConfirmation | null>(null);
  const pendingRef = useRef<PendingConfirmation | null>(null);

  const settle = useCallback((confirmed: boolean) => {
    const current = pendingRef.current;
    if (!current) return;
    pendingRef.current = null;
    setPending(null);
    current.resolve(confirmed);
  }, []);

  useEffect(() => () => {
    pendingRef.current?.resolve(false);
    pendingRef.current = null;
  }, []);

  const confirm = useCallback(async (
    candidates: readonly (string | HistoryCandidate)[],
    kind: DuplicateConfirmationKind,
  ): Promise<boolean> => {
    if (candidates.length === 0) return true;
    const matches = await checkHistoryMatches(candidates);
    if (matches.length === 0) return true;
    if (pendingRef.current) return false;

    return await new Promise<boolean>((resolve) => {
      const request = { matches, kind, resolve };
      pendingRef.current = request;
      setPending(request);
    });
  }, []);

  const dialog = (
    <DuplicateConfirmDialog
      open={pending !== null}
      matches={pending?.matches ?? []}
      kind={pending?.kind ?? "import"}
      onCancel={() => settle(false)}
      onConfirm={() => settle(true)}
    />
  );

  return { confirm, dialog };
}
