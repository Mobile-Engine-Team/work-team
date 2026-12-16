import {
  isSessionRecoverySuppressedPhase,
  type SessionRecoveryRecord,
} from "../status/session-recovery-store";

/**
 * reconcileRecovery / settleOnIdle / settleStaleRun 的对账判定出口——从 startSync
 * 闭包抽成纯函数以便精准单测（闭包内只留一行接线）。
 *
 * 背景（P1-1）：suppressed（stopped / policy-blocked 墓碑）相位的 recovery 记录曾
 * 照样进入对账——用户停止 + auxiliary 确认失败时，对账可能 retry-now 复活已停止的
 * run、或把墓碑改判 interrupted；settleStaleRun 又无条件封盘，未裁决（引擎不可达 /
 * HITL 合法暂停）也封盘，翻案入口永久关闭。
 */

/** reconcileRecovery 的对账结论（settleStaleRun 封盘条件的唯一判据）。 */
export type RecoveryReconcileVerdict =
  /** 终局裁决：completed 回灌 / interrupted 落锤 / 移交服务端重放（server-controlled）。 */
  | "terminal"
  /** 引擎非 idle，run 仍在进行（markReconnected）——不构成终局，不得封盘。 */
  | "continuing"
  /** 未裁决：离线 / 对账不可达 / 记录换代 / HITL 合法暂停 / 等待延迟复核 / suppressed 墓碑跳过。 */
  | "withheld";

/**
 * suppressed（stopped / policy-blocked 墓碑）相位的 recovery 不参与对账：不裁决、
 * 不 retry-now、不封盘、不清除——用户停止/策略终止是终局事实，迟到事件不得翻案。
 * messageId 不匹配（记录已换代）不适用本守卫，由对账自身的代际检查处理。
 */
export function shouldSkipRecoveryReconcile(
  recovery: Pick<SessionRecoveryRecord, "phase" | "messageId"> | null | undefined,
  messageId: string,
): boolean {
  return recovery != null
    && recovery.messageId === messageId
    && isSessionRecoverySuppressedPhase(recovery.phase);
}

/**
 * settleStaleRun 的封盘条件：只在拿到终局裁决时封盘一次。continuing（run 仍在进行，
 * 完成帧可能迟来）与 withheld（未裁决）都不封盘，允许后续再次进入翻案。
 */
export function shouldSealStaleSettlement(verdict: RecoveryReconcileVerdict): boolean {
  return verdict === "terminal";
}
