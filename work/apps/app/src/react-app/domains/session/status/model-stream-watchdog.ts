import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";
import {
  MODEL_CONNECT_TIMEOUT_MS,
  MODEL_STREAM_IDLE_TIMEOUT_MS,
} from "@openwork/types/session-failure";

/**
 * 模型流看门狗（SRS v1.1 4.2.5 的 T1 / T2）。
 *
 * 与 run 看门狗的分工：run 看门狗判「这一轮是不是停了」（对账/结算）；本模块只判
 * 「模型请求有没有响应」：
 * - T1（network-timeout）：从请求发出到首个助手输出超过 180 秒；
 * - T2（stream-timeout）：已有输出后，连续 5 分钟没有新的助手输出。
 *
 * 只做判定与时间戳记账，不产生副作用；10 秒 tick 在 sync-engine 里读取判定并终止。
 * 工具执行期间不算「模型流静默」：工具在跑说明模型早已响应，暂停 T2，工具结束后
 * 重新给满 5 分钟窗口。等待用户应答权限/提问时同样暂停（不是模型的问题）。
 */
export type ModelStreamTimeoutKind = "network-timeout" | "stream-timeout";

export type ModelStreamWatch = {
  generation: string;
  requestStartedAt: number;
  firstOutputAt: number | null;
  lastActivityAt: number;
  activeToolCalls: Set<string>;
};

export type ModelStreamWatchState = Omit<ModelStreamWatch, "activeToolCalls"> & {
  activeToolCount: number;
};

const watches = new Map<string, ModelStreamWatch>();

function key(workspaceId: string, sessionId: string): string {
  return `${workspaceId}::${sessionId}`;
}

/** 一次请求真正提交后开始计时；同 generation 重复调用不重置起点。 */
export function startModelStreamWatch(
  workspaceId: string,
  sessionId: string,
  generation: string,
  now = Date.now(),
): void {
  if (!workspaceId || !sessionId || !generation) return;
  const existing = watches.get(key(workspaceId, sessionId));
  if (existing?.generation === generation) return;
  watches.set(key(workspaceId, sessionId), {
    generation,
    requestStartedAt: now,
    firstOutputAt: null,
    lastActivityAt: now,
    activeToolCalls: new Set(),
  });
}

export function clearModelStreamWatch(
  workspaceId: string,
  sessionId: string,
  generation?: string,
): void {
  const entry = watches.get(key(workspaceId, sessionId));
  if (!entry) return;
  if (generation && entry.generation !== generation) return;
  watches.delete(key(workspaceId, sessionId));
}

export function migrateModelStreamWatchGeneration(
  workspaceId: string,
  sessionId: string,
  nextGeneration: string,
): void {
  const entry = watches.get(key(workspaceId, sessionId));
  if (!entry) return;
  entry.generation = nextGeneration;
}

/** 任意助手输出（正文、思考、工具参数、工具结果）都算「流还活着」。 */
export function noteModelStreamActivity(
  workspaceId: string,
  sessionId: string,
  generation: string,
  now = Date.now(),
): void {
  if (!workspaceId || !sessionId || !generation) return;
  const entry = watches.get(key(workspaceId, sessionId));
  if (!entry) {
    watches.set(key(workspaceId, sessionId), {
      generation,
      requestStartedAt: now,
      firstOutputAt: now,
      lastActivityAt: now,
      activeToolCalls: new Set(),
    });
    return;
  }
  // 迟到的上一代输出不得把新跑的计时改回旧 generation，也不刷新新跑的活动时间。
  if (entry.generation !== generation) return;
  if (entry.firstOutputAt === null) entry.firstOutputAt = now;
  entry.lastActivityAt = now;
}

/** 工具执行期间暂停 T2；工具结束视为一次新活动，重新计满 5 分钟。 */
export function noteModelStreamToolState(
  workspaceId: string,
  sessionId: string,
  generation: string,
  callId: string,
  state: string,
  now = Date.now(),
): void {
  if (!workspaceId || !sessionId || !callId) return;
  const entry = watches.get(key(workspaceId, sessionId));
  if (!entry || entry.generation !== generation) return;
  if (state === "running" || state === "pending") {
    entry.activeToolCalls.add(callId);
    return;
  }
  if (state === "completed" || state === "error") {
    entry.activeToolCalls.delete(callId);
    entry.lastActivityAt = now;
  }
}

/** 等待权限/提问或压缩期间暂停：把计时窗口整体后移，不把等待算成模型超时。 */
export function pauseModelStreamWatch(
  workspaceId: string,
  sessionId: string,
  now = Date.now(),
): void {
  const entry = watches.get(key(workspaceId, sessionId));
  if (!entry) return;
  entry.requestStartedAt = now;
  entry.lastActivityAt = now;
}

export function readModelStreamWatch(
  workspaceId: string,
  sessionId: string,
): ModelStreamWatchState | null {
  const entry = watches.get(key(workspaceId, sessionId));
  if (!entry) return null;
  return { ...entry, activeToolCount: entry.activeToolCalls.size };
}

/**
 * 纯判定：工具执行中直接返回 null（不是模型流静默）；否则先看 T1 再看 T2。
 */
export function classifyModelStreamTimeout(input: {
  requestStartedAt: number;
  firstOutputAt: number | null;
  lastActivityAt: number;
  activeToolCount: number;
  now: number;
  connectTimeoutMs?: number;
  streamIdleTimeoutMs?: number;
}): ModelStreamTimeoutKind | null {
  if (input.activeToolCount > 0) return null;
  if (input.firstOutputAt === null) {
    const connectTimeoutMs = input.connectTimeoutMs ?? MODEL_CONNECT_TIMEOUT_MS;
    return input.now - input.requestStartedAt >= connectTimeoutMs ? "network-timeout" : null;
  }
  const streamIdleTimeoutMs = input.streamIdleTimeoutMs ?? MODEL_STREAM_IDLE_TIMEOUT_MS;
  return input.now - input.lastActivityAt >= streamIdleTimeoutMs ? "stream-timeout" : null;
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  watches.clear();
});
