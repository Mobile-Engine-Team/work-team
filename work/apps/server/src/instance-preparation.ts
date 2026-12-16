import path from "node:path";

import { engineDirectoryKey } from "./on-disk-directory.js";
import { realpathBestEffort } from "./session-aggregate.js";
import { directoryComparisonKey, normalizedDirectoryPath } from "@openwork/mobilework-paths/directory-identity";

/**
 * 准确实例的准备协调器（单用户形态）。
 *
 * 职责只有一件：把「哪些目录实例正在/已经初始化」变成受控事实——同一引擎 + 引擎代次 + 目录
 * 单飞合并，总初始化并发有上限，执行优先于后台；实例使用与释放共用同目录门禁。
 * 可注入空闲策略，但不签发会话授权、不拥有引擎进程、不替引擎判断运行终态。
 *
 * 与 feature/module-split 上 `packages/runtime` 的 `createRuntimeInstancePreparation` 语义一致，
 * 去掉登录主体维度：本版本没有多用户隔离，进程内只有一个使用者，因此不需要按身份划分作用域、
 * 身份退出屏障与资源租约；引擎代次仍然保留（引擎进程重启即作废旧实例事实）。
 *
 * 原始 `initialize` 只随引擎代次失效或失败上限中止，不随使用者取消中止：取消请求不能证明引擎
 * 没有创建实例（固定 1.16.2 实测 S2），提前释放并发名额会让并发重新超标。
 */

export type InstancePreparationPriority = "execution" | "background";

export type InstancePreparationTarget = Readonly<{
  /** 稳定连接标识；同一引擎用同一个值（release 用规范化后的 baseUrl）。 */
  connectionId: string;
  authHeader: string | null;
  directory: string;
}>;

export type PreparedInstanceTarget = Readonly<{
  connectionId: string;
  authHeader: string | null;
  directory: string;
  engineGeneration: number;
}>;

export type InstancePreparationLease = {
  /** 等到该目录实例真实初始化结束；值为规范化后的目录。 */
  ready: Promise<string>;
  /** 每次外层等待之后、实际使用之前复核：已释放、引擎代次变化都算失效。 */
  assertCurrent(): void;
  /** 幂等；释放自己，不影响同键其他使用者。 */
  release(): void;
};

export type InstancePreparationEntrySnapshot = {
  connectionId: string;
  directory: string;
  engineGeneration: number;
  state: InstancePreparationState;
  leases: number;
  attempted: boolean;
  lastUsedAt: number;
  idleReleaseUncertain: boolean;
};

export type InstancePreparationState = "queued" | "warming" | "ready" | "failed" | "stale";

export type InstancePreparationDiagnostics = {
  /** 当前引擎进程代次；协调器已 dispose 时为 null。 */
  engineGeneration: number | null;
  maxConcurrent: number;
  maxBackground: number;
  counts: {
    /** 初始化成功次数（含失败后重试成功）。 */
    initialized: number;
    failed: number;
    /** 真实发出了释放的次数。 */
    disposed: number;
    /** 因「该目录从未请求过引擎」跳过释放的次数。 */
    skippedDispose: number;
    entries: number;
    /** 当前在飞的初始化数。 */
    warming: number;
    background: number;
    /** 受理过的目录请求数：每次成功进入 acquire 受理路径 +1，被拒的不计。 */
    requested: number;
    /** 释放（runReload 的 work）抛错的次数；错误照旧上抛，这里只留痕。 */
    failedDispose: number;
    /** 在飞初始化的历史峰值（在 drain() 末尾取当前值与历史最大值的较大者）。 */
    peakWarming: number;
    /** 排队候选（state === "queued"）的历史峰值（同样在 drain() 末尾采样）。 */
    peakQueue: number;
    /** 在飞释放数的历史峰值（在 runReload 的 work 期间按在飞释放数采样）。 */
    peakDispose: number;
    /** 单次租约等待超过 1s 的次数（成功 settle 时按 waiter 的等待时长判定）。 */
    leaseWaitOver1s: number;
    idleDisposed: number;
  };
  /** 耗时观测：只统计**成功**的初始化/释放（失败没有可信的完成耗时）。 */
  timing: {
    /** 最近一次成功初始化耗时（ms）。 */
    lastInitMs: number;
    /** 成功初始化的最大耗时（ms）。 */
    maxInitMs: number;
    /** 最近一次成功释放耗时（ms）。 */
    lastDisposeMs: number;
    /** 成功释放的最大耗时（ms）。 */
    maxDisposeMs: number;
    /** 成功 settle 的租约等待时长累加（ms）。 */
    sumLeaseWaitMs: number;
    /** 单次租约等待的最大时长（ms）。 */
    maxLeaseWaitMs: number;
  };
  /**
   * 真正向引擎发出的实例请求数：`path` = 实例初始化请求（即装配方注入的 initialize 被调用），
   * `dispose` = 单目录释放请求（即 runReload 真正执行注入的 work）。取消发生在请求之前的
   * 一律不计。全部只读，不进入任何判定。
   */
  engineRequests: { path: number; dispose: number };
  entries: InstancePreparationEntrySnapshot[];
};

