/**
 * 意见箱一键上报：渲染层 ↔ 主进程桥封装（window.__MOBILEWORK__）。
 * 打包/上传在主进程执行（access token 与文件系统不进渲染层）；requestId 在
 * 渲染层持久化——失败重试复用同一 id，服务端按 requestId 幂等去重
 * （初步设计方案 6.1）。
 */

import type { SessionPermissionMode } from "@openwork/types/session-permission";
import type { FeedbackExceptionContext } from "@openwork/types/session-failure";
import type { PermissionDecisionRecord } from "@/react-app/domains/session/permission-decision-log";

export type FeedbackReportProgress = {
  requestId: string;
  phase: "collecting" | "packing" | "uploading";
};

/**
 * 意见箱正文上限（字，高保真 13:4457 口径）。输入框的 `maxLength` 与异常卡的
 * 预填正文共用这一个值：预填必须先自行收敛到上限内，不能靠输入框硬截断。
 */
export const FEEDBACK_CONTENT_MAX_LENGTH = 150;

export type FeedbackReportSubmitResult = {
  ok: true;
  mode: "upload" | "desktop";
  fileName: string;
  feedbackId?: number | string | null;
  savedPath?: string;
};

/** 主进程返回的结构化失败（code 与 feedback-report.mjs 的 FeedbackReportError 对齐）。 */
export class FeedbackReportIpcError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "FeedbackReportIpcError";
    this.code = code;
  }
}

type FeedbackReportBridge = {
  invoke: (action: string, payload?: unknown) => Promise<unknown>;
  onFeedbackReportProgress?: (callback: (progress: FeedbackReportProgress) => void) => () => void;
};

function bridge(): FeedbackReportBridge | null {
  if (typeof window === "undefined") return null;
  const b = (window as unknown as { __MOBILEWORK__?: FeedbackReportBridge }).__MOBILEWORK__;
  return b && typeof b.invoke === "function" ? b : null;
}

/** 桥是否可用（Web 运行/桥未就绪时 false，调用方据此提示并禁用入口）。 */
export function isFeedbackReportAvailable(): boolean {
  return bridge() !== null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function invokeFeedbackReport<T>(action: string, payload?: unknown): Promise<T> {
  const b = bridge();
  if (!b) throw new FeedbackReportIpcError("desktop_required", "一键上报仅桌面端可用");
  const result: unknown = await b.invoke(action, payload);
  if (isRecord(result) && result.ok === false) {
    const code = typeof result.code === "string" ? result.code : "unknown";
    const message = typeof result.error === "string" ? result.error : "一键上报失败";
    throw new FeedbackReportIpcError(code, message);
  }
  return result as T;
}

export async function prepareFeedbackStaging(requestId: string): Promise<void> {
  await invokeFeedbackReport("feedback:report:prepareStaging", { requestId });
}

export async function addFeedbackConversationLog(
  requestId: string,
  sessionId: string,
  content: string,
): Promise<void> {
  await invokeFeedbackReport("feedback:report:addConversationLog", { requestId, sessionId, content });
}

/**
 * 投递权限决策片段（只含 L2/L3；主进程再按等级兜一层，打包进
 * feedback/permission-decisions.json）。
 */
export async function addPermissionDecisions(
  requestId: string,
  sessionId: string,
  decisions: readonly PermissionDecisionRecord[],
  modeState: { mode: SessionPermissionMode; changedAt?: number } = { mode: "default" },
): Promise<void> {
  if (decisions.length === 0) return;
  await invokeFeedbackReport("feedback:report:addPermissionDecisions", {
    requestId,
    sessionId,
    decisions,
    mode: modeState.mode,
    modeChangedAt: modeState.changedAt ?? null,
  });
}

/**
 * 投递异常现场片段（主进程二次校验后打包进 feedback/exception-context.json）。
 * 校验失败返回 invalid_exception_context，由调用方终止本次上传（BR-12）。
 */
export async function addExceptionContext(
  requestId: string,
  context: FeedbackExceptionContext,
): Promise<void> {
  await invokeFeedbackReport("feedback:report:addExceptionContext", { requestId, context });
}

/** 逐张投递上报图片（渲染层已压缩；主进程写暂存，打包进 ZIP feedback/image/）。 */
export async function addFeedbackImage(
  requestId: string,
  name: string,
  bytes: ArrayBuffer,
): Promise<void> {
  await invokeFeedbackReport("feedback:report:addImage", { requestId, name, bytes });
}

export async function submitFeedbackReportRequest(input: {
  requestId: string;
  mode: "upload" | "desktop";
  content: string;
  includeRuntimeLogs: boolean;
  includeConversationLogs: boolean;
  /** 任务级意见上报显式传 PROBLEM；不传时主进程按勾选派生（设置页口径）。 */
  feedbackType?: "PROBLEM" | "LOG";
}): Promise<FeedbackReportSubmitResult> {
  return await invokeFeedbackReport<FeedbackReportSubmitResult>("feedback:report:submit", input);
}

export async function cancelFeedbackReportRequest(requestId: string): Promise<void> {
  await invokeFeedbackReport("feedback:report:cancel", { requestId });
}

/** 订阅上报进度；桥不可用时返回空取消函数（与 mobilework-client 同款防御）。 */
export function onFeedbackReportProgress(
  callback: (progress: FeedbackReportProgress) => void,
): () => void {
  const b = bridge();
  if (!b?.onFeedbackReportProgress) return () => undefined;
  return b.onFeedbackReportProgress(callback);
}

const REQUEST_ID_STORAGE_KEY = "mw_settings.help.feedback_report.request_id";

/** localStorage 不可用（隐私模式等）时的内存兜底：同一次运行内仍是同一个 id。 */
let memoryRequestId: string | null = null;

/**
 * 取当前上报 requestId；无则生成并持久化。失败重试复用同一 id（服务端按
 * requestId 幂等去重，避免网络超时重试产生重复意见）；提交成功后清除。
 */
export function getOrCreateFeedbackRequestId(): string {
  try {
    const existing = window.localStorage.getItem(REQUEST_ID_STORAGE_KEY);
    if (existing) return existing;
  } catch {
    // 读不到就落到内存兜底，不在这里生成新 id（见下）
  }
  memoryRequestId ??= crypto.randomUUID();
  try {
    window.localStorage.setItem(REQUEST_ID_STORAGE_KEY, memoryRequestId);
  } catch {
    // ignore
  }
  return memoryRequestId;
}

/** 提交成功后清除持久化的 requestId（下次上报生成新 id）。 */
export function clearFeedbackRequestId(): void {
  memoryRequestId = null;
  try {
    window.localStorage.removeItem(REQUEST_ID_STORAGE_KEY);
  } catch {
    // ignore
  }
}
