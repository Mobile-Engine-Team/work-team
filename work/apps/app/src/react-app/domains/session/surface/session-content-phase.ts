import type {
  TranscriptHistoryExhaustion,
  TranscriptHistoryFailure,
} from "./transcript-history-backfill";

/**
 * 会话主区内容阶段的唯一选择器（纯函数，无副作用、不发请求）。
 *
 * 旧实现里「任务是否为空」的显示决策分散在 SessionSurface 的多个布尔条件与
 * MessageList 的 `messages.length === 0` 中；最新一窗被过滤为空时会被误判成
 * 新任务。这里把「快照阶段 / 原始消息数 / 可展示消息数 / 历史补全事实 / 运行态」
 * 收成一组正交输入，派生唯一的内容阶段，供会话页只消费一次。
 *
 * 优先级（自上而下，先命中先返回）：
 * 1. 已有可展示内容 → ready（内容优先，错误/上限只做行内提示）；
 * 2. 快照失败且无内容 → error；
 * 3. 快照未就绪 → initial-loading；
 * 4. 运行中/等待确认 → running（沿用既有等待卡，不被补全态抢占）；
 * 5. 原始消息为空 → empty（唯一允许新建任务欢迎页的阶段）；
 * 6. 历史补全的加载/失败/上限/穷尽 → backfilling / error / unsupported / capped / no-renderable-content；
 * 7. 其余（可能还有更早历史）→ backfilling，等待自动补全。
 */

export type SnapshotPhase = "pending" | "paused" | "present" | "error";

export type SessionContentPhase =
  | "initial-loading"
  | "running"
  | "backfilling"
  | "ready"
  | "empty"
  | "capped"
  | "no-renderable-content"
  | "error"
  | "unsupported";

export type SessionContentPhaseInput = {
  snapshotPhase: SnapshotPhase;
  /** 首屏快照里的原始消息条数（未过滤）。 */
  rawMessageCount: number;
  /**
   * 本次挂载内是否见过非空原始消息（单调事实）。快照刷新可能瞬时返回空窗口，
   * 但 transcript 单调保留：曾经有 raw 的任务不能再表现成真空任务。
   */
  hasSeenRawMessages: boolean;
  /** 经可展示过滤后的消息条数。 */
  renderedMessageCount: number;
  history: {
    exhaustion: TranscriptHistoryExhaustion;
    failure: TranscriptHistoryFailure;
    capped: boolean;
    loading: boolean;
    /** 已到本次可加载窗口上限（可能还有更早历史，但不再继续加载）。 */
    reachedHardLimit: boolean;
  };
  /** 会话是否有正在占用引擎的运行态（thinking/responding/waiting/compacting/error）。 */
  runtimeBusy: boolean;
};

export function selectSessionContentPhase(input: SessionContentPhaseInput): SessionContentPhase {
  if (input.renderedMessageCount > 0) return "ready";
  if (input.snapshotPhase === "error") return "error";
  if (input.snapshotPhase !== "present") return "initial-loading";
  if (input.runtimeBusy) return "running";
  if (input.rawMessageCount === 0 && !input.hasSeenRawMessages) return "empty";
  // 快照刷新瞬时返回空窗口（但该任务曾有过原始消息）：没有可补的游标证据，
  // 不能回退成欢迎页；补全在飞则继续等待，否则按「无可展示内容」收口。
  if (input.rawMessageCount === 0) {
    return input.history.loading ? "backfilling" : "no-renderable-content";
  }
  if (input.history.loading) return "backfilling";
  if (input.history.failure === "unsupported") return "unsupported";
  if (input.history.failure === "retryable") return "error";
  if (input.history.capped) return "capped";
  if (input.history.reachedHardLimit) return "capped";
  if (input.history.exhaustion === "exhausted") return "no-renderable-content";
  if (input.history.exhaustion === "unsupported") return "unsupported";
  return "backfilling";
}

/**
 * 新建任务欢迎页的唯一开关：只有「原始会话确实为空」且壳层允许时展示。
 * 其余阶段（加载中、补全中、运行中、已中断、无可展示内容、失败、不支持）一律不展示。
 */
export function canShowNewTaskWelcome(input: {
  phase: SessionContentPhase;
  welcomeAllowed: boolean;
}): boolean {
  return input.phase === "empty" && input.welcomeAllowed;
}