export type InstancePreparationLog = (
  level: "info" | "warn" | "error",
  message: string,
  attributes?: Record<string, unknown>,
) => void;

export const INSTANCE_PREPARATION_MAX_CONCURRENT = 2;
export const INSTANCE_PREPARATION_MAX_BACKGROUND = 1;
export const INSTANCE_IDLE_TIMEOUT_MS = 5 * 60_000;
export const INSTANCE_IDLE_SWEEP_MS = 60_000;

export type InstanceIdlePolicy = {
  isEligible(target: PreparedInstanceTarget): boolean;
  /** 必须同时证明没有正在执行、待应答或内部保活任务；仅一次 status=idle 不充分。 */
  isIdle(target: PreparedInstanceTarget, signal: AbortSignal): Promise<boolean>;
  dispose(target: PreparedInstanceTarget, signal: AbortSignal): Promise<void>;
  idleMs?: number;
  intervalMs?: number;
};
/** 租约等待「过慢」阈值：超过它才计入 counts.leaseWaitOver1s。 */
const INSTANCE_PREPARATION_LEASE_WAIT_SLOW_MS = 1000;

function cancelled() {
  return Object.assign(new Error("实例准备已取消"), { code: "instance_preparation_cancelled" });
}

function invalidTarget() {
  return Object.assign(new Error("实例准备目标或优先级无效"), { code: "instance_preparation_target_invalid" });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** 结构化字段的单值渲染：字符串原样（长响应体截断），其余 JSON 化。 */
function describeDetailValue(value: unknown): string {
  if (typeof value === "string") return value.length > 300 ? `${value.slice(0, 300)}…` : value;
  return JSON.stringify(value) ?? String(value);
}

/**
 * 失败留痕：`error.message` 之外还带上**结构化字段**。
 *
 * 为什么：`EngineInstanceInitializationError` 的 message 固定是 "OpenCode instance initialization
 * failed"，真正的原因在 `details`（`cause` = fetch 抛错原文 / `status` + `body` = 引擎非 2xx /
 * `aborted` = 预算超时）。只记 message 时现场根本无法区分「请求没发出去」「引擎拒绝」「等超时」
 * ——2026-09-28 的非 ASCII 目录事故就卡在这一步（fetch 构造 Header 抛 ByteString 错，日志里只剩
 * 一句通用 message）。
 *
 * 导出供测试直接断言（原为模块内私有函数）；日志渲染细节属于契约的一部分，不该只靠人工看日志。
 */
export function describeError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (!isRecord(error) || !isRecord(error.details)) return message;
  const details = error.details;
  const suffix = (["cause", "status", "aborted", "body"] as const)
    .filter(key => details[key] !== undefined && details[key] !== null)
    .map(key => `${key}=${describeDetailValue(details[key])}`)
    .join(" ");
  return suffix ? `${message} (${suffix})` : message;
}

/** 只取消本次等待的观察，不影响已经受理的事实与真实 IO。 */
function observe<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(cancelled());
    };
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) reject(cancelled());
        else resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
    if (signal.aborted) abort();
  });
}

