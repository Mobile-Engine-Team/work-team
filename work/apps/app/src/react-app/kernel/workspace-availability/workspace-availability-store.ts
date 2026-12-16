import { exponentialDelays, sleep } from "@/app/lib/backoff";
import type { RuntimeRequestOutcome } from "@/app/lib/runtime-availability";

import {
  nextAvailabilityStatus,
  type RuntimeAvailabilityStatus,
} from "./workspace-availability-machine";

/**
 * 工作区运行时可用性 store：唯一「运行时恢复可达」信号的发布者（INV3）。
 *
 * - 喂养：`record()` 由 app/lib 两个 fetch choke point 经记录器自动调用（见
 *   runtime-availability.ts），全部真实流量的成败都会驱动状态迁移。
 * - 恢复事件：`degraded → reachable` 的跳变通知订阅方（listener 只在状态变化时
 *   触发，携带 previous/next 供消费方识别恢复）。
 * - 探活：degraded 且有活跃订阅（refCount > 0）的端点由 store 内唯一的定时器
 *   探测恢复——探活请求本身走 createClient 记录链路，成功即自然触发恢复事件。
 *   使用 backoff 原语并声明 label（§2.10）；节奏 2/4/8s 后 10s 心跳，保证
 *   「引擎恢复后 ≤10s 回弹」。探活驱动的恢复轮数有上限（防抖动空转，沿用旧
 *   3651 探活的 5 轮语义），真实流量驱动的恢复不受限。
 */

export type WorkspaceAvailabilitySnapshot = {
  endpointKey: string;
  status: RuntimeAvailabilityStatus;
  lastEvidenceAt: number | null;
  lastEvidencePhase: RuntimeRequestOutcome["phase"] | null;
  /** 本订阅周期（acquire 起）内的恢复次数，用于探活抖动上限。 */
  recoveries: number;
};

export type WorkspaceAvailabilityTransition = {
  endpointKey: string;
  previous: RuntimeAvailabilityStatus;
  next: RuntimeAvailabilityStatus;
  snapshot: WorkspaceAvailabilitySnapshot;
};

export type AvailabilityListener = (transition: WorkspaceAvailabilityTransition) => void;

export type ProbeExecutor = () => Promise<void>;

type StoreOptions = {
  now?: () => number;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  log?: (message: string) => void;
};

/** 探活节奏：2/4/8s 快退避后 10s 心跳（exponentialDelays 封顶）。 */
const PROBE_DELAYS_MS = exponentialDelays({ baseMs: 2_000, maxMs: 10_000, attempts: 5 });

/** 探活驱动的恢复轮数上限：反复抖动后交给真实流量与用户手动操作。 */
const MAX_PROBE_RECOVERIES = 5;

const PROBE_LABEL = "workspace-availability-probe";

function initialSnapshot(endpointKey: string): WorkspaceAvailabilitySnapshot {
  return {
    endpointKey,
    status: "unknown",
    lastEvidenceAt: null,
    lastEvidencePhase: null,
    recoveries: 0,
  };
}

export class WorkspaceAvailabilityStore {
  private readonly now: () => number;
  private readonly wait: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly log: (message: string) => void;
  private readonly snapshots = new Map<string, WorkspaceAvailabilitySnapshot>();
  private readonly listeners = new Map<string, Set<AvailabilityListener>>();
  private readonly acquisitions = new Map<string, { probe?: ProbeExecutor; count: number }>();
  private readonly probeControllers = new Map<string, AbortController>();

  constructor(options: StoreOptions = {}) {
    this.now = options.now ?? Date.now;
    this.wait = options.sleepFn ?? sleep;
    this.log = options.log ?? ((message) => console.debug(message));
  }

  getSnapshot(endpointKey: string): WorkspaceAvailabilitySnapshot {
    const existing = this.snapshots.get(endpointKey);
    if (existing) return existing;
    const initial = initialSnapshot(endpointKey);
    this.snapshots.set(endpointKey, initial);
    return initial;
  }

  subscribe(endpointKey: string, listener: AvailabilityListener): () => void {
    const listeners = this.listeners.get(endpointKey) ?? new Set<AvailabilityListener>();
    listeners.add(listener);
    this.listeners.set(endpointKey, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.listeners.delete(endpointKey);
    };
  }

