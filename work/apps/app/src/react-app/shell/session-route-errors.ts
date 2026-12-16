import { t } from "@/i18n";
import { safeStringify } from "@/app/utils";
import { isTransientRequestFailure } from "@/app/lib/runtime-availability";
import { useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store";

// session-route 的错误工具簇:错误序列化、瞬态/冷启动判定、用户可读文案改写。
// 从 session-route.tsx 逐字搬出(零行为变化);engineStartingHint 仅被
// describeRouteError 使用,保持模块私有。
/**
 * Serialize an SDK error value into a string that parseSessionError can parse.
 * Preserves the original shape (name, data, message) as JSON when possible,
 * so the session surface can detect ProviderModelNotFoundError and offer
 * recovery actions like "Change model".
 */
export function serializeSDKError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null) {
    try {
      return JSON.stringify(error);
    } catch {
      const msg = (error as Record<string, unknown>).message;
      return typeof msg === "string" ? msg : String(error);
    }
  }
  return String(error);
}
/**
 * 引擎 HTTP 错误通道会把原始错误 message 丢成 Effect defect 堆栈（典型如
 * "UnknownError: UnknownError\n at …"），但同一失败引擎还会广播 session.error
 * 事件，里面带着原始 message。发送开始时已清空旧错误，这里读到的就是本轮的
 * ——优先用它，别让用户看堆栈。
 */
export function preferEngineSessionError(error: unknown, workspaceId: string, sessionId: string): unknown {
  const engineError = useSessionActivityStore.getState().getSessionError(workspaceId, sessionId);
  if (!engineError) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (message === engineError) return error;
  return new Error(engineError);
}
export function isTransientStartupError(message: string | null | undefined) {
  const value = (message ?? "").toLowerCase();
  return (
    value.includes("timed out") ||
    value.includes("failed to fetch") ||
    value.includes("connection") ||
    value.includes("not ready")
  );
}
// 注：结构化错误（超时稳定 name、瞬态状态码）的判定已收敛到
// @/app/lib/runtime-availability 的 isTransientRequestFailure（SSOT）。本文件保留的
// 文案子串谓词只兜底「从未被结构化的错误文本」（引擎 defect 堆栈、第三方网络栈
// 抛出的普通 Error 等）——见 isTransientTaskCreateError。
// When the app itself installs an expert/team/skill package and reloads the
// engine (e.g. on 召唤), the agent/skill files it just wrote would otherwise
// surface as filesystem reload events on the next poll — a redundant
// "需要重新加载" toast even though the engine is already reloaded. The server
// realigns watcher baselines on every engine reload and returns an eventCursor;
// we ack events up to that cursor (see session-skill-reconciliation.ts), so
// self-write events are suppressed by seq, not by a time window.
// The local engine (managed OpenCode) isn't wired up yet — typically a few
// seconds during a cold boot, longer on Windows where the first launch is slow.
// Surface a friendly, retryable hint instead of the raw `opencode_unconfigured`
// JSON the server returns for every request until the base URL is injected.
function engineStartingHint(message: string): string | null {
  const lower = message.toLowerCase();
  if (
    lower.includes("opencode_unconfigured") ||
    lower.includes("base url is missing")
  ) {
    return t("app.error_engine_starting");
  }
  return null;
}

export function describeRouteError(error: unknown) {
  const message = error instanceof Error ? error.message : safeStringify(error);
  if (message) {
    const hint = engineStartingHint(message);
    if (hint) return hint;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return message && message !== "{}" ? message : t("app.unknown_error");
}
// The engine answers a permission reply with PermissionNotFoundError when the
// request is no longer in its in-memory pending store — a sibling reply resolved
// it via cascade, or the engine restarted and wiped pending state — while the UI
// card lingered. Detect it so we can reconcile instead of surfacing a hard error.
export function isPermissionNotFoundError(error: unknown): boolean {
  if (error && typeof error === "object" && "_tag" in error) {
    if ((error as { _tag?: unknown })._tag === "PermissionNotFoundError") return true;
  }
  const message =
    error instanceof Error ? error.message : typeof error === "string" ? error : safeStringify(error);
  return /PermissionNotFoundError|Permission request not found/i.test(message);
}

// Mirror of {@link isPermissionNotFoundError} for question replies: the engine
// answers with QuestionNotFoundError when the request is gone from its pending
// store (a sibling reply cascade-resolved it, or the engine restarted and wiped
// pending state) while the UI card lingered.
export function isQuestionNotFoundError(error: unknown): boolean {
  if (error && typeof error === "object" && "_tag" in error) {
    if ((error as { _tag?: unknown })._tag === "QuestionNotFoundError") return true;
  }
  const message =
    error instanceof Error ? error.message : typeof error === "string" ? error : safeStringify(error);
  return /QuestionNotFoundError|Question request not found/i.test(message);
}
export function describeWorkspaceCreateError(error: unknown) {
  const message = describeRouteError(error);
  const lower = message.toLowerCase();
  if (
    lower.includes("operation timed out") ||
    lower.includes("os error 60") ||
    lower.includes("etimedout")
  ) {
    return `${message}\n\nMobileWork could not read the workspace config before the filesystem timed out. This often happens when the folder is still syncing from iCloud Drive or another remote folder. Wait for the folder to finish downloading, move the workspace to a local folder, or try again.`;
  }
  return message;
}
export function describeTaskCreateError(error: unknown) {
  const message = describeRouteError(error);
  const lower = message.toLowerCase();
  if (
    lower.includes("failed to fetch") ||
    lower.includes("connection") ||
    lower.includes("fetch failed") ||
    lower.includes("econnrefused") ||
    lower.includes("connection lost") ||
    lower.includes("internal_error") ||
    lower.includes("unexpected server error")
  ) {
    return "MobileWork is unavailable for this workspace. Retry once it restarts, or restart MobileWork if the problem continues.";
  }
  return message;
}
/**
 * 判断「新建任务失败」是否为可自愈的瞬时 / 冷启动错误。必须看**原始 error**,而不是
 * describeTaskCreateError 的返回值:后者会把网络错误改写成一句英文「MobileWork is
 * unavailable…」,反而让文案子串失配、自愈重试永不触发。
 * 结构化瞬态判定（超时稳定 name、408/502/503/504 状态码、status 0 网络失败）已委托
 * runtime-availability SSOT；文案子串只兜底未结构化的错误文本（引擎 defect 堆栈、
 * 第三方网络栈的普通 Error）。
 */
export function isTransientTaskCreateError(error: unknown): boolean {
  if (isTransientRequestFailure(error)) return true;
  if (error instanceof Error && error.name === "AbortError") return true;
  const raw = describeRouteError(error).toLowerCase();
  return (
    raw.includes("failed to fetch") ||
    raw.includes("fetch failed") ||
    raw.includes("connection") ||
    raw.includes("econnrefused") ||
    raw.includes("connection lost") ||
    raw.includes("internal_error") ||
    raw.includes("unexpected server error") ||
    raw.includes("timed out") ||
    raw.includes("not ready") ||
    raw.includes("unconfigured") ||
    raw.includes("aborted") ||
    raw.includes("bad gateway") ||
    raw.includes("service unavailable")
  );
}
