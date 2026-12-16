import type { SessionActivityStatus } from "../status/session-activity-store";
import type {
  SessionRecoveryErrorCategory,
  SessionRecoveryRecord,
} from "../status/session-recovery-store";

// opencode 的 provider 重试(processor.ts)对 socket 断连等可重试错误没有次数上限,会无限
// 重试(截图里 attempt 16、每次退避到 30s)。引擎是 pinned 二进制、改不了,故在客户端设上限:
// 收到 retry 状态且 attempt 到达该值时,主动 abort 会话,把无限重试收敛为一次可见失败。
// SRS v1.1 4.2 / BR-09：自动重试上限 5 次。引擎自身退避仍是 2/4/8/16/30s，约 60~90 秒。
export const MAX_SESSION_RETRY_ATTEMPTS = 5;

/** 普通对话事件与后台等待快照共用的重试耗尽判据。 */
export function isSessionRetryExhausted(status: { type?: string; attempt?: number } | undefined): boolean {
  return status?.type === "retry" && typeof status.attempt === "number"
    && status.attempt >= MAX_SESSION_RETRY_ATTEMPTS;
}


// 重试横幅上出现「终止 / 重新发送」按钮、并触发一次网络检测的起始 attempt:重试到第 3 次
// 仍失败时,把处置权交给用户(终止本次请求,或撤销本轮重发),不必干等到 5 次硬上限兜底。
// 取 3 而非 5:退避序列 2/4/8s,第 3 次时纯退避仅 6s,但像 connect ETIMEDOUT 这类故障每次
// 尝试自身就要几十秒连接超时,第 5 次时用户实际已干等 1~2 分钟;提前到第 3 次约 20~40s
// 即可处置,同时启动网络检测分辨「断网/未连 VPN」与「上游故障」。
export const SESSION_RETRY_BUTTON_ATTEMPT_THRESHOLD = 3;

/**
 * 网络探测起始 attempt。SRS v1.1 BR-09 要求「网络探测判定不可达时立即停止重试」，
 * 因此从第一次 retry 就探测；每轮仍只探一次（claimRetryNetworkCheck 保证），
 * 判定可达后不再重复消耗探测请求。
 */
export const SESSION_RETRY_NETWORK_CHECK_ATTEMPT = 1;

// ---- 重试阈值处的网络检测(每轮 run 一次,详见 prds/session-retry-network-check.md)----

export type RetryNetworkProbeResult = {
  /** null 表示探测不可用(非桌面端 / helper 缺失 / 未配置端点 skipped),按 fail-open 处理。 */
  reachable: boolean | null;
  /** 实际探测的目标(如内网 origin http://gateway.internal:9070),不可用时为 null。 */
  target: string | null;
};

export type RetryNetworkCheckVerdict =
  /** 两个探测都不可用:不干预,行为与旧版一致。 */
  | { kind: "skip" }
  /** 与本次失败相关的网络可达:提示「可能是上游故障」,继续重试,不终止。 */
  | { kind: "reachable" }
  /** 网络不可达:注入气泡并自动终止,只留「重新发送」。reason 用于区分文案。 */
  | { kind: "unreachable"; reason: "office" | "internet" | "both"; target: string | null };

/**
 * 判定重试阈值处的网络检测结果。失败模型走的是内网网关,故以 office 探测为主信号:
 * - office 不可达 → 不可达(internet 也不通时 reason=both);
 * - office 探测不可用、internet 不可达 → 不可达(reason=internet);
 * - office 可达但 internet 不可达 → 仍视为可达(公网断开不影响内网模型);
 * - 两者都不可用 → skip(fail-open)。
 */
export function classifyRetryNetworkCheck(input: {
  office: RetryNetworkProbeResult;
  internet: RetryNetworkProbeResult;
}): RetryNetworkCheckVerdict {
  const { office, internet } = input;
  const officeDown = office.reachable === false;
  const internetDown = internet.reachable === false;
  if (officeDown) {
    return {
      kind: "unreachable",
      reason: internetDown ? "both" : "office",
      target: office.target ?? internet.target,
    };
  }
  if (internetDown && office.reachable === null) {
    return { kind: "unreachable", reason: "internet", target: internet.target };
  }
  if (office.reachable === null && internet.reachable === null) return { kind: "skip" };
  return { kind: "reachable" };
}

export const SESSION_RECOVERY_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;
export const SESSION_STREAM_IDLE_WATCHDOG_MS = 5 * 60_000;
export const SESSION_STREAM_LIVE_WATCHDOG_MS = 5 * 60_000;

export const desktopInternetProbeIntervalMs = 3_000;
export const desktopInternetProbeFailureThreshold = 2;
export const desktopOfflineRecoveryRetryMs = 10_000;
export const desktopInternetReconnectedPresentationMs = 2_000;

export async function terminateToolAndContinue(
  abortTool: () => Promise<boolean>,
  retryRun: () => Promise<boolean>,
): Promise<boolean> {
  if (!await abortTool()) return false;
  return retryRun();
}

