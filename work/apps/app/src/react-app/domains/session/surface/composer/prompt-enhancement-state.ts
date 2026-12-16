import type { StoreApi } from "zustand";
import type { ComposerStateStore } from "../composer-state-store";
import {
  editedEnhancementFields,
  type ComposerEnhancementFields,
  type PromptEnhancementState,
} from "./enhancement-state";
import { isComposerSending } from "./send-attempt-store";

export { IDLE_ENHANCEMENT } from "./enhancement-state";
export type { ComposerEnhancementFields, PromptEnhancementState } from "./enhancement-state";

export type ComposerEnhancementActions = {
  beginEnhancement: (scope: string, requestId: string, contextKey: string) => number | null;
  applyEnhancedDraft: (scope: string, requestId: string, text: string) => boolean;
  finishEnhancement: (scope: string, requestId: string, failed?: boolean) => void;
  invalidateEnhancement: (scope: string) => void;
  revertEnhancedDraft: (scope: string) => void;
};

/**
 * 提示词增强动作。增强与发送互斥：发送在途时不能开始增强，增强运行中不能发送。
 * 版本判断只读 `draftRevision`（用户内容版本），发送身份由 SendAttempt 承担。
 */
export function createComposerEnhancementActions(
  set: StoreApi<ComposerStateStore>["setState"],
  get: StoreApi<ComposerStateStore>["getState"],
): ComposerEnhancementActions {
  return {
    beginEnhancement(scope, requestId, contextKey) {
      const current = get().sessions[scope];
      if (!current || isComposerSending(get(), scope) || current.enhancement.phase === "running") return null;
      set({ sessions: { ...get().sessions, [scope]: { ...current,
        enhancement: { phase: "running", requestId, contextKey, inputVersion: current.draftRevision },
      } } });
      return current.draftRevision;
    },
    applyEnhancedDraft(scope, requestId, text) {
      const current = get().sessions[scope];
      if (!current || current.enhancement.phase !== "running" || current.enhancement.requestId !== requestId
        || current.draftRevision !== current.enhancement.inputVersion || isComposerSending(get(), scope)) return false;
      const draftRevision = current.draftRevision + 1;
      set({ sessions: { ...get().sessions, [scope]: { ...current, draft: text, draftRevision,
        historyRevision: current.historyRevision + 1,
        enhancement: { phase: "applied", requestId, contextKey: current.enhancement.contextKey,
          appliedVersion: draftRevision, before: current.draft },
      } } });
      return true;
    },
    finishEnhancement(scope, requestId, failed = false) {
      const current = get().sessions[scope];
      if (!current || current.enhancement.phase !== "running" || current.enhancement.requestId !== requestId) return;
      set({ sessions: { ...get().sessions, [scope]: { ...current, enhancement: { phase: failed ? "failed" : "idle" } } } });
    },
    /** 纯元数据作废：不推进草稿版本，所以不会影响在途发送或失败回填。 */
    invalidateEnhancement(scope) {
      const current = get().sessions[scope];
      if (!current || current.enhancement.phase === "idle") return;
      set({ sessions: { ...get().sessions, [scope]: { ...current, ...editedEnhancementFields(current) } } });
    },
    revertEnhancedDraft(scope) {
      const current = get().sessions[scope];
      if (!current || current.enhancement.phase !== "applied" || isComposerSending(get(), scope)
        || current.draftRevision !== current.enhancement.appliedVersion) return;
      set({ sessions: { ...get().sessions, [scope]: { ...current, draft: current.enhancement.before,
        draftRevision: current.draftRevision + 1, historyRevision: current.historyRevision + 1,
        enhancement: { phase: "idle" },
      } } });
    },
  };
}

export function isComposerEnhancing(state: ComposerStateStore, scope: string): boolean {
  return state.sessions[scope]?.enhancement.phase === "running";
}
