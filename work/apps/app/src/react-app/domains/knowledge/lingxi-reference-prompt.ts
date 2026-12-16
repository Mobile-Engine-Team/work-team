/**
 * 知识中心已下线：本文件只保留 shell 仍 import 的 system prompt 拼装接口，为空实现。
 * 永远返回 null（mergeSystemPrompts 会过滤），不注入任何检索切片。
 *
 * 下线前的完整实现见 Git 历史；恢复知识中心时按需还原。
 */

import type { LingxiSlice } from "./lingxi-types";

export type LingxiReferencePromptOptions = {
  isLingxiOnly?: boolean;
  hasRetrievalFailed?: boolean;
};

/** 知识中心已下线：不注入灵犀检索段。 */
export function buildLingxiReferenceSystemPrompt(
  _slices: readonly LingxiSlice[] | null,
  _options: LingxiReferencePromptOptions = {},
): string | null {
  return null;
}
