import type { ComposerAttachment } from "../../../../../app/types";
import { editedEnhancementFields, type ComposerEnhancementFields } from "./enhancement-state";

/** 编辑器里的一段粘贴内容；与正文/附件同级的输入框内容。 */
export type ComposerPastePart = {
  id: string;
  label: string;
  text: string;
  lines: number;
};

/**
 * 用户草稿的唯一事实源：正文、附件、提及、粘贴块，以及「用户编辑版本」。
 *
 * `draftRevision` 只由**用户可见内容的写入**推进（正文/附件/提及/粘贴块/接受清空/
 * 失败回填/替换内容）。系统投影（工具与知识库选择、注册表 reconcile、服务端回填）
 * 不属于草稿，见 `composer-projection-state.ts`；两者混用会让「这次提交还是不是
 * 同一个」被后台刷新顶掉。
 */
export type ComposerDraftFields = {
  draft: string;
  attachments: ComposerAttachment[];
  mentions: Record<string, "agent" | "file">;
  pasteParts: ComposerPastePart[];
  /** 仅代表用户输入内容版本；提交身份由 SendAttempt 持有。 */
  draftRevision: number;
};

export function emptyDraftFields(): ComposerDraftFields {
  return { draft: "", attachments: [], mentions: {}, pasteParts: [], draftRevision: 0 };
}

/**
 * 用户内容变化后的字段：推进 `draftRevision` 并作废增强。
 * 系统投影写入不得调用本函数。
 */
export function editedDraftFields(
  current: ComposerDraftFields & ComposerEnhancementFields,
): Pick<ComposerDraftFields, "draftRevision"> & ComposerEnhancementFields {
  return { draftRevision: current.draftRevision + 1, ...editedEnhancementFields(current) };
}
