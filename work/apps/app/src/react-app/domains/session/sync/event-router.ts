import { outputLengthTerminationApplies } from "./output-length-terminal";
import { MAF_FINAL_OUTPUT_BLOCKED_TEXT } from "@openwork/maf-shield";
import { readOpencodeGenerationTime } from "./opencode-part-metadata";
import { invalidateSessionSkillDisplayState } from "../../shared/skill-display-query";
import { invalidateSkillApplicationState } from "../../shared/skill-application-query";
import { interventionAbortFromSnapshot } from "./intervention-abort-attribution";
import { finalOutputRefusalPart } from "./message-merge";
import { cancelDeltaFlush, finishSessionStream, releaseSessionStream, sessionStreamScope } from "./stream-lifecycle";
import { sandboxSnapshotSchema } from "@/app/lib/engine-sandbox";
import { applySandboxSnapshot, sandboxPendingKey } from "../sandbox-state";
import type { DynamicToolUIPart, UIMessage } from "ai";
import type { Part, PermissionRequest, QuestionRequest, SessionStatus, Todo } from "@opencode-ai/sdk/v2/client";
import type { SessionAbortReason } from "@openwork/types/session-failure";

import { t } from "@/i18n";
import { unwrap } from "@/app/lib/opencode";
import { getReactQueryClient } from "../../../infra/query-client";
import { captureAnalyticsEvent, takeTaskRunStart } from "@/app/lib/analytics";
import { resolveMobileWorkError } from "../../shared/errors/mobilework-error";
import {
  MAF_NOTICE_MESSAGE_PREFIX,
  SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX,
  type OpencodeEvent,
  type PendingPermission,
  type PendingQuestion,
} from "@/app/types";
import {
  createSessionErrorUIMessage,
  describeOpencodeSessionError,
  getOpencodeSessionErrorMessage,
  isProviderModerationError,
  parseSessionFailureMetadata,
  resolveOpencodeSessionErrorPresentation,
  sessionErrorMessageId,
} from "./usechat-adapter";
import { getPartMetadataId, toUIParts } from "./part-mapper";
import {
  observeToolPartForPermissions,
  observeToolPartInput,
} from "../permission-tool-observer";
import { runPermissionAutoResolveForSession } from "../permission-auto-resolver";
import { shouldDeferInProgressTool } from "./parse-tool-parts";
import {
  appendMafNoticeMessage,
  clearMafRefusals,
  mafRefusalKindFromErrorText,
  recordMafBlockedPart,
  recordMafRefusal,
} from "../maf/maf-refusal-store";
import { forgetPendingSessionTitle } from "../status/pending-session-title-store";
import { useAbortMarkStore } from "../status/abort-mark-store";
import { forgetSessionFailureCardDismissal } from "../status/session-failure-card-dismissal-store";
import {
  useSessionActivityStore,
  type MarkAssistantOutputOptions,
} from "../status/session-activity-store";
import {
  getSessionRecovery,
  isSessionRecoverySuppressedPhase,
  useSessionRecoveryStore,
  type SessionRecoveryErrorCategory,
  type SessionRecoveryPauseReason,
} from "../status/session-recovery-store";
import {
  isContextOverflowError,
  isRecoverableSessionConnectionError,
  MAX_SESSION_RETRY_ATTEMPTS,
  isSessionRetryExhausted,
  SESSION_RETRY_BUTTON_ATTEMPT_THRESHOLD,
  SESSION_RETRY_NETWORK_CHECK_ATTEMPT,
  shouldHoldServerRecoveryReconnectProgress,
} from "./retry-policy";
import {
  isAttachmentReadMissMessage,
  isAbortError,
  resolveRetryStatusPresentation,
} from "../errors/session-error-classifier";
import {
  clearSessionAbortReason,
  forgetStoppedTurns,
  isSessionIntervention,
  consumeSessionAbortPresented,
  markSessionAbortPresented,
  readSessionAbortReason,
  readInterventionTurns,
} from "../status/session-abort-reason";
import { noteModelStreamActivity, noteModelStreamToolState } from "../status/model-stream-watchdog";
import {
  claimRetryNetworkCheck,
  claimRetryNetworkPresentation,
  evaluateRetryNetworkCheck,
  noteRetryDiagnosticMessage,
  noteRetryNetworkProbe,
  noteRetrySequenceStart,
  resetRetryNetworkCheck,
  retractRetryDiagnosticMessage,
  retryNetworkCheckKey,
  retryNetworkProbe,
  retrySequenceSince,
  takeRetryDiagnosticMessage,
} from "./retry-network-check";
import {
  PROXY_OUTCOME_FALLBACK_WINDOW_MS,
  queryRecentProxyDeadStream,
  resolveProxyDeadStreamPresentation,
} from "./proxy-stream-outcome";
import { recordAssistantTurn } from "./metrics-recorder";
import { isCompletedAssistantMessage, isCompletedCompactionSummary } from "./turn-completion";
import { opencodeMessageFacts, opencodeMessageMetadata } from "./opencode-message-metadata";
import { isOutputLengthFailure, isOutputLengthContinuation, outputLengthRecovery } from "@openwork/types/output-length-recovery";
import {
  isOutputLengthAssistantMessage,
  isOutputLengthUIMessage,
  normalizeOutputLengthToolPart,
  normalizeOutputLengthToolParts,
} from "./output-length";
import {
  isOptimisticUserPart,
  messageHasRenderableContent,
  removeOptimisticUserMessages,
} from "./optimistic-user-message";
import { upsertMessageByChronology } from "./message-merge";
import { abortSessionSafe } from "@/app/lib/opencode-session";
import {
  forgetSessionDirectory,
  registerSessionDirectory,
} from "@/app/lib/session-directory-registry";
import {
  forgetSessionParent,
  registerSessionParent,
  resolveRootSessionId,
  resolveSessionParent,
} from "@/app/lib/session-parent-registry";
import { MafOutputController } from "../maf/session-output-gate";
import {
  installMafSessionDegradeSync,
  isMafStreamEnabled,
  loadMafConfig,
  loadMafModelPolicy,
  probeMafConnection,
  refreshMafModelPolicy,
} from "../maf/maf-runtime";
import {
  consumeMafSelfAbort,
  getMafConnectionPhase,
  isMafBypassed,
  markMafSelfAbort,
  useMafConnectionStore,
} from "../maf/maf-connection-store";
import { useSessionQueueStore } from "../surface/session-queue-store";
import {
  dispatchWorkspaceModelsInvalidated,
  workspaceModelsInvalidatedEvent,
  workspaceModelsInvalidationApplies,
  type WorkspaceModelsInvalidatedDetail,
} from "@/app/lib/provider-events";
import {
  parseSessionChoiceOverrides,
  readStoredWorkspaceOrDefaultModel,
  sessionModelOverridesKey,
} from "@/react-app/kernel/model-config";
import { mobileWorkAuthChangedEvent } from "@/react-app/domains/auth/auth-events";
import {
  idleStatus,
  permissionKey,
  questionKey,
  statusKey,
  todoKey,
  transcriptKey,
  type PendingDelta,
  type PendingToolInputDelta,
  type SyncEntry,
} from "./sync-types";
import {
  hasUnansweredHitl,
  isTrackedSession,
  syncClient,
  trackSessionOnEntry,
} from "./sync-registry";
import {
  questionWithReceivedAt,
  refreshPendingHitlRequests,
  sortPermissions,
  sortQuestions,
  withReceivedAt,
} from "./hitl-snapshot";
import { perfFirstOutput } from "./perf-trace";
import {
  desktopRecoveryProgressKey,
} from "./desktop-offline-state";
import {
  advanceToolInputPlaceholderMetadata,
  findToolInputPlaceholder,
  isToolInputStreamingPlaceholder,
  settleToolInputPlaceholderMetadata,
  sweepOrphanToolInputPlaceholders,
  toolInputPlaceholderMetadata,
} from "./tool-input-placeholders";
import { sessionRunFinalizer } from "./session-run-finalizer";
import { invalidateWorkspacePreviews } from "../artifacts/artifact-refresh";
import { terminateMafSessionRun } from "./maf-run-termination";
export {
  assistantOutputAfterLatestUser,
  messageHasVisibleAssistantOutput,
} from "./transcript-selectors";

/**
 * 收到未答复的 HITL 请求时，把它归属的根会话主动登记进 track。
 *
 * 权限/提问等待期 opencode 会发 session.idle，这类会话因此不在路由的「活跃会话」列表里、
 * 不被 track。同步层若也按 track 过滤摄入，就形成死循环（不 track 就不收，不收就没有理由
 * track），审批卡永远不出现。这里由同步层自己保活，让缓存与 SSE 流活到请求被答复为止。
 * 重复登记是幂等的 —— 已登记过就不再叠加 ref。
 */
function retainHitlSessionTracking(entry: SyncEntry, sessionId: string) {
  if (!sessionId || entry.hitlSessionReleases.has(sessionId)) return;
  entry.hitlSessionReleases.set(sessionId, trackSessionOnEntry(entry.input, entry, sessionId));
}

/** 该会话再无未答复请求时释放保活；仍有待答复的则保持，避免提前 GC 掉还在等的卡片。 */
function releaseHitlSessionTrackingIfSettled(entry: SyncEntry, workspaceId: string, sessionId: string) {
  if (!entry.hitlSessionReleases.has(sessionId)) return;
  if (hasUnansweredHitl(workspaceId, sessionId)) return;
  releaseHitlSessionTracking(entry, sessionId);
}

/** 无条件释放（会话被删除时）。 */
function releaseHitlSessionTracking(entry: SyncEntry, sessionId: string) {
  const release = entry.hitlSessionReleases.get(sessionId);
  if (!release) return;
  entry.hitlSessionReleases.delete(sessionId);
  release();
}

function getSessionUpdatedInfo(event: OpencodeEvent) {
  if (event.type !== "session.created" && event.type !== "session.updated") return null;
  const props = event.properties;
  if (!props || typeof props !== "object") return null;
  const record = props as { sessionID?: unknown; info?: unknown };
  const info = record.info;
  if (!info || typeof info !== "object" || Array.isArray(info)) return null;
  const sessionId = typeof record.sessionID === "string"
    ? record.sessionID
    : typeof (info as { id?: unknown }).id === "string"
      ? (info as { id: string }).id
      : "";
  if (!sessionId) return null;
  return { sessionId, info: info as Record<string, unknown> };
}

export function isLiveStatus(status: SessionStatus | null | undefined) {
  return status?.type === "busy" || status?.type === "retry";
}

function sessionIdFromProperties(properties: unknown) {
  if (!properties || typeof properties !== "object") return "";
  const sessionID = (properties as { sessionID?: unknown }).sessionID;
  return typeof sessionID === "string" ? sessionID : "";
}

function runRecoveryProgress(properties: unknown): {
  workspaceId: string;
  sessionId: string;
  messageId: string;
  phase: "waiting" | "reconnecting" | "reconnected" | "paused" | "exhausted" | "fatal" | "stopped";
  failedAttempts: number;
  nextAttempt: number;
  nextRetryAt: number | null;
  errorCategory: SessionRecoveryErrorCategory;
  pauseReason: SessionRecoveryPauseReason | null;
} | null {
  if (!properties || typeof properties !== "object") return null;
  const workspaceId = Reflect.get(properties, "workspaceId");
  const sessionId = Reflect.get(properties, "sessionId");
  const messageId = Reflect.get(properties, "messageId");
  const phase = Reflect.get(properties, "phase");
  const failedAttempts = Reflect.get(properties, "failedAttempts");
  const nextAttempt = Reflect.get(properties, "nextAttempt");
  const nextRetryAt = Reflect.get(properties, "nextRetryAt");
  const errorCategory = Reflect.get(properties, "errorCategory");
  const pauseReason = Reflect.get(properties, "pauseReason");
  if (
    typeof workspaceId !== "string"
    || typeof sessionId !== "string"
    || typeof messageId !== "string"
    || (phase !== "waiting"
      && phase !== "reconnecting"
      && phase !== "reconnected"
      && phase !== "paused"
      && phase !== "exhausted"
      && phase !== "fatal"
      && phase !== "stopped")
    || typeof failedAttempts !== "number"
    || typeof nextAttempt !== "number"
    || (nextRetryAt !== null && typeof nextRetryAt !== "number")
    || (errorCategory !== "network"
      && errorCategory !== "stream-eof"
      && errorCategory !== "offline"
      && errorCategory !== "idle-timeout"
      && errorCategory !== "auth"
      && errorCategory !== "invalid-model"
      && errorCategory !== "validation"
      && errorCategory !== "unknown")
    || (phase === "paused"
      && pauseReason !== "permission"
      && pauseReason !== "question"
      && pauseReason !== "tool"
      && pauseReason !== "active-run"
      && pauseReason !== "interrupted")
  ) return null;
  return {
    workspaceId,
    sessionId,
    messageId,
    phase,
    failedAttempts,
    nextAttempt,
    nextRetryAt,
    errorCategory,
    pauseReason: phase === "paused" ? pauseReason : null,
  };
}

