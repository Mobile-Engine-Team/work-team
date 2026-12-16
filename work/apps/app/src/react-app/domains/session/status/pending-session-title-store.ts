import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";
import { create } from "zustand";

import { getDisplaySessionTitle, previewTitleFromUserMessage } from "@/app/lib/session-title";

type PendingSessionTitleState = {
  byId: Record<string, string>;
  remember: (sessionId: string, userText: string) => void;
  forget: (sessionId: string) => void;
};

/**
 * 首条用户消息的任务名预览。只活在渲染进程，不写 session.update。
 * 引擎仍是「New session - {iso}」，title agent 生成后再经 session.updated 替换展示。
 */
export const usePendingSessionTitleStore = create<PendingSessionTitleState>((set, get) => ({
  byId: {},
  remember: (sessionId, userText) => {
    const id = sessionId.trim();
    if (!id || get().byId[id]) return;
    const preview = previewTitleFromUserMessage(userText);
    if (!preview) return;
    set((state) => ({ byId: { ...state.byId, [id]: preview } }));
  },
  forget: (sessionId) => {
    const id = sessionId.trim();
    if (!id || !(id in get().byId)) return;
    set((state) => {
      const next = { ...state.byId };
      delete next[id];
      return { byId: next };
    });
  },
}));

export function peekPendingSessionTitle(sessionId: string): string | undefined {
  return usePendingSessionTitleStore.getState().byId[sessionId];
}

export function rememberPendingSessionTitle(sessionId: string, userText: string): void {
  usePendingSessionTitleStore.getState().remember(sessionId, userText);
}

export function forgetPendingSessionTitle(sessionId: string): void {
  usePendingSessionTitleStore.getState().forget(sessionId);
}

export function useSessionDisplayTitle(session: { id: string; title?: string | null }): string {
  const pending = usePendingSessionTitleStore((state) => state.byId[session.id]);
  return getDisplaySessionTitle(session.title, pending);
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  usePendingSessionTitleStore.setState({ byId: {} });
});
