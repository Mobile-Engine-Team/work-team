import type { ComposerDraft } from "@/app/types";

export type QueuedDraftEntry = {
  id: string;
  draft: ComposerDraft;
  /** 提交失败时保留草稿，等错误被处理后再尝试；已提交的消息不会回队。 */
  submissionFailed?: boolean;
  /** 认领时固定的登录生命周期，仅在内存中使用。 */
  identitySignal?: AbortSignal;
};

export function moveQueuedDraft(
  entries: QueuedDraftEntry[],
  sourceId: string,
  targetId: string,
): QueuedDraftEntry[] {
  if (sourceId === targetId) return entries;

  const sourceIndex = entries.findIndex((entry) => entry.id === sourceId);
  const targetIndex = entries.findIndex((entry) => entry.id === targetId);
  if (sourceIndex < 0 || targetIndex < 0) return entries;

  const next = [...entries];
  const [source] = next.splice(sourceIndex, 1);
  if (!source) return entries;
  next.splice(targetIndex, 0, source);
  return next;
}