function sessionErrorFromProperties(properties: unknown) {
  if (!properties || typeof properties !== "object") return undefined;
  return (properties as { error?: unknown }).error;
}

function latestAssistantMessageId(messages: UIMessage[]) {
  // The snapshot keys each error to its errored assistant message id, so the
  // live event must resolve to that same id to dedupe on reload. Skipping
  // synthetic error messages ensures a follow-up error keys off the real
  // assistant turn rather than overwriting the previous error message.
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.role !== "assistant") continue;
    if (message.id.startsWith(SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX)) continue;
    // 合规提示同样是合成消息：错误若键到它身上，id 会套成 session-error:maf-notice:*，
    // 与快照那侧算出的键对不上，重载后就会多出一条重复的错误消息。
    if (message.id.startsWith(MAF_NOTICE_MESSAGE_PREFIX)) continue;
    return message.id;
  }
  return null;
}

/**
 * 同一次停止会被引擎重复投递中止事件。首次事件已按中止原因写成卡片后，
 * 后续事件必须沿用同一张卡上的归因；否则第二次读不到原因（已消费）就会
 * 把卡片覆盖成 A4「执行已中断」。只认同一个 turnKey 的卡片，不跨轮继承。
 */
function abortReasonFromPresentedCard(messages: UIMessage[], turnKey: string): SessionAbortReason | undefined {
  const messageId = sessionErrorMessageId(turnKey);
  const message = messages.find((candidate) => candidate.id === messageId);
  for (const part of message?.parts ?? []) {
    if (part.type !== "text") continue;
    const reason = parseSessionFailureMetadata(part.providerMetadata?.sessionFailure)?.abortReason;
    if (reason) return reason;
  }
  return undefined;
}

/**
 * 工具参数流式占位卡应该挂在哪条消息上。
 *
 * v2 事件的 `assistantMessageID` 是 v2 管线自己生成的 id，与 v1 part 的 `messageID`
 * （引擎的 `ctx.assistantMessage.id`）不是同一个。拿它去 upsert 会**凭空造出一条
 * 转录里不存在的 assistant 消息**（合成消息），而它没有 `metadata.opencode.created`，
 * 只能被追加到列表末尾——于是工具卡先以一个独立气泡出现在正文下方，等 v1 的
 * pending 帧到达再被搬进真实消息（relocateToolInputPlaceholder），视觉上跳一下。
 *
 * 转录最后一条已经是本轮的 assistant 消息时（模型先出文本再调工具，这是绝大多数
 * 情况），直接挂上去就没有合成消息、没有搬家、也没有跳动。够不着时才退回 v2 的
 * 合成 id，由既有的迁移路径兜底——那条路径同样能把挂错位置的占位搬回去。
 */
function toolInputPlaceholderHostId(messages: UIMessage[], fallbackMessageId: string): string {
  const last = messages[messages.length - 1];
  if (!last || last.role !== "assistant") return fallbackMessageId;
  if (last.id.startsWith(SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX)) return fallbackMessageId;
  if (last.id.startsWith(MAF_NOTICE_MESSAGE_PREFIX)) return fallbackMessageId;
  return last.id;
}

// 输入拦截的拒答提示锚在用户消息上（与 recordMafRefusal / 快照路径的 parentID
// 派生 id 一致），实时插入、快照还原、重开应用三者收敛到同一条提示。
function latestUserMessageId(messages: UIMessage[]) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "user") return message.id;
  }
  return null;
}

/**
 * Policy rejection is a successful terminal outcome of the safety gate, not a
 * transport interruption. Record that reason in both lifecycle authorities:
 * the run machine drives the thinking indicator, while recovery keeps a hidden
 * generation tombstone that rejects late server retry events.
 */
function markPolicyBlockedRun(entry: SyncEntry, workspaceId: string, sessionId: string): void {
  const activity = useSessionActivityStore.getState();
  const run = activity.getRun(workspaceId, sessionId);
  const recovery = getSessionRecovery(workspaceId, sessionId);
  const generation = run.generation ?? recovery?.messageId ?? null;
  if (run.generation) activity.markRunPolicyBlocked(workspaceId, sessionId);
  if (generation) {
    const store = useSessionRecoveryStore.getState();
    if (!recovery) store.registerRun(workspaceId, sessionId, generation);
    if (getSessionRecovery(workspaceId, sessionId)?.messageId === generation) {
      store.markPolicyBlocked(workspaceId, sessionId, generation);
    }
  }
  void sessionRunFinalizer.finalize(entry, workspaceId, sessionId);
}

function removeLatestRecoverableSessionError(messages: UIMessage[]): UIMessage[] {
  const index = messages.findLastIndex((message) => (
    message.id.startsWith(SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX)
    && message.parts.some((part) => (
      part.type === "text" && isRecoverableSessionConnectionError(part.text)
    ))
  ));
  return index < 0 ? messages : messages.filter((_, messageIndex) => messageIndex !== index);
}

function partHasVisibleAssistantOutput(part: Part) {
  if (part.type === "text" && part.synthetic) return false;
  if (part.type === "text" && part.ignored) return false;
  const partType = String(part.type);
  if ("text" in part && typeof part.text === "string" && part.text.trim().length > 0) return true;
  return partType === "tool" || partType === "file" || partType === "agent";
}

/**
 * 本轮出现可见输出的唯一登记入口。
 *
 * 除了推进 run 状态机，还要撤销可能已经挂上的「执行已中断」判定：那条判定来自一次
 * 引擎快照，而正在到达的这个 token 就是对它的直接反证。少了这一步，用户会对着正在
 * 增长的正文读「执行已中断，无法安全自动续跑」。
 *
 * 「算不算一次助手输出」只由 markAssistantOutput 判（用户消息的回声不算），这里直接
 * 用它的返回值，不再复制一份角色判据。
 */
function noteAssistantOutput(
  workspaceId: string,
  sessionId: string,
  messageId?: string,
  options?: Pick<MarkAssistantOutputOptions, "allowUnknownMessageRole">,
) {
  const activity = useSessionActivityStore.getState();
  const recovery = getSessionRecovery(workspaceId, sessionId);
  const resumeInterruptedGeneration = recovery?.phase === "paused"
    && recovery.pauseReason === "interrupted"
    ? recovery.messageId
    : undefined;
  if (!activity.markAssistantOutput(workspaceId, sessionId, messageId, {
    ...options,
    resumeInterruptedGeneration,
  })) return;
  const generation = useSessionActivityStore.getState().getRun(workspaceId, sessionId).generation
    ?? resumeInterruptedGeneration;
  if (!generation) return;
  noteModelStreamActivity(workspaceId, sessionId, generation);
  useSessionRecoveryStore.getState().resumeInterrupted(workspaceId, sessionId, generation);
}

/**
 * When a message.part.updated or message.part.delta event arrives for a
 * messageID we haven't seen a message.updated for yet, we have to stub the
 * message so the part has somewhere to live. The stub's role used to be
 * hard-coded to "assistant", which meant that if part events beat the
 * message.updated event for a *user* turn (a common race during
 * promptAsync), that user message flashed as an assistant-styled block
 * until the real role arrived a tick later.
 *
 * Infer the stub role from the conversation instead. Chat sessions
 * alternate, so the new message is almost always the opposite role of the
 * most recent known message. If the transcript is empty the first message
 * is always the user's.
 */
function inferStubRole(messages: UIMessage[]): UIMessage["role"] {
  const lastMessage = messages[messages.length - 1];
  if (!lastMessage) return "user";
  if (lastMessage.role === "user") return "assistant";
  if (lastMessage.role === "assistant") return "user";
  return "assistant";
}

function upsertPart(messages: UIMessage[], messageId: string, partId: string, next: UIMessage["parts"][number]) {
  return messages.map((message) => {
    if (message.id !== messageId) return message;
    let index = message.parts.findIndex((part) =>
      ("toolCallId" in part && part.toolCallId === partId) || getPartMetadataId(part) === partId,
    );
    if (index === -1 && message.role === "user" && next.type === "text") {
      index = message.parts.findIndex(isOptimisticUserPart);
    }
    if (index === -1) {
      return { ...message, parts: [...message.parts, next] };
    }
    const parts = message.parts.slice();
    parts[index] = next;
    return { ...message, parts };
  });
}

function appendDelta(messages: UIMessage[], messageId: string, partId: string, delta: string, reasoning: boolean) {
  // Fast path: locate the target message by index, only clone that message
  // and its parts array. The previous implementation ran messages.map AND
  // message.parts.map on every delta event, which is O(N * P) per token.
  // For an old session with hundreds of prior messages/parts that allocated
  // thousands of objects per token and crushed the main thread after a
  // handful of tokens.
  const messageIndex = messages.findIndex((message) => message.id === messageId);
  if (messageIndex === -1) return messages;

  const target = messages[messageIndex]!;
  const lastPart = target.parts[target.parts.length - 1];

  let partIndex = -1;
  for (let i = 0; i < target.parts.length; i++) {
    const part = target.parts[i]!;
    const id = getPartMetadataId(part);
    if (reasoning && part.type === "reasoning") {
      // 只按 part id 追加，并落到最后一次出现的同 id 片段。
      // 没有 id 的上一段思考不能接下一次的增量，否则第二次的正文会写进第一次。
      if (id === partId) partIndex = i;
    } else if (!reasoning && part.type === "text") {
      if (id === partId || (!id && part === lastPart)) {
        partIndex = i;
        break;
      }
    }
  }

  let nextParts: UIMessage["parts"];
  if (partIndex === -1) {
    // No existing matching part — append a fresh one so the delta is not lost.
    const newPart: UIMessage["parts"][number] = reasoning
      ? {
          type: "reasoning",
          text: delta,
          state: "streaming" as const,
          providerMetadata: { opencode: { partId } },
        }
      : {
          type: "text",
          text: delta,
          state: "streaming" as const,
          providerMetadata: { opencode: { partId } },
        };
    nextParts = target.parts.slice();
    nextParts.push(newPart);
  } else {
    const existing = target.parts[partIndex]!;
    nextParts = target.parts.slice();
    if (existing.type === "text") {
      nextParts[partIndex] = {
        ...existing,
        text: `${existing.text}${delta}`,
        state: "streaming",
      };
    } else if (existing.type === "reasoning") {
      nextParts[partIndex] = {
        ...existing,
        text: `${existing.text}${delta}`,
        state: "streaming",
      };
    }
  }

  const nextMessages = messages.slice();
  nextMessages[messageIndex] = { ...target, parts: nextParts };
  return nextMessages;
}

/** 该会话的工具参数是否要按门控口径处理（与文本面同一判据）。 */
function isToolInputGated(entry: SyncEntry, sessionId: string): boolean {
  return entry.mafController?.shouldGate(sessionId) === true;
}

/**
 * 工具参数流式增量落盘：按 callID 定位流式占位卡，把 delta 追加到 streamingInput
 * （门控态则只累加字数）。v1 的 message.part.updated（running/completed）全量替换
 * 卡片后 metadata 不再带这两个字段，追加自然停止。
 */
function appendToolInputDelta(messages: UIMessage[], callId: string, delta: string) {
  const location = findToolInputPlaceholder(messages, callId);
  if (!location) return messages;
  const target = messages[location.messageIndex]!;
  const part = target.parts[location.partIndex]!;
  if (part.type !== "dynamic-tool") return messages;
  const metadata = part.callProviderMetadata?.opencode;
  if (!metadata || typeof metadata !== "object") return messages;
  const nextParts = target.parts.slice();
  nextParts[location.partIndex] = {
    ...part,
    callProviderMetadata: { opencode: advanceToolInputPlaceholderMetadata(metadata, delta) },
  };
  const nextMessages = messages.slice();
  nextMessages[location.messageIndex] = { ...target, parts: nextParts };
  return nextMessages;
}

/**
 * 把流式占位迁到 v1 真实消息。opencode 引擎是双写：v2 镜像事件
 * （session.next.tool.input.*）的 assistantMessageID 由 v2 管线自己生成，
 * 与 v1 message.part.updated 的 messageID（ctx.assistantMessage.id）不是
 * 同一个 id。started 只能把占位挂到合成消息上；首个 v1 part.updated
 * （pending 空 input 帧，本身被 mapper 延迟不渲染）带来真实 messageID 和
 * 同一个 callID，此时把占位迁过去，后续 running/completed 的 upsertPart
 * 才能真正「原位替换」，而不是真实卡、占位卡各渲染一张。
 */
function relocateToolInputPlaceholder(
  messages: UIMessage[],
  realMessageId: string,
  callId: string,
  role: UIMessage["role"],
) {
  const location = findToolInputPlaceholder(messages, callId);
  if (!location) return messages;
  const source = messages[location.messageIndex]!;
  if (source.id === realMessageId) return messages;
  const placeholder = source.parts[location.partIndex]!;
  const sourceParts = source.parts.filter((_, index) => index !== location.partIndex);
  const next = messages.slice();
  // 合成消息只剩占位这一个 part 时整条移除，避免留下空气泡。
  if (sourceParts.length === 0 && source.role === "assistant") {
    next.splice(location.messageIndex, 1);
  } else {
    next[location.messageIndex] = { ...source, parts: sourceParts };
  }
  const withMessage = upsertMessageByChronology(next, { id: realMessageId, role, parts: [] });
  return upsertPart(withMessage, realMessageId, callId, placeholder);
}

