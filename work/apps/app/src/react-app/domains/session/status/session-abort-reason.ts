import { accountStorageKey, subscribeIdentityRevocation } from "@/app/lib/execution-identity";
import type { SessionAbortReason } from "@openwork/types/session-failure";

/**
 * 本轮的主动终止原因。只存当前进程内最近一次终止事实，供中止卡片区分
 * A1（用户停止）/A2（重复输出）/A3（权限等待超时）/A4（重启或退出）。
 *
 * 会话级原因供实时事件归因；用户停止的轮次另按用户消息身份持久化，
 * 供切换任务、重新打开或快照重建时保留 A1「用户已取消」的归因。
 * 异常中断仍由恢复记录判定，不能靠会话级时间窗推断历史。
 */
type AbortReasonEntry = {
  reason: SessionAbortReason;
  at: number;
  intervention: { generation: string | null } | undefined;
};

/** 用户停止轮次的持久化账本：轮次（用户消息 id）→ 停止类型。 */
type StoppedTurnKind = "intervention" | "user-stop";
type StoppedTurnLedger = Record<string, StoppedTurnKind>;

/** 标记本轮是用户主动停止；`intervention` 表示为了插入新消息而停止（人工介入）。 */
export type SessionAbortMarkOptions = {
  generation?: string | null;
  intervention?: boolean;
};

const ABORT_REASON_TTL_MS = 10 * 60_000;
const reasons = new Map<string, AbortReasonEntry>();
// 「这张中止卡已经由客户端自己写好了」的一次性标记：看门狗命中后先落超时卡再 abort，
// 引擎随后回来的 AbortError 事件不得用 A1/A4 覆盖掉刚落的超时卡。
const presented = new Set<string>();

function key(workspaceId: string, sessionId: string) {
  return `${workspaceId}::${sessionId}`;
}

export function markSessionAbortReason(
  workspaceId: string,
  sessionId: string,
  reason: SessionAbortReason,
  options?: SessionAbortMarkOptions,
): void {
  // 新的主动终止事实优先于任何残留的「已呈现」标记，否则用户的下一次停止会被吞掉。
  presented.delete(key(workspaceId, sessionId));
  const generation = options?.generation ?? null;
  const intervention = options?.intervention === true;
  reasons.set(key(workspaceId, sessionId), {
    reason,
    at: Date.now(),
    intervention: intervention ? { generation } : undefined,
  });
  if (reason === "user-stop" && generation) {
    recordStoppedTurn(workspaceId, sessionId, generation, intervention ? "intervention" : "user-stop");
  }
}

/** 客户端已自行呈现中止/超时卡片，引擎随后的 AbortError 只做状态收口。 */
export function markSessionAbortPresented(workspaceId: string, sessionId: string): void {
  presented.add(key(workspaceId, sessionId));
}

export function consumeSessionAbortPresented(workspaceId: string, sessionId: string): boolean {
  const entry = key(workspaceId, sessionId);
  if (!presented.has(entry)) return false;
  presented.delete(entry);
  return true;
}

export function readSessionAbortReason(
  workspaceId: string,
  sessionId: string,
  generation?: string | null,
): SessionAbortReason | null {
  const entry = reasons.get(key(workspaceId, sessionId));
  if (!entry) return null;
  if (Date.now() - entry.at > ABORT_REASON_TTL_MS) {
    reasons.delete(key(workspaceId, sessionId));
    return null;
  }
  if (generation !== undefined && entry.intervention && entry.intervention.generation !== generation) return null;
  return entry.reason;
}

export function clearSessionAbortReason(workspaceId: string, sessionId: string): void {
  reasons.delete(key(workspaceId, sessionId));
  presented.delete(key(workspaceId, sessionId));
}

// 引擎只保存中止事实，不保存用户手势；按用户消息身份保留归因，供快照重建使用。
// 与上面的会话级瞬时标记不同，下一轮开始不能清掉历史轮次的归因。
// 键名沿用历史叫法，值为「轮次 → 停止类型」；旧版本的字符串数组按人工介入读取。
function stoppedTurnsStorageKey(workspaceId: string, sessionId: string): string {
  return accountStorageKey(`mobilework.intervention-turns.${workspaceId}.${sessionId}`);
}

function isStoppedTurnKind(value: unknown): value is StoppedTurnKind {
  return value === "intervention" || value === "user-stop";
}

function readStoppedTurns(workspaceId: string, sessionId: string): StoppedTurnLedger {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(stoppedTurnsStorageKey(workspaceId, sessionId));
    if (!raw) return {};
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value)) {
      const ledger: StoppedTurnLedger = {};
      for (const id of value) {
        if (typeof id === "string" && id) ledger[id] = "intervention";
      }
      return ledger;
    }
    if (value && typeof value === "object") {
      const ledger: StoppedTurnLedger = {};
      for (const [id, kind] of Object.entries(value)) {
        if (!isStoppedTurnKind(kind)) {
          throw new Error("invalid stopped turn kind");
        }
        ledger[id] = kind;
      }
      return ledger;
    }
    throw new Error("invalid stopped turns");
  } catch (error) {
    console.warn("[session-abort] cannot read stopped turns", error);
    return {};
  }
}

function recordStoppedTurn(
  workspaceId: string,
  sessionId: string,
  generation: string,
  kind: StoppedTurnKind,
): void {
  if (typeof window === "undefined") return;
  const ledger = readStoppedTurns(workspaceId, sessionId);
  ledger[generation] = kind;
  try {
    window.localStorage.setItem(stoppedTurnsStorageKey(workspaceId, sessionId), JSON.stringify(ledger));
  } catch (error) {
    console.warn("[session-abort] cannot persist stopped turn", error);
  }
}

function stoppedTurnsOfKind(
  workspaceId: string,
  sessionId: string,
  kind: StoppedTurnKind,
): string[] {
  return Object.entries(readStoppedTurns(workspaceId, sessionId))
    .filter(([, value]) => value === kind)
    .map(([id]) => id);
}

/** 人工介入（为插入新消息而停止）的轮次；快照重建据此隐藏异常卡。 */
export function readInterventionTurns(workspaceId: string, sessionId: string): string[] {
  return stoppedTurnsOfKind(workspaceId, sessionId, "intervention");
}

/** 用户主动停止（非人工介入）的轮次；快照重建据此保留「用户已取消」。 */
export function readUserStoppedTurns(workspaceId: string, sessionId: string): string[] {
  return stoppedTurnsOfKind(workspaceId, sessionId, "user-stop");
}

export function forgetStoppedTurns(workspaceId: string, sessionId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(stoppedTurnsStorageKey(workspaceId, sessionId));
  } catch (error) {
    console.warn("[session-abort] cannot forget stopped turns", error);
  }
}

export function isSessionIntervention(workspaceId: string, sessionId: string, generation: string | null): boolean {
  if (readSessionAbortReason(workspaceId, sessionId) !== "user-stop") return false;
  const intervention = reasons.get(key(workspaceId, sessionId))?.intervention;
  // 会话级时间窗不足以证明归属；服务端启动的新轮次也不得继承旧的介入手势。
  return intervention !== undefined && intervention.generation === generation;
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  reasons.clear();
  presented.clear();
});
