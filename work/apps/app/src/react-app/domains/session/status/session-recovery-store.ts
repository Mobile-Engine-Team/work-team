/** @jsxImportSource react */
import { create } from "zustand";
import { accountStorageKey, executionIdentitySignal, getIdentitySnapshot, subscribeIdentitySnapshot, subscribeIdentityRevocation } from "@/app/lib/execution-identity";

// Recovery has two drivers for the same (workspace, session) record: server-run
// events own prompt replay, while client-stream events own the SSE transport.
// Matching messageId updates are applied in arrival order; a client transport
// outage may temporarily override the presentation, and the next server event
// resumes the authoritative prompt-replay phase without changing ownership.

export const SESSION_RECOVERY_MAX_ATTEMPTS = 5;
export const SESSION_RECOVERY_SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1_000;

const STORAGE_KEY = "openwork.sessionRecovery.v1";
const reconnectedTimers = new Map<string, ReturnType<typeof setTimeout>>();

export type SessionRecoveryPhase =
  | "active"
  | "waiting"
  | "reconnecting"
  | "reconnected"
  | "policy-blocked"
  | "paused"
  | "exhausted"
  | "fatal"
  | "stopped";

export type SessionRecoveryErrorCategory =
  | "network"
  | "stream-eof"
  | "offline"
  | "idle-timeout"
  | "run-stalled"
  | "auth"
  | "invalid-model"
  | "validation"
  | "unknown";

export type SessionRecoverySource = "client-stream" | "server-run";
export type SessionRecoveryPauseReason = "permission" | "question" | "tool" | "active-run" | "interrupted";

/** Recovery must never retry or present a run that already ended by policy. */
export function isSessionRecoverySuppressedPhase(phase: SessionRecoveryPhase): boolean {
  return phase === "stopped" || phase === "policy-blocked";
}

/**
 * 恢复已判定「本轮到此为止，且不会自动续跑」。
 *
 * 这是 recovery 与 run 生命周期之间唯一的翻译层：只要它为 true，呈现层就不得再把
 * 会话表现为运行中（否则「正在思考…」会与「执行已中断」横幅同屏互相矛盾），run
 * 状态机也据此拿到一个 interrupted 输出终态来结算本轮（见 session-run-machine）。
 *
 * 刻意**不**包含 waiting / reconnecting：那两个阶段正在续跑，run 确实还活着。
 * 也不包含 paused 的权限/提问/工具/活跃 run —— 那些是合法暂停，activity 自有
 * "waiting" 表达。policy-blocked 是隐藏墓碑，由策略终态自己结算，同样排除。
 */
export function isSessionRecoveryHaltedRun(
  recovery: Pick<SessionRecoveryRecord, "phase" | "pauseReason"> | null | undefined,
): boolean {
  if (!recovery) return false;
  if (recovery.phase === "exhausted" || recovery.phase === "fatal") return true;
  return recovery.phase === "paused" && recovery.pauseReason === "interrupted";
}

export type SessionRecoveryRecord = {
  workspaceId: string;
  sessionId: string;
  messageId: string;
  source: SessionRecoverySource;
  phase: SessionRecoveryPhase;
  failedAttempts: number;
  nextAttempt: number;
  nextRetryAt: number | null;
  maxAttempts: number;
  errorCategory: SessionRecoveryErrorCategory;
  pauseReason: SessionRecoveryPauseReason | null;
  updatedAt: number;
};

type ScheduleRecoveryInput = {
  failedAttempts: number;
  nextRetryAt: number;
  errorCategory: SessionRecoveryErrorCategory;
};

type SessionRecoveryStore = {
  records: Record<string, SessionRecoveryRecord>;
  registerRun: (workspaceId: string, sessionId: string, messageId: string) => void;
  markServerControlled: (workspaceId: string, sessionId: string, messageId: string) => void;
  schedule: (workspaceId: string, sessionId: string, messageId: string, input: ScheduleRecoveryInput) => void;
  markAttempt: (workspaceId: string, sessionId: string, messageId: string, attempt: number, errorCategory: SessionRecoveryErrorCategory) => void;
  markReconnected: (workspaceId: string, sessionId: string, messageId: string) => void;
  markPolicyBlocked: (workspaceId: string, sessionId: string, messageId: string) => void;
  markActive: (workspaceId: string, sessionId: string, messageId: string) => void;
  markPaused: (workspaceId: string, sessionId: string, messageId: string, reason: SessionRecoveryPauseReason) => void;
  /** 本轮又出现了可见输出：撤销「已中断」的判定（只撤这一种，见实现处注释）。 */
  resumeInterrupted: (workspaceId: string, sessionId: string, messageId: string) => void;
  markExhausted: (workspaceId: string, sessionId: string, messageId: string, errorCategory: SessionRecoveryErrorCategory) => void;
  markFatal: (workspaceId: string, sessionId: string, messageId: string, errorCategory: SessionRecoveryErrorCategory) => void;
  stop: (workspaceId: string, sessionId: string, messageId: string) => void;
  clear: (workspaceId: string, sessionId: string, messageId?: string) => void;
  reset: () => void;
};

