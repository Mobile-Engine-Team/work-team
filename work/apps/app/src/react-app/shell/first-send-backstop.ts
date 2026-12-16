import { runWithBudget } from "@/app/lib/backoff";
import type { SessionActivityStatus } from "@/react-app/domains/session/status/session-activity-store";

/**
 * 首发补拉（backstop）：首发提交成功后按固定时刻表补拉会话快照，兜 SSE
 * 滞后/丢事件导致的首条回复不回显。
 *
 * 从 session-route.submitFirstSend 抽出的可测模块（拆分处方：纯逻辑在此，
 * 调用侧一行接线）。相比原 finally 内 4 个裸 setTimeout 的语义钉死：
 *
 * - 时刻表不变：首次触发仍在 1200ms，之后 3500 / 8000 / 15000；
 * - 每次触发前 activity 已是 "responding"（事件流健康）则跳过本次补拉（R9），
 *   避免与流式渲染争用主线程/网络；
 * - 单次补拉抛错不影响后续时刻（与原各自独立的 timer 一致）；
 * - `cancel()` 后不再触发（路由切换/卸载/重复首发防御），abort 静默；
 * - 只在提交成功路径由调用侧调度——失败/被拦路径不排补拉。
 */

export const FIRST_SEND_BACKSTOP_DELAYS_MS: readonly number[] = [1200, 3500, 8000, 15000];

export type FirstSendSnapshotBackstop = {
  /** 取消尚未触发的补拉；已过的时刻不受影响。幂等。 */
  cancel: () => void;
};

export function createFirstSendSnapshotBackstop(options: {
  /** 每次触发前读取会话 activity；"responding" 时跳过本次 pull。 */
  readActivity: () => SessionActivityStatus;
  /** 补拉动作；抛错只作废本次，不取消后续时刻。 */
  pull: () => void | Promise<unknown>;
  /** 默认 FIRST_SEND_BACKSTOP_DELAYS_MS；测试可传短表。 */
  delays?: readonly number[];
  /** runWithBudget 的 `[retry] {label} attempt i/n` 日志标签。 */
  label?: string;
  /** 测试接缝（缩短等待）；生产调用侧不得传。 */
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
}): FirstSendSnapshotBackstop {
  const controller = new AbortController();
  void runWithBudget({
    label: options.label ?? "first-send-backstop",
    delays: options.delays ?? FIRST_SEND_BACKSTOP_DELAYS_MS,
    signal: controller.signal,
    sleepFn: options.sleepFn,
    attempt: async () => {
      if (options.readActivity() === "responding") return undefined;
      try {
        await options.pull();
      } catch {
        // 单次补拉失败不作废后续时刻（与原各自独立的 setTimeout 一致）。
      }
      return undefined;
    },
  }).catch(() => undefined); // abort → AbortError，静默
  return { cancel: () => controller.abort() };
}
