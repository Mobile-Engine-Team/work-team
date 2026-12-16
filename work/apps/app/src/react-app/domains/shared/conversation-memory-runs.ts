import { create } from "zustand";
import { executionIdentitySignal, subscribeIdentityRevocation } from "@/app/lib/execution-identity";

/**
 * 「对话记忆正在整理」的在途标记（按工作区计数）。
 *
 * 为什么需要单独的信号：记忆整理是应用**自己**发起的内部会话（`metadata.mobilework.internal=memory`），
 * 不上会话列表，但它在引擎里是一次真实的模型 run —— 会让该工作区 `busy()` 为真，从而挡住技能应用。
 * 用户看到的文案若是「等待运行中的会话结束」，他会去找一个根本不存在的任务；这里给 UI 一个真实原因。
 *
 * 写入点唯一：自动生成钩子（use-conversation-memory-autogen）在真正跑整理时 begin/end。
 */
type ConversationMemoryRunsState = {
  runningByWorkspaceId: Record<string, number>;
};

export const useConversationMemoryRunsStore = create<ConversationMemoryRunsState>(() => ({
  runningByWorkspaceId: {},
}));

export function beginConversationMemoryRun(workspaceId: string): void {
  const id = workspaceId.trim();
  if (!id) return;
  useConversationMemoryRunsStore.setState((state) => ({
    runningByWorkspaceId: {
      ...state.runningByWorkspaceId,
      [id]: (state.runningByWorkspaceId[id] ?? 0) + 1,
    },
  }));
}

export function endConversationMemoryRun(workspaceId: string): void {
  const id = workspaceId.trim();
  if (!id) return;
  useConversationMemoryRunsStore.setState((state) => {
    const current = state.runningByWorkspaceId[id] ?? 0;
    if (current <= 1) {
      const next = { ...state.runningByWorkspaceId };
      delete next[id];
      return { runningByWorkspaceId: next };
    }
    return {
      runningByWorkspaceId: { ...state.runningByWorkspaceId, [id]: current - 1 },
    };
  });
}

export function isConversationMemoryRunning(workspaceId: string): boolean {
  const id = workspaceId.trim();
  return id ? (useConversationMemoryRunsStore.getState().runningByWorkspaceId[id] ?? 0) > 0 : false;
}

export function useConversationMemoryRunning(workspaceId: string): boolean {
  const id = workspaceId.trim();
  return useConversationMemoryRunsStore((state) => (id ? (state.runningByWorkspaceId[id] ?? 0) > 0 : false));
}

/**
 * 「正在整理记忆」期间的**中止句柄**（按工作区）。key 是工作区，值是中止函数。
 *
 * 用途：「仅有记忆会话在跑」时不再弹「配置已更新，需要重新加载引擎」——应用自己发起的
 * best-effort 后台整理，用户既看不到也无从判断，直接终止它让配置落地更合理。中止由
 * 记忆生成方注册（它才知道会话 id / 客户端），调用方只说「停」。
 */
const cancellerByWorkspaceId = new Map<string, Set<() => void | Promise<void>>>();

export function registerConversationMemoryRunCanceller(
  workspaceId: string,
  cancel: () => void | Promise<void>,
): () => void {
  const id = workspaceId.trim();
  if (!id) return () => {};
  const set = cancellerByWorkspaceId.get(id) ?? new Set();
  set.add(cancel);
  cancellerByWorkspaceId.set(id, set);
  return () => {
    const current = cancellerByWorkspaceId.get(id);
    if (!current) return;
    current.delete(cancel);
    if (current.size === 0) cancellerByWorkspaceId.delete(id);
  };
}

/** 是否有任一工作区正在整理记忆。 */
export function isAnyConversationMemoryRunning(): boolean {
  return Object.keys(useConversationMemoryRunsStore.getState().runningByWorkspaceId).length > 0;
}

/** 中止正在进行的整理（省略工作区 = 全部）；best-effort，失败由调用方按「仍忙」处理。 */
export async function cancelConversationMemoryRuns(workspaceId?: string): Promise<void> {
  const id = workspaceId?.trim();
  const targets = id
    ? [[id, cancellerByWorkspaceId.get(id)] as const]
    : [...cancellerByWorkspaceId.entries()];
  for (const [, cancellers] of targets) {
    if (!cancellers) continue;
    for (const cancel of [...cancellers]) {
      try {
        await cancel();
      } catch {
        /* 中止失败：调用方会再探一次忙闲，仍忙则照常走弹窗 */
      }
    }
  }
}

/**
 * 把一段**真正的记忆生成**包成在途标记 —— 所有入口的唯一写法。
 *
 * 两个入口都要走它：自动整理（`use-conversation-memory-autogen`）与记忆页的「从最近对话更新」。
 * 只包生成本身、不包排队等待：全局串行队列里排队时工作区并不 busy，标了会让文案说错原因
 * （历史缺口：手动入口没标记，于是它挡技能应用时文案写成「等待运行中的会话结束」，用户会去找
 * 一个不在列表里的任务）。生成失败（含被「立即终止并生效」打断）静默、语义不变，标记照常清掉。
 */
export async function withConversationMemoryRun<T>(
  workspaceId: string,
  job: () => Promise<T>,
  /** 可选：本次生成的中止方式（内部会话 abort）。注册后「仅有记忆在跑」的配置变更可直接终止它。 */
  cancel?: () => void | Promise<void>,
): Promise<T> {
  const identitySignal = executionIdentitySignal();
  beginConversationMemoryRun(workspaceId);
  const unregister = cancel ? registerConversationMemoryRunCanceller(workspaceId, cancel) : null;
  try {
    return await job();
  } finally {
    unregister?.();
    if (!identitySignal.aborted) endConversationMemoryRun(workspaceId);
  }
}

subscribeIdentityRevocation(() => {
  // 每个中止函数在原作用域启动，异步收尾不能占用新身份的计数。
  for (const cancellers of cancellerByWorkspaceId.values()) {
    for (const cancel of cancellers) {
      try { void Promise.resolve(cancel()).catch(() => {}); } catch { /* 原作业自行收尾 */ }
    }
  }
  cancellerByWorkspaceId.clear();
  useConversationMemoryRunsStore.setState({ runningByWorkspaceId: {} });
}, "owners");

export function resetConversationMemoryRunsForTests(): void {
  useConversationMemoryRunsStore.setState({ runningByWorkspaceId: {} });
  cancellerByWorkspaceId.clear();
}