export function sessionRecoveryKey(workspaceId: string, sessionId: string): string {
  return `${workspaceId.trim()}:${sessionId.trim()}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRecoveryPhase(value: unknown): value is SessionRecoveryPhase {
  return value === "active"
    || value === "waiting"
    || value === "reconnecting"
    || value === "reconnected"
    || value === "policy-blocked"
    || value === "paused"
    || value === "exhausted"
    || value === "fatal"
    || value === "stopped";
}

function isRecoverySource(value: unknown): value is SessionRecoverySource {
  return value === "client-stream" || value === "server-run";
}

function isPauseReason(value: unknown): value is SessionRecoveryPauseReason {
  return value === "permission"
    || value === "question"
    || value === "tool"
    || value === "active-run"
    || value === "interrupted";
}

function isErrorCategory(value: unknown): value is SessionRecoveryErrorCategory {
  return value === "network"
    || value === "stream-eof"
    || value === "offline"
    || value === "idle-timeout"
    || value === "run-stalled"
    || value === "auth"
    || value === "invalid-model"
    || value === "validation"
    || value === "unknown";
}

export function parsePersistedSessionRecoveryRecord(
  value: unknown,
  now: number,
): SessionRecoveryRecord | null {
  if (!isRecord(value)) return null;
  const workspaceId = typeof value.workspaceId === "string" ? value.workspaceId.trim() : "";
  const sessionId = typeof value.sessionId === "string" ? value.sessionId.trim() : "";
  const messageId = typeof value.messageId === "string" ? value.messageId.trim() : "";
  const updatedAt = typeof value.updatedAt === "number" ? value.updatedAt : 0;
  // OpenCode message IDs are fixed-width and lexicographically increase with creation time.
  if (!workspaceId || !sessionId || !/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/.test(messageId)) return null;
  if (now - updatedAt > SESSION_RECOVERY_SNAPSHOT_TTL_MS) return null;
  if (!isRecoveryPhase(value.phase) || !isErrorCategory(value.errorCategory)) return null;
  if (value.phase === "reconnected") return null;
  const failedAttempts = typeof value.failedAttempts === "number" ? value.failedAttempts : 0;
  const nextAttempt = typeof value.nextAttempt === "number" ? value.nextAttempt : failedAttempts + 1;
  const nextRetryAt = typeof value.nextRetryAt === "number" ? value.nextRetryAt : null;
  return {
    workspaceId,
    sessionId,
    messageId,
    source: isRecoverySource(value.source) ? value.source : "client-stream",
    phase: value.phase,
    failedAttempts,
    nextAttempt,
    nextRetryAt,
    maxAttempts: SESSION_RECOVERY_MAX_ATTEMPTS,
    errorCategory: value.errorCategory,
    pauseReason: isPauseReason(value.pauseReason) ? value.pauseReason : null,
    updatedAt,
  };
}

function readPersistedRecords(now = Date.now()): Record<string, SessionRecoveryRecord> {
  if (typeof window === "undefined") return {};
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(accountStorageKey(STORAGE_KEY)) ?? "{}");
    if (!isRecord(value)) return {};
    const records: Record<string, SessionRecoveryRecord> = {};
    for (const candidate of Object.values(value)) {
      const record = parsePersistedSessionRecoveryRecord(candidate, now);
      if (record) records[sessionRecoveryKey(record.workspaceId, record.sessionId)] = record;
    }
    return records;
  } catch {
    return {};
  }
}

export function sessionRecoveryRecordsForPersistence(
  records: Record<string, SessionRecoveryRecord>,
): Record<string, SessionRecoveryRecord> {
  return Object.fromEntries(
    Object.entries(records).filter(([, record]) => record.phase !== "reconnected"),
  );
}

function persistRecords(records: Record<string, SessionRecoveryRecord>): void {
  if (typeof window === "undefined") return;
  try {
    const durable = sessionRecoveryRecordsForPersistence(records);
    if (Object.keys(durable).length === 0) window.localStorage.removeItem(accountStorageKey(STORAGE_KEY));
    else window.localStorage.setItem(accountStorageKey(STORAGE_KEY), JSON.stringify(durable));
  } catch {
    // Recovery still works in memory when storage is unavailable.
  }
}

function updateRecord(
  records: Record<string, SessionRecoveryRecord>,
  record: SessionRecoveryRecord,
): Record<string, SessionRecoveryRecord> {
  const next = { ...records, [sessionRecoveryKey(record.workspaceId, record.sessionId)]: record };
  persistRecords(next);
  return next;
}

function removeRecord(
  records: Record<string, SessionRecoveryRecord>,
  workspaceId: string,
  sessionId: string,
  messageId?: string,
): Record<string, SessionRecoveryRecord> {
  const key = sessionRecoveryKey(workspaceId, sessionId);
  if (!records[key]) return records;
  if (messageId && records[key]?.messageId !== messageId) return records;
  const next = { ...records };
  delete next[key];
  persistRecords(next);
  return next;
}

function cancelActiveTransition(workspaceId: string, sessionId: string): void {
  const key = sessionRecoveryKey(workspaceId, sessionId);
  const existing = reconnectedTimers.get(key);
  if (!existing) return;
  clearTimeout(existing);
  reconnectedTimers.delete(key);
}

function scheduleActiveTransition(workspaceId: string, sessionId: string, messageId: string): void {
  const key = sessionRecoveryKey(workspaceId, sessionId);
  cancelActiveTransition(workspaceId, sessionId);
  reconnectedTimers.set(key, setTimeout(() => {
    reconnectedTimers.delete(key);
    // 状态校验收敛在 markActive 自身（要求 messageId 一致且 phase 仍为 "reconnected"）：
    // 2s 窗口内记录被更新（新 run、新 messageId、转 interrupted 等）时这里恒为 no-op，
    // 旧定时器不会错误覆盖新状态，无需在各 action 里逐个取消。
    useSessionRecoveryStore.getState().markActive(workspaceId, sessionId, messageId);
  }, 2_000));
}

export const useSessionRecoveryStore = create<SessionRecoveryStore>((set) => ({
  records: readPersistedRecords(),
  registerRun: (workspaceId, sessionId, messageId) => set((state) => {
    if (!/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/.test(messageId)) return state;
    const key = sessionRecoveryKey(workspaceId, sessionId);
    const current = state.records[key];
    // OpenCode message IDs are lexicographically time-ordered, so the larger ID is the newer run.
    if (current && current.messageId >= messageId) return state;
    return { records: updateRecord(state.records, {
      workspaceId,
      sessionId,
      messageId,
      source: "client-stream",
      phase: "active",
      failedAttempts: 0,
      nextAttempt: 1,
      nextRetryAt: null,
      maxAttempts: SESSION_RECOVERY_MAX_ATTEMPTS,
      errorCategory: "network",
      pauseReason: null,
      updatedAt: Date.now(),
    }) };
  }),
  markServerControlled: (workspaceId, sessionId, messageId) => set((state) => {
    const current = state.records[sessionRecoveryKey(workspaceId, sessionId)];
    if (
      !current
      || current.messageId !== messageId
      || current.source === "server-run"
      || isSessionRecoverySuppressedPhase(current.phase)
    ) return state;
    return { records: updateRecord(state.records, { ...current, source: "server-run" }) };
  }),
  schedule: (workspaceId, sessionId, messageId, input) => set((state) => {
    const current = state.records[sessionRecoveryKey(workspaceId, sessionId)];
    if (!current || current.messageId !== messageId || isSessionRecoverySuppressedPhase(current.phase)) return state;
    return { records: updateRecord(state.records, {
      ...current,
      phase: "waiting",
      failedAttempts: input.failedAttempts,
      nextAttempt: Math.min(input.failedAttempts + 1, SESSION_RECOVERY_MAX_ATTEMPTS),
      nextRetryAt: input.nextRetryAt,
      maxAttempts: SESSION_RECOVERY_MAX_ATTEMPTS,
      errorCategory: input.errorCategory,
      pauseReason: null,
      updatedAt: Date.now(),
    }) };
  }),
  markAttempt: (workspaceId, sessionId, messageId, attempt, errorCategory) => set((state) => {
    const current = state.records[sessionRecoveryKey(workspaceId, sessionId)];
    if (!current || current.messageId !== messageId || isSessionRecoverySuppressedPhase(current.phase)) return state;
    return { records: updateRecord(state.records, {
      ...current,
      phase: "reconnecting",
      failedAttempts: Math.max(0, attempt - 1),
      nextAttempt: attempt,
      nextRetryAt: null,
      maxAttempts: SESSION_RECOVERY_MAX_ATTEMPTS,
      errorCategory,
      pauseReason: null,
      updatedAt: Date.now(),
    }) };
  }),
  markReconnected: (workspaceId, sessionId, messageId) => {
    set((state) => {
      const current = state.records[sessionRecoveryKey(workspaceId, sessionId)];
      if (!current || current.messageId !== messageId || isSessionRecoverySuppressedPhase(current.phase)) return state;
      return { records: updateRecord(state.records, {
        ...current,
        phase: "reconnected",
        failedAttempts: current.failedAttempts,
        nextAttempt: current.nextAttempt,
        nextRetryAt: null,
        maxAttempts: SESSION_RECOVERY_MAX_ATTEMPTS,
        errorCategory: current.errorCategory,
        pauseReason: null,
        updatedAt: Date.now(),
      }) };
    });
    scheduleActiveTransition(workspaceId, sessionId, messageId);
  },
  markPolicyBlocked: (workspaceId, sessionId, messageId) => set((state) => {
    const current = state.records[sessionRecoveryKey(workspaceId, sessionId)];
    if (!current || current.messageId !== messageId || isSessionRecoverySuppressedPhase(current.phase)) return state;
    return { records: updateRecord(state.records, {
      ...current,
      phase: "policy-blocked",
      nextRetryAt: null,
      pauseReason: null,
      updatedAt: Date.now(),
    }) };
  }),
  markActive: (workspaceId, sessionId, messageId) => set((state) => {
    const current = state.records[sessionRecoveryKey(workspaceId, sessionId)];
    if (!current || current.messageId !== messageId || current.phase !== "reconnected") return state;
    return { records: updateRecord(state.records, {
      ...current,
      phase: "active",
      nextRetryAt: null,
      pauseReason: null,
      updatedAt: Date.now(),
    }) };
  }),
  // 「这一轮没跑完就停了」的判定来自一次快照（引擎 status idle + 最后一条 assistant
  // 未完成）。快照会骗人：判定与读取之间引擎可能已经继续。一个属于本轮的新 token
  // 就是对那条判定的直接反证——留着横幅会让用户对着正在增长的正文读「执行已中断」。
  //
  // 只撤 paused(interrupted)：waiting / reconnecting 正在续跑（本就不是终局），
  // exhausted / fatal 由用户主导的重试流程掌控，被一次后台输出抹掉会让「重新发送」
  // 的结果无从显示；policy-blocked 是墓碑，任何理由都不该复活它。
  resumeInterrupted: (workspaceId, sessionId, messageId) => set((state) => {
    const current = state.records[sessionRecoveryKey(workspaceId, sessionId)];
    if (!current || current.messageId !== messageId) return state;
    if (current.phase !== "paused" || current.pauseReason !== "interrupted") return state;
    return { records: updateRecord(state.records, {
      ...current,
      phase: "active",
      nextRetryAt: null,
      pauseReason: null,
      updatedAt: Date.now(),
    }) };
  }),
  markPaused: (workspaceId, sessionId, messageId, reason) => set((state) => {
    const current = state.records[sessionRecoveryKey(workspaceId, sessionId)];
    if (!current || current.messageId !== messageId || isSessionRecoverySuppressedPhase(current.phase)) return state;
    return { records: updateRecord(state.records, {
      ...current,
      phase: "paused",
      nextRetryAt: null,
      pauseReason: reason,
      updatedAt: Date.now(),
    }) };
  }),
  markExhausted: (workspaceId, sessionId, messageId, errorCategory) => set((state) => {
    const current = state.records[sessionRecoveryKey(workspaceId, sessionId)];
    if (!current || current.messageId !== messageId || isSessionRecoverySuppressedPhase(current.phase)) return state;
    return { records: updateRecord(state.records, {
      ...current,
      phase: "exhausted",
      failedAttempts: SESSION_RECOVERY_MAX_ATTEMPTS,
      nextAttempt: SESSION_RECOVERY_MAX_ATTEMPTS,
      nextRetryAt: null,
      maxAttempts: SESSION_RECOVERY_MAX_ATTEMPTS,
      errorCategory,
      pauseReason: null,
      updatedAt: Date.now(),
    }) };
  }),
  markFatal: (workspaceId, sessionId, messageId, errorCategory) => set((state) => {
    const current = state.records[sessionRecoveryKey(workspaceId, sessionId)];
    if (!current || current.messageId !== messageId || isSessionRecoverySuppressedPhase(current.phase)) return state;
    return { records: updateRecord(state.records, {
      ...current,
      phase: "fatal",
      failedAttempts: current.failedAttempts,
      nextAttempt: current.nextAttempt,
      nextRetryAt: null,
      maxAttempts: SESSION_RECOVERY_MAX_ATTEMPTS,
      errorCategory,
      pauseReason: null,
      updatedAt: Date.now(),
    }) };
  }),
  stop: (workspaceId, sessionId, messageId) => set((state) => {
    const current = state.records[sessionRecoveryKey(workspaceId, sessionId)];
    if (!current || current.messageId !== messageId || isSessionRecoverySuppressedPhase(current.phase)) return state;
    return { records: updateRecord(state.records, {
      ...current,
      phase: "stopped",
      failedAttempts: current.failedAttempts,
      nextAttempt: current.nextAttempt,
      nextRetryAt: null,
      maxAttempts: SESSION_RECOVERY_MAX_ATTEMPTS,
      errorCategory: current.errorCategory,
      pauseReason: null,
      updatedAt: Date.now(),
    }) };
  }),
  clear: (workspaceId, sessionId, messageId) => set((state) => {
    const records = removeRecord(state.records, workspaceId, sessionId, messageId);
    // 记录退役时一并取消挂起的 reconnected→active 转移（reset 之外的另一条退役路径）。
    if (records !== state.records) cancelActiveTransition(workspaceId, sessionId);
    return { records };
  }),
  reset: () => {
    for (const timer of reconnectedTimers.values()) clearTimeout(timer);
    reconnectedTimers.clear();
    persistRecords({});
    set({ records: {} });
  },
}));

export function getSessionRecovery(workspaceId: string, sessionId: string): SessionRecoveryRecord | null {
  return useSessionRecoveryStore.getState().records[sessionRecoveryKey(workspaceId, sessionId)] ?? null;
}

/** 新消息开始发送时关闭旧中断提示；保留墓碑，避免准备期间的迟到事件重开卡片。 */
export function dismissInterruptedSessionRecovery(workspaceId: string, sessionId: string): void {
  const recovery = getSessionRecovery(workspaceId, sessionId);
  if (recovery?.phase !== "paused" || recovery.pauseReason !== "interrupted") return;
  useSessionRecoveryStore.getState().stop(workspaceId, sessionId, recovery.messageId);
}

subscribeIdentityRevocation(() => {
  for (const timer of reconnectedTimers.values()) clearTimeout(timer);
  reconnectedTimers.clear();
  useSessionRecoveryStore.setState({ records: {} });
});
let hydratedAccount: string | null = null;
subscribeIdentitySnapshot(() => {
  const state = getIdentitySnapshot();
  const account = state.phase === "idle" ? state.identity?.accountId ?? null : null;
  if (account && account !== hydratedAccount) useSessionRecoveryStore.setState({ records: readPersistedRecords() });
  hydratedAccount = account;
});

export type SessionRecoveryRegistration = {
  accepted: () => void;
  failed: () => void;
};

/**
 * Register the stable user message before prompt_async starts, then remove it
 * again if the request was never accepted. This prevents a transport or SDK
 * validation failure from leaving a durable, fake "active run" snapshot.
 */
export function registerSessionRecoveryRun(
  workspaceId: string,
  sessionId: string,
  messageId: string,
): SessionRecoveryRegistration {
  const identitySignal = executionIdentitySignal();
  const store = useSessionRecoveryStore.getState();
  store.registerRun(workspaceId, sessionId, messageId);
  let pending = true;
  return {
    accepted: () => {
      pending = false;
    },
    failed: () => {
      if (!pending || identitySignal.aborted) return;
      pending = false;
      const current = getSessionRecovery(workspaceId, sessionId);
      if (
        current?.messageId === messageId
        && current.phase !== "exhausted"
        && current.phase !== "fatal"
      ) {
        useSessionRecoveryStore.getState().clear(workspaceId, sessionId, messageId);
      }
    },
  };
}
