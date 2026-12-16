/**
 * 提示词增强的运行态叶子模块。
 *
 * 只描述「这次增强请求处于什么阶段」，不持有草稿版本：增强是否仍然有效由
 * `ComposerDraftFields.draftRevision`（用户内容版本）判断。放在叶子模块是为了打破
 * 草稿 / 投影 / 增强三者之间的循环依赖。
 */
export type PromptEnhancementState =
  | { phase: "idle" | "failed" }
  | { phase: "running"; requestId: string; contextKey: string; inputVersion: number }
  | { phase: "applied"; requestId: string; contextKey: string; appliedVersion: number; before: string };

export const IDLE_ENHANCEMENT: PromptEnhancementState = { phase: "idle" };

export type ComposerEnhancementFields = {
  enhancement: PromptEnhancementState;
  historyRevision: number;
};

export function emptyEnhancementFields(): ComposerEnhancementFields {
  return { enhancement: IDLE_ENHANCEMENT, historyRevision: 0 };
}

/**
 * 用户内容变化后的增强字段：已应用/运行中的增强一律作废（一键还原随之失效）。
 * 不推进任何版本——版本只属于草稿，见 `composer-draft-state.ts`。
 */
export function editedEnhancementFields(current: ComposerEnhancementFields): ComposerEnhancementFields {
  return { enhancement: IDLE_ENHANCEMENT, historyRevision: current.historyRevision };
}