export function createInstancePreparation(input: {
  /** 当前受管引擎进程代次；变化即旧实例事实作废。 */
  engineGeneration(): number;
  /** 解析实际目录（符号链接别名共用初始化）；无法解析时由调用方决定回退。 */
  realpath(directory: string): Promise<string>;
  initialize(target: PreparedInstanceTarget, signal: AbortSignal): Promise<void>;
  log?: InstancePreparationLog;
  /** 仅测试用：注入时钟，用于耗时与租约等待阈值的受控时序。生产默认 `Date.now`。 */
  now?: () => number;
  maxConcurrent?: number;
  maxBackground?: number;
  /** 尚未在 embedded 装配：等待 Coder 提供包含 /loop 保活的空闲证明，见实例空闲回收修复记录。 */
  idle?: InstanceIdlePolicy;
}) {
  type Waiter = {
    priority: InstancePreparationPriority;
    /** 受理时刻，成功 settle 时用来算这次租约等了多久。 */
    requestedAt: number;
    done: boolean;
    resolve(directory: string): void;
    reject(error: unknown): void;
    detach(): void;
    assertCurrent?: () => void;
  };
  type Entry = {
    key: string;
    target: PreparedInstanceTarget;
    state: InstancePreparationState;
    controller: AbortController;
    waiters: Set<Waiter>;
    running?: Promise<void>;
    error?: unknown;
    startedAs?: InstancePreparationPriority;
    attempted: boolean;
    lastUsedAt: number;
    idleReleaseUncertain: boolean;
  };

  const maxConcurrent = Math.max(1, input.maxConcurrent ?? INSTANCE_PREPARATION_MAX_CONCURRENT);
  const maxBackground = Math.max(1, input.maxBackground ?? INSTANCE_PREPARATION_MAX_BACKGROUND);
  const entries = new Map<string, Entry>();
  const queue: Entry[] = [];
  /**
   * 协调器**之外**建立过实例的目录：身份键 → 记录时的引擎代次。
   *
   * 代理的 fail-open 转发、服务端内部按目录建的引擎客户端、内部旁路都会让引擎按需建实例，
   * 协调器不参与这些请求，因此它的「就绪」事实天然不完备。这些入口在**真的发出请求前**调
   * `noteEngineContact(directory)` 登记，reply 这类「只允许打有实例的目录」的路径才有完备事实可用。
   * 按代次记录：引擎重启换代后旧记录自动作废；目录被释放（runReload/服务关闭）时删掉。
   */
  const engineContacts = new Map<string, { generation: number; uncoordinated: boolean }>();
  // 请求的在途保护与初始化租约不同：内部客户端也必须参加释放互斥。
  const activeRequests = new Map<string, number>();
  /** 同键重载（等待初始化收尾 + 释放）进行中；期间新的受理在门外等待。 */
  const reloadGates = new Map<string, Promise<unknown>>();
  const log = input.log;
  const now = input.now ?? Date.now;
  /** 只用于验收与排障的计数（初始化/失败/释放/跳过释放/受理/峰值），不参与任何判定。 */
  const counters = {
    initialized: 0,
    failed: 0,
    disposed: 0,
    skippedDispose: 0,
    requested: 0,
    failedDispose: 0,
    peakWarming: 0,
    peakQueue: 0,
    peakDispose: 0,
    leaseWaitOver1s: 0,
    idleDisposed: 0,
  };
  /** 耗时观测（只统计成功路径），同样不参与任何判定。 */
  const timing = { lastInitMs: 0, maxInitMs: 0, lastDisposeMs: 0, maxDisposeMs: 0, sumLeaseWaitMs: 0, maxLeaseWaitMs: 0 };
  /** 真正发往引擎的请求计数（path=初始化，dispose=单目录释放）。 */
  const engineRequests = { path: 0, dispose: 0 };
  /** 当前在飞的释放数（runReload 的 work 期间），用于 peakDispose。 */
  let inFlightDispose = 0;
  let running = 0;
  let background = 0;
  let disposed = false;
  const lifetime = new AbortController();
  let idleSweep: Promise<void> | undefined;

  async function waitForGate(key: string, signal?: AbortSignal) {
    for (;;) {
      const gate = reloadGates.get(key);
      if (!gate) break;
      await observe(gate, signal);
    }
    if (disposed) throw cancelled();
  }

  // 在第一个 await 前占住队列位置，避免多个释放等待同一前驱后同时进入。
  async function exclusive<T>(key: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const prior = reloadGates.get(key);
    const operation = Promise.resolve().then(async () => {
      // 调用方取消只取消自己的等待，队列位置必须仍等前驱结束，不能提前开放目录。
      if (prior) await prior;
      if (disposed) throw cancelled();
      signal?.throwIfAborted();
      return work();
    });
    const settled = operation.then(() => undefined, () => undefined);
    reloadGates.set(key, settled);
    void settled.then(() => {
      if (reloadGates.get(key) === settled) reloadGates.delete(key);
      drain();
    });
    return observe(operation, signal);
  }

  function directoryInUse(key: string, directory: string): boolean {
    return (entries.get(key)?.waiters.size ?? 0) > 0 || activeRequests.has(key)
      || engineContacts.get(engineDirectoryKey(directory))?.uncoordinated === true;
  }

  function canReclaim(entry: Entry, idleMs: number): boolean {
    return !disposed && !isStaleGeneration(entry) && entries.get(entry.key) === entry
      && entry.state === "ready" && !entry.idleReleaseUncertain
      && !directoryInUse(entry.key, entry.target.directory)
      && now() - entry.lastUsedAt >= idleMs;
  }

  function generation(): number {
    const value = input.engineGeneration();
    if (!Number.isSafeInteger(value) || value < 0) throw invalidTarget();
    return value;
  }

  function attributes(entry: Entry): Record<string, unknown> {
    return {
      connectionId: entry.target.connectionId,
      engineGeneration: entry.target.engineGeneration,
      directory: entry.target.directory,
    };
  }

  /** 成功 settle 时记账这次租约等待：累计、取最大、>1s 单独计次。 */
  function recordLeaseWait(waiter: Waiter) {
    const waitMs = now() - waiter.requestedAt;
    timing.sumLeaseWaitMs += waitMs;
    if (waitMs > timing.maxLeaseWaitMs) timing.maxLeaseWaitMs = waitMs;
    if (waitMs > INSTANCE_PREPARATION_LEASE_WAIT_SLOW_MS) counters.leaseWaitOver1s += 1;
  }

  function settle(entry: Entry, failure?: unknown) {
    for (const waiter of entry.waiters) {
      if (waiter.done) continue;
      waiter.done = true;
      if (failure !== undefined) waiter.reject(failure);
      else {
        recordLeaseWait(waiter);
        waiter.resolve(entry.target.directory);
      }
    }
  }

  function cancel(entry: Entry) {
    const wasQueued = entry.state === "queued";
    entry.state = "stale";
    if (wasQueued && entries.get(entry.key) === entry) entries.delete(entry.key);
    entry.controller.abort();
    settle(entry, cancelled());
    for (const waiter of entry.waiters) waiter.detach();
    entry.waiters.clear();
  }

  function priority(entry: Entry): InstancePreparationPriority {
    return [...entry.waiters].some((waiter) => waiter.priority === "execution") ? "execution" : "background";
  }

  function isStaleGeneration(entry: Entry): boolean {
    try {
      return entry.target.engineGeneration !== generation();
    } catch {
      return true;
    }
  }

  function drain() {
    if (disposed) return;
    while (running < maxConcurrent) {
      const execution = queue.findIndex((entry) => entry.state === "queued" && priority(entry) === "execution");
      const index = execution >= 0
        ? execution
        : background < maxBackground
          ? queue.findIndex((entry) => entry.state === "queued")
          : -1;
      if (index < 0) break;
      const entry = queue.splice(index, 1)[0];
      if (isStaleGeneration(entry)) {
        cancel(entry);
        continue;
      }
      entry.state = "warming";
      entry.startedAs = priority(entry);
      running += 1;
      if (entry.startedAs === "background") background += 1;
      const startedAt = now();
      log?.("info", "Instance preparation initialize start", { ...attributes(entry), priority: entry.startedAs });
      entry.running = Promise.resolve()
        .then(async () => {
          entry.controller.signal.throwIfAborted();
          // 每个使用者保留自己的资格；旧使用者撤销不影响同目录的有效使用者。
          for (const waiter of entry.waiters) {
            try { waiter.assertCurrent?.(); }
            catch (error) {
              waiter.done = true;
              waiter.detach();
              entry.waiters.delete(waiter);
              waiter.reject(error);
            }
          }
          if (!entry.waiters.size) { cancel(entry); throw cancelled(); }
          entry.attempted = true;
          // 真正的引擎请求在这里发出（注入的 initialize 由装配方实现）。
          engineRequests.path += 1;
          await input.initialize(entry.target, entry.controller.signal);
          entry.controller.signal.throwIfAborted();
          entry.state = "ready";
          counters.initialized += 1;
          const durationMs = now() - startedAt;
          timing.lastInitMs = durationMs;
          if (durationMs > timing.maxInitMs) timing.maxInitMs = durationMs;
          log?.("info", "Instance preparation initialize ok", { ...attributes(entry), priority: entry.startedAs, durationMs });
          settle(entry);
        })
        .catch((error: unknown) => {
          entry.error = error;
          if (entry.state !== "stale") {
            entry.state = "failed";
            counters.failed += 1;
            log?.("warn", "Instance preparation initialize failed", { ...attributes(entry), priority: entry.startedAs, error: describeError(error) });
          }
          settle(entry, error);
        })
        .finally(() => {
          entry.running = undefined;
          running -= 1;
          if (entry.startedAs === "background") background -= 1;
          drain();
        });
    }
    // 已取消的候选不保留队列引用，也不调用引擎。
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      if (queue[index].state !== "queued") queue.splice(index, 1);
    }
    // 清理后队列里只剩 queued 候选，`queue.length` 就是排队数——峰值采样保持 O(1)。
    if (running > counters.peakWarming) counters.peakWarming = running;
    if (queue.length > counters.peakQueue) counters.peakQueue = queue.length;
  }

  /**
   * 解析目标目录（**保真大小写**：符号链接按 realpath 解析，再取规范形去掉尾分隔符）。
   * 这个字符串会作为请求目录发给引擎、也会出现在诊断快照里，因此不在这里折叠大小写——
   * 折叠只属于**身份键**，见 `resolveKey`。realpath 解析失败（目录尚未创建等）时回退到规范化
   * 的原路径：不新增失败面。
   */
  async function resolveDirectory(directory: string): Promise<string> {
    try {
      return normalizedDirectoryPath(path.normalize(await input.realpath(directory)));
    } catch {
      return normalizedDirectoryPath(path.normalize(directory));
    }
  }

  /** 校验目标并解析「准确键」：连接标识 + 引擎代次 + 真实目录。 */
  async function resolveKey(target: InstancePreparationTarget, signal?: AbortSignal) {
    if (disposed) throw cancelled();
    const connectionId = target.connectionId.trim();
    if (!connectionId || !path.isAbsolute(target.directory) || target.directory.includes("\0")) throw invalidTarget();
    signal?.throwIfAborted();
    const engineGeneration = generation();
    const directory = await resolveDirectory(target.directory);
    signal?.throwIfAborted();
    // 身份键与释放屏障共用同一归一化规则（`engineDirectoryKey`：realpath + 磁盘真实大小写 + 忽略扩展前缀、尾分隔符，
    // 不区分大小写的平台折叠大小写，Windows 另归一分隔符），保证「初始化」与「释放」指向同一个
    // 实例——桌面端登记的小写工作区路径与引擎上报的磁盘真实大小写因此归到同一个条目。
    const key = JSON.stringify([connectionId, engineGeneration, engineDirectoryKey(directory)]);
    const prepared: PreparedInstanceTarget = Object.freeze({
      connectionId,
      authHeader: target.authHeader ?? null,
      directory,
      engineGeneration,
    });
    return { key, prepared };
  }

  function snapshot(): InstancePreparationEntrySnapshot[] {
    if (disposed) return [];
    const current = generation();
    return [...entries.values()]
      .filter((entry) => entry.target.engineGeneration === current)
      .map((entry) => ({
        connectionId: entry.target.connectionId,
        directory: entry.target.directory,
        engineGeneration: entry.target.engineGeneration,
        state: entry.state,
        leases: entry.waiters.size,
        attempted: entry.attempted,
        lastUsedAt: entry.lastUsedAt,
        idleReleaseUncertain: entry.idleReleaseUncertain,
      }));
  }

  /** 等该目录正在进行的初始化真实收尾（引擎本身把 dispose 排在初始化之后，不额外增加耗时）。 */
  async function waitForInitialization(key: string, signal?: AbortSignal): Promise<void> {
    for (;;) {
      const running = entries.get(key)?.running;
      if (!running) return;
      await observe(running.then(() => undefined, () => undefined), signal);
    }
  }

  const preparation = {
    async acquire(
      target: InstancePreparationTarget,
      options: { priority: InstancePreparationPriority; signal?: AbortSignal; assertCurrent?: () => void },
    ): Promise<InstancePreparationLease> {
      const { priority: requestedPriority, signal } = options;
      options.assertCurrent?.();
      if (requestedPriority !== "execution" && requestedPriority !== "background") throw invalidTarget();
      const { key, prepared } = await resolveKey(target, signal);
      // 该目录正在重载（等待初始化收尾 + 释放）时不让新的初始化进入：否则新请求会拿到
      // 正在被清理的旧实例（固定引擎实测 R1：清理期间的新请求 50/50 复用旧实例）。
      while (reloadGates.has(key)) await waitForGate(key, signal);
      if (disposed || prepared.engineGeneration !== generation()) throw cancelled();
      options.assertCurrent?.();

      let entry = entries.get(key);
      if (entry && isStaleGeneration(entry)) {
        cancel(entry);
        if (entries.get(key) === entry) entries.delete(key);
        entry = undefined;
      }
      if (entry?.state === "stale" && entry.running) throw cancelled();
      // 初始化失败保存 failed 事实：查询与后台候选不触发重试，新的明确执行受理可以重试。
      if (entry?.state === "failed" && requestedPriority === "background") throw entry.error;
      if (!entry || entry.state === "failed" || entry.state === "stale") {
        entry = {
          key,
          target: prepared,
          state: "queued",
          controller: new AbortController(),
          waiters: new Set(),
          attempted: false,
          lastUsedAt: now(),
          idleReleaseUncertain: false,
        };
        entries.set(key, entry);
        queue.push(entry);
      }
      const acquired = entry;
      let released = false;
      let release = () => {};
      const ready = new Promise<string>((resolve, reject) => {
        const waiter: Waiter = {
          priority: requestedPriority,
          assertCurrent: options.assertCurrent,
          requestedAt: now(),
          done: false,
          resolve,
          reject,
          detach: () => signal?.removeEventListener("abort", release),
        };
        release = () => {
          released = true;
          waiter.detach();
          if (!acquired.waiters.delete(waiter)) return;
          acquired.lastUsedAt = now();
          if (!waiter.done) {
            waiter.done = true;
            reject(cancelled());
          }
          // 最后一个使用者离开时取消共享初始化，但不提前释放并发位：引擎可能已经收到请求。
          if (!acquired.waiters.size && (acquired.state === "queued" || acquired.state === "warming")) cancel(acquired);
          drain();
        };
        acquired.waiters.add(waiter);
        signal?.addEventListener("abort", release, { once: true });
        if (signal?.aborted) release();
        else if (acquired.state === "ready") {
          waiter.done = true;
          recordLeaseWait(waiter);
          resolve(acquired.target.directory);
        }
      });
      drain();
      // 走到这里说明请求被受理（waiter 已登记，lease 已交付）：被拒的目标、失败的
      // 后台候选、以及 dispose/重载门禁中的请求都在此之前抛出，不计入 requested。
      counters.requested += 1;
      acquired.lastUsedAt = now();
      return {
        ready,
        release,
        assertCurrent() {
          options.assertCurrent?.();
          if (released) throw cancelled();
          if (acquired.controller.signal.aborted || isStaleGeneration(acquired)) throw cancelled();
        },
      };
    },

    /**
     * 配置重载屏障：同键重载串行；先等该目录正在进行的初始化收尾，再执行 `work`（释放），
     * 期间封闭该键的新受理，结束后删除该目录的可用实例事实。
     *
     * 与上游的差异（本移植刻意收窄，避免引入新失败面）：只等**初始化 IO**，不等使用租约——
     * 本移植的使用租约只保护到响应头，而等待使用方会让一次重载被长请求阻塞（上游由 busy/defer
     * 门禁兜住，这里没有那层门禁）。该目录从未请求过引擎（`attempted === false`）时跳过释放：
     * 发 dispose 只会把冷目录唤醒成实例再拆掉。
     */
    async runReload(
      target: InstancePreparationTarget,
      work: () => Promise<void>,
      options: {
        signal?: AbortSignal;
        idle?: InstanceIdlePolicy;
        /** 条件回收在同目录门内复核；有租约、在途请求或无法跟踪结束的旁路时保留。 */
        canDispose?: () => Promise<boolean>;
      } = {},
    ): Promise<{ disposed: boolean }> {
      const { key, prepared } = await resolveKey(target, options.signal);
      return exclusive(key, async (): Promise<{ disposed: boolean }> => {
        await waitForInitialization(key, options.signal);
        options.signal?.throwIfAborted();
        if (disposed || prepared.engineGeneration !== generation()) throw cancelled();
        const entry = entries.get(key);
        if (options.canDispose) {
          if (entry?.idleReleaseUncertain || directoryInUse(key, prepared.directory)) return { disposed: false };
          if (!await options.canDispose()) return { disposed: false };
          options.signal?.throwIfAborted();
          if (disposed || prepared.engineGeneration !== generation()) throw cancelled();
          if (directoryInUse(key, prepared.directory)) return { disposed: false };
        }
        if (options.idle) {
          const idleMs = options.idle.idleMs ?? INSTANCE_IDLE_TIMEOUT_MS;
          if (!entry || !canReclaim(entry, idleMs) || !options.idle.isEligible(entry.target)) return { disposed: false };
          const signal = AbortSignal.any([lifetime.signal, entry.controller.signal, ...(options.signal ? [options.signal] : [])]);
          // 门内确认引擎事实；异步任务在 HTTP 返回后仍由 busy/HITL 保护。
          if (!await options.idle.isIdle(entry.target, signal)) return { disposed: false };
          signal.throwIfAborted();
          if (!canReclaim(entry, idleMs) || !options.idle.isEligible(entry.target)) return { disposed: false };
        }
        // 只有「协调器明确知道该目录从未请求过引擎」才跳过释放（entry.attempted === false，
        // 即候选在发请求前被取消）。协调器不认识的目标一律照旧释放：内部引擎客户端
        // （fanout 读模型、活动观察）不经代理建立实例，touched 集合里有它们而协调器没有；
        // 若此时也跳过，重载就不会释放这些目录，旧配置实例会在重载后继续服务。
        const shouldDispose = entry ? entry.attempted === true : true;
        if (shouldDispose) {
          // dispose 起止都留痕（与 initialize 对称）：重载耗时的问题几乎总是「释放
          // 一个已就绪实例」这一段，只有 start/ok 成对出现才能区分「卡在释放」与
          // 「卡在初始化」，也才能把 durationMs 与 /status 的计数对上。
          const disposeStartedAt = now();
          // 在飞释放数峰值：同一键的重载串行，不同键可以并发（生产里由批量释放的并发上限驱动）。
          inFlightDispose += 1;
          if (inFlightDispose > counters.peakDispose) counters.peakDispose = inFlightDispose;
          log?.("info", "Instance preparation dispose start", {
            connectionId: target.connectionId,
            directory: target.directory,
          });
          try {
            // 真正的单目录释放请求在这里发出（注入的 work 由调用方实现）。
            engineRequests.dispose += 1;
            await work();
            counters.disposed += 1;
            if (options.idle) counters.idleDisposed += 1;
            const durationMs = now() - disposeStartedAt;
            timing.lastDisposeMs = durationMs;
            if (durationMs > timing.maxDisposeMs) timing.maxDisposeMs = durationMs;
            log?.("info", "Instance preparation dispose ok", {
              connectionId: target.connectionId,
              directory: target.directory,
              durationMs,
            });
          } catch (error) {
            // 释放请求可能已经执行而确认丢失；自动重试会先冷启再释放。保留事实，交给显式重载。
            if ((options.idle || options.canDispose) && entry) entry.idleReleaseUncertain = true;
            counters.failedDispose += 1;
            log?.("warn", "Instance preparation dispose failed", {
              connectionId: target.connectionId,
              directory: target.directory,
              error: describeError(error),
            });
            throw error;
          } finally {
            inFlightDispose -= 1;
          }
        } else {
          counters.skippedDispose += 1;
          log?.("info", "Instance preparation dispose skipped", {
            connectionId: target.connectionId,
            directory: target.directory,
            reason: entry ? "not_initialized" : "no_instance",
          });
        }
        const current = entries.get(key);
        if (current) cancel(current);
        if (entries.get(key) === current) entries.delete(key);
        // 实例已释放：无论此前是协调器初始化还是外部入口登记的联系，该目录都不再有实例。
        engineContacts.delete(engineDirectoryKey(target.directory));
        return { disposed: shouldDispose };
      }, options.signal);
    },

    /** 所有绕过初始化的宿主请求仍参加同目录释放互斥；观察不能唤醒刚被释放的目录。 */
    async runRequest<T>(
      target: InstancePreparationTarget,
      work: () => Promise<T>,
      options: { onlyLive?: boolean; touch?: boolean; signal?: AbortSignal } = {},
    ): Promise<T | undefined> {
      const { key, prepared } = await resolveKey(target, options.signal);
      while (reloadGates.has(key)) await waitForGate(key, options.signal);
      if (disposed || prepared.engineGeneration !== generation()) throw cancelled();
      options.signal?.throwIfAborted();
      const directoryKey = engineDirectoryKey(prepared.directory);
      const contact = engineContacts.get(directoryKey);
      const entry = entries.get(key);
      if (options.onlyLive && entry?.state !== "ready" && contact?.generation !== prepared.engineGeneration) return undefined;
      activeRequests.set(key, (activeRequests.get(key) ?? 0) + 1);
      engineContacts.set(directoryKey, {
        generation: prepared.engineGeneration,
        uncoordinated: contact?.generation === prepared.engineGeneration && contact.uncoordinated,
      });
      try { return await work(); }
      finally {
        const count = (activeRequests.get(key) ?? 1) - 1;
        if (count) activeRequests.set(key, count);
        else activeRequests.delete(key);
        const current = entries.get(key);
        if (current && options.touch !== false) current.lastUsedAt = now();
      }
    },

    /** 单飞、逐目录处理；旧代次事实只清本地引用，绝不向新引擎发送释放。 */
    reclaimIdle(): Promise<void> {
      const policy = input.idle;
      if (!policy || disposed) return Promise.resolve();
      if (idleSweep) return idleSweep;
      idleSweep = (async () => {
        for (const entry of [...entries.values()]) {
          if (isStaleGeneration(entry)) {
            cancel(entry);
            if (!entry.running) entries.delete(entry.key);
            continue;
          }
          if (!canReclaim(entry, policy.idleMs ?? INSTANCE_IDLE_TIMEOUT_MS) || !policy.isEligible(entry.target)) continue;
          try {
            await preparation.runReload(entry.target, () => policy.dispose(entry.target, lifetime.signal), { idle: policy, signal: lifetime.signal });
          } catch (error) {
            if (!disposed) log?.("warn", "Instance idle reclamation failed", { ...attributes(entry), error: describeError(error) });
          }
        }
        for (const [key, contact] of engineContacts) {
          if (contact.generation !== generation()) engineContacts.delete(key);
        }
      })().finally(() => { idleSweep = undefined; });
      return idleSweep;
    },

    /** 只交付当前引擎代次的准备事实，不探测引擎、不改变冷热、不重试失败。 */
    getSnapshot(): InstancePreparationEntrySnapshot[] {
      return snapshot();
    },

    /**
     * 观察口径的协调器事实：在 `candidates` 中挑出**协调器已确认为 ready** 的目录，
     * 返回它们**在候选里的原拼写**（便于调用方用 `has(candidate)` 直接判定，不必自己
     * 再归一一次）。
     *
     * 匹配与 `resolveDirectory` 完全同一归一化规则（realpath 解析 + 目录键归一），
     * 因为条目键就是这么算出来的：候选是符号链接别名、带扩展前缀或尾分隔符时也能命中。
     * 只读：不探测引擎、不初始化、不改变任何判定，也不重试 failed。
     *
     * 为什么需要它：`touched`（opencode-touched-directories.ts）只是「本进程代理曾把请求
     * 路由到这里」的近似，而协调器知道的是「这个目录实例是否真的创建完成」。观察类扇出
     * （无目录应答、侧栏活动轮询）以前拿 touched 当「有活实例」用，于是被近似误导去冷启
     * 目录；改用本方法即可只观察确认就绪的实例。
     *
     * 注意：空集**只**表示「协调器没有该候选的就绪事实」，不等于「该目录一定没有实例」——
     * 绕过代理建立的实例（旁路实例）协调器不认识。调用方必须
     * 为这种情况保留兜底（见 sessionless-reply-routing.ts 的 root 末位、workspace-activity-reader.ts
     * 的「无从观察」分支）。
     */
    async readyDirectories(candidates: readonly string[]): Promise<Set<string>> {
      const ready = new Set<string>();
      // snapshot() 已按当前引擎代次过滤、disposed 时为空；再要求 state === "ready"。
      // 已就绪目录存的是**磁盘拼写身份键**（读盘一次，条目数=实例数）。
      const readyKeys = new Set(
        snapshot()
          .filter((entry) => entry.state === "ready")
          .map((entry) => engineDirectoryKey(entry.directory)),
      );
      // 没有任何就绪事实时不做 realpath IO：观察路径可能每 20s 跑一次，空结果不值得探测。
      if (readyKeys.size === 0) return ready;
      for (const candidate of candidates) {
        if (!candidate?.trim()) continue;
        // 快路径：realpath + 规范形 + 平台折叠（不读盘）。mac/win 上大小写不同也能命中；
        // Linux 上「候选与登记拼写只差大小写」时快路径会失配 —— 那时才付一次磁盘拼写
        // （readdir），避免 1000 个候选各走一遍目录树（规模矩阵实测 12.5s → 毫秒级）。
        const fast = directoryComparisonKey(realpathBestEffort(candidate));
        if (readyKeys.has(fast) || readyKeys.has(engineDirectoryKey(await resolveDirectory(candidate)))) {
          ready.add(candidate);
        }
      }
      return ready;
    },

    /**
     * 登记「协调器之外，本进程即将向这台引擎发一条带该目录的请求」——引擎会按需为该目录
     * 建实例，因此它此后的实例事实不再只由协调器掌握。
     *
     * 谁必须调：代理 fail-open（受理/初始化失败后原样放行）等没有使用结束回执的旁路；
     * 内部目录客户端统一使用 `runRequest`。**必须在真的发出请求之前**调用，否则「登记了但请求
     * 没发出去」会让 reply 去打一个冷目录，反而把冷目录唤醒。
     */
    noteEngineContact(directory: string): void {
      if (disposed) return;
      const trimmed = directory?.trim();
      if (!trimmed || !path.isAbsolute(trimmed)) return;
      // 没有在途结束回执的旁路只登记，不参加自动回收。
      engineContacts.set(engineDirectoryKey(trimmed), { generation: generation(), uncoordinated: true });
    },

    /**
     * reply 扇出的候选事实：`candidates` 中**协调器已确认就绪**或**自己登记过引擎联系**的目录，
     * 返回候选原拼写。语义是「这台引擎上该目录有实例（或确定发过会建实例的请求）」，
     * 与 `readyDirectories` 的「观察口径」分开：观察只认协调器自己确认的就绪实例，
     * 而 reply 是用户动作，必须把 fail-open / 内部客户端建立的实例也算进来，
     * 否则初始化失败时会把应答扇成只剩 root 而全 404 丢失。
     *
     * 只读：不探测引擎（没有任何「该目录热不热」的免费探针——实测所有带目录的读都会建实例）、
     * 不初始化、不改判定。空集时调用方必须**不发任何请求**，直接按 not-found 收口。
     */
    async liveDirectories(candidates: readonly string[]): Promise<Set<string>> {
      const live = new Set<string>();
      if (disposed) return live;
      const current = generation();
      const keys = new Set(
        snapshot()
          .filter((entry) => entry.state === "ready")
          .map((entry) => engineDirectoryKey(entry.directory)),
      );
      for (const [key, contact] of engineContacts) {
        if (contact.generation === current) keys.add(key);
        else engineContacts.delete(key);
      }
      if (keys.size === 0) return live;
      for (const candidate of candidates) {
        if (!candidate?.trim()) continue;
        const fast = directoryComparisonKey(realpathBestEffort(candidate));
        if (keys.has(fast) || keys.has(engineDirectoryKey(await resolveDirectory(candidate)))) {
          live.add(candidate);
        }
      }
      return live;
    },

    /**
     * 验收与排障快照：引擎代次、并发上限、计数、耗时、引擎请求数与逐目录事实。只读，不探测引擎、
     * 不改变判定。「冷读零初始化」这类硬指标在界面上不可观察，靠这里的计数判定（见桌面验收清单 B 节）。
     */
    getDiagnostics(): InstancePreparationDiagnostics {
      return {
        engineGeneration: disposed ? null : generation(),
        maxConcurrent,
        maxBackground,
        counts: { ...counters, entries: snapshot().length, warming: running, background },
        timing: { ...timing },
        engineRequests: { ...engineRequests },
        entries: snapshot(),
      };
    },

    /** 服务关闭：封闭新入口、取消候选、等待真实初始化收尾。 */
    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      if (idleTimer) clearInterval(idleTimer);
      lifetime.abort();
      const active = [...entries.values()];
      for (const entry of active) cancel(entry);
      queue.length = 0;
      await Promise.all([...active.map((entry) => entry.running), ...reloadGates.values(), idleSweep]);
      entries.clear();
      engineContacts.clear();
    },
  };
  const idleTimer = input.idle ? setInterval(() => {
    void preparation.reclaimIdle().catch(error => log?.("warn", "Instance idle sweep failed", { error: describeError(error) }));
  }, input.idle.intervalMs ?? INSTANCE_IDLE_SWEEP_MS) : undefined;
  idleTimer?.unref();
  return preparation;
}

export type InstancePreparation = ReturnType<typeof createInstancePreparation>;
