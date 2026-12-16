import type { ManagedOpencodeServer } from "./managed-opencode.js";
import type { ServerConfig } from "./types.js";

/**
 * 托管引擎（managed OpenCode）的崩溃监管。
 *
 * 背景：`createManagedOpencodeServer` 只在 readiness 之前监听子进程；ready 之后
 * 引擎进程崩溃没有任何人知道，server 会一直把请求代理到一个已死的端口，注册表
 * 也继续指向旧地址——渲染层因此永久停在「无法连接工作区 / 模型不可用」。
 *
 * 本模块是「引擎意外退出 → 有界重拉」的唯一实现：
 * - 只由 `onUnexpectedExit` 驱动；`close()` 主动停机不触发；
 * - 单飞：任一时刻只有一个重拉在飞，重复的退出事件不会叠加重拉；
 * - 先按突发退避（默认 1/2/4/8/16s）快速重试，超出突发档后退到稳态心跳（默认 30s）；
 * - **有上限**：一次「引擎事件」内最多 `maxRestartAttempts`（默认 5）次重拉，超出后
 *   停止重试并进入 `down`；`down` 由用户可见的「重启引擎」走 `restartNow()` 恢复
 *   （路由 `POST /engine/runtime/restart`）。计数只在引擎连续 ready ≥
 *   `healthyResetMs`（默认 60s）后才归零——否则「起来就崩」的循环会每次都从 1s
 *   重新开始，上限永远不会触发；
 * - 重拉成功由 `onEngineReady` 把新地址写回 ServerConfig 与工作区注册表；
 *   `availability()` 在重拉窗口/放弃后返回 `restarting` / `down`，server 据此把
 *   引擎绑定请求统一回 503 瞬态，而不是让上游 fetch 失败落成 500 业务错误。
 */

export type ManagedOpencodeAvailability = "ready" | "restarting" | "down";

export type ManagedOpencodeSupervisorLogLevel = "info" | "warn" | "error";

export type ManagedOpencodeSupervisorOptions = {
  /** 拉起一次引擎（含 readiness 等待）。每次重拉都重新调用。 */
  spawn: (registerPendingCleanup: (close: () => Promise<void>) => void) => Promise<ManagedOpencodeServer>;
  /** 每次成功拉起后，把该实例的地址/凭据写回 ServerConfig 与工作区注册表。 */
  onEngineReady: (server: ManagedOpencodeServer) => void | Promise<void>;
  /** 引擎不可用期间、每次重试前调用（用于日志/指标；不得抛错阻塞重拉）。 */
  onEngineDown?: (details: { attempt: number; nextRetryInMs: number; message: string }) => void;
  /** 每次重拉都失败时调用（`down` 已置位，不再有后续重试）。 */
  onEngineGaveUp?: (details: { attempts: number; message: string }) => void;
  log?: (level: ManagedOpencodeSupervisorLogLevel, message: string) => void;
  /** 突发重试间隔；用尽后转到 `steadyRetryDelayMs` 心跳。测试注入。 */
  restartDelaysMs?: readonly number[];
  steadyRetryDelayMs?: number;
  /** 一次「引擎事件」内允许的重拉次数上限；超出进入 `down`。默认 5。 */
  maxRestartAttempts?: number;
  /**
   * 引擎连续 ready 超过该时长才算「证明健康」，此时才把重拉计数归零。
   * 早于此再次崩溃（起来就崩的循环）继续累加计数——否则上限永不触发。默认 60s。
   */
  healthyResetMs?: number;
  /** 测试注入定时器；默认全局 setTimeout/clearTimeout。 */
  timers?: {
    setTimeout: (handler: () => void, timeoutMs: number) => unknown;
    clearTimeout: (handle: unknown) => void;
  };
};

export type ManagedOpencodeSupervisor = {
  /** 首次拉起（失败时 reject，由调用方决定启动失败语义）。 */
  start: () => Promise<ManagedOpencodeServer>;
  availability: () => ManagedOpencodeAvailability;
  /** 本轮已用重拉次数 / 上限（UI 进度与诊断用）。 */
  attempts: () => { used: number; max: number };
  /** 最近一次重拉失败原因；成功后清空。 */
  lastError: () => string | null;
  /**
   * 手动重启：清空本轮计数与待执行退避，立即拉起新引擎。`down` 态同样接受，
   * 恢复后重新享有完整重试预算。单飞（与自动重拉共用同一在飞任务）。
   */
  restartNow: () => Promise<void>;
  current: () => ManagedOpencodeServer | null;
  stop: () => Promise<void>;
};

