import {
  isLocalRunInProgress,
  type SessionRunState,
} from "@/react-app/domains/session/status/session-run-machine";

/**
 * 队列 drain 的等待判定（session-surface drain 效应里原 300ms 轮询的分支逻辑，
 * 抽出为纯函数以便单测）。
 *
 * 等待只看 run 相位，不看 error 展示覆盖态：消息已提交，执行失败不会回队。
 *
 * - "done"：本地 run 不在进行（相位 idle / 无本地 generation）——弹下一条；
 * - "wait"：run 仍在进行，继续等。覆盖原 thinking / responding / compacting /
 *   waiting（HITL 等待权限或提问时 run 相位保持非 idle，新旧行为一致）。
 *
 * `SessionRunOutputOutcome` 里没有 error 类终局：completed / policy-blocked /
 * interrupted / user-stopped 结算后相位回 idle，走 "done"；setError 将 run
 * 重置为 idle 时同样继续下一条，而不是重发本条。
 */
export type DrainWaitVerdict = "wait" | "done";

export function resolveDrainWait(run: SessionRunState): DrainWaitVerdict {
  return isLocalRunInProgress(run) ? "wait" : "done";
}
