import type { ComposerDraft, ModelRef } from "@/app/types";

/**
 * 一次发送尝试（SendAttempt）的状态机。
 *
 * 提交身份 = attempt id。「这次发送还是不是同一个」只由 attempt 的 status 回答：
 * 用户继续编辑输入框、工具注册表 reconcile、服务端回填都不能让它失效。草稿版本
 * (`draftRevision`) 只用于「失败回填要不要覆盖用户新输入」这类内容判断。
 *
 * 三种发送共用同一状态机：
 * - `first-send`：首页草稿首发（建会话 → 初始化 → 发送），可派生进度浮层；
 * - `session-send`：会话内续发/steer；
 * - `queued-send`：队列条目出队发送。
 *
 * 同一 scope 同时只允许一个 active attempt（first-send 用草稿 scope，其余用会话 id）。
 */
export type SendAttemptKind = "first-send" | "session-send" | "queued-send";

/** first-send 的阶段；会话内/队列发送只有 `dispatching`。 */
export type SendAttemptPhase = "preparing" | "session-created" | "initializing" | "dispatching";

export type SendAttemptStatus = "active" | "accepted" | "failed" | "cancelled";

export type SendAttempt = {
  id: string;
  kind: SendAttemptKind;
  scope: string;
  status: SendAttemptStatus;
  phase: SendAttemptPhase;
  /** BEGIN 时冻结的草稿；异步链只读，不受后续编辑影响。 */
  draft: ComposerDraft;
  /** first-send 选定的模型；续发为 null。 */
  model: ModelRef | null;
  /** 已建/已选的会话 id；重试复用同一个会话。 */
  sessionId: string | null;
  error: unknown;
  /** BEGIN/清空输入时的草稿版本；失败回填只在版本未变时覆盖。 */
  clearedDraftRevision: number | null;
};

const FIRST_SEND_PHASES: readonly SendAttemptPhase[] = ["preparing", "session-created", "initializing", "dispatching"];

function isSameOrLaterPhase(current: SendAttemptPhase, next: SendAttemptPhase): boolean {
  return FIRST_SEND_PHASES.indexOf(next) >= FIRST_SEND_PHASES.indexOf(current);
}

export function isSendAttemptActive(attempt: SendAttempt | null | undefined): attempt is SendAttempt {
  return attempt?.status === "active";
}

/** 进度只能前进；同一阶段重复推进是 no-op（返回原对象）。 */
export function advanceSendAttemptPhase(attempt: SendAttempt, phase: SendAttemptPhase): SendAttempt {
  if (!isSendAttemptActive(attempt)) return attempt;
  if (attempt.kind !== "first-send") return attempt;
  if (!isSameOrLaterPhase(attempt.phase, phase) || attempt.phase === phase) return attempt;
  return { ...attempt, phase };
}

export function attachSendAttemptSession(attempt: SendAttempt, sessionId: string): SendAttempt {
  if (!isSendAttemptActive(attempt) || attempt.sessionId === sessionId) return attempt;
  return { ...attempt, sessionId };
}

export function failSendAttempt(attempt: SendAttempt, error: unknown): SendAttempt {
  if (!isSendAttemptActive(attempt)) return attempt;
  return { ...attempt, status: "failed", error };
}

export function acceptSendAttempt(attempt: SendAttempt): SendAttempt {
  if (!isSendAttemptActive(attempt)) return attempt;
  return { ...attempt, status: "accepted" };
}

export function cancelSendAttempt(attempt: SendAttempt): SendAttempt {
  if (!isSendAttemptActive(attempt)) return attempt;
  return { ...attempt, status: "cancelled" };
}

export class SendAttemptCancelled extends Error {
  readonly attemptId: string;

  constructor(attemptId: string) {
    super("send_attempt_cancelled");
    this.name = "SendAttemptCancelled";
    this.attemptId = attemptId;
  }
}

/** 发送链路上的边界断言：attempt 已不在 active 就抛，调用方按取消/失败收尾。 */
export function assertSendAttemptActive(attempt: SendAttempt | null | undefined, attemptId: string): SendAttempt {
  if (!isSendAttemptActive(attempt) || attempt.id !== attemptId) {
    throw new SendAttemptCancelled(attemptId);
  }
  return attempt;
}
