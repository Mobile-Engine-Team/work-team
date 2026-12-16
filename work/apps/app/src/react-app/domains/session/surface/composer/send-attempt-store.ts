import type { StoreApi } from "zustand";
import type { ComposerDraft, ModelRef } from "@/app/types";
import type { ComposerStateStore } from "../composer-state-store";
import {
  advanceSendAttemptPhase,
  attachSendAttemptSession,
  acceptSendAttempt,
  cancelSendAttempt,
  failSendAttempt,
  isSendAttemptActive,
  type SendAttempt,
  type SendAttemptKind,
  type SendAttemptPhase,
} from "./send-attempt";

/** composer store 里的发送尝试切片；按 scope 存，同一 scope 同时只有一个 active。 */
export type ComposerSendAttemptFields = {
  attempts: Record<string, SendAttempt>;
};

export type ComposerSendAttemptActions = {
  /** 冻结一次提交身份；已有 active attempt 或增强运行中时返回 null（静默忽略）。 */
  beginSendAttempt: (input: {
    kind: SendAttemptKind;
    scope: string;
    draft: ComposerDraft;
    model?: ModelRef | null;
    sessionId?: string | null;
    clearedDraftRevision?: number | null;
  }) => SendAttempt | null;
  advanceSendAttempt: (scope: string, phase: SendAttemptPhase, expectedId?: string) => void;
  attachSendAttemptSession: (scope: string, sessionId: string, expectedId?: string) => void;
  failSendAttempt: (scope: string, error: unknown, expectedId?: string) => void;
  acceptSendAttempt: (scope: string, expectedId?: string) => void;
  cancelSendAttempt: (scope: string, expectedId?: string) => void;
  clearSendAttempt: (scope: string, expectedId?: string) => void;
};

export function getSendAttempt(state: ComposerStateStore, scope: string): SendAttempt | null {
  return state.attempts[scope] ?? null;
}

export function getActiveSendAttempt(state: ComposerStateStore, scope: string): SendAttempt | null {
  const attempt = state.attempts[scope];
  return isSendAttemptActive(attempt) ? attempt : null;
}

export function isComposerSending(state: ComposerStateStore, scope: string): boolean {
  return isSendAttemptActive(state.attempts[scope]);
}

/** 只更新既有 attempt；attempt 已不存在时 no-op（避免给已收尾的发送续命）。 */
function updateAttempt(
  state: ComposerStateStore,
  scope: string,
  update: (attempt: SendAttempt) => SendAttempt,
  expectedId?: string,
): ComposerStateStore {
  const current = state.attempts[scope];
  if (!current || (expectedId && current.id !== expectedId)) return state;
  const next = update(current);
  if (next === current) return state;
  return { ...state, attempts: { ...state.attempts, [scope]: next } };
}

export function createComposerSendAttemptActions(
  set: StoreApi<ComposerStateStore>["setState"],
  get: StoreApi<ComposerStateStore>["getState"],
): ComposerSendAttemptActions {
  return {
    beginSendAttempt: ({ kind, scope, draft, model = null, sessionId = null, clearedDraftRevision = null }) => {
      const state = get();
      // 一次只允许一个在途发送；增强运行中不允许提交（两者互斥）。
      if (isSendAttemptActive(state.attempts[scope])) return null;
      if (state.sessions[scope]?.enhancement.phase === "running") return null;
      const attempt: SendAttempt = {
        id: crypto.randomUUID(),
        kind,
        scope,
        status: "active",
        phase: kind === "first-send" ? "preparing" : "dispatching",
        draft,
        model,
        sessionId,
        error: null,
        clearedDraftRevision,
      };
      const current = state.sessions[scope];
      set({
        attempts: { ...state.attempts, [scope]: attempt },
        ...(current
          ? { sessions: { ...state.sessions, [scope]: { ...current, enhancement: { phase: "idle" } } } }
          : {}),
      });
      return attempt;
    },
    advanceSendAttempt: (scope, phase, expectedId) => set((state) => updateAttempt(state, scope, (attempt) => advanceSendAttemptPhase(attempt, phase), expectedId)),
    attachSendAttemptSession: (scope, sessionId, expectedId) => set((state) => updateAttempt(state, scope, (attempt) => attachSendAttemptSession(attempt, sessionId), expectedId)),
    failSendAttempt: (scope, error, expectedId) => set((state) => updateAttempt(state, scope, (attempt) => failSendAttempt(attempt, error), expectedId)),
    acceptSendAttempt: (scope, expectedId) => set((state) => updateAttempt(state, scope, (attempt) => acceptSendAttempt(attempt), expectedId)),
    cancelSendAttempt: (scope, expectedId) => set((state) => updateAttempt(state, scope, (attempt) => cancelSendAttempt(attempt), expectedId)),
    clearSendAttempt: (scope, expectedId) => set((state) => {
      if (!(scope in state.attempts) || (expectedId && state.attempts[scope]?.id !== expectedId)) return state;
      const attempts = { ...state.attempts };
      delete attempts[scope];
      return { ...state, attempts };
    }),
  };
}