/**
 * v1 权威卡（running/completed）落地后，清掉其他消息里同 callID 的流式
 * 占位副本。正常路径下占位已被 pending 帧迁进真实消息并被 upsertPart 原位
 * 替换；pending 帧若在传输中被合并丢弃，这里是兜底，保证任何时序下都不会
 * 出现「真实卡 + 占位卡」双卡。
 */
function removeToolInputPlaceholderCopies(messages: UIMessage[], keepMessageId: string, callId: string) {
  let changed = false;
  const nextMessages: UIMessage[] = [];
  for (const message of messages) {
    if (message.id === keepMessageId) {
      nextMessages.push(message);
      continue;
    }
    const parts = message.parts.filter(
      (part) => !(part.type === "dynamic-tool" && part.toolCallId === callId && isToolInputStreamingPlaceholder(part)),
    );
    if (parts.length === message.parts.length) {
      nextMessages.push(message);
      continue;
    }
    changed = true;
    if (parts.length > 0 || message.role !== "assistant") {
      nextMessages.push({ ...message, parts });
    }
  }
  return changed ? nextMessages : messages;
}

export function coalescePendingDeltas(items: PendingDelta[]) {
  if (items.length < 2) return items;
  const ordered: PendingDelta[] = [];
  const byKey = new Map<string, PendingDelta>();
  for (const item of items) {
    const key = `${item.sessionId}\u0000${item.messageId}\u0000${item.partId}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.delta += item.delta;
      existing.reasoning = existing.reasoning || item.reasoning;
      continue;
    }

    const next = { ...item };
    byKey.set(key, next);
    ordered.push(next);
  }
  return ordered;
}

/** 把某 part 的文本设置为 gate 审核后的可展示文本（reveal 回写）。 */
function setPartText(messages: UIMessage[], messageId: string, partId: string, reasoning: boolean, text: string) {
  const messageIndex = messages.findIndex((m) => m.id === messageId);
  if (messageIndex === -1) return messages;
  const target = messages[messageIndex]!;
  let partIndex = -1;
  for (let i = 0; i < target.parts.length; i++) {
    const part = target.parts[i]!;
    if (getPartMetadataId(part) !== partId) continue;
    if ((reasoning && part.type === "reasoning") || (!reasoning && part.type === "text")) {
      partIndex = i;
      break;
    }
  }
  if (partIndex === -1) return messages;
  const existing = target.parts[partIndex]!;
  if (existing.type !== "text" && existing.type !== "reasoning") return messages;
  const parts = target.parts.slice();
  parts[partIndex] = { ...existing, text };
  const next = messages.slice();
  next[messageIndex] = { ...target, parts };
  return next;
}

/** 流式拦截与终稿拦截共用取消、确认和结算流程，不依赖流式审核是否装配。 */
function abortMafSessionRun(entry: SyncEntry, workspaceId: string, sessionId: string): void {
  const generation = useSessionActivityStore.getState().getRun(workspaceId, sessionId).generation;
  // 标记这次 abort 是门控自己发起的，好让 session.error 别把随之而来的
  // AbortError 显示成「已中止」——那会盖过刚写好的拦截说明。
  markMafSelfAbort(workspaceId, sessionId);
  const client = syncClient(entry.input);
  void terminateMafSessionRun({
    workspaceId,
    sessionId,
    generation,
    abort: async () => unwrap(await client.session.abort({ sessionID: sessionId })),
    isSessionActive: async () => {
      const statuses = unwrap(await client.session.status());
      return isLiveStatus(statuses[sessionId]);
    },
    finalize: () => {
      void sessionRunFinalizer.finalize(entry, workspaceId, sessionId);
    },
    // 停不掉又等不到 idle：不伪造完成，改为落一条「引擎无响应」的恢复记录。
    // 用户由此拿到「重新发送 / 结束本次执行」的出口，run 也经 settleHaltedRuns
    // 拿到 interrupted 终态结算，而不是带着转圈动画僵在那里。
    onStopUnconfirmed: (runGeneration) => {
      useSessionRecoveryStore
        .getState()
        .markExhausted(workspaceId, sessionId, runGeneration, "run-stalled");
    },
  });
}

/** 只消费当前轮助手已经结束的拒答正文；迟到旧轮、用户文本与流式片段不能停止新任务。 */
function abortMafFinalOutput(entry: SyncEntry, workspaceId: string, sessionId: string, messageId: string): void {
  const message = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId))
    ?.find(candidate => candidate.id === messageId);
  if (message?.role !== "assistant") return;
  const run = useSessionActivityStore.getState().getRun(workspaceId, sessionId);
  if (!run.generation || run.phase === "idle" || run.phase === "stopping" || run.phase === "finalizing") return;
  if (opencodeMessageFacts(message)?.parentID !== run.generation) return;
  if (!message.parts.some(part => part.type === "text" && part.text === MAF_FINAL_OUTPUT_BLOCKED_TEXT
    && readOpencodeGenerationTime(part).end !== null)) return;
  abortMafSessionRun(entry, workspaceId, sessionId);
}

/**
 * 懒加载 MAF 输出门控控制器。仅在总开关开启且输出面开时创建；否则 entry.mafController
 * 保持 null，流式路径与接入前逐字节等价（零风险默认关）。
 */
export function ensureMafController(entry: SyncEntry, workspaceId: string): Promise<void> {
  // 渲染层侧只需装一次（内部幂等）：订阅主进程广播的跨进程「关闭校验」会话集合。
  if (entry.disposed) return Promise.resolve();
  installMafSessionDegradeSync();
  if (entry.mafControllerReady) return entry.mafControllerReady;
  entry.mafControllerReady = Promise.all([loadMafConfig(), loadMafModelPolicy()])
    .then(([config, policy]) => {
      if (entry.disposed || !isMafStreamEnabled(config)) return;
      const queryClient = getReactQueryClient();
      const controller = new MafOutputController(
        config,
        {
          captureSession: (sessionId) => {
            const scope = entry.streamScopes.get(sessionId) ?? sessionStreamScope(entry, sessionId);
            const generation = useSessionActivityStore.getState().getRun(workspaceId, sessionId).generation;
            return () => {
              const run = useSessionActivityStore.getState().getRun(workspaceId, sessionId);
              // setError 会归零运行身份；只要资源仍归本轮，已接收的审核尾巴仍须揭示。
              return !entry.disposed && scope.active && (run.generation === generation || run.phase === "idle");
            };
          },
          writePartText: (sessionId, messageId, partId, reasoning, text) => {
            queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), (current = []) =>
              setPartText(current, messageId, partId, reasoning, text),
            );
          },
          abort: (sessionId) => abortMafSessionRun(entry, workspaceId, sessionId),
          resolveProviderId: (sessionId) => resolveSessionProviderId(workspaceId, sessionId),
          isBypassed: (sessionId) => isMafBypassed(workspaceId, sessionId),
          onDegraded: (sessionId) => {
            // 已经在暂停流程里（比如用户正点着「重新连接」）就别把状态打回原点。
            if (getMafConnectionPhase(workspaceId, sessionId) !== null) return;
            useMafConnectionStore.getState().setPhase(workspaceId, sessionId, "timeout");
            // 启动后台自动恢复：定期探活 MAF，恢复后自动清除横幅。
            const controller = entry.mafController;
            if (controller) {
              useMafConnectionStore.getState().scheduleRecovery(
                workspaceId, sessionId, () => controller.probe(),
              );
            }
          },
          persistBlocked: (sessionId, entry) => recordMafBlockedPart(workspaceId, sessionId, entry),
          showNotice: (sessionId, messageId) => {
            queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), (current = []) =>
              appendMafNoticeMessage(current, messageId, "interrupted"),
            );
          },
        },
        policy,
      );
      entry.mafController = controller;
      // 设置页改了 MAF 开关后重取快照，否则门控会一直按旧开关走，用户得重启才生效。
      if (typeof window !== "undefined") {
        const onInvalidated = (event: Event) => {
          const detail = (event as CustomEvent<WorkspaceModelsInvalidatedDetail>).detail;
          if (!workspaceModelsInvalidationApplies(workspaceId, detail)) return;
          void refreshMafModelPolicy()
            .then((next) => { if (!entry.disposed) controller.setPolicy(next); })
            .catch(() => undefined);
        };
        window.addEventListener(workspaceModelsInvalidatedEvent, onInvalidated);
        entry.mafPolicyUnsubscribe = () =>
          window.removeEventListener(workspaceModelsInvalidatedEvent, onInvalidated);

        const refreshIdentity = () => {
          void loadMafConfig()
            .then((next) => { if (!entry.disposed) controller.setIdentity(next.identity); })
            .catch(() => undefined);
        };
        window.addEventListener(mobileWorkAuthChangedEvent, refreshIdentity);
        entry.mafIdentityUnsubscribe = () =>
          window.removeEventListener(mobileWorkAuthChangedEvent, refreshIdentity);
        // 覆盖控制器初始化与登录事件交错的窗口，确保拿到当前账号而非旧快照。
        refreshIdentity();
      }
    })
    .catch(() => undefined);
  return entry.mafControllerReady;
}

/**
 * 解析某会话当前所用的 opencode provider id（= 模型的 id，见 model-projection）。
 * 与发送提示词时的取值口径一致：先看会话级覆盖，再回落到默认模型。
 */
function resolveSessionProviderId(workspaceId: string, sessionId: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    const overrides = parseSessionChoiceOverrides(
      window.localStorage.getItem(sessionModelOverridesKey(workspaceId)),
    );
    const override = overrides[sessionId]?.model;
    if (override) return override.providerID;
    // 与发送口径对齐:先工作区已选模型,再回退全局默认。
    return readStoredWorkspaceOrDefaultModel(workspaceId).providerID;
  } catch {
    return null;
  }
}

export function applyEvent(
  entry: SyncEntry, workspaceId: string, event: OpencodeEvent,
  checkedAbort?: { assistantId: string; parentId: string } | null,
) {
  if (entry.disposed) return;
  if (event.type === "provider.changed") {
    dispatchWorkspaceModelsInvalidated({ workspaceId, reason: "provider-updated" });
  }
  if (event.type === "skill.updated") {
    void invalidateSessionSkillDisplayState(workspaceId);
    void invalidateSkillApplicationState();
  }
  if (event.type === "server.connected") {
    void getReactQueryClient().invalidateQueries({ queryKey: ["sandbox-recovery", workspaceId] });
  }
  if (event.type === "sandbox.session.updated") {
    const properties = event.properties;
    const parsed = sandboxSnapshotSchema.safeParse(properties && typeof properties === "object" ? Reflect.get(properties, "snapshot") : undefined);
    if (parsed.success) {
      applySandboxSnapshot(workspaceId, parsed.data);
      const root = resolveRootSessionId(workspaceId, parsed.data.sessionID);
      if (parsed.data.pending.length) retainHitlSessionTracking(entry, root);
      else releaseHitlSessionTrackingIfSettled(entry, workspaceId, root);
    }
    return;
  }
  const queryClient = getReactQueryClient();
  if (event.type === "file.edited" || event.type === "file.watcher.updated") {
    void invalidateWorkspacePreviews(queryClient, workspaceId);
    return;
  }
  void ensureMafController(entry, workspaceId);

  if (event.type === "openwork.run.recovery") {
    const progress = runRecoveryProgress(event.properties);
    if (!progress || progress.workspaceId !== (entry.input.serverWorkspaceId ?? workspaceId)) return;
    const store = useSessionRecoveryStore.getState();
    let current = getSessionRecovery(workspaceId, progress.sessionId);
    const run = useSessionActivityStore.getState().getRun(workspaceId, progress.sessionId);
    const currentSuppressesProgress = current !== null
      && isSessionRecoverySuppressedPhase(current.phase)
      && current.messageId >= progress.messageId;
    const runSuppressesProgress = run.generation === progress.messageId
      && (
        run.outputOutcome === "policy-blocked"
        || run.outputOutcome === "user-stopped"
        || (run.phase === "stopping" && run.terminationIntent !== null)
      );
    if (currentSuppressesProgress || runSuppressesProgress) {
      if (!current) {
        store.registerRun(workspaceId, progress.sessionId, progress.messageId);
        current = getSessionRecovery(workspaceId, progress.sessionId);
      }
      if (current?.messageId === progress.messageId) {
        if (
          current.phase === "stopped"
          || run.outputOutcome === "user-stopped"
          || run.terminationIntent === "user-stopped"
        ) {
          store.stop(workspaceId, progress.sessionId, progress.messageId);
        } else {
          store.markPolicyBlocked(workspaceId, progress.sessionId, progress.messageId);
        }
      }
      return;
    }
    if (!current) store.registerRun(workspaceId, progress.sessionId, progress.messageId);
    const registered = getSessionRecovery(workspaceId, progress.sessionId);
    if (!registered || registered.messageId !== progress.messageId) return;
    const progressKey = desktopRecoveryProgressKey(workspaceId, progress.sessionId, progress.messageId);
    const holdUntil = entry.desktopOffline.recoveryProgressHoldUntil.get(progressKey);
    if (shouldHoldServerRecoveryReconnectProgress({ now: Date.now(), holdUntil, phase: progress.phase })) return;
    if (holdUntil !== undefined) entry.desktopOffline.recoveryProgressHoldUntil.delete(progressKey);
    store.markServerControlled(workspaceId, progress.sessionId, progress.messageId);
    if (progress.errorCategory === "network") {
      queryClient.setQueryData<UIMessage[]>(
        transcriptKey(workspaceId, progress.sessionId),
        (messages = []) => removeLatestRecoverableSessionError(messages),
      );
    }
    // A confirmed desktop internet outage owns the presentation: the local SSE
    // stream (127.0.0.1) stays up, so server model-recovery retries keep
    // arriving, but they must not replace the offline card until the probe
    // reports the internet is back.
    if (
      entry.desktopOffline.offlineConfirmed
      && (progress.phase === "waiting" || progress.phase === "reconnecting" || progress.phase === "exhausted")
    ) return;
    if (progress.phase === "waiting" && progress.nextRetryAt !== null) {
      store.schedule(workspaceId, progress.sessionId, progress.messageId, {
        failedAttempts: progress.failedAttempts,
        nextRetryAt: progress.nextRetryAt,
        errorCategory: progress.errorCategory,
      });
    } else if (progress.phase === "reconnecting") {
      store.markAttempt(
        workspaceId,
        progress.sessionId,
        progress.messageId,
        progress.nextAttempt,
        progress.errorCategory,
      );
    } else if (progress.phase === "reconnected") {
      store.markReconnected(workspaceId, progress.sessionId, progress.messageId);
    } else if (progress.phase === "paused" && progress.pauseReason) {
      // 服务端判定「已中断」同样要让位于渲染侧的揭示进度：门控里还压着没上屏的
      // 尾巴时先排空，否则横幅会抢在正文前面出现（与 session-sync 的
      // markInterruptedAfterOutputDrain 同一口径）。其余暂停原因是活着的等待，
      // 立刻呈现才对。
      if (progress.pauseReason === "interrupted" && entry.mafController?.active()) {
        const paused = progress;
        void entry.mafController
          .finalizeSession(paused.sessionId)
          .catch(() => undefined)
          .finally(() => {
            if (entry.disposed) return;
            const latest = getSessionRecovery(workspaceId, paused.sessionId);
            if (latest?.messageId !== paused.messageId) return;
            store.markPaused(workspaceId, paused.sessionId, paused.messageId, "interrupted");
          });
        return;
      }
      store.markPaused(workspaceId, progress.sessionId, progress.messageId, progress.pauseReason);
      // 权限/提问暂停说明引擎上确有 pending 请求：立刻按会话真实目录补拉快照，
      // 避免「横幅在、权限卡不在」的僵死；目录未知时 refresh 内部跳过，不读不写。
      if (progress.pauseReason === "permission" || progress.pauseReason === "question") {
        void refreshPendingHitlRequests({
          client: syncClient(entry.input),
          workspaceId,
          sessionId: progress.sessionId,
          isCurrent: () => !entry.disposed && getSessionRecovery(workspaceId, progress.sessionId)?.messageId === progress.messageId,
        });
      }
    } else if (progress.phase === "exhausted") {
      store.markExhausted(workspaceId, progress.sessionId, progress.messageId, progress.errorCategory);
    } else if (progress.phase === "fatal") {
      store.markFatal(workspaceId, progress.sessionId, progress.messageId, progress.errorCategory);
    } else if (progress.phase === "stopped") {
      store.stop(workspaceId, progress.sessionId, progress.messageId);
    }
    return;
  }

  if (event.type === "session.created" || event.type === "session.updated") {
    const update = getSessionUpdatedInfo(event);
    if (!update) return;
    // 登记会话真实目录，供 refreshPendingHitlRequests 解析快照作用域。
    if (typeof update.info.directory === "string") {
      registerSessionDirectory(workspaceId, update.sessionId, update.info.directory);
    }
    // 登记父子关系，供下方 HITL 事件把子会话的阻塞态上浮到根会话展示。必须在任何
    // 闸门之前 —— 子会话从不被 track，闸门之后就没机会登记了。
    if (typeof update.info.parentID === "string") {
      registerSessionParent(workspaceId, update.sessionId, update.info.parentID);
    }
    // 根会话的创建/更新也是任务索引失效通知，不要求它已被正文同步跟踪。
    // 复用已登记的父关系，避免后续省略 parentID 的子会话被误当作新根会话。
    const isChildSession = resolveSessionParent(workspaceId, update.sessionId) !== null;
    if (isChildSession && (event.type === "session.created" || !isTrackedSession(entry, update.sessionId))) return;
    for (const listener of entry.sessionUpdatedListeners) listener(update);
    return;
  }

  if (event.type === "session.deleted") {
    const props = (event.properties ?? {}) as {
      sessionID?: string;
      info?: { id?: string };
    };
    const sessionId = props.sessionID ?? props.info?.id ?? "";
    if (sessionId) {
      useSessionRecoveryStore.getState().clear(workspaceId, sessionId);
      entry.business.recovery.recovering.delete(sessionId);
      for (const queryKey of [permissionKey(workspaceId, sessionId), questionKey(workspaceId, sessionId), sandboxPendingKey(workspaceId, sessionId), statusKey(workspaceId, sessionId)]) {
        queryClient.removeQueries({ queryKey, exact: true });
      }
      useSessionActivityStore.getState().removeSession(workspaceId, sessionId);
      forgetPendingSessionTitle(sessionId);
      // 会话没了，它的 MAF 暂停状态/「关闭校验」豁免也跟着走，别在表里留孤儿键。
      useMafConnectionStore.getState().forget(workspaceId, sessionId);
      // 同理清掉本地的输入面拒答记录，否则 localStorage 里会攒下永远读不到的孤儿。
      clearMafRefusals(workspaceId, sessionId);
      // 排队中的后续消息同样随会话消失：留着既发不出去（会话没了），又会一直占着
      // 附件的 File 句柄。
      useSessionQueueStore.getState().forget(workspaceId, sessionId);
      // 中止标记同样以 sessionId 为键（主进程那份文件由插件在会话删除时删），
      // 缓存别留孤儿键。
      useAbortMarkStore.getState().forget(workspaceId, sessionId);
      // 「这条失败已处理」的标记同样按会话存放，会话没了就没有再读到的机会。
      forgetSessionFailureCardDismissal(workspaceId, sessionId);
      forgetStoppedTurns(workspaceId, sessionId);
      forgetSessionDirectory(workspaceId, sessionId);
      forgetSessionParent(workspaceId, sessionId);
      entry.outputLengthTerminations.delete(sessionId);
      releaseHitlSessionTracking(entry, sessionId);
      entry.trackedSessionRefs.delete(sessionId);
      const timer = entry.retainedSessionTimers.get(sessionId);
      if (timer) clearTimeout(timer);
      entry.retainedSessionTimers.delete(sessionId);
      releaseSessionStream(entry, sessionId);
      queryClient.removeQueries({ queryKey: transcriptKey(workspaceId, sessionId), exact: true });
    }
    return;
  }

  if (event.type === "session.error") {
    const sessionId = sessionIdFromProperties(event.properties);
    if (sessionId) {
      const rawError = sessionErrorFromProperties(event.properties);
      // 逻辑识别（断连恢复、MAF 拒答话术）走原始 message；errorText 是展示层
      // 文案，只含本地化话术，识别不出任何特征。
      const rawMessage = getOpencodeSessionErrorMessage(rawError);
      let errorText = describeOpencodeSessionError(rawError);
      let errorPresentation = resolveOpencodeSessionErrorPresentation(rawError);
      const recovery = getSessionRecovery(workspaceId, sessionId);
      if (
        recovery
        && recovery.phase !== "stopped"
        && recovery.phase !== "fatal"
        && rawMessage !== null
        && isRecoverableSessionConnectionError(rawMessage)
      ) {
        return;
      }
      // 上下文超限不是失败，是「引擎马上要压缩并重跑这一轮」。引擎在 halt 里对
      // ContextOverflowError 的处置是 needsCompaction=true，但它无条件先 publish
      // 这条 error；当成普通失败会在转录里留一条永不撤销的错误气泡、把 run 打回
      // idle、并污染 task_run_errored 指标。
      //
      // 顺带这也是压缩态的 v1 降级来源：`session.next.compaction.started` 属于 v2
      // 事件（引擎侧 `experimentalEventSystem && !summary` 才发布），桌面端的
      // direct-runtime 回退路径没有注入 OPENCODE_EXPERIMENTAL_EVENT_SYSTEM，那条
      // 路径上「压缩中」本来永远显示不出来。
      //
      // 但「压缩自身撞超限」是压缩失败：引擎时序保证主 run 的 overflow error 先于
      // compaction.started 发布，所以 error 到达时已处于 compacting 的只有这一种
      // 情况。此时引擎不会再发 compaction.ended，turn 直接终止——不能吞，落回
      // 下方常规错误路径（setError 归零 run，压缩态随之清除，用户看得到失败）。
      //
      // 展示文案在这里显式覆盖而不是靠分类器嗅探：session.error 携带的是上游
      // provider 的超限措辞（与主 run 超限同形），「这是压缩失败」的知识只存在于
      // 本地状态机；分类器保持纯函数。通用超限文案没有行动指导，压缩失败需要
      // 告诉用户「新开会话」。
      if (rawMessage !== null && isContextOverflowError(rawMessage)) {
        const compactionInFlight = useSessionActivityStore
          .getState()
          .getCompaction(workspaceId, sessionId) !== null;
        if (!compactionInFlight) {
          useSessionActivityStore.getState().beginCompaction(workspaceId, sessionId, "auto");
          return;
        }
        errorPresentation = resolveMobileWorkError("compactionFailed");
        errorText = errorPresentation.description;
      }
      // 引擎读附件失败（正文路径带空格被截断等）是「发布错误事件后继续本轮」的
      // 非致命通知：引擎把「Read tool failed…」合成文本注入对话，模型拿着
      // 「Did you mean」建议自行恢复（见 classifier 注释）。若按普通失败处置，
      // setError 会把 run 打回 idle、留下永久失败卡片，而引擎仍在执行，随后的
      // busy 又把 run 顶起来——用户看到「会话失败」与「执行中」并存。这里只留痕
      // 不终局：终局仍由 session.status / sessionRunFinalizer 结算。
      if (isAttachmentReadMissMessage(rawMessage)) {
        console.warn("[session-error] attachment read failed; engine continues this turn:", rawMessage);
        return;
      }
      // 可恢复连接错误会走重连续跑，上面的 early-return 已放行；走到这里说明
      // 本轮已终结，清扫可能残留的孤儿工具参数流式占位（v1 part 不会再落地）。
      if (isTrackedSession(entry, sessionId)) {
        queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), (current = []) =>
          sweepOrphanToolInputPlaceholders(current),
        );
      }
      // 门控拦截后自己 abort 引发的 AbortError：处置已由拦截说明/暂停横幅表达，
      // 再插一条「已中止」并把会话标成「报错」只会让用户以为是系统故障。
      if (isAbortError(rawError)) {
        // 看门狗（T1/T2）已经落过超时卡再 abort：引擎回来的 AbortError 只做状态收口，
        // 不能再写一张「已中止」把超时卡覆盖掉。
        if (consumeSessionAbortPresented(workspaceId, sessionId)) return;
        const outputLengthTermination = entry.outputLengthTerminations.get(sessionId);
        if (outputLengthTermination) {
          const currentRun = useSessionActivityStore.getState().getRun(workspaceId, sessionId);
          if (
            currentRun.phase === "idle"
            || currentRun.generation === outputLengthTermination.generation
          ) {
            void finishSessionStream(entry, sessionId);
            useSessionActivityStore
              .getState()
              .setError(workspaceId, sessionId, resolveMobileWorkError("outputLength").description);
          } else {
            entry.outputLengthTerminations.delete(sessionId);
          }
          return;
        }
        if (consumeMafSelfAbort(workspaceId, sessionId)) return;
      }
      // 上游内容审核拦截（403 + 内容不合规）不是系统故障：不标报错、不插红色错误
      // 气泡，换成与输出门控一致的 MAF 合规提示。锚点取最近的 assistant 轮次，与
      // 快照路径（以被拦 assistant 消息 id 派生）收敛到同一条提示。
      if (isProviderModerationError(rawError)) {
        if (isTrackedSession(entry, sessionId)) {
          queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), (current = []) => {
            const turnKey = latestAssistantMessageId(current) ?? sessionId;
            return appendMafNoticeMessage(current, turnKey, "interrupted");
          });
        }
        markPolicyBlockedRun(entry, workspaceId, sessionId);
        return;
      }
      // 插件侧输入拦截（maf-shield 在 messages.transform 里 throw 拒答话术）。
      // opencode ≥ 1.16 的 prompt_async 会用 Cause.pretty 把整段调用栈包进
      // message（sst/opencode#25181），且不再把 error 落到 assistant 消息上——
      // 所以这里按首行话术识别，换成与输入门控一致的合规提示气泡而不是红色
      // 错误，并以最近一条用户消息为锚本地记一笔，刷新后由快照路径还原
      // （服务端那条空 assistant 残骸不带 error，指望不上）。
      const mafRefusalKind = rawMessage ? mafRefusalKindFromErrorText(rawMessage) : null;
      if (mafRefusalKind) {
        if (isTrackedSession(entry, sessionId)) {
          queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), (current = []) => {
            const anchor = latestUserMessageId(current);
            if (anchor) recordMafRefusal(workspaceId, sessionId, anchor, mafRefusalKind);
            return appendMafNoticeMessage(current, anchor ?? latestAssistantMessageId(current) ?? sessionId, mafRefusalKind);
          });
        }
        // degraded = 插件侧 fail-close（MAF 服务不可用，重试耗尽）。输入面的审核已
        // 收敛到插件，渲染层没有自己的输入送检通道能感知服务状态——在这里补齐：
        // 进入连接暂停流程（横幅：重连 / 结束任务 / 本会话关闭检查）并启动后台自动
        // 恢复探活。口径与输出门控的 onDegraded 一致：已在暂停流程里就不重置；
        // 探活优先用输出门控 controller，未装配则现装 client 打一次无害文本。
        if (mafRefusalKind === "degraded" && getMafConnectionPhase(workspaceId, sessionId) === null) {
          useMafConnectionStore.getState().setPhase(workspaceId, sessionId, "timeout");
          const controller = entry.mafController;
          useMafConnectionStore.getState().scheduleRecovery(workspaceId, sessionId, () =>
            controller ? controller.probe() : loadMafConfig().then(probeMafConnection),
          );
        }
        markPolicyBlockedRun(entry, workspaceId, sessionId);
        return;
      }
      const run = useSessionActivityStore.getState().getRun(workspaceId, sessionId);
      const interventionTurns = readInterventionTurns(workspaceId, sessionId);
      if (checkedAbort === undefined && isAbortError(rawError) && interventionTurns.length > 0
        && !isSessionIntervention(workspaceId, sessionId, run.generation)
        && readSessionAbortReason(workspaceId, sessionId, run.generation) !== "user-stop") {
        // session.error 不带消息身份。跨轮时只读一次权威消息与状态，再回到同一呈现入口。
        const client = syncClient(entry.input);
        void Promise.all([client.session.messages({ sessionID: sessionId }), client.session.status()])
          .then(([messages, statuses]) => {
            const rawMessages = unwrap(messages);
            const status = unwrap(statuses)[sessionId] ?? idleStatus;
            if (entry.disposed || !isTrackedSession(entry, sessionId)) return;
            const attribution = interventionAbortFromSnapshot(rawMessages, status, interventionTurns);
            console.info("[session-abort-diagnostic]", JSON.stringify({ action: "reconcile", workspaceId, sessionId, attribution }));
            // 对账期间新轮已变化且无法确认旧轮归属时，不让陈旧回调改写新轮状态。
            const current = useSessionActivityStore.getState().getRun(workspaceId, sessionId);
            if (!attribution && current.generation !== run.generation) return;
            applyEvent(entry, workspaceId, event, attribution);
          })
          .catch(error => {
            console.warn("[session-abort-diagnostic] snapshot read failed", error);
            if (!entry.disposed && useSessionActivityStore.getState().getRun(workspaceId, sessionId).generation === run.generation) {
              applyEvent(entry, workspaceId, event, null);
            }
          });
        return;
      }
      const transcript = queryClient.getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [];
      const assistantId = latestAssistantMessageId(transcript);
      const assistant = transcript.find(message => message.id === assistantId);
      const parentId = assistant ? opencodeMessageFacts(assistant)?.parentID : undefined;
      // 停止结算会清空 generation，随后重复的中止事件仍属于已结束的助手消息。
      // 仅在空闲且没有更新的用户消息时用该消息的父身份归因，不能让新轮继承旧手势。
      const settledIntervention = run.phase === "idle" && run.generation === null
        && parentId !== undefined && latestUserMessageId(transcript) === parentId
        && readInterventionTurns(workspaceId, sessionId).includes(parentId);
      const intervened = isAbortError(rawError) && (
        checkedAbort != null || isSessionIntervention(workspaceId, sessionId, run.generation) || settledIntervention
      );
      const runStartedAt = intervened ? null : takeTaskRunStart(sessionId);
      if (runStartedAt !== null && !intervened) {
        captureAnalyticsEvent("task_run_errored", {
          duration_ms: Date.now() - runStartedAt,
        });
      }
      // 用户可见的会话错误必须留痕（development-guidelines §2.8 禁止静默吞异常）。
      // 此前这条分支不打任何日志，而 classifier 的 warn 只覆盖 unknown 分支——识别
      // 成功的错误反而无迹可寻，线上拿到错误码却查不出原始成因。位置刻意放在全部
      // early-return 之后：可恢复连接错误、压缩、MAF 拦截都是正常流程，不该刷日志。
      // 打包后经 file-log 落 renderer.log；diagnosticMessage 已在注册表侧脱敏。
      if (!intervened) {
        console.error("[session-error]", {
          sessionId,
          code: errorPresentation?.code ?? null,
          errorId: errorPresentation?.id ?? null,
          causeCode: errorPresentation?.causeCode ?? null,
          diagnosticMessage: errorPresentation?.diagnosticMessage ?? null,
        });
        void finishSessionStream(entry, sessionId);
        useSessionActivityStore.getState().setError(workspaceId, sessionId, errorText);
      }
      if (isTrackedSession(entry, sessionId)) {
        queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), (current = []) => {
          // Key the error to the latest assistant turn so it lands beside the
          // turn that failed and a later turn's error becomes its own message
          // instead of overwriting this one. Falls back to the session id when
          // no assistant turn exists yet (e.g. error before any output).
          const turnKey = checkedAbort?.assistantId ?? latestAssistantMessageId(current) ?? sessionId;
          // Note: turnKey matches the snapshot's per-turn key (the errored
          // assistant message id) so a reload reconciles instead of
          // duplicating; the sessionId fallback only applies when the run
          // errored before any assistant message existed.
          const abortReason = intervened ? "user-stop" : readSessionAbortReason(
            workspaceId, sessionId, useSessionActivityStore.getState().getRun(workspaceId, sessionId).generation,
          ) ?? abortReasonFromPresentedCard(current, turnKey);
          // 人工介入原因保留至下一轮开始；普通停止的原因读出即清，避免 10 分钟内
          // 下一次中断误继承。同一次停止的重复事件由上面的已呈现卡片归因兜住。
          if (abortReason && !intervened) clearSessionAbortReason(workspaceId, sessionId);
          return upsertMessageByChronology(
            current,
            createSessionErrorUIMessage(turnKey, errorPresentation ?? errorText, {
              aborted: isAbortError(rawError),
              failure: { abortReason, intervened },
            }),
          );
        });
      }
    }
    return;
  }

  // 压缩只维护开始与结束状态；摘要正文由消息流展示，不额外累计副本。
  if (event.type === "session.next.compaction.started") {
    const sessionId = sessionIdFromProperties(event.properties);
    if (sessionId) {
      const reason = (event.properties as { reason?: unknown } | undefined)?.reason;
      useSessionActivityStore
        .getState()
        .beginCompaction(workspaceId, sessionId, reason === "manual" ? "manual" : "auto");
    }
    return;
  }

  if (event.type === "session.next.compaction.ended" || event.type === "session.compacted") {
    const sessionId = sessionIdFromProperties(event.properties);
    if (sessionId) useSessionActivityStore.getState().endCompaction(workspaceId, sessionId);
    return;
  }

  // 工具参数流式（opencode v2 事件镜像，由启动环境 OPENCODE_EXPERIMENTAL_EVENT_SYSTEM
  // 打开）。v1 的 message.part.updated 在参数生成期间只发一次 pending（input 为空），
  // 大参数（如 write 的长 content）要等多秒才落地、页面毫无动静；这里用 v2 增量把
  // 「参数正在生成」实时呈现。started 建卡、delta 合帧追加、ended 尽力解析全量参数。
  // 注意：v2 事件的 assistantMessageID 是引擎 v2 管线自己生成的消息 id，与 v1 part
  // 的 messageID 不是同一个——占位先挂在这个合成 id 的消息上，首个 v1 pending 帧
  // 再按 callID 把它迁进真实消息（relocateToolInputPlaceholder），随后 v1 的
  // running/completed part.updated 走 upsertPart 全量原位替换该卡。
  if (event.type === "session.next.tool.input.started") {
    const props = (event.properties ?? {}) as {
      sessionID?: string;
      assistantMessageID?: string;
      callID?: string;
      name?: string;
    };
    if (!props.sessionID || !props.assistantMessageID || !props.callID || !props.name) return;
    noteAssistantOutput(workspaceId, props.sessionID, props.assistantMessageID, { allowUnknownMessageRole: true });
    if (!isTrackedSession(entry, props.sessionID)) return;
    const scope = sessionStreamScope(entry, props.sessionID);
    if (scope.phase !== "open") return;
    const sessionId = props.sessionID;
    const messageId = props.assistantMessageID;
    const callId = props.callID;
    const part: DynamicToolUIPart = {
      type: "dynamic-tool",
      toolName: props.name,
      toolCallId: callId,
      state: "input-streaming",
      input: {},
      // partId 与 v1 part 的 callID 对齐（两套事件流之间唯一的共同键）；载荷是
      // 参数累积原文还是仅字数，取决于该会话是否过合规门控（见该函数注释）。
      callProviderMetadata: {
        opencode: toolInputPlaceholderMetadata(isToolInputGated(entry, sessionId), callId),
      },
    };
    queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), (current = []) => {
      const hostId = toolInputPlaceholderHostId(current, messageId);
      const existing = current.find((message) => message.id === hostId);
      const role = existing?.role ?? "assistant";
      const withMessage = upsertMessageByChronology(current, { id: hostId, role, parts: [] });
      return upsertPart(withMessage, hostId, callId, part);
    });
    return;
  }

  if (event.type === "session.next.tool.input.delta") {
    const props = (event.properties ?? {}) as {
      sessionID?: string;
      assistantMessageID?: string;
      callID?: string;
      delta?: string;
    };
    if (!props.sessionID || !props.assistantMessageID || !props.callID || !props.delta) return;
    noteAssistantOutput(workspaceId, props.sessionID, props.assistantMessageID, { allowUnknownMessageRole: true });
    if (!isTrackedSession(entry, props.sessionID)) return;
    const scope = sessionStreamScope(entry, props.sessionID);
    if (scope.phase !== "open") return;
    entry.toolInputDeltaFlushBuffer.push({
      scope,
      sessionId: props.sessionID,
      callId: props.callID,
      delta: props.delta,
    });
    scheduleDeltaFlush(entry, workspaceId);
    return;
  }

  if (event.type === "session.next.tool.input.ended") {
    const props = (event.properties ?? {}) as {
      sessionID?: string;
      assistantMessageID?: string;
      callID?: string;
      text?: string;
    };
    if (!props.sessionID || !props.assistantMessageID || !props.callID || typeof props.text !== "string") return;
    if (!isTrackedSession(entry, props.sessionID)) return;
    const sessionId = props.sessionID;
    const callId = props.callID;
    const raw = props.text;
    // ended 的 text 是参数全量原文（已含尚未合帧的 delta），先丢掉缓冲里该
    // callID 的增量，避免 ended 落地后又被重复追加。
    if (entry.toolInputDeltaFlushBuffer.length > 0) {
      entry.toolInputDeltaFlushBuffer = entry.toolInputDeltaFlushBuffer.filter((item) => item.callId !== callId);
    }
    // 尽力把全量原文解析成 input，标题（如写入的文件名）立刻可用；解析失败就
    // 保持现状，随后 v1 的 running part.updated 会带上权威 input。
    //
    // 门控态下**不做这一步**：此刻参数还没过 `tool.execute.before` 的送检，把它解析
    // 成 input 等于让未审内容直接进渲染树。等 v1 的 running part（在送检之后）带来
    // 权威 input，只晚一个往返。
    const gated = isToolInputGated(entry, sessionId);
    let parsedInput: Record<string, unknown> | null = null;
    if (!gated) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          parsedInput = parsed as Record<string, unknown>;
        }
      } catch {
        // 半截 JSON（provider 截断/abort）很正常，忽略。
      }
    }
    queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), (current = []) => {
      // 按 callID 全 transcript 定位：占位可能已被 pending 帧迁进 v1 真实
      // 消息，assistantMessageID（v2 合成 id）不再指向它。
      const location = findToolInputPlaceholder(current, callId);
      if (!location) return current;
      const target = current[location.messageIndex]!;
      const part = target.parts[location.partIndex]!;
      if (part.type !== "dynamic-tool") return current;
      const metadata = part.callProviderMetadata?.opencode;
      if (!metadata || typeof metadata !== "object") return current;
      const nextParts = target.parts.slice();
      nextParts[location.partIndex] = {
        ...part,
        ...(parsedInput ? { input: parsedInput } : {}),
        callProviderMetadata: { opencode: settleToolInputPlaceholderMetadata(metadata, raw) },
      };
      const nextMessages = current.slice();
      nextMessages[location.messageIndex] = { ...target, parts: nextParts };
      return nextMessages;
    });
    return;
  }

  if (event.type === "session.status") {
    const props = (event.properties ?? {}) as { sessionID?: string; status?: SessionStatus };
    if (!props.sessionID || !props.status) return;
    if (outputLengthTerminationApplies(entry, props.sessionID)) {
      void finishSessionStream(entry, props.sessionID);
      useSessionActivityStore.getState().setError(workspaceId, props.sessionID, resolveMobileWorkError("outputLength").description);
      if (!isLiveStatus(props.status)) {
        if (isTrackedSession(entry, props.sessionID)) queryClient.setQueryData(statusKey(workspaceId, props.sessionID), idleStatus);
        for (const listener of entry.sessionStatusListeners) listener({ sessionId: props.sessionID, status: idleStatus });
      }
      return;
    }
    useSessionActivityStore.getState().setRunStatus(workspaceId, props.sessionID, props.status);
    if (!isLiveStatus(props.status)) void sessionRunFinalizer.finalize(entry, workspaceId, props.sessionID);
    // 第一次 retry 就做一次网络检测(方案见 prds/session-retry-network-check.md)：
    // 判定不可达立即自动终止并置 retryNetworkGate(横幅只留「重新发送」)；可达时
    // 不打扰，等第 3 次再复用同一份结论给出「仍在上游重试」的说明。
    const networkCheckKey = retryNetworkCheckKey(workspaceId, props.sessionID);
    if (props.status.type === "retry") noteRetrySequenceStart(networkCheckKey);
    const retrySessionId = props.sessionID;
    const retryAttempt = props.status.type === "retry" ? props.status.attempt : 0;
    const shouldHandleRetryNetwork = props.status.type === "retry"
      && retryAttempt >= SESSION_RETRY_NETWORK_CHECK_ATTEMPT
      && retryAttempt < MAX_SESSION_RETRY_ATTEMPTS;
    if (shouldHandleRetryNetwork) {
      // 第一次 retry 就发起探测；后续 retry 复用同一个 Promise（每轮只探一次）。
      let probe = retryNetworkProbe(networkCheckKey);
      if (probe === null && claimRetryNetworkCheck(networkCheckKey)) {
        probe = evaluateRetryNetworkCheck();
        noteRetryNetworkProbe(networkCheckKey, probe);
      }
      if (probe !== null && retryAttempt === SESSION_RETRY_NETWORK_CHECK_ATTEMPT) {
        // 第 1 次：只关心「不可达立即停」，可达不打扰。
        void probe.then((outcome) => {
          if (entry.disposed) return;
          if (outcome.kind !== "unreachable") return;
          if (entry.disposed || retrySequenceSince(networkCheckKey) === null) return;
          useSessionActivityStore.getState().setRetryNetworkGate(workspaceId, retrySessionId, {
            target: outcome.target,
            checkedAt: Date.now(),
          });
          void abortSessionSafe(syncClient(entry.input), retrySessionId);
        });
      }
      if (
        probe !== null
        && retryAttempt >= SESSION_RETRY_BUTTON_ATTEMPT_THRESHOLD
        && claimRetryNetworkPresentation(networkCheckKey)
      ) {
        void probe.then(async (outcome) => {
          if (entry.disposed) return;
          if (outcome.kind === "skip") return;
          // 网络可达但引擎仍在重试:嫌疑在上游。查 model-proxy 流结局(§2.5 归因下沉),
          // 命中死流(180s 零字节掐流 / 200 空响应)时用带引导文案的 MW1040320xx 替换
          // 泛泛的「可能是上游故障」。
          let presentation = outcome.presentation;
          if (outcome.kind === "reachable") {
            const proxyOutcome = await queryRecentProxyDeadStream({
              since: retrySequenceSince(networkCheckKey) ?? Date.now() - PROXY_OUTCOME_FALLBACK_WINDOW_MS,
            });
            if (proxyOutcome) presentation = resolveProxyDeadStreamPresentation(proxyOutcome, retryAttempt);
          }
          // 检测期间引擎可能已恢复(retry → busy)并 reset 了本轮序列——此时注入只会得到一条
          // 永远挂着过时文案的气泡。落笔前确认序列仍活跃(retrySequenceSince 由 reset 清除)。
          if (entry.disposed || retrySequenceSince(networkCheckKey) === null) return;
          if (isTrackedSession(entry, retrySessionId)) {
            const transcriptQueryKey = transcriptKey(workspaceId, retrySessionId);
            const current = queryClient.getQueryData<UIMessage[]>(transcriptQueryKey) ?? [];
            const turnKey = latestAssistantMessageId(current) ?? retrySessionId;
            // 记录注入的消息 id,重试恢复为 busy 时撤回(见 retry-network-check.ts)。
            noteRetryDiagnosticMessage(networkCheckKey, `${SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX}${turnKey}`);
            queryClient.setQueryData<UIMessage[]>(
              transcriptQueryKey,
              upsertMessageByChronology(current, createSessionErrorUIMessage(turnKey, presentation, {
                failure: { transient: true },
              })),
            );
          }
          if (outcome.kind === "unreachable") {
            useSessionActivityStore.getState().setRetryNetworkGate(workspaceId, retrySessionId, {
              target: outcome.target,
              checkedAt: Date.now(),
            });
            void abortSessionSafe(syncClient(entry.input), retrySessionId);
          }
        });
      }
    } else if (props.status.type !== "retry") {
      // 重试恢复为 busy(流式输出继续)时,本轮注入的瞬态诊断气泡(「网络检测正常,仍在
      // 重试」/掐流归因)已过时,按记录的 id 精确撤回。attempt≥5 终局覆写的
      // sessionRetryExhausted 不在瞬态集合内,谓词保护、不会误删;非 busy 的离场
      // (idle/abort)只 reset 不撤回——那是终局或 gate 路径,各有自己的呈现。
      if (props.status.type === "busy") {
        const diagnosticMessageId = takeRetryDiagnosticMessage(networkCheckKey);
        if (diagnosticMessageId) {
          queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, props.sessionID), (current = []) =>
            retractRetryDiagnosticMessage(current, diagnosticMessageId),
          );
        }
      }
      resetRetryNetworkCheck(networkCheckKey);
    }
    if (props.status.type === "retry" && isSessionRetryExhausted(props.status)) {
      // 到达重试上限:主动 abort,停止 opencode 的无限重试(abortSessionSafe 幂等、失败静默)。
      // 先标「终局卡由客户端写好」:abort 后引擎会回 MessageAbortedError,不标记的话
      // 中止事件会把下面落地的限流/重试卡覆盖成 A4「执行已中断」。
      markSessionAbortPresented(workspaceId, props.sessionID);
      void abortSessionSafe(syncClient(entry.input), props.sessionID);
      // abort 是静默的,重试横幅也会随状态消失 —— 不给提示的话用户只看到转圈停止、毫无解释。
      // 复用 session.error 的呈现路径,在该轮次留下一条可见的本地化错误说明。
      // 归因顺序:model-proxy 判定的死流(网关 180s 零字节掐流 / 200 空响应)最具体;
      // 其次用 retry 状态带出的上游原文还原 TPM/RPM 限流;都识别不出才落通用的
      // MW103050002。死流查询 fail-open,异常时继续走后面的身份还原。
      const retrySessionId = props.sessionID;
      const retryAttempt = props.status.attempt;
      const retryMessage = props.status.message;
      // 异步归因查询期间本轮可能已被用户重发（新 generation）——迟到的终态错误
      // 不能写入新一轮。**不能用 retry 序列**判定：上面刚发出的
      // abort 会先带来 idle 并 reset 序列，那样会吞掉本轮应有的终态提示。
      // 用 transcript 的最新 user 身份判断“是否换了新一轮”，idle 不改变身份。
      const generationAtExhaustion = latestUserMessageId(
        queryClient.getQueryData<UIMessage[]>(transcriptKey(workspaceId, retrySessionId)) ?? [],
      );
      const retrySequenceAtExhaustion = retrySequenceSince(networkCheckKey);
      void (async () => {
        const proxyOutcome = await queryRecentProxyDeadStream({
          since: retrySequenceAtExhaustion ?? Date.now() - PROXY_OUTCOME_FALLBACK_WINDOW_MS,
        });
        if (entry.disposed) return;
        const currentGeneration = latestUserMessageId(
          queryClient.getQueryData<UIMessage[]>(transcriptKey(workspaceId, retrySessionId)) ?? [],
        );
        if (generationAtExhaustion !== null && currentGeneration !== null
          && currentGeneration !== generationAtExhaustion) return;
        const retryPresentation = proxyOutcome
          ? resolveProxyDeadStreamPresentation(proxyOutcome, retryAttempt)
          : resolveRetryStatusPresentation(retryMessage)
            ?? resolveMobileWorkError("sessionRetryExhausted", { count: MAX_SESSION_RETRY_ATTEMPTS });
        void finishSessionStream(entry, retrySessionId);
        useSessionActivityStore.getState().setError(workspaceId, retrySessionId, retryPresentation.description);
        if (isTrackedSession(entry, retrySessionId)) {
          queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, retrySessionId), (current = []) => {
            const turnKey = latestAssistantMessageId(current) ?? retrySessionId;
            return upsertMessageByChronology(current, createSessionErrorUIMessage(turnKey, retryPresentation, {
              failure: { retryAttempt },
            }));
          });
        }
      })();
    }
    if (!isLiveStatus(props.status)) {
      const recovery = getSessionRecovery(workspaceId, props.sessionID);
      if (
        !useSessionActivityStore.getState().canFinalizeRun(workspaceId, props.sessionID)
        && (recovery?.phase === "active"
          || (recovery?.phase === "paused"
            && (recovery.pauseReason === "permission"
              || recovery.pauseReason === "question"
              || recovery.pauseReason === "active-run")))
      ) {
        void entry.recoveryController?.retryNow(props.sessionID);
      }
    }
    const tracked = isTrackedSession(entry, props.sessionID);
    // The activity run machine is the presentation authority. A non-live
    // engine pulse is only published after the matching logical turn and MAF
    // finalization both finish.
    if (tracked && isLiveStatus(props.status)) {
      queryClient.setQueryData(statusKey(workspaceId, props.sessionID), props.status);
    }
    if (isLiveStatus(props.status)) {
      for (const listener of entry.sessionStatusListeners) listener({ sessionId: props.sessionID, status: props.status });
    }
    return;
  }

  if (event.type === "todo.updated") {
    const props = (event.properties ?? {}) as { sessionID?: string; todos?: Todo[] };
    if (!props.sessionID || !props.todos) return;
    if (!isTrackedSession(entry, props.sessionID)) return;
    const incoming = props.todos;
    // OpenCode 在任务 idle 后会推一次空 todos；空数组不应清掉已完成的待办列表
    // （旧版从历史 write_todos 取，完成后仍保留）。仅当确有内容或当前为空时才写入。
    queryClient.setQueryData<Todo[]>(todoKey(workspaceId, props.sessionID), (current) =>
      incoming.length === 0 && (current?.length ?? 0) > 0 ? (current ?? []) : incoming,
    );
    return;
  }

  // HITL（权限/提问）事件刻意**不经过 isTrackedSession 闸门**。它是服务端权威的阻塞态：
  // 工具调用停在一个没有超时的 Deferred 上，缓存里的那条记录就是用户要点的审批卡，丢掉
  // 就等于把任务永久钉死（sync-registry 的 hasUnansweredHitl 注释已确立过这条原则，但此前
  // 只在 GC 一侧兑现）。而权限等待期 opencode 会发 session.idle，涉事会话恰恰不在路由的
  // 「活跃会话」列表里、不被 track —— 于是形成死循环：不 track 就不收，不收就永远没有理由
  // track。其余事件（transcript/status/delta）丢掉只是少渲染一帧，性质不同，闸门保留。
  //
  // 子智能体跑在独立子会话里，缓存键一律上浮到**根会话** —— 渲染层只读当前选中会话那一个
  // 键，写子会话的键等于没写。请求对象里的 sessionID 保持子会话原值，回复才能落到正确的
  // 会话（跨会话回复现有 API 已支持）。
  if (event.type === "permission.asked") {
    const permission = event.properties as PermissionRequest;
    if (!permission?.id || !permission.sessionID) return;
    const rootSessionId = resolveRootSessionId(workspaceId, permission.sessionID);
    // store 与缓存共用同一键(rootSessionId)，避免子会话 HITL 时侧栏「待确认」
    // 与权限弹窗读不同缓存键导致弹窗不出现（store 写子会话 id、缓存写根会话 id）。
    const receivedAt = Date.now();
    queryClient.setQueryData<PendingPermission[]>(permissionKey(workspaceId, rootSessionId), (current = []) => {
      const existing = current.find((item) => item.id === permission.id);
      const next = withReceivedAt(permission, existing?.receivedAt ?? receivedAt);
      if (existing) {
        return current.map((item) => (item.id === permission.id ? next : item)).sort(sortPermissions);
      }
      return [...current, next].sort(sortPermissions);
    });
    useSessionActivityStore.getState().setWaitingRequest(workspaceId, rootSessionId, "permission", permission.id, true);
    retainHitlSessionTracking(entry, rootSessionId);
    return;
  }

  if (event.type === "permission.replied") {
    const props = (event.properties ?? {}) as { sessionID?: string; requestID?: string };
    if (!props.sessionID || !props.requestID) return;
    const rootSessionId = resolveRootSessionId(workspaceId, props.sessionID);
    useSessionActivityStore.getState().setWaitingRequest(workspaceId, rootSessionId, "permission", props.requestID, false);
    queryClient.setQueryData<PendingPermission[]>(permissionKey(workspaceId, rootSessionId), (current = []) =>
      current.filter((permission) => permission.id !== props.requestID),
    );
    releaseHitlSessionTrackingIfSettled(entry, workspaceId, rootSessionId);
    return;
  }

  if (event.type === "question.asked") {
    const question = event.properties as QuestionRequest;
    if (!question?.id || !question.sessionID) return;
    const rootSessionId = resolveRootSessionId(workspaceId, question.sessionID);
    useSessionActivityStore.getState().setWaitingRequest(workspaceId, rootSessionId, "question", question.id, true);
    const receivedAt = Date.now();
    queryClient.setQueryData<PendingQuestion[]>(questionKey(workspaceId, rootSessionId), (current = []) => {
      const existing = current.find((item) => item.id === question.id);
      const next = questionWithReceivedAt(question, existing?.receivedAt ?? receivedAt);
      if (existing) {
        return current.map((item) => (item.id === question.id ? next : item)).sort(sortQuestions);
      }
      return [...current, next].sort(sortQuestions);
    });
    retainHitlSessionTracking(entry, rootSessionId);
    // 安全网：如果 session.idle 在 question.asked 之前到达并错误地把 run 推进了 finalizing，
    // 此时 waitingQuestionIds 已被填充，run 应回到 running 状态以等待用户回答。
    // 正常流程下（asked → idle）此处 phase 不会是 finalizing，不会触发。
    const recordAfterWait = useSessionActivityStore.getState()
      .recordsByWorkspaceId[workspaceId]?.[rootSessionId];
    if (recordAfterWait?.run.phase === "finalizing") {
      useSessionActivityStore.getState().setRunStatus(workspaceId, rootSessionId, { type: "busy" });
    }
    return;
  }

  if (event.type === "question.replied" || event.type === "question.rejected") {
    const props = (event.properties ?? {}) as { sessionID?: string; requestID?: string };
    if (!props.sessionID || !props.requestID) return;
    const rootSessionId = resolveRootSessionId(workspaceId, props.sessionID);
    useSessionActivityStore.getState().setWaitingRequest(workspaceId, rootSessionId, "question", props.requestID, false);
    queryClient.setQueryData<PendingQuestion[]>(questionKey(workspaceId, rootSessionId), (current = []) =>
      current.filter((question) => question.id !== props.requestID),
    );
    releaseHitlSessionTrackingIfSettled(entry, workspaceId, rootSessionId);
    return;
  }

  if (event.type === "message.removed") {
    const props = (event.properties ?? {}) as { sessionID?: string; messageID?: string };
    if (!props.sessionID || !props.messageID || !isTrackedSession(entry, props.sessionID)) return;
    entry.deltaFlushBuffer = entry.deltaFlushBuffer.filter(item => item.messageId !== props.messageID);
    entry.toolInputDeltaFlushBuffer = entry.toolInputDeltaFlushBuffer.filter(item => item.sessionId !== props.sessionID);
    entry.mafController?.releaseSession(props.sessionID, props.messageID);
    // 合成错误消息挂在出错的那条助手消息名下（`session-error:<id>`）。引擎的
    // 撤销清理（重新发送 = 撤销本轮 + 原样重发）会删掉该轮的助手消息，并广播
    // message.removed；只删同 id 的引擎消息会把卡片留成孤立的「会话失败」——页面
    // 上于是同时出现上一轮与这一轮两张一模一样的报错。卡片与它描述的轮同生共死。
    const derivedErrorId = sessionErrorMessageId(props.messageID);
    const key = transcriptKey(workspaceId, props.sessionID);
    const dropsDerivedError = (queryClient.getQueryData<UIMessage[]>(key) ?? [])
      .some(message => message.id === derivedErrorId);
    queryClient.setQueryData<UIMessage[]>(key, (current = []) =>
      current.filter((message) => message.id !== props.messageID && message.id !== derivedErrorId),
    );
    // 卡片没了，驱动它的会话错误也必须撤：否则没有合成消息时它会退回
    // trailingStatus，挂到上一条助手消息末尾，等于换了个位置继续显示。
    if (dropsDerivedError) {
      useSessionActivityStore.getState().clearError(workspaceId, props.sessionID);
    }
    return;
  }

  if (event.type === "message.updated") {
    const props = (event.properties ?? {}) as {
      info?: {
        id?: string;
        role?: UIMessage["role"] | string;
        sessionID?: string;
        time?: { created?: number; completed?: number };
        parentID?: string;
        finish?: string;
        error?: unknown;
        summary?: boolean;
        tokens?: {
          input?: number;
          output?: number;
          reasoning?: number;
          /** 引擎的缓存桶是嵌套 cache.read/write；消耗口径含这两桶，漏解析即少算。 */
          cache?: { read?: number; write?: number };
        };
        modelID?: string;
        providerID?: string;
      };
    };
    const info = props.info;
    if (!info?.id || !info.sessionID || (info.role !== "user" && info.role !== "assistant" && info.role !== "system")) {
      return;
    }
    const messageId = info.id;
    const messageSessionId = info.sessionID;
    // MobileWork ops metrics: record completed assistant turns (管理者视图).
    recordAssistantTurn(info);
    if (info.role === "user") {
      outputLengthTerminationApplies(entry, info.sessionID, info.id);
      useSessionRecoveryStore.getState().registerRun(workspaceId, info.sessionID, info.id);
      // 引擎会在 run 中段插入 user 消息（auto compaction 的 synthetic 续跑消息），
      // 并以其为后续 assistant 的 parentID。recovery 登记（上一行）已跟随这个最新
      // 身份，run 状态机必须同步跟随，否则完成帧的 parentID 永远匹配不上 generation。
      // 本地发送的 prompt 先走 beginRun，到这里 id 已与 generation 相等，不会误迁移。
      useSessionActivityStore.getState().migrateRunGeneration(workspaceId, info.sessionID, info.id);
    }
    useSessionActivityStore.getState().markMessageRole(workspaceId, info.sessionID, info.id, info.role);
    const outputLength = isOutputLengthAssistantMessage(info);
    const outputLengthFailed = isOutputLengthFailure(info);
    if (outputLengthFailed) {
      const activity = useSessionActivityStore.getState();
      const run = activity.getRun(workspaceId, info.sessionID);
      const activeMatchingRun = run.phase !== "idle"
        && (run.generation === null || info.parentID === undefined || run.generation === info.parentID);
      const alreadyTerminated = entry.outputLengthTerminations.get(info.sessionID)?.assistantMessageId === info.id;
      if (activeMatchingRun && !alreadyTerminated) {
        const presentation = resolveMobileWorkError("outputLength");
        entry.outputLengthTerminations.set(info.sessionID, {
          assistantMessageId: info.id,
          generation: info.parentID ?? run.generation,
        });
        // A managed failure is already terminal on the server. Aborting here
        // could cancel a newer prompt that won the race with this error frame.
        if (!outputLengthRecovery(info)) void abortSessionSafe(syncClient(entry.input), info.sessionID);
        void finishSessionStream(entry, info.sessionID);
        activity.setError(workspaceId, info.sessionID, presentation.description);
        const runStartedAt = takeTaskRunStart(info.sessionID);
        if (runStartedAt !== null) {
          captureAnalyticsEvent("task_run_errored", { duration_ms: Date.now() - runStartedAt });
        }
        console.error("[session-error]", {
          sessionId: info.sessionID,
          code: presentation.code,
          errorId: presentation.id,
          causeCode: presentation.causeCode ?? null,
          diagnosticMessage: "assistant finish=length",
        });
      }
    }
    if (isCompletedAssistantMessage(info)) {
      useSessionActivityStore.getState().markAssistantCompleted(
        workspaceId,
        info.sessionID,
        info.parentID,
      );
      void sessionRunFinalizer.finalize(entry, workspaceId, info.sessionID);
    }
    // summary 完成帧 = 「这次压缩完成了」这个事实本身（见 isCompletedCompactionSummary）。
    // 在这里结束压缩态：「正在整理」的消失与「已整理」标记的出现由同一事件驱动，
    // 两者不会同屏；随后的 compaction.ended / session.compacted 是幂等冗余信号。
    if (isCompletedCompactionSummary(info)) {
      useSessionActivityStore.getState().endCompaction(workspaceId, info.sessionID);
    }
    if (!isTrackedSession(entry, info.sessionID)) return;
    if (isOutputLengthContinuation(info)) return;
    const created = info.time?.created;
    // 引擎消息事实（耗时 / 压缩与输出长度标记 / finish / errorName / token 五桶）
    // 一律由 opencodeMessageMetadata 派生：形状只有一份，实时帧与快照回填同源。
    const metadata = opencodeMessageMetadata(info);
    const next = {
      id: messageId,
      role: info.role,
      ...(metadata ? { metadata } : {}),
      parts: [],
    } satisfies UIMessage;
    queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, messageSessionId), (current = []) => {
      let messages = upsertMessageByChronology(current, next);
      // Legacy/persisted optimistic ids may differ from the stable prompt id.
      // If the real user shell already owns renderable parts (part.updated won
      // the race), message.updated is the second deterministic cleanup point.
      if (info.role === "user") {
        const real = messages.find((message) => message.id === messageId);
        if (real && messageHasRenderableContent(real)) {
          messages = removeOptimisticUserMessages(messages);
        }
      }
      if (outputLength) {
        messages = messages.map((message) => (
          message.id === messageId
            ? { ...message, parts: normalizeOutputLengthToolParts(message.parts) }
            : message
        ));
        if (outputLengthFailed) messages = upsertMessageByChronology(
          messages,
          createSessionErrorUIMessage(messageId, resolveMobileWorkError("outputLength"), { created }),
        );
      }
      return messages;
    });
    abortMafFinalOutput(entry, workspaceId, messageSessionId, messageId);
    return;
  }

  if (event.type === "message.part.updated") {
    const props = (event.properties ?? {}) as { part?: Part };
    const part = props.part;
    if (!part?.sessionID || !part.messageID) return;
    // 权限留痕（L0/L1）：沙箱委派的 edit 与 skill 不走权限通道，只能从工具事实派生。
    // 入参先登记：bash 权限请求的 metadata 为空，判定要用工具事实里的完整命令。
    observeToolPartInput(workspaceId, part);
    observeToolPartForPermissions(workspaceId, part);
    if (part.type === "tool") {
      runPermissionAutoResolveForSession(workspaceId, resolveRootSessionId(workspaceId, part.sessionID));
    }
    if (partHasVisibleAssistantOutput(part)) {
      noteAssistantOutput(workspaceId, part.sessionID, part.messageID);
      perfFirstOutput(workspaceId, part.sessionID, "part.updated");
    }
    // 工具执行状态放在 noteAssistantOutput 之后：首帧可能先创建 watch，再登记
    // 「工具有在跑」，否则长工具会被 T2 当成模型流静默。
    if (part.type === "tool") {
      const runGeneration = useSessionActivityStore.getState().getRun(workspaceId, part.sessionID).generation;
      if (runGeneration) {
        noteModelStreamToolState(workspaceId, part.sessionID, runGeneration, part.callID, part.state.status);
      }
    }
    if (!isTrackedSession(entry, part.sessionID)) return;
    const [rawMapped, ...attachments] = toUIParts(part);
    const outputLengthTermination = entry.outputLengthTerminations.get(part.sessionID);
    const outputLengthMessage = getReactQueryClient()
      .getQueryData<UIMessage[]>(transcriptKey(workspaceId, part.sessionID))
      ?.find((message) => message.id === part.messageID);
    const mapped = rawMapped
      && (outputLengthTermination?.assistantMessageId === part.messageID || isOutputLengthUIMessage(outputLengthMessage))
      ? normalizeOutputLengthToolPart(rawMapped)
      : rawMapped;
    if (!mapped) {
      // v1 pending（空 input）工具帧被 mapper 延迟不渲染，但它是占位卡的
      // 「真实身份宣告」：v2 镜像事件的 assistantMessageID 是 v2 管线自己
      // 生成的 id，与这里的 messageID 不是同一个，started 建立的流式占位
      // 挂在合成消息上。借这个帧（同 callID）把占位迁进真实消息，后续
      // running/completed 才能原位替换，否则消息流出现「真实卡 + 占位卡」。
      if (part.type === "tool" && shouldDeferInProgressTool(part)) {
        const sessionId = part.sessionID;
        const messageId = part.messageID;
        const callId = part.callID;
        queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), (current = []) => {
          const existing = current.find((message) => message.id === messageId);
          const role = existing?.role ?? inferStubRole(current);
          return relocateToolInputPlaceholder(current, messageId, callId, role);
        });
      }
      return;
    }
    const scope = sessionStreamScope(entry, part.sessionID);
    // Drop any deltas for this partID still queued in the rAF flush
    // buffer — they've already been incorporated into `mapped.text`.
    // Without this, the rAF flush would re-append them on top of the
    // cumulative text we just wrote, duplicating bytes mid-stream.
    if (entry.deltaFlushBuffer.length > 0) {
      entry.deltaFlushBuffer = entry.deltaFlushBuffer.filter(
        (item) => item.partId !== part.id,
      );
    }
    queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, part.sessionID), (current = []) => {
      // If we already have this message, keep its role; otherwise infer
      // from the alternation pattern. Only the newly-stubbed case needs
      // the inference — upsertMessageByChronology preserves existing role when the
      // stub's role matches what we'd write anyway, and any subsequent
      // message.updated will overwrite both.
      const existing = current.find((m) => m.id === part.messageID);
      const role = existing?.role ?? inferStubRole(current);
      const withMessage = upsertMessageByChronology(current, { id: part.messageID, role, parts: [] });
      const seededPart = finalOutputRefusalPart(mapped,
        existing?.parts.find(candidate => getPartMetadataId(candidate) === part.id)) ?? mapped;
      const seededPartId = getPartMetadataId(seededPart) ?? part.id;
      // MAF 输出门控：对 assistant 的 text/reasoning，先审后揭示——写入 gate 暂扣后的
      // 可展示文本而非原始累积文本，未审尾巴由 gate 异步审核通过后回写。
      let gatedSeeded = seededPart;
      const isFinalText = (part.type === "text" || part.type === "reasoning") && part.time?.end !== undefined;
      if (
        entry.mafController?.active() &&
        role === "assistant" &&
        (seededPart.type === "text" || seededPart.type === "reasoning")
      ) {
        const reasoning = seededPart.type === "reasoning";
        const held = entry.mafController.handleCumulative(
          part.sessionID!,
          part.messageID!,
          seededPartId,
          reasoning,
          seededPart.text,
          isFinalText || scope.phase !== "open",
        );
        gatedSeeded = { ...seededPart, text: held };
      }
      // F3（流式文本「缩短→恢复」交替闪烁的竞态修复）：part.updated 携带的
      // 服务端 cumulative 文本可能落后于 delta 已追加的文本（帧交错），整体
      // 替换会让用户看到文本缩短、后续帧再长回来。run 进行中且非 MAF 门控时
      // （门控的暂扣揭示本就写较短文本，语义不受此约束），text/reasoning 只
      // 许变长：已有文本更长则保留；文本 part 带结束时间时已是引擎终稿，
      // 必须接受终稿审核的改写；完结/idle 后也以服务端帧为准全量替换。
      if (
        (gatedSeeded.type === "text" || gatedSeeded.type === "reasoning")
        && !entry.mafController?.active()
        && !isFinalText
      ) {
        const localRunStatus = useSessionActivityStore.getState().getStatus(workspaceId, part.sessionID);
        if (localRunStatus === "thinking" || localRunStatus === "responding") {
          const existingPart = withMessage
            .find((message) => message.id === part.messageID)
            ?.parts.find((candidate) =>
              ("toolCallId" in candidate && candidate.toolCallId === seededPartId)
              || getPartMetadataId(candidate) === seededPartId);
          if (
            existingPart
            && (existingPart.type === "text" || existingPart.type === "reasoning")
            && existingPart.type === gatedSeeded.type
            && existingPart.text.length > gatedSeeded.text.length
          ) {
            gatedSeeded = { ...gatedSeeded, text: existingPart.text };
          }
        }
      }
      let next = upsertPart(withMessage, part.messageID, seededPartId, gatedSeeded);
      for (const attachment of attachments) {
        const attachmentId = getPartMetadataId(attachment);
        if (attachmentId) next = upsertPart(next, part.messageID, attachmentId, attachment);
      }
      // v1 权威工具卡落地后，清掉其他消息里同 callID 的流式占位副本——
      // pending 帧若被合并丢弃而没能触发迁移，这里兜底防双卡。
      if (gatedSeeded.type === "dynamic-tool") {
        next = removeToolInputPlaceholderCopies(next, part.messageID, gatedSeeded.toolCallId);
      }
      // 服务端回显的真实用户消息一旦落地可渲染的内容,乐观占位就完成了使命——立刻回收,
      // 避免「占位 + 真实」同时在场造成两条 human message 闪现(此前要等下一次快照才清)。
      // 只在真实用户消息(非占位自身)可渲染时清,防止在真实 part 到达前留出 0 条空档。
      if (role === "user") {
        const realMessage = next.find((message) => message.id === part.messageID);
        if (realMessage && messageHasRenderableContent(realMessage)) {
          next = removeOptimisticUserMessages(next);
        }
      }
      return next;
    });
    abortMafFinalOutput(entry, workspaceId, part.sessionID, part.messageID);
    if (scope.phase === "closed") void finishSessionStream(entry, part.sessionID);
    return;
  }

  if (event.type === "message.part.delta") {
    const props = (event.properties ?? {}) as {
      sessionID?: string;
      messageID?: string;
      partID?: string;
      field?: string;
      delta?: string;
    };
    if (!props.sessionID || !props.messageID || !props.partID || !props.delta) return;
    noteAssistantOutput(workspaceId, props.sessionID, props.messageID, { allowUnknownMessageRole: true });
    if (!isTrackedSession(entry, props.sessionID)) return;
    const scope = sessionStreamScope(entry, props.sessionID);
    if (scope.phase !== "open") return;
    perfFirstOutput(workspaceId, props.sessionID, "part.delta");
    // MAF 输出门控接管时，delta 不得走快路径自揭示——原始 token 不能抢在审核前上屏。
    // delta 改喂门控累积送审（part.updated 只在 text-start/end 发布，撑不起流式揭示），
    // 揭示由 gate 审核通过后回写。门控不管的（开关关/会话不该审/类别未纳入）返回
    // false，照走原逐字节快路径。
    if (entry.mafController?.handleDelta(props.sessionID, props.partID, props.delta)) return;
    // field 对文本和思考都可能为 text；合帧时以已声明 part 的类型为准。
    // 尚未声明的 part 等待权威累计帧，不留无人消费的原文。
    entry.deltaFlushBuffer.push({
      scope,
      sessionId: props.sessionID!,
      messageId: props.messageID!,
      partId: props.partID!,
      reasoning: false,
      delta: props.delta!,
    });
    scheduleDeltaFlush(entry, workspaceId);
    return;
  }

  if (event.type === "session.idle") {
    const props = (event.properties ?? {}) as { sessionID?: string };
    if (!props.sessionID) return;
    // 引擎在 HITL 等待（权限确认 / 用户提问）期间会主动上报 session.idle，
    // 但某些引擎版本下 question.asked / permission.asked 事件在 idle 之后才到达
    // （与权限路径的 asked → idle 顺序相反）。直接处理 idle 会在 waitingQuestionIds/
    // waitingPermissionIds 尚未被填充时误判 run 已完成。
    //
    // 通过 queueMicrotask 延迟 idle 处理，让同一批次内紧随其后的 HITL asked 事件先被处理，
    // 待 waitingQuestionIds / waitingPermissionIds 与 react-query 缓存都被填充后，
    // 再检查 hasUnansweredHitl 确认是否为真正的 run 完成。
    const sessionId = props.sessionID;
    const scope = sessionStreamScope(entry, sessionId);
    queueMicrotask(() => {
      if (entry.disposed || !scope.active
        || useSessionActivityStore.getState().getRun(workspaceId, sessionId).generation !== scope.generation) return;
      if (hasUnansweredHitl(workspaceId, sessionId)) {
        // HITL 请求已到达：此 idle 是合法暂停而非 run 结束，跳过 idle 处理。
        // question.asked / permission.asked 处理已设置 waiting*Ids，UI 会显示 waiting 态。
        return;
      }
      useSessionActivityStore.getState().setRunStatus(workspaceId, sessionId, idleStatus);
      void sessionRunFinalizer.finalize(entry, workspaceId, sessionId);
    });
    return;
  }
}

function scheduleDeltaFlush(entry: SyncEntry, workspaceId: string) {
  if (entry.disposed || entry.cancelDeltaFlush) return;
  let active = true;
  let frame: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    active = false;
    if (frame !== undefined) window.cancelAnimationFrame?.(frame);
    if (timer !== undefined) clearTimeout(timer);
  };
  const run = () => {
    if (!active || entry.disposed) return;
    cancelDeltaFlush(entry);
    if (entry.deltaFlushBuffer.length) flushDeltas(entry, workspaceId);
    if (entry.toolInputDeltaFlushBuffer.length) flushToolInputDeltas(entry, workspaceId);
  };
  entry.cancelDeltaFlush = cancel;
  entry.flushDeltasNow = run;
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    frame = window.requestAnimationFrame(run);
  }
  // 与 rAF 同时保留兜底，覆盖排帧后切入后台导致 rAF 暂停的窗口；先执行者取消另一方。
  if (typeof window === "undefined") queueMicrotask(run);
  else timer = setTimeout(run, 50);
}

function flushToolInputDeltas(entry: SyncEntry, workspaceId: string) {
  const queryClient = getReactQueryClient();
  const items = entry.toolInputDeltaFlushBuffer.filter(item => item.scope.active
    && isTrackedSession(entry, item.sessionId) && sessionStreamScope(entry, item.sessionId) === item.scope);
  entry.toolInputDeltaFlushBuffer = [];

  // Group by session id so each transcript cache is touched at most once
  // per flush.
  const bySession = new Map<string, PendingToolInputDelta[]>();
  for (const item of items) {
    const bucket = bySession.get(item.sessionId);
    if (bucket) bucket.push(item);
    else bySession.set(item.sessionId, [item]);
  }

  for (const [sessionId, sessionItems] of bySession) {
    // 同一 callID 的增量合并成一次追加。
    const byCall = new Map<string, string>();
    for (const item of sessionItems) {
      byCall.set(item.callId, (byCall.get(item.callId) ?? "") + item.delta);
    }
    queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), (current = []) => {
      let next = current;
      for (const [callId, text] of byCall) {
        next = appendToolInputDelta(next, callId, text);
      }
      return next;
    });
  }
}

function flushDeltas(entry: SyncEntry, workspaceId: string) {
  const queryClient = getReactQueryClient();
  const pending = coalescePendingDeltas(entry.deltaFlushBuffer.filter(item => item.scope.active
    && isTrackedSession(entry, item.sessionId) && sessionStreamScope(entry, item.sessionId) === item.scope));
  entry.deltaFlushBuffer = [];

  // Group by session id so each transcript cache is touched at most once
  // per flush.
  const bySession = new Map<string, PendingDelta[]>();
  for (const item of pending) {
    const bucket = bySession.get(item.sessionId);
    if (bucket) bucket.push(item);
    else bySession.set(item.sessionId, [item]);
  }

  for (const [sessionId, items] of bySession) {
    queryClient.setQueryData<UIMessage[]>(
      transcriptKey(workspaceId, sessionId),
      (current = []) => {
        let next = current;
        const nextById = new Map(next.map((message) => [message.id, message]));
        for (const item of items) {
          // 声明前既不知道 part 类型，也不消费原文；等待权威 part.updated 恢复。
          const ownerMessage = nextById.get(item.messageId);
          const ownerPartsById = new Map(
            (ownerMessage?.parts ?? []).flatMap((part) => {
              const id = part.type === "dynamic-tool" ? part.toolCallId : getPartMetadataId(part);
              return id ? [[id, part] as const] : [];
            }),
          );
          const ownerPart = ownerPartsById.get(item.partId);

          if (!ownerPart) continue;

          const reasoning = ownerPart.type === "reasoning";
          next = appendDelta(next, item.messageId, item.partId, item.delta, reasoning);
        }
        return next;
      },
    );
  }
}
