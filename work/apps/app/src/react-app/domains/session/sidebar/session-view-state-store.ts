/**
 * 会话「已查看」本地跟踪(纯客户端视图态),localStorage 持久化——仿
 * `session-management-store.ts` 的 pin/order 套路。
 *
 * 见 `apps/app/pr/mobilework-sidebar-session-status.md` §6.1:点开会话即写
 * `viewedAt = Date.now()`,供侧栏状态判定区分「已完成未查看 / 已查看」。
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

type SessionViewState = {
  viewedAtById: Record<string, number>;
};

type SessionViewActions = {
  /** 记录某会话被查看的时间(ms)。同一时刻重复调用做幂等短路,避免多余写。 */
  markViewed: (sessionId: string) => void;
};

type SessionViewStore = SessionViewState & SessionViewActions;

export const useSessionViewStateStore = create<SessionViewStore>()(
  persist(
    (set, get) => ({
      viewedAtById: {},
      markViewed: (sessionId) => {
        const id = sessionId.trim();
        if (!id) return;
        const now = Date.now();
        // 幂等:同一毫秒重复 mark 不触发无谓 set。
        if (get().viewedAtById[id] === now) return;
        set((state) => ({
          viewedAtById: { ...state.viewedAtById, [id]: now },
        }));
      },
    }),
    {
      name: "openwork.react.sessionViewState",
      storage: createJSONStorage(() => localStorage),
    },
  ),
);

const EMPTY_VIEWED: Record<string, number> = {};

/** 全量已读表(引用稳定),供侧栏一次性读取后按 sessionId 查。 */
export function useViewedAtById(): Record<string, number> {
  return useSessionViewStateStore((s) => s.viewedAtById ?? EMPTY_VIEWED);
}

/** 非 hook 版:供事件回调/命令式路径调用。 */
export function markSessionViewed(sessionId: string) {
  useSessionViewStateStore.getState().markViewed(sessionId);
}