const DEFAULT_RESTART_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;
const DEFAULT_STEADY_RETRY_DELAY_MS = 30_000;
const DEFAULT_MAX_RESTART_ATTEMPTS = 5;
const DEFAULT_HEALTHY_RESET_MS = 60_000;

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createManagedOpencodeSupervisor(
  options: ManagedOpencodeSupervisorOptions,
): ManagedOpencodeSupervisor {
  const restartDelays = options.restartDelaysMs ?? DEFAULT_RESTART_DELAYS_MS;
  const steadyRetryDelayMs = options.steadyRetryDelayMs ?? DEFAULT_STEADY_RETRY_DELAY_MS;
  const maxRestartAttempts = options.maxRestartAttempts ?? DEFAULT_MAX_RESTART_ATTEMPTS;
  const healthyResetMs = options.healthyResetMs ?? DEFAULT_HEALTHY_RESET_MS;
  const timers = options.timers ?? {
    setTimeout: (handler: () => void, timeoutMs: number) => setTimeout(handler, timeoutMs),
    clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const log =
    options.log ??
    ((level: ManagedOpencodeSupervisorLogLevel, message: string) => {
      if (level === "error") console.error(message);
      else if (level === "warn") console.warn(message);
      else console.log(message);
    });

  let stopped = false;
  let current: ManagedOpencodeServer | null = null;
  let availability: ManagedOpencodeAvailability = "restarting";
  /** 本轮「引擎事件」内已经用掉的重拉次数；决定退避档位，并用于上限判定。 */
  let restartAttempts = 0;
  let lastRestartError: string | null = null;
  /**
   * 当前实例是否已经「证明健康」（连续 ready 达到 `healthyResetMs`）。
   * 只有证明健康过，下一次崩溃才开启新的一轮（计数归零）；否则视为同一轮
   * 「起来就崩」，继续累加计数直至上限。
   */
  let readyProven = false;
  let healthyResetTimer: unknown = null;
  let restartTimer: unknown = null;
  let restartInFlight: Promise<void> | null = null;
  let pendingClose: (() => Promise<void>) | null = null;
  let initialStart: Promise<ManagedOpencodeServer> | null = null;
  let detachExitListener: (() => void) | null = null;

  const retryDelayFor = (attemptIndex: number): number =>
    attemptIndex < restartDelays.length ? restartDelays[attemptIndex] : steadyRetryDelayMs;

  function clearHealthyResetTimer(): void {
    if (healthyResetTimer === null) return;
    timers.clearTimeout(healthyResetTimer);
    healthyResetTimer = null;
  }

  function adopt(server: ManagedOpencodeServer): void {
    detachExitListener?.();
    detachExitListener = null;
    clearHealthyResetTimer();
    current = server;
    availability = "ready";
    readyProven = false;
    healthyResetTimer = timers.setTimeout(() => {
      healthyResetTimer = null;
      // 只有当前实例仍是这台、且没停机，才算它证明了自己健康。
      if (stopped || current !== server) return;
      readyProven = true;
      restartAttempts = 0;
    }, healthyResetMs);
    detachExitListener = server.onUnexpectedExit(() => {
      handleUnexpectedExit();
    });
  }

  function scheduleRestart(): void {
    if (stopped || restartTimer !== null || restartInFlight) return;
    if (restartAttempts >= maxRestartAttempts) {
      availability = "down";
      const message =
        `managed OpenCode gave up after ${restartAttempts} restart attempts` +
        `${lastRestartError ? `; last error: ${lastRestartError}` : ""}; manual restart required`;
      log("error", `[opencode] ${message}`);
      try {
        options.onEngineGaveUp?.({ attempts: restartAttempts, message });
      } catch {
        // 观察者异常不得影响状态。
      }
      return;
    }
    const attempt = restartAttempts + 1;
    const delayMs = retryDelayFor(restartAttempts);
    restartAttempts += 1;
    try {
      options.onEngineDown?.({
        attempt,
        nextRetryInMs: delayMs,
        message: `managed OpenCode unavailable; retry #${attempt}/${maxRestartAttempts} in ${delayMs}ms`,
      });
    } catch {
      // 观察者异常不得阻断重拉。
    }
    restartTimer = timers.setTimeout(() => {
      restartTimer = null;
      void runRestart().catch(() => {});
    }, delayMs);
  }

  async function closeOwned(): Promise<void> {
    detachExitListener?.();
    detachExitListener = null;
    if (current) {
      await current.close();
      current = null;
    }
    if (pendingClose) {
      await pendingClose();
      pendingClose = null;
    }
  }

  async function spawnOwned(): Promise<ManagedOpencodeServer> {
    await closeOwned();
    if (stopped) throw new Error("managed OpenCode supervisor is stopped");
    const server = await options.spawn((close) => { pendingClose = close; });
    current = server;
    pendingClose = null;
    if (stopped) { await closeOwned(); throw new Error("managed OpenCode supervisor is stopped"); }
    await options.onEngineReady(server);
    if (stopped) { await closeOwned(); throw new Error("managed OpenCode supervisor is stopped"); }
    adopt(server);
    return server;
  }

  function runRestart(): Promise<void> {
    if (stopped) return Promise.reject(new Error("managed OpenCode supervisor is stopped"));
    if (restartInFlight) return restartInFlight;
    let failed = false;
    const task = spawnOwned().then((server) => {
      lastRestartError = null;
      log("info", `[opencode] managed engine restarted at ${server.url}`);
    }, (error: unknown) => {
      lastRestartError = describeError(error);
      failed = true;
      log("error", `[opencode] managed engine restart failed (attempt ${restartAttempts}/${maxRestartAttempts}): ${lastRestartError}`);
      throw error;
    });
    restartInFlight = task;
    void task.finally(() => {
      if (restartInFlight === task) restartInFlight = null;
      if (failed) scheduleRestart();
    }).catch(() => {});
    return task;
  }

  function handleUnexpectedExit(): void {
    if (stopped) return;
    clearHealthyResetTimer();
    if (readyProven) {
      // 上一台已经证明健康（跑够 healthyResetMs）→ 这次是新一轮事件。
      restartAttempts = 0;
      readyProven = false;
    }
    availability = "restarting";
    log("warn", "[opencode] managed engine exited unexpectedly; scheduling restart");
    scheduleRestart();
  }

  /**
   * 手动重启（UI「重启引擎」/运维调用）：清掉本轮计数与待执行退避，立即拉起一台
   * 新引擎。挂在当前实例上的退出监听先摘掉再 `close()`，避免把主动停机当成崩溃
   * 再排一次重拉。`down` 态同样接受，恢复计数后重新享有完整重试预算。
   */
  function restartNow(): Promise<void> {
    if (stopped) return Promise.reject(new Error("managed OpenCode supervisor is stopped"));
    if (restartTimer !== null) {
      timers.clearTimeout(restartTimer);
      restartTimer = null;
    }
    clearHealthyResetTimer();
    detachExitListener?.();
    detachExitListener = null;
    if (restartInFlight) return restartInFlight;
    if (initialStart) return initialStart.then(() => undefined);
    readyProven = false;
    restartAttempts = 0;
    lastRestartError = null;
    availability = "restarting";
    try { options.onEngineDown?.({ attempt: 0, nextRetryInMs: 0, message: "手动重启引擎" }); } catch {}
    log("info", "[opencode] manual engine restart requested");
    return runRestart();
  }

  return {
    start() {
      if (initialStart) return initialStart;
      const task = spawnOwned();
      initialStart = task;
      void task.finally(() => { if (initialStart === task) initialStart = null; }).catch(() => {});
      return task;
    },
    availability() {
      return availability;
    },
    attempts() {
      return { used: restartAttempts, max: maxRestartAttempts };
    },
    lastError() {
      return lastRestartError;
    },
    restartNow,
    current() {
      return current;
    },
    async stop() {
      stopped = true;
      clearHealthyResetTimer();
      if (restartTimer !== null) {
        timers.clearTimeout(restartTimer);
        restartTimer = null;
      }
      detachExitListener?.();
      detachExitListener = null;
      availability = "down";
      // 创建中句柄从 spawn 时已归属；上层取消信号会使 readiness 结束。
      if (pendingClose) await pendingClose();
      await initialStart?.catch(() => undefined);
      await restartInFlight?.catch(() => undefined);
      await closeOwned();
    },
  };
}

/**
 * 把托管引擎实例写回 ServerConfig 与工作区注册表。
 *
 * 这是引擎地址/凭据进入 server 的唯一入口（首次启动与崩溃重拉共用）：
 * `resolveWorkspaceOpencodeConnection` 每次请求都从这里读，所以重拉后无需重启
 * server、也无需渲染层重新解析端点（渲染层的引擎端点是
 * `<server>/workspace/<id>/opencode` 挂载，与引擎端口无关）。
 * remote 工作区只填空缺（它们可能有自己的引擎），local 工作区整体覆盖。
 */
export function applyManagedOpencodeConnection(
  config: ServerConfig,
  server: ManagedOpencodeServer,
): void {
  config.opencodeBaseUrl = server.url;
  config.opencodeUsername = server.username;
  config.opencodePassword = server.password;
  for (const entry of config.workspaces) {
    if (entry.workspaceType === "remote") {
      entry.baseUrl ??= server.url;
      entry.opencodeUsername ??= server.username;
      entry.opencodePassword ??= server.password;
      entry.directory ??= entry.path;
      continue;
    }
    entry.baseUrl = server.url;
    entry.opencodeUsername = server.username;
    entry.opencodePassword = server.password;
    entry.directory = entry.path;
  }
}