export function shouldReconcileTrackedRecovery(input: {
  phase: "active" | "waiting" | "reconnecting" | "reconnected" | "policy-blocked" | "paused" | "exhausted" | "fatal" | "stopped";
  updatedAt: number;
  syncStartedAt: number;
  connected: boolean;
}): boolean {
  if (!input.connected || input.phase === "stopped" || input.phase === "policy-blocked") return false;
  // An active record created during this healthy SSE generation is a normal
  // first send, not evidence of a reconnect. Only startup snapshots from an
  // older generation need immediate reconciliation.
  return input.phase !== "active" || input.updatedAt < input.syncStartedAt;
}

export function isSessionStreamStale(input: {
  lastEventAt: number;
  now: number;
  hasLiveRun: boolean;
}): boolean {
  const ceiling = input.hasLiveRun
    ? SESSION_STREAM_LIVE_WATCHDOG_MS
    : SESSION_STREAM_IDLE_WATCHDOG_MS;
  return input.now - input.lastEventAt >= ceiling;
}

export type RecoveryErrorClassification = {
  category: SessionRecoveryErrorCategory;
  retryable: boolean;
  retryAfterMs: number | null;
};

const RECOVERABLE_SESSION_ERROR_SIGNALS = [
  "certificate verification",
  "fetch failed",
  "failed to fetch",
  "bad gateway",
  "econnrefused",
  "econnreset",
  "enotfound",
  "network error",
  "socket hang up",
  "tls handshake",
] as const;

export function isRecoverableSessionConnectionError(message: string): boolean {
  const normalized = message.toLowerCase();
  return RECOVERABLE_SESSION_ERROR_SIGNALS.some((signal) => normalized.includes(signal));
}

/**
 * 上游「上下文超限」的判据。判据本身抄自引擎的 `APIError.isContextOverflowError()`
 * ——它是上游 400 的文案匹配，不同 provider 措辞不同，所以只能按关键词认。
 *
 * 为什么前端必须认它：引擎在 `SessionProcessor.halt` 里对这类错误的处理是
 * **压缩后重试**（`needsCompaction = true`），但它**无条件**先 publish 一条
 * `session.error`。前端若把它当普通失败，会在转录里留下一条永不撤销的错误气泡、
 * 把 run 打回 idle、并把一次正常的自动压缩计进 `task_run_errored` —— 用户看到的
 * 就是「长会话跑着跑着报个错，然后又自己好了」。
 */
const CONTEXT_OVERFLOW_ERROR_SIGNALS = [
  "context overflow",
  "prompt is too long",
  "prompt too long",
  "context_length_exceeded",
  "reduce the length of the messages",
] as const;

export function isContextOverflowError(message: string): boolean {
  const normalized = message.toLowerCase();
  if (CONTEXT_OVERFLOW_ERROR_SIGNALS.some((signal) => normalized.includes(signal))) return true;
  // 引擎自己的兜底判据：同时出现 tokens 与 maximum。单独任一个都太宽（"maximum
  // retries"、"tokens per minute" 都会误命中），必须两者同时出现。
  return normalized.includes("tokens") && normalized.includes("maximum");
}

function recordValue(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}

function errorStatus(error: unknown): number | null {
  const direct = recordValue(error, "status");
  if (typeof direct === "number") return direct;
  const response = recordValue(error, "response");
  const responseStatus = recordValue(response, "status");
  if (typeof responseStatus === "number") return responseStatus;
  const cause = recordValue(error, "cause");
  const causeStatus = recordValue(cause, "status");
  return typeof causeStatus === "number" ? causeStatus : null;
}

function retryAfterValue(error: unknown): string {
  const response = recordValue(error, "response");
  const headers = recordValue(response, "headers");
  if (headers instanceof Headers) return headers.get("retry-after")?.trim() ?? "";
  const directHeaders = recordValue(error, "headers");
  if (directHeaders instanceof Headers) return directHeaders.get("retry-after")?.trim() ?? "";
  return "";
}

export function parseRetryAfterMs(value: string, now = Date.now()): number | null {
  const normalized = value.trim();
  if (!normalized) return null;
  const seconds = Number(normalized);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1_000);
  const date = Date.parse(normalized);
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}

export function classifySessionRecoveryError(
  error: unknown,
  options?: { online?: boolean; reason?: SessionRecoveryErrorCategory },
): RecoveryErrorClassification {
  const online = options?.online ?? true;
  if (!online) return { category: "offline", retryable: true, retryAfterMs: null };
  if (options?.reason) return { category: options.reason, retryable: true, retryAfterMs: null };

  const status = errorStatus(error);
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  const retryAfterMs = parseRetryAfterMs(retryAfterValue(error));
  if (status === 401 || status === 403) return { category: "auth", retryable: false, retryAfterMs };
  if (status === 400 || status === 404 || status === 422) {
    if (message.includes("model") || message.includes("provider")) {
      return { category: "invalid-model", retryable: false, retryAfterMs };
    }
    return { category: "validation", retryable: false, retryAfterMs };
  }
  if (status === 408 || status === 429 || (status !== null && status >= 500)) {
    return { category: "network", retryable: true, retryAfterMs };
  }
  if (message.includes("eof") || message.includes("stream") || message.includes("closed")) {
    return { category: "stream-eof", retryable: true, retryAfterMs };
  }
  return { category: "network", retryable: true, retryAfterMs };
}