  /**
   * 声明「有消费方关注此端点」并注入探活执行器（引用计数）。refCount > 0 是
   * 探活启动的前提——没人关注的端点不探测，杜绝多工作区探活风暴。重新 acquire
   * 会重置抖动计数（对应旧探活「切工作区重置 cycles」的语义）。
   */
  acquire(endpointKey: string, probe?: ProbeExecutor): void {
    const existing = this.acquisitions.get(endpointKey);
    if (existing) {
      existing.count += 1;
      if (probe) existing.probe = probe;
    } else {
      this.acquisitions.set(endpointKey, { probe, count: 1 });
    }
    const snapshot = this.getSnapshot(endpointKey);
    this.snapshots.set(endpointKey, { ...snapshot, recoveries: 0 });
    this.maybeStartProbe(endpointKey);
  }

  release(endpointKey: string): void {
    const existing = this.acquisitions.get(endpointKey);
    if (!existing) return;
    existing.count -= 1;
    if (existing.count > 0) return;
    this.acquisitions.delete(endpointKey);
    this.stopProbe(endpointKey);
  }

  record(outcome: RuntimeRequestOutcome): void {
    const endpointKey = outcome.endpointKey;
    const previous = this.getSnapshot(endpointKey).status;
    const status = nextAvailabilityStatus(previous, outcome.phase);
    let snapshot: WorkspaceAvailabilitySnapshot = {
      ...this.getSnapshot(endpointKey),
      status,
      lastEvidenceAt: outcome.at,
      lastEvidencePhase: outcome.phase,
    };
    if (status === previous) {
      this.snapshots.set(endpointKey, snapshot);
      return;
    }
    if (previous === "degraded" && status === "reachable") {
      snapshot = { ...snapshot, recoveries: snapshot.recoveries + 1 };
      this.stopProbe(endpointKey);
    }
    this.snapshots.set(endpointKey, snapshot);
    if (status === "degraded") this.maybeStartProbe(endpointKey);
    const transition: WorkspaceAvailabilityTransition = {
      endpointKey,
      previous,
      next: status,
      snapshot,
    };
    for (const listener of this.listeners.get(endpointKey) ?? []) listener(transition);
  }

  private maybeStartProbe(endpointKey: string): void {
    if (this.probeControllers.has(endpointKey)) return;
    const acquisition = this.acquisitions.get(endpointKey);
    if (!acquisition || acquisition.count <= 0 || !acquisition.probe) return;
    if (this.getSnapshot(endpointKey).status !== "degraded") return;
    if (this.getSnapshot(endpointKey).recoveries >= MAX_PROBE_RECOVERIES) return;
    const controller = new AbortController();
    this.probeControllers.set(endpointKey, controller);
    void this.runProbe(endpointKey, controller.signal);
  }

  private async runProbe(endpointKey: string, signal: AbortSignal): Promise<void> {
    let attempt = 0;
    while (!signal.aborted) {
      const delayMs = PROBE_DELAYS_MS[Math.min(attempt, PROBE_DELAYS_MS.length - 1)];
      this.log(`[retry] ${PROBE_LABEL}(${endpointKey}) attempt ${attempt + 1}`);
      let interrupted = false;
      await this.wait(delayMs, signal).catch(() => {
        interrupted = true;
      });
      if (interrupted || signal.aborted) break;
      if (this.getSnapshot(endpointKey).status !== "degraded") break;
      if (this.getSnapshot(endpointKey).recoveries >= MAX_PROBE_RECOVERIES) break;
      const probe = this.acquisitions.get(endpointKey)?.probe;
      if (!probe) break;
      try {
        await probe();
      } catch {
        // 探活失败经传输层记录链路上报为 transient-failure，状态机保持 degraded，
        // 下一轮心跳继续；这里不吞真实错误以外的信息。
      }
      attempt += 1;
    }
    if (this.probeControllers.get(endpointKey)?.signal === signal) {
      this.probeControllers.delete(endpointKey);
    }
  }

  private stopProbe(endpointKey: string): void {
    const controller = this.probeControllers.get(endpointKey);
    if (!controller) return;
    this.probeControllers.delete(endpointKey);
    controller.abort();
  }
}
