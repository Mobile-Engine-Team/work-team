export type SessionFailureState = "abort" | "failure" | "timeout";

export type SessionFailureAction =
  | "resend"
  | "continue"
  | "change-model"
  | "network-check"
  | "report"
  | "feedback"
  | "enable-full-access";

export type SessionAbortReason =
  | "user-stop"
  | "repeated-output"
  | "permission-timeout"
  | "app-exit-or-engine-restart"
  | "policy-blocked";

export type SessionFailureDefinition = {
  state: SessionFailureState;
  actions: readonly SessionFailureAction[];
};

export const SESSION_FAILURE_ACTIONS: readonly SessionFailureAction[];

export const SESSION_CONTINUATION_TEXT: string;

export const SESSION_PERMISSION_WAIT_TIMEOUT_MS: number;

export const MODEL_CONNECT_TIMEOUT_MS: number;

export const MODEL_STREAM_IDLE_TIMEOUT_MS: number;

export const SESSION_FAILURE_CATALOG: Readonly<Record<string, Readonly<SessionFailureDefinition>>>;

export function sessionFailureDefinition(id: string): Readonly<SessionFailureDefinition>;

export function sessionFailureState(id: string): SessionFailureState;

export function sessionFailureIdentityForAbortReason(reason: SessionAbortReason | null | undefined): string;

export function classifyMomaError(status: number | null | undefined, message: string | null | undefined): string | null;

export function rateLimitIdentityForMessage(
  message: string | null | undefined,
): "modelTpmLimited" | "modelRpmLimited" | null;

export type FeedbackExceptionContextOrigin = "upstream" | "client";

/** 一键上报包内 `feedback/exception-context.json` 的字段（SRS v1.1 4.2.6 BR-11）。 */
export type FeedbackExceptionContext = {
  schema: "mobilework-feedback-exception/v1";
  sessionId: string;
  workspaceId: string;
  /** 合成错误消息挂载的轮次；无合成消息时退回会话 id。 */
  turnKey: string;
  state: SessionFailureState;
  identity: string;
  code: string | null;
  traceId: string | null;
  httpStatus: number | null;
  retryAttempt: number | null;
  origin: FeedbackExceptionContextOrigin;
  occurredAt: number;
};

export const FEEDBACK_EXCEPTION_CONTEXT_SCHEMA: "mobilework-feedback-exception/v1";

export function sessionFailureOrigin(id: string): FeedbackExceptionContextOrigin;

export function normalizeFeedbackExceptionContext(value: unknown): FeedbackExceptionContext | null;
