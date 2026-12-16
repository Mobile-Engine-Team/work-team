/**
 * 回合结束判定 —— 「一个 run 到底算跑完还是算中断」的唯一事实源（渲染层出口）。
 *
 * 公式本体已下沉到 `@openwork/types/turn-completion`（SSOT）。本文件只保留渲染层
 * 专属的派生判据（压缩 summary、陈旧 run 裁决），并原地 re-export 公共公式，既有引用不变。
 *
 * 事故形态：模型流无声中断（最后一条 assistant 无 finish、无 time.completed、
 * 无 error，工具 part 停在 pending），引擎随后照样推 session.idle。idle 事件
 * 本身区分不了「正常收尾」与「流断了引擎放弃」，必须回 transcript 看目标 user
 * 消息下最后一条 assistant 是否真正完成。
 */
import {
  classifyRunOutcomeFromTranscript,
  isCompletedAssistantMessage,
  isCompletedCompactionSummary,
  selectLastAssistantForRun,
  type AssistantCompletionInfo,
  type RunTranscriptOutcome,
  type TurnEndMessage,
  type TurnEndMessageInfo,
  type TurnEndMessagesData,
} from "@openwork/types/turn-completion";

export {
  classifyRunOutcomeFromTranscript,
  isCompletedAssistantMessage,
  isCompletedCompactionSummary,
  selectLastAssistantForRun,
};

export type {
  AssistantCompletionInfo,
  RunTranscriptOutcome,
  TurnEndMessage,
  TurnEndMessageInfo,
  TurnEndMessagesData,
};

/**
 * 压缩 summary 消息的判定输入：在 AssistantCompletionInfo 之上多一个 summary 标记。
 * summary 故意声明为 unknown：SDK 类型里 UserMessage.summary 是对象（会话标题摘要），
 * 只有 AssistantMessage.summary 才是布尔——判据用 === true 严格相等，两者天然区分。
 */
export type CompactionSummaryInfo = AssistantCompletionInfo & { summary?: unknown };

/**
 * 无 recovery 记录时陈旧 run 的裁决表 —— settleStaleRun 无记录分支的唯一判据。
 *
 * - `completed`：回灌终局，封盘；
 * - `withhold`：HITL 等待期的 idle 是合法暂停（与 reconcileRecovery 同一口径），
 *   不裁决也不封盘，由 HITL 流程自己驱动；
 * - `interrupted`：引擎 idle、无完成帧、无 HITL、无记录 = 僵尸 turn
 *   （development-guidelines §6.2：无声中断判「已中断」），给 run 终局并封盘。
 */
export function adjudicateStaleRunOutcome(
  outcome: RunTranscriptOutcome,
  hasPendingHitl: boolean,
): "completed" | "withhold" | "interrupted" {
  if (outcome === "completed") return "completed";
  if (hasPendingHitl) return "withhold";
  return "interrupted";
}
