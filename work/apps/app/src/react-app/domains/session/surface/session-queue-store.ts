import { executionIdentitySignal, subscribeIdentityRevocation } from "@/app/lib/execution-identity";
// 会话输入队列（「排队」的后续消息）的唯一事实源。
//
// 为什么必须是 store 而不是 SessionSurface 的局部 state：队列的生命周期属于**会话**，
// 而组件的挂载生命周期由别的东西决定。SessionSurface 没有 key，它的挂载取决于
// session-page 的 showDelayedSessionLoadingState（切到需要加载 >1s 的会话就整块卸载）
// 与 canRenderReactSurface。于是同一份局部 state 会同时踩两个坑：
//   - 卸载分支：切走再切回，队列静默消失（用户看到的现象）；
//   - 不卸载分支（快速切回、命中缓存）：state 留着，但 props.sessionId 已经变了，
//     A 会话排的队会显示在 B 会话下，drain 还会把它发进 B。
// 按 workspaceId + sessionId 归属之后，两个分支都不成立。
//
// 只在内存：ComposerDraft.attachments 里是 File 句柄，落盘也复原不出来；且「排队」
// 是当前这次使用中的临时意图，重开应用后不该悄悄替用户把消息发出去。
//
// key 口径与 maf-connection-store 的 mafConnectionKey 一致（`${workspaceId}::${sessionId}`），
// 两处都是「会话级、跨组件存活、随会话删除而回收」的同一类状态。

import { create } from "zustand";

import { moveQueuedDraft, type QueuedDraftEntry } from "./queued-drafts";

export function sessionQueueKey(workspaceId: string, sessionId: string): string {
  return `${workspaceId}::${sessionId}`;
}

const EMPTY: QueuedDraftEntry[] = [];

interface SessionQueueState {
  /** 仅记录有排队内容的会话；空队列不在表里。 */
  queues: Record<string, QueuedDraftEntry[]>;
  enqueue: (workspaceId: string, sessionId: string, entry: QueuedDraftEntry) => void;
  /** 放回队首。drain 发送失败 / 被作废时用。 */
  unshift: (workspaceId: string, sessionId: string, entry: QueuedDraftEntry) => void;
  remove: (workspaceId: string, sessionId: string, id: string) => void;
  move: (workspaceId: string, sessionId: string, sourceId: string, targetId: string) => void;
  /** 会话删除时回收，避免 key 无限堆积。 */
  forget: (workspaceId: string, sessionId: string) => void;
}

function write(
  state: SessionQueueState,
  key: string,
  next: QueuedDraftEntry[],
): Partial<SessionQueueState> {
  const current = state.queues[key] ?? EMPTY;
  if (next === current) return state;
  if (next.length === 0) {
    if (!(key in state.queues)) return state;
    const queues = { ...state.queues };
    delete queues[key];
    return { queues };
  }
  return { queues: { ...state.queues, [key]: next } };
}

export const useSessionQueueStore = create<SessionQueueState>((set) => ({
  queues: {},
  enqueue: (workspaceId, sessionId, entry) =>
    set((state) => {
      if (entry.identitySignal?.aborted) return state;
      const key = sessionQueueKey(workspaceId, sessionId);
      return write(state, key, [...(state.queues[key] ?? EMPTY), { ...entry, identitySignal: entry.identitySignal ?? executionIdentitySignal() }]);
    }),
  unshift: (workspaceId, sessionId, entry) =>
    set((state) => {
      if (entry.identitySignal?.aborted) return state;
      const key = sessionQueueKey(workspaceId, sessionId);
      return write(state, key, [entry, ...(state.queues[key] ?? EMPTY)]);
    }),
  remove: (workspaceId, sessionId, id) =>
    set((state) => {
      const key = sessionQueueKey(workspaceId, sessionId);
      const current = state.queues[key];
      if (!current) return state;
      return write(state, key, current.filter((entry) => entry.id !== id));
    }),
  move: (workspaceId, sessionId, sourceId, targetId) =>
    set((state) => {
      const key = sessionQueueKey(workspaceId, sessionId);
      const current = state.queues[key];
      if (!current) return state;
      return write(state, key, moveQueuedDraft(current, sourceId, targetId));
    }),
  forget: (workspaceId, sessionId) =>
    set((state) => {
      const key = sessionQueueKey(workspaceId, sessionId);
      if (!(key in state.queues)) return state;
      const queues = { ...state.queues };
      delete queues[key];
      return { queues };
    }),
}));

/** 同步读取某会话的队列。drain 在 effect / 定时回调里用，不能走 hook。 */
export function getSessionQueue(workspaceId: string, sessionId: string): QueuedDraftEntry[] {
  return useSessionQueueStore.getState().queues[sessionQueueKey(workspaceId, sessionId)] ?? EMPTY;
}

/**
 * 原子地取走队首。
 *
 * drain 必须「读 + 删」在一步里完成：先读后删中间隔着 React 提交，同一条会被弹两次
 * （原实现靠 drainGateRef 挡这个窗口，但那只挡得住 effect 重入，挡不住并发入口）。
 * 队列为空返回 null。
 */
export function takeQueueHead(workspaceId: string, sessionId: string): QueuedDraftEntry | null {
  const key = sessionQueueKey(workspaceId, sessionId);
  const head = (useSessionQueueStore.getState().queues[key] ?? EMPTY)[0];
  if (!head) return null;
  useSessionQueueStore.setState((state) => {
    const current = state.queues[key];
    // 读到写之间队列被别处改过（用户删了它 / 拖动改序）——那就不是我们读到的那条了，
    // 不要盲删队首。
    if (current?.[0]?.id !== head.id) return state;
    return write(state, key, current.slice(1));
  });
  return head;
}


/** 按身份原子取走选中项；已被其他入口取走时返回 null，不能再用旧闭包发送。 */
export function takeQueuedDraft(workspaceId: string, sessionId: string, id: string): QueuedDraftEntry | null {
  let taken: QueuedDraftEntry | null = null;
  useSessionQueueStore.setState(state => {
    const key = sessionQueueKey(workspaceId, sessionId);
    const current = state.queues[key];
    const entry = current?.find(candidate => candidate.id === id);
    if (!entry) return state;
    taken = entry;
    return write(state, key, current.filter(candidate => candidate.id !== id));
  });
  return taken;
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  useSessionQueueStore.setState({ queues: {} });
});
