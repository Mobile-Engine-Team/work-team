import type { QueryClient } from "@tanstack/react-query";
import type { SessionStatus } from "@opencode-ai/sdk/v2/client";
import type { UIMessage } from "ai";
import type { OpenworkSessionSnapshot } from "@/app/lib/openwork-server";
import { isSessionErrorMessageId } from "./usechat-adapter";

import type { MafOutputController } from "../maf/session-output-gate";
import { applyMafBlockedParts, withPersistedRefusals } from "../maf/maf-refusal-store";
import { useSessionActivityStore } from "../status/session-activity-store";
import { getSessionRecovery, isSessionRecoverySuppressedPhase } from "../status/session-recovery-store";
import { messagesToUIMessages } from "./usechat-adapter";
import { isCompletedCompactionSummary } from "./turn-completion";
import { gateActiveRunSnapshot } from "./snapshot-output-gate";
import { messageHasRenderableContent, removeOptimisticUserMessages } from "./optimistic-user-message";
import { applyRevertCursor, reconcileTranscriptMessages } from "./transcript-reconcile";
import { seedSnapshotSessionStatus } from "./status-seed";
import { transcriptKey } from "./sync-types";
import { assistantOutputAfterLatestUser, latestRawUserMessageId } from "./transcript-selectors";
import { currentWorkspaceSync } from "./sync-registry";
import { outputLengthTerminationApplies } from "./output-length-terminal";

export type CanonicalSnapshotIngestInput = {
  queryClient: QueryClient;
  workspaceId: string;
  sessionId: string;
  status: SessionStatus;
  rawMessages: OpenworkSessionSnapshot["messages"];
  mafController: MafOutputController | null;
  mafGateRequired: boolean;
  /** Run generation observed before the asynchronous snapshot read began. */
  runGenerationAtReadStart?: string | null;
  settlingMessageId?: string;
  removeOptimisticWhenRenderable?: boolean;
  revertMessageId?: string | null;
};

/**
 * The only write path from an engine snapshot into the rendered transcript.
 *
 * Both initial hydration and reconnect reconciliation must cross the same MAF
 * gate, monotonic transcript merge and run-state seeding rules. Callers retain
 * only boundary-specific work such as todos, HITL and directory registration.
 */
