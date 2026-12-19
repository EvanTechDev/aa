export function reorderTrackIds(trackIds: string[], draggedId: string, targetId: string): string[] {
  const from = trackIds.indexOf(draggedId);
  const to = trackIds.indexOf(targetId);
  if (from < 0 || to < 0 || from === to) return trackIds;
  const next = [...trackIds];
  next.splice(from, 1);
  next.splice(to, 0, draggedId);
  return next;
}
