import type { ComposerAttachment, ComposerDraft } from "@/app/types";
import { executionIdentitySignal } from "@/app/lib/execution-identity";
import { useComposerStateStore } from "../composer-state-store";

/**
 * 输入框内容认领：BEGIN 时冻结「这次要发的内容」，再清空输入框。
 *
 * 三个入口（首发 BEGIN、会话内续发、入队）共用同一原语：
 * - `claimComposerPayload` 冻结正文/附件/提及/粘贴块，清空输入框并记录清空后的
 *   草稿版本（工具/知识库选择保留，它们不是输入内容）；
 * - `restoreComposerPayload` 只在「草稿版本没再前进」时回填，用户已经重新输入
 *   时不覆盖新内容。
 */
export type ClaimedComposerPayload = {
  draft: ComposerDraft;
  text: string;
  attachments: ComposerAttachment[];
  mentions: Record<string, "agent" | "file">;
  pasteParts: { id: string; label: string; text: string; lines: number }[];
  /** 清空输入框之后的草稿版本；用于判断回填时是否已被用户新输入顶掉。 */
  clearedDraftRevision: number;
  identitySignal: AbortSignal;
};

export function claimComposerPayload(scope: string, draft: ComposerDraft): ClaimedComposerPayload {
  const store = useComposerStateStore.getState();
  const current = store.sessions[scope];
  const text = current?.draft ?? "";
  const attachments = current?.attachments ?? [];
  const mentions = current?.mentions ?? {};
  const pasteParts = current?.pasteParts ?? [];
  store.clearComposerContent(scope);
  const clearedDraftRevision = useComposerStateStore.getState().sessions[scope]?.draftRevision ?? 0;
  return { draft, text, attachments, mentions, pasteParts, clearedDraftRevision, identitySignal: executionIdentitySignal() };
}

/** 回填认领的内容；草稿版本已前进（用户重新输入）时放弃回填并返回 false。 */
export function restoreComposerPayload(scope: string, claimed: ClaimedComposerPayload): boolean {
  if (claimed.identitySignal.aborted) return false;
  const current = useComposerStateStore.getState().sessions[scope];
  if (!current) return false;
  if (current.draftRevision !== claimed.clearedDraftRevision) return false;
  useComposerStateStore.getState().restoreComposerContent(scope, {
    text: claimed.text,
    attachments: claimed.attachments,
    mentions: claimed.mentions,
    pasteParts: claimed.pasteParts,
  });
  return true;
}