export function ingestCanonicalSnapshot(input: CanonicalSnapshotIngestInput) {
  const recovery = getSessionRecovery(input.workspaceId, input.sessionId);
  const recoveringMessageId = recovery
    && recovery.phase !== "exhausted"
    && recovery.phase !== "fatal"
    && !isSessionRecoverySuppressedPhase(recovery.phase)
      ? recovery.messageId
      : undefined;
  const adapted = withPersistedRefusals(
    input.workspaceId,
    input.sessionId,
    messagesToUIMessages(input.rawMessages, { recoveringMessageId, workspaceId: input.workspaceId }),
  );
  const activity = useSessionActivityStore.getState();
  const entry = currentWorkspaceSync(input.workspaceId);
  const sealed = entry && outputLengthTerminationApplies(entry, input.sessionId, latestRawUserMessageId(input.rawMessages));
  const lifecycleSnapshotIsCurrent = !sealed && (input.runGenerationAtReadStart === undefined
    || activity.getRun(input.workspaceId, input.sessionId).generation === input.runGenerationAtReadStart);
  const incoming = gateActiveRunSnapshot({
    controller: input.mafController,
    gateRequired: input.mafGateRequired,
    engineActive: input.status.type === "busy" || input.status.type === "retry",
    sessionId: input.sessionId,
    run: activity.getRun(input.workspaceId, input.sessionId),
    rawMessages: input.rawMessages,
    uiMessages: adapted,
  });

  const key = transcriptKey(input.workspaceId, input.sessionId);
  const cached = input.queryClient.getQueryData<UIMessage[]>(key) ?? [];
  const currentMessages = input.removeOptimisticWhenRenderable
    && incoming.some(messageHasRenderableContent)
      ? removeOptimisticUserMessages(cached)
      : cached;
  const reconciled = reconcileTranscriptMessages({
    currentMessages,
    snapshotMessages: incoming,
    reason: "snapshot",
  });
  // This must happen after reconcile: its longest-text merge would otherwise
  // let an untrimmed server snapshot restore locally blocked output.
  const gated = applyMafBlockedParts(input.workspaceId, input.sessionId, reconciled);
  const canonical = applyRevertCursor(gated, input.revertMessageId);
  input.queryClient.setQueryData(key, canonical);
  // 快照带着撤销游标把某一轮藏掉时，那一轮的报错卡也随转录一起没了（applyRevertCursor
  // 会连同游标之后的合成错误消息一起切掉）。此时若还留着驱动卡片的会话错误，卡片会退到
  // trailingStatus 挂到上一条助手消息末尾——用户看到的仍是「撤销后错误还在」。撤销前
  // 用户已经放弃那一轮的失败，错误状态跟着作废。
  const keptIds = new Set(canonical.map(message => message.id));
  const droppedErrorCard = gated.some(message => isSessionErrorMessageId(message.id) && !keptIds.has(message.id));
  if (droppedErrorCard) {
    useSessionActivityStore.getState().clearError(input.workspaceId, input.sessionId);
  }

  // Transcript history is monotonic and may always merge. Lifecycle state is
  // different: a snapshot started before a newer prompt cannot settle, migrate,
  // or otherwise mutate that newer run after the read eventually completes.
  const statusSeeded = lifecycleSnapshotIsCurrent && seedSnapshotSessionStatus(
    input.queryClient,
    input.workspaceId,
    input.sessionId,
    input.status,
    { settlingMessageId: input.settlingMessageId },
  );
  // 断连期间的 auto compaction 不走 SSE，synthetic 续跑消息只能从这里补回：
  // generation 前移到快照里最新的 user 消息（迁移守卫在状态机内：只前移、
  // 仅 run 存活期 live phases），后续翻案分类才拿得到正确的 transcript 归属。
  // 头取自未过滤的 raw 列表：续跑 synthetic user 在 adapted/incoming 里被隐藏，
  // 但 generation 迁移必须看见它（output-length 续跑段 parentID 才匹配得上）。
  const snapshotUserHead = latestRawUserMessageId(input.rawMessages);
  if (lifecycleSnapshotIsCurrent && snapshotUserHead) {
    activity.migrateRunGeneration(input.workspaceId, input.sessionId, snapshotUserHead);
  }
  if (statusSeeded) {
    activity.seedSessionRun(
      input.workspaceId,
      input.sessionId,
      input.status,
      assistantOutputAfterLatestUser(incoming),
    );
  }

  // 断连期间压缩已完成时，compaction.ended 永远补不回来；但快照里的「已完成
  // summary 消息」就是压缩完成这个事实本身——按 startedAt 归属到本次压缩后
  // 直接结束压缩态，否则「正在整理」会与「已整理」标记同屏直到 run 结束。
  // created < startedAt 的完成 summary 属于更早的一轮压缩，不能误清本轮。
  const compaction = lifecycleSnapshotIsCurrent
    ? activity.getCompaction(input.workspaceId, input.sessionId)
    : null;
  if (compaction) {
    const finished = input.rawMessages.some((message) =>
      isCompletedCompactionSummary(message.info)
      && message.info.time.created >= compaction.startedAt
    );
    if (finished) activity.endCompaction(input.workspaceId, input.sessionId);
  }

  return { canonical, incoming, statusSeeded, lifecycleSnapshotIsCurrent };
}

/**
 * 旧页合并（会话页「向上滚动加载更多」）：历史消息只走 transcript 写入——
 * 与快照同一条 MAF 遮蔽、单调合并、revert cursor 链路；不做任何生命周期
 * 副作用（status seed / generation 迁移 / compaction 收口 / 乐观消息清理）。
 * 旧页只包含早于游标的历史，不携带当前 run 的事实，不能反过来改写活动状态，
 * 也不需要 active-run 输出闸与 MAF 控制器（遮蔽走持久化 refusal store）。
 */
export function ingestHistoricalTranscriptPage(input: {
  queryClient: QueryClient;
  workspaceId: string;
  sessionId: string;
  rawMessages: OpenworkSessionSnapshot["messages"];
  revertMessageId?: string | null;
}): void {
  const recovery = getSessionRecovery(input.workspaceId, input.sessionId);
  const recoveringMessageId = recovery
    && recovery.phase !== "exhausted"
    && recovery.phase !== "fatal"
    && !isSessionRecoverySuppressedPhase(recovery.phase)
      ? recovery.messageId
      : undefined;
  const adapted = withPersistedRefusals(
    input.workspaceId,
    input.sessionId,
    messagesToUIMessages(input.rawMessages, { recoveringMessageId, workspaceId: input.workspaceId }),
  );
  const key = transcriptKey(input.workspaceId, input.sessionId);
  const cached = input.queryClient.getQueryData<UIMessage[]>(key) ?? [];
  const merged = applyMafBlockedParts(
    input.workspaceId,
    input.sessionId,
    reconcileTranscriptMessages({ currentMessages: cached, snapshotMessages: adapted, reason: "snapshot" }),
  );
  input.queryClient.setQueryData(key, applyRevertCursor(merged, input.revertMessageId));
}