export function recoveryRetryDelayMs(failedAttempts: number, retryAfterMs: number | null): number | null {
  if (failedAttempts < 0 || failedAttempts >= SESSION_RECOVERY_RETRY_DELAYS_MS.length) return null;
  return retryAfterMs ?? SESSION_RECOVERY_RETRY_DELAYS_MS[failedAttempts];
}

export function isConfirmedDesktopInternetDisconnect(failedProbes: number): boolean {
  return failedProbes >= desktopInternetProbeFailureThreshold;
}

// 刻意与 busy 判据 SSOT（isBusySessionActivityStatus）不同集：仅 thinking/responding
// 两档触发桌面网络探活，属语义变体而非漏判（方案 Slice 2 裁定保留）。
export function shouldProbeDesktopInternetForActivity(status: SessionActivityStatus): boolean {
  return status === "thinking" || status === "responding";
}

export function recoveryRetryDelayForCategoryMs(
  category: SessionRecoveryErrorCategory,
  failedAttempts: number,
  retryAfterMs: number | null,
  desktopOffline: boolean,
): number | null {
  if (desktopOffline && category === "offline") return desktopOfflineRecoveryRetryMs;
  return recoveryRetryDelayMs(failedAttempts, retryAfterMs);
}

/**
 * 桌面离线确认只允许改写「已在真实重试中」的记录（waiting / reconnecting），用作
 * 倒计时刷新。其余相位一律不得被离线呈现翻转：健康运行（active）被翻转会把公网
 * 探活误报（内网环境 msftconnecttest 不可达但任务经内网网关完全正常）说成
 * 「连接已断开——正在尝试重新连接」；exhausted/fatal 被翻回复活成等待重试；
 * reconnected 被翻转会在恢复呈现窗口内把卡片又弹回来。
 */
export function shouldRefreshOfflineRecoveryCountdown(
  phase: SessionRecoveryRecord["phase"] | undefined,
): boolean {
  return phase === "waiting" || phase === "reconnecting";
}

/**
 * 离线呈现是否拥有恢复记录的裁决权（压住对账/结算）。
 *
 * SSE 指向本机 host stack，不以公网可达性为前提（见 connection.ts）：公网状态只在
 * 「引擎连接也断了」时才有资格否决对账。连接被证明健康（握手完成、controller 未被
 * abort）时，公网探活误报不得把记录卡死在 waiting——否则重连成功后对账仍被压住，
 * 「连接已断开」卡片永远无法清除。
 */
export function shouldOfflinePresentationOwnRecovery(input: {
  offlineConfirmed: boolean;
  hasActiveConnection: boolean;
}): boolean {
  return input.offlineConfirmed && !input.hasActiveConnection;
}

export function shouldAnnounceDesktopInternetReconnected(
  category: SessionRecoveryErrorCategory,
): boolean {
  return category === "offline";
}

export function shouldHoldServerRecoveryReconnectProgress(input: {
  now: number;
  holdUntil: number | undefined;
  phase: SessionRecoveryRecord["phase"];
}): boolean {
  return input.holdUntil !== undefined
    && input.now < input.holdUntil
    && (input.phase === "waiting" || input.phase === "reconnecting");
}

export type ReconnectReconcilePlan = {
  /** 有恢复记录的会话：走完整恢复对账（判定完成/重放/暂停）。 */
  recoveries: Array<{ sessionId: string; messageId: string }>;
  /** 其余 tracked 会话：轻量快照对账，补断流窗口丢失的事件。 */
  snapshots: string[];
};

/**
 * 重连后的对账集合。SSE 没有事件重放，断流窗口内丢的事件（如 permission.asked）
 * 只能靠快照补。权限等待期的会话报 idle、recovery 记录会被 session.idle 清掉，
 * 只捞 recoveringSessions 会让这类会话丢的事件永远补不回来（界面不刷新、要切
 * 任务才恢复），故其余 tracked 会话也要做一次轻量快照对账。
 */
export function planReconnectReconcile(input: {
  trackedSessionIds: string[];
  recoveringSessions: ReadonlyMap<string, string>;
}): ReconnectReconcilePlan {
  const recoveries: ReconnectReconcilePlan["recoveries"] = [];
  const snapshots: string[] = [];
  for (const sessionId of input.trackedSessionIds) {
    const messageId = input.recoveringSessions.get(sessionId);
    if (messageId) recoveries.push({ sessionId, messageId });
    else snapshots.push(sessionId);
  }
  return { recoveries, snapshots };
}
