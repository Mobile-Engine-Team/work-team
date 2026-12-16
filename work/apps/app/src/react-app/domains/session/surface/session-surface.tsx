import { assertManualCompactionAllowed, CompactionValidationError } from "../usage/manual-compaction-validation";
import { captureIdentityGuard, executionIdentitySignal } from "@/app/lib/execution-identity";
import { isCompactCommand } from "./composer/slash-command";
import { contextUsageRefreshKey } from "../usage/context-usage-view";
import { ContextUsageIndicator } from "../usage/context-usage-indicator";
/** @jsxImportSource react */
import { ensureLingxiAuthorizedForSend, LingxiSendAbortedError } from "@/react-app/domains/knowledge/lingxi-auth-gate";
import { claimComposerPayload, restoreComposerPayload } from "./composer/claim-composer-payload";
import { getActiveSendAttempt } from "./composer/send-attempt-store";
import { isComposerEnhancing } from "./composer/prompt-enhancement-state";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { UIMessage } from "ai";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "@/components/ui/sonner";

import { captureAnalyticsEvent } from "@/app/lib/analytics";
import { t } from "@/i18n";
import { transientRequestRetry } from "@/react-app/infra/query-client";
import { serverCapabilitiesQueryKey } from "./server-capabilities-query";
import type {
  OpenworkServerClient,
  OpenworkSessionSnapshot,
} from "@/app/lib/openwork-server";
import type {
  ComposerAttachment,
  ComposerDraft,
  ModelRef,
  PendingPermission,
  PendingQuestion,
  SkillCard,
  TodoItem,
} from "@/app/types";
import type { WorkspaceModelReadinessSnapshot } from "@/react-app/domains/connections/workspace-model-readiness";
import {
  publishInspectorSlice,
  recordInspectorEvent,
} from "@/react-app/shell/app-inspector";
import { useControlAction, type OpenworkControlAction } from "@/react-app/shell/control/control-provider";
import { ReactSessionComposer } from "./composer/composer";
import type { PermissionMode } from "./composer/permission-picker";
import { buildComposerAttachments } from "./composer/attachments";
import { buildComposerDraft } from "./composer/build-draft";
import { encodeComposerMentionValue } from "./composer/mention-encoding";
import {
  quoteArtifactFileMatched,
  quoteArtifactToComposer,
  quoteFileToComposer,
  revealArtifactInFolder,
  saveArtifactAs,
  type ArtifactSaveInput,
} from "@/react-app/domains/session/artifacts/artifact-actions";
import { resolveWorkspaceFileAbsolutePathCached } from "@/react-app/domains/session/artifacts/workspace-file-path";
import { isElectronRuntime } from "@/app/utils";
import { DevProfiler } from "@/react-app/shell/dev-profiler";
import { PaperGrainGradient } from "@openwork/ui/react";
import { useShellConfig } from "@/react-app/shell/shell-config";
import { useReactRenderWatchdog } from "@/react-app/shell/react-render-watchdog";
import { motion } from "motion/react";
import { SessionDebugPanel } from "./debug-panel";
import { runKeyedSingleFlight } from "./keyed-single-flight";
import { resolveDrainWait } from "./drain-wait";
import { canDrainQueuedDraft, drainQueuedDraft } from "./drain-queued-draft";
import { sleep } from "@/app/lib/backoff";
import { canShowNewTaskWelcome, selectSessionContentPhase, type SnapshotPhase } from "./session-content-phase";
import { resolveRenderedSessionSnapshot } from "./session-render-state";
import { SessionContentNotice } from "./session-content-notice";
import { messageToReadableText } from "./session-egress-text";
import { useSessionRuntimeState } from "./session-runtime-state";
import { useLocal } from "@/react-app/kernel/local-provider";
import { deriveSessionRenderModel } from "@/react-app/domains/session/sync/transition-controller";
import { useSessionScrollController } from "./scroll-controller";
import { SessionScrollOverlay } from "./scroll-overlay";
import { snapshotRevertMessageId } from "../sync/session-sync";
import { useTranscriptHistoryBackfill } from "./use-transcript-history-backfill";
import {
  selectSessionCanScroll,
  selectSessionIsStickyBottom,
  useSessionScrollStore,
} from "./scroll-store";
import { SessionTranscriptSkeleton } from "./session-transcript-skeleton";
import { getSessionActivityStatusLabel, resolveAssistantActivityIndicatorStatus, isBusySessionActivityStatus, useSessionActivityStore, type SessionActivityStatus } from "@/react-app/domains/session/status/session-activity-store";
import { usePresentedSessionActivity } from "@/react-app/domains/session/status/session-activity-presentation";
import { PermissionApprovalPanel } from "@/react-app/domains/session/chat/permission-approval-modal";
import type { PermissionDecision } from "@/react-app/domains/session/permission-decision";
import { NetworkDiagnosticsDialog } from "@/react-app/domains/session/chat/network-diagnostics-dialog";
import { isNetworkDiagnosticsEnabled } from "@/react-app/kernel/mock-flags";
import { FailureModelPicker, type FailurePickerAnchorRect } from "@/react-app/domains/session/chat/failure-model-picker";
import { SessionFailureCard, SessionFailureText } from "@/react-app/domains/session/chat/session-failure-card";
import { presentationFailureRecord } from "@/react-app/domains/session/errors/session-failure";
import {
  dismissSessionFailureCard,
  selectSessionFailureCardDismissed,
  SESSION_FAILURE_CARD_SESSION_KEY,
  useSessionFailureCardDismissalStore,
} from "@/react-app/domains/session/status/session-failure-card-dismissal-store";
import { createMobileWorkTraceId } from "@openwork/types/error-diagnostics";
import { SESSION_CONTINUATION_TEXT, SESSION_PERMISSION_WAIT_TIMEOUT_MS, type SessionFailureAction } from "@openwork/types/session-failure";
import { markSessionAbortReason } from "@/react-app/domains/session/status/session-abort-reason";
import { QuestionPanel } from "@/react-app/domains/session/modals/question-modal";
import { SessionInterruptedCard, SessionRecoveryBar } from "@/react-app/domains/session/status/session-recovery-bar";
import { MafConnectionBar } from "@/react-app/domains/session/status/maf-connection-bar";
import { ensureTokenBalanceAllowsSend } from "@/react-app/domains/session/status/token-quota-preflight";
import { TokenQuotaBar } from "@/react-app/domains/session/status/token-quota-bar";
import {
  dismissInterruptedSessionRecovery,
  getSessionRecovery,
  isSessionRecoveryHaltedRun,
  useSessionRecoveryStore,
} from "@/react-app/domains/session/status/session-recovery-store";
import {
  disableMafForSession,
  endMafPausedTask,
  forceRetryWorkspaceSessionRecovery,
  reconnectWorkspaceMaf,
  retryWorkspaceSessionRecovery,
  revertLastUserTurnForResend,
  stopWorkspaceSessionRecovery,
  terminateWorkspaceSessionRun,
} from "@/react-app/domains/session/sync/session-sync";
import { createPromptMessageId } from "@/react-app/domains/session/sync/prompt-request-id";
import { terminateToolAndContinue } from "@/react-app/domains/session/sync/retry-policy";
import { extractAttachmentFilePaths } from "@/react-app/domains/session/sync/prompt-attachment-parts";
import { perfSendStart } from "@/react-app/domains/session/sync/perf-trace";
import { isWorkspaceMentionPath } from "@/react-app/domains/session/workspace-mention-files";
import { QueuedMessagesPanel } from "@/react-app/domains/session/modals/queued-messages-panel";
import { resultFilePreviewUrl } from "@/react-app/domains/session/artifacts/file-preview";
import {
  deriveOpenTargets,
  fileTargetFromCatalogPath,
  mergeResolvedDeliverableOpenTargets,
  resolveCollectibleTargetByPath,
  resultFilePathsFromOpenTargets,
  selectWorkbenchDeliverableTargets,
  type OpenTarget,
  type OpenTargetsSnapshot,
} from "@/react-app/domains/session/artifacts/open-target";
import { withDeliverableCards } from "@/react-app/domains/session/artifacts/deliverable-cards";
import { usePanelTabStore } from "@/react-app/domains/session/panel/panel-tab-store";
import { useConnectorRegistry, type ConnectorWithStatus } from "@/react-app/domains/connectors/use-connector-registry";
import type { CatalogEntry as InternalCatalogEntry } from "@/react-app/domains/experts/tabs-connectors";
import { useAccountId } from "@/react-app/domains/auth/auth-provider";
import { resolveAutomationSessionConfig } from "@/react-app/domains/automation/session-config";
import { automationTaskToolsFor, rememberAutomationTaskTools } from "@/react-app/domains/automation/session-display";
import type { SessionSkillDisplayState } from "@/react-app/domains/shared/skill-display-names";
import {
  fetchSessionSkillDisplayState,
  overlaySyntheticSkillCard,
  refreshSessionSkillDisplayState,
  skillDisplayStateQueryKey,
} from "@/react-app/domains/shared/skill-display-query";
import {
  invalidateSkillApplicationState,
  useSkillApplicationState,
} from "@/react-app/domains/shared/skill-application-query";
import { requestEngineReload } from "@/react-app/kernel/engine-reload";
import { openIssueFeedbackReport } from "@/react-app/domains/settings/mobilework/components/issue-feedback-host";
import { openHelpFeedback } from "@/react-app/domains/settings/mobilework/lib/portal-links";
import { sandboxFaultText } from "@/react-app/domains/shared/sandbox-status";
import { SandboxFaultCard } from "@/react-app/domains/session/sandbox-fault-card";
import { useSandboxControls } from "@/react-app/domains/session/sandbox-provider";
import {
  MobileWorkPresentationError,
  resolveMobileWorkError,
  type MobileWorkError,
} from "@/react-app/domains/shared/errors/mobilework-error";
import { resolveSessionSubmissionError } from "@/react-app/domains/session/errors/session-error-classifier";
import { SubsessionPills } from "@/react-app/domains/session/subagent/subsession-pills";
import {
  ACTIVE_LEAD_AGENT_EVENT,
  getSessionActiveLeadAgent,
  peekPendingExpertPreset,
} from "@/react-app/domains/experts/expert-handoff";
import { seedAutomationSessionExpertDisplay } from "@/react-app/domains/automation/expert-binding";
import { listPresetTeams, type PresetTeam } from "@/react-app/domains/auth/mobilework-client";
import {
  aggregateSubagents,
  collectSessionTaskParts,
  type SubagentItem,
  type SubagentStatus,
} from "@/react-app/domains/session/subagent/subagent-aggregate";
import {
  clearOptimisticUserMessage,
  seedOptimisticUserMessage,
  seedSessionState,
  trackWorkspaceSessionSyncByWorkspace,
} from "@/react-app/domains/session/sync/session-sync";
import {
  getComposerAttachments,
  getComposerDraft,
  getComposerMentions,
  getComposerPasteParts,
  getComposerSelectedToolIds,
  getComposerHasLinkedTools,
  getComposerSelectedKnowledgeBaseIds,
  type ComposerPastePart,
  type ComposerToolState,
  useComposerStateStore,
} from "./composer-state-store";
import {
  getMafConnectionPhase,
  mafConnectionKey,
  useMafConnectionStore,
} from "@/react-app/domains/session/maf/maf-connection-store";
import {
  canResumeQueuedIntervention,
  resolveSessionStopDecision,
  shouldBlockQueueDrainForIntervention,
  type PendingQueuedIntervention,
} from "./queued-intervention";
import type { QueuedDraftEntry } from "./queued-drafts";
import {
  getSessionQueue,
  sessionQueueKey,
  takeQueueHead,
  takeQueuedDraft,
  useSessionQueueStore,
} from "./session-queue-store";
import { MessageList } from "@/components/chat/message-list";
import {
  MessageListProvider,
  type DispatchAction,
  type ExpertProposalBridge,
} from "@/components/chat/message-list-provider";
import { OpenTargetProvider } from "@/lib/target-provider";
import { computeTodoStep, TodoStepPill } from "./todo-step-pill";

/** 子会话只读视图：revert/fork 在主会话语义下无意义，故为空操作。 */
const noopMessageAction = (_messageId: string): void => {};

/**
 * 步骤条叠在子会话胶囊行上方时的 `bottom` 偏移。
 * 胶囊行约 42px + 行上下留白 ≈ 55px，需与 SubsessionPills 高度同步调整。
 */
const TODO_STEP_PILL_ABOVE_SUBSESSION_BOTTOM_PX = 55;

function withRemoteFileTargets(resolvedTargets: OpenTarget[], requestedTargets: OpenTarget[]): OpenTarget[] {
  const byId = new Map(resolvedTargets.map((target) => [target.id, target]));
  for (const target of requestedTargets) {
    if (target.kind !== "file" || !resultFilePreviewUrl(target.value)) continue;
    const resolved = byId.get(target.id);
    byId.set(target.id, { ...target, ...resolved, exists: true });
  }
  return Array.from(byId.values());
}

/**
 * 子任务状态条：优先反映子会话的**实时活动**（运行/思考/输出 → 转圈 spinner），
 * 静止时回退到子智能体的终态（已完成/失败/等待）。避免「明明跑完了还显示运行中」
 * 和「明明在跑却看不出进度」两种情况。
 */
function subTaskBarMeta(
  streaming: boolean,
  activity: SessionActivityStatus,
  status: SubagentStatus | undefined,
): { label: string; dot: string; spinning: boolean } {
  if (streaming) {
    const label =
      activity === "thinking"
        ? "子任务思考中…"
        : activity === "responding"
          ? "子任务输出中…"
          : activity === "compacting"
            ? "子任务整理中…"
            : "子任务运行中…";
    return { label, dot: "bg-amber-9", spinning: true };
  }
  switch (status) {
    case "completed":
      return { label: "子任务已完成", dot: "bg-green-9", spinning: false };
    case "error":
      return { label: "子任务执行失败", dot: "bg-red-9", spinning: false };
    case "pending":
      return { label: "子任务等待中", dot: "bg-dls-border", spinning: false };
    case "running":
      return { label: "子任务运行中…", dot: "bg-amber-9", spinning: true };
    default:
      return { label: "查看子任务", dot: "bg-dls-border", spinning: false };
  }
}
const DEFAULT_COMPOSER_CONTROL_TEXT = "Help me outline the next MobileWork task.";
/** 队列 drain 等待 run 结算的轮询间隔（原 300ms 裸轮询，改走 backoff 的 sleep 原语）。 */
const DRAIN_POLL_INTERVAL_MS = 300;

type SessionError = {
  presentation: MobileWorkError;
  kind?: "model-not-found" | "generic";
  /** For model-not-found: the model that failed. */
  failedModel?: { providerID: string; modelID: string };
  /** For model-not-found: suggested replacements from the backend. */
  suggestions?: Array<{ providerID: string; modelID: string }>;
};

export type SessionSurfaceProps = {
  client: OpenworkServerClient;
  workspaceId: string;
  serverWorkspaceId: string;
  /** Route-level workspace id (keeps the rem_ prefix used by UI bindings). */
  activeLeadWorkspaceId: string;
  workspaceRoot: string;
  sessionId: string;
  developerMode: boolean;
  modelLabel: string;
  modelPickerOpen: boolean;
  modelUnavailable?: boolean;
  modelPreparing?: boolean;
  modelReadiness?: WorkspaceModelReadinessSnapshot;
  onModelReadinessRetry?: () => void;
  onModelReadinessResolve?: () => void;
  modelReadinessResolveLabel?: string;
  selectedModel: ModelRef;
  allowAutoModel: boolean;
  onModelPickerOpenChange: (open: boolean) => void;
  /** 行为档位下拉展开：宿主据此触发一次运行时模型读回（见 composer 同名 prop）。 */
  onModelBehaviorOpenChange?: (open: boolean) => void;
  onModelChange: (model: ModelRef) => void;
  onSessionModelSnapshot: (model: ModelRef) => void;
  onSessionAgentTranscript: (messages: UIMessage[]) => void;
  onSendDraft: (draft: ComposerDraft, sessionId: string) => void;
  onDraftChange: (draft: ComposerDraft) => void;
  attachmentsEnabled: boolean;
  attachmentsDisabledReason: string | null;
  modelVariantLabel: string;
  modelVariant: string | null;
  modelBehaviorOptions?: { value: string | null; label: string }[];
  onModelVariantChange: (value: string | null) => void;
  agentLabel: string;
  selectedAgent: string | null;
  listAgents: () => Promise<import("@opencode-ai/sdk/v2/client").Agent[]>;
  onSelectAgent: (agent: string | null) => void;
  listCommands: () => Promise<import("@/app/types").SlashCommandOption[]>;
  /**
   * 会话级合成技能卡片（专家管理者入口）的实时读取。渲染期叠加到共享
   * 技能显示状态之上，不进 React Query 缓存（缓存按工作区+账号共享，
   * 合成卡片按会话绑定存在，入缓存会跨会话泄漏）。
   */
  getSyntheticSkillCard?: () => SkillCard | null;
  recentFiles: string[];
  searchFiles: (query: string) => Promise<string[]>;
  isRemoteWorkspace: boolean;
  isSandboxWorkspace: boolean;
  todos?: TodoItem[];
  activePermission?: PendingPermission | null;
  /** 当前卡的判定结果（等级/影响/可恢复性）；与沙箱审批做跨通道优先级比较。 */
  activePermissionDecision?: PermissionDecision | null;
  permissionReplyBusy?: boolean;
  respondPermission?: (requestID: string, reply: "once" | "reject" | "type") => void;
  /** 权限弹窗「开启完全访问权限」按钮回调:切到 full 档 + 清当前 pending。 */
  onEnableFullAccess?: (sessionId?: string) => void;
  /**
   * 当前 session 的权限档位（读回自 `Session.permission`）与切档回调 —— 切档由
   * 上层写入引擎（`session.update`），此处仅透传给 composer 工具栏。
   */
  permissionMode: PermissionMode;
  onPermissionModeChange: (next: PermissionMode) => void;
  /**
   * 会话内切选知识库后持久化到 `Session.metadata`（kn_id）—— 与切权限档位同构：
   * 此处只上报切换后的最新 id 集合，写入引擎由上层完成；草稿 scope（无会话）
   * 由实现方忽略。
   */
  persistKnowledgeSelection?: (sessionId: string, knowledgeBaseIds: string[]) => void;
  activeQuestion?: PendingQuestion | null;
  questionReplyBusy?: boolean;
  respondQuestion?: (requestID: string, answers: string[][]) => void;
  safeStringify?: (value: unknown) => string;
  onChangeModel?: (model: { providerID: string; modelID: string }) => void;
  onUploadInboxFiles?: ((files: File[], options?: { notify?: boolean }) => void | Promise<unknown>) | null;
  providerConnectedCount?: number;
  onOpenSettingsSection?: ((section: "commands" | "skills" | "mcps" | "plugins" | "providers" | "models") => void) | undefined;
  /** 专家修改提案的读取与确认；卡片挂在消息流里那次工具调用的位置。 */
  expertProposal?: ExpertProposalBridge;
  onRevertToMessage?: (messageId: string, sessionId: string) => void;
  onForkAtMessage?: (messageId: string, sessionId: string) => void;
  onOpenTarget?: (target: OpenTarget, options?: { auto?: boolean }, sessionId?: string) => void;
  /** Toggle a connector on/off from the picker dialog. */
  onToggleConnector?: (connector: ConnectorWithStatus, next: boolean) => void;
  /** Navigate to the connector config page (/experts/connectors). */
  onNavigateToConnectors?: () => void;
  /** Navigate to the experts catalog (/experts) — 模式下拉「召唤其他专家」。 */
  onNavigateToExperts?: () => void;
  /** Navigate to 我的专家 (/experts/my) — 输入框浮层「召唤个人专家」。 */
  onNavigateToMyExperts?: () => void;
  /** 对话内搜索关键词 */
  searchQuery?: string;
  /** Exposes rendered messages to the session header's history-question control. */
  onRenderedMessagesChange?: (messages: UIMessage[]) => void;
  /** 右栏展开时中间栏变窄：左右 24px，不再套 862 上限。 */
  sidePanelOpen?: boolean;
};

function statusLabel(snapshot: OpenworkSessionSnapshot | undefined, busy: boolean) {
  if (busy) return "Running...";
  if (snapshot?.status.type === "busy") return "Running...";
  if (snapshot?.status.type === "retry") return `Retrying: ${snapshot.status.message}`;
  return "Ready";
}

function controlTextArgument(args: unknown) {
  if (typeof args === "string") return args;
  if (args && typeof args === "object" && "text" in args) {
    const text = (args as { text?: unknown }).text;
    if (typeof text === "string") return text;
  }
  return DEFAULT_COMPOSER_CONTROL_TEXT;
}

const waitForControl = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

function AssistantWaitingCard({ label = t("session.assistant_thinking") }: { label?: string }) {
  return (
    <div className="flex justify-start" role="status" aria-live="polite">
      <div className="inline-flex items-center gap-1.5 px-1 py-1 text-[12px] text-dls-secondary">
        <div style={{ width: 20, height: 20, borderRadius: "50%", overflow: "hidden" }}>
          <PaperGrainGradient
            speed={12}
            softness={0.1}
            intensity={1}
            noise={0.05}
            shape="sphere"
            colors={["#818cf8", "#fb7185", "#fbbf24", "#34d399"]}
            colorBack="#ffffff00"
            style={{ backgroundColor: "#818cf8", width: "100%", height: "100%", borderRadius: "50%" }}
          />
        </div>
        <span>{label}</span>
      </div>
    </div>
  );
}

/** 发送/停止失败的展示身份也要有稳定追踪编号：卡片「查看详情」里可复制。 */
function withSessionTrace(presentation: MobileWorkError): MobileWorkError {
  return presentation.traceId
    ? presentation
    : { ...presentation, traceId: createMobileWorkTraceId("session") };
}

function parseSessionError(thrown: unknown): SessionError {
  if (thrown instanceof MobileWorkPresentationError) {
    return { presentation: withSessionTrace(thrown.presentation) };
  }
  const raw = thrown instanceof Error ? thrown.message : String(thrown);
  // Try to detect ProviderModelNotFoundError from the SDK error shape.
  // The error message may be a JSON string from our serializer in session-route.
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.name === "ProviderModelNotFoundError" && parsed?.data) {
      const { providerID, modelID, suggestions } = parsed.data;
      return {
        presentation: withSessionTrace(resolveSessionSubmissionError(thrown)),
        kind: "model-not-found",
        failedModel: { providerID, modelID },
        suggestions: Array.isArray(suggestions) ? suggestions : [],
      };
    }
  } catch {
    // Not JSON — fall through to plain message
  }
  // Check if the raw string mentions model-not-found patterns
  if (/ProviderModelNotFoundError/i.test(raw) || /model.*not found/i.test(raw)) {
    console.warn("[session] model unavailable", raw);
    return { presentation: withSessionTrace(resolveSessionSubmissionError(thrown)), kind: "model-not-found" };
  }
  if (raw) console.warn("[session] send failed", raw);
  return {
    presentation: withSessionTrace(resolveSessionSubmissionError(thrown)),
  };
}

function SessionErrorCard({ error, onDismiss, onChangeModel, onFailureAction, actionsDisabled, reportSession }: {
  error: SessionError;
  onDismiss: () => void;
  onChangeModel?: (model: { providerID: string; modelID: string }) => void;
  onFailureAction?: (action: SessionFailureAction, anchor?: HTMLElement | null, cardKey?: string) => void;
  actionsDisabled?: boolean;
  /** 一键上报的会话上下文（带该会话对话日志）；缺省 null。 */
  reportSession?: { workspaceId: string; sessionId: string } | null;
}) {
  const record = presentationFailureRecord(error.presentation);
  // 点过可能消除错误的动作后，这张卡同样收起成一行文字（单卡槽规则见 planSessionFailureSlot）。
  const dismissed = useSessionFailureCardDismissalStore((state) => (
    reportSession
      ? selectSessionFailureCardDismissed(
          state,
          reportSession.workspaceId,
          reportSession.sessionId,
          null,
        )
      : false
  ));
  if (dismissed) {
    return (
      <div className="mx-auto max-w-[720px] px-3 py-3 sm:px-5">
        <SessionFailureText record={record} />
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-[720px] px-3 py-3 sm:px-5">
      <SessionFailureCard
        record={record}
        onAction={onFailureAction}
        actionsDisabled={actionsDisabled}
        onDismiss={onDismiss}
        session={reportSession}
      />
      {error.kind === "model-not-found" ? (
        <div className="mt-2 flex flex-wrap gap-2">
          {error.suggestions && error.suggestions.length > 0 ? (
            error.suggestions.map((s) => (
              <button
                key={`${s.providerID}/${s.modelID}`}
                type="button"
                className="rounded-full border border-dls-border bg-dls-surface px-3 py-1.5 text-xs font-medium text-dls-text transition-colors hover:bg-dls-hover"
                onClick={() => {
                  onChangeModel?.(s);
                  onDismiss();
                }}
              >
                {t("session.error_use_suggested_model", { providerID: s.providerID, modelID: s.modelID })}
              </button>
            ))
          ) : null}
          <p className="w-full text-xs leading-5 text-[var(--mw-gray-3)]">
            {t("session.model_change_next_turn_hint")}
          </p>
        </div>
      ) : null}
    </div>
  );
}

function revokeAttachmentPreview(attachment: { previewUrl?: string | undefined }) {
  if (!attachment.previewUrl) return;
  URL.revokeObjectURL(attachment.previewUrl);
}

/** 稳定引用的空队列：让 store selector 在无排队时不产生新数组、不触发重渲染。 */
const EMPTY_QUEUED_DRAFTS: QueuedDraftEntry[] = [];

/** 稳定引用的空集合：查询缓存未命中时兜底，不产生新引用、不触发下游 memo 重算。 */
const EMPTY_PRESET_TEAMS: PresetTeam[] = [];
const EMPTY_SKILL_DISPLAY_STATE: SessionSkillDisplayState = { skills: [], displayNames: {}, pickerSkills: [] };
// 自动化任务「把任务配置带到会话页」的执行记录：会话页在冷启动/运行时恢复时会短暂挂载又卸载，
// 异步解析回来时组件可能已卸载；这里按 workspace::session 去重，保证每个会话只补一次。
const automationSeededSessions = new Set<string>();

/** 右栏关闭：容器 119023 左右各 160，内容最宽 862。 */
const SESSION_COLUMN_INSET_CLOSED = "px-[160px]";
const SESSION_COLUMN_FRAME_CLOSED = "mx-auto w-full max-w-[862px]";
const SESSION_PILLS_FRAME_CLOSED = "relative mx-auto max-w-[862px]";
/** 右栏展开：左右各 24；内容仍封顶 862 居中，避免贴满分割线显得被挤扁。 */
const SESSION_COLUMN_INSET_OPEN = "px-[24px]";
const SESSION_COLUMN_FRAME_OPEN = "mx-auto w-full max-w-[862px]";
const SESSION_PILLS_FRAME_OPEN = "relative mx-auto max-w-[862px]";
/**
 * 消息区：真实滚动 + `scrollbar-gutter: stable`，预留经典滚动条槽，862 框不因出现/消失滚动条左右跳。
 *
 * 不得套在会话框（composer）外包上：`overflow-y-auto` / `overflow-x-hidden` 会形成裁切盒，
 * 工具栏向上浮层（专家/技能/`absolute bottom-full`）会被切掉上沿（1333ead590 回归）。
 * 会话框侧保持 overflow 可见；非 overlay 滚动条下可能与消息列有半槽对齐差，优先保证浮层完整。
 */
const SESSION_SCROLLBAR_GUTTER_ALIGN =
  "overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable]";

/**
 * 首屏快照窗口：只拉最新一窗。当这一窗被可展示过滤清空时，由
 * useTranscriptHistoryBackfill 用「有界窗口扩展」补全更早历史（服务端真分页端点
 * 已随 legacy opencode DB 移除）；快照条数不足该值说明整段可见历史已在缓存里。
 */
const SESSION_SNAPSHOT_PAGE_SIZE = 140;

export function SessionSurface(props: SessionSurfaceProps) {
  const local = useLocal();
  const accountId = useAccountId();
  const { config: shellConfig } = useShellConfig();
  // 沙箱异常卡片的状态与动作来自 SandboxProvider（沙箱状态唯一查询处）。
  const sandbox = useSandboxControls();
  const sandboxFault = sandbox?.fault ?? null;
  // 沙箱审批面板与提问、权限面板同处输入条上方的面板堆栈（SandboxProvider 提供节点，位置在这里决定）。
  const sandboxApprovalPanel = sandbox?.approvalPanel ?? null;
  // 跨通道单确认框（SRS 4.1.5）：沙箱审批按 L3 计（写外部目录/黑名单命中才会出卡），
  // 因此优先于 L2 权限卡；权限卡是 L3 时反过来盖住沙箱面板（同等级固定由权限通道
  // 先显示，权限队列自身保证稳定激活）。两个通道都不会因此丢掉待批状态。
  const sandboxPanelWins =
    Boolean(sandboxApprovalPanel) &&
    (!props.activePermission || props.activePermissionDecision?.level === "L2");
  // 提问面板不参与风险队列，但同一时刻也只显示一个面板：有权限卡或沙箱审批在前时，
  // 提问排队等待（它的回答不阻塞风险确认）。

  // Workspace-scoped connector registry: each workspace keeps its own connector
  // connection state; the composer tool picker toggles it via the callbacks below (#15).
  const { overrides: connectorOverrides, setKey: setConnectorKey } = useConnectorRegistry(props.workspaceId);

  // 内部连接器（暂无 MCP 服务）：连接状态仅在 workspace 级 registry 本地记录，
  // 与专家工作区「工具」页 (tabs-connectors) 的内部连接行为保持一致。
  const handleToggleInternalConnector = useCallback(
    (entry: InternalCatalogEntry, next: boolean) => {
      void setConnectorKey(entry.id, {
        ...connectorOverrides[entry.id],
        connected: next,
        lifecycleState: next ? "connected" : "disconnected",
      });
      toast.success(next ? `已连接: ${entry.name}` : `已断开: ${entry.name}`);
    },
    [connectorOverrides, setConnectorKey],
  );

  const showThinking = local.prefs.showThinking;
  const draft = useComposerStateStore((state) => getComposerDraft(state, props.sessionId));
  const attachments = useComposerStateStore((state) => getComposerAttachments(state, props.sessionId));
  const mentions = useComposerStateStore((state) => getComposerMentions(state, props.sessionId));
  const pasteParts = useComposerStateStore((state) => getComposerPasteParts(state, props.sessionId));
  const selectedToolIds = useComposerStateStore((state) => getComposerSelectedToolIds(state, props.sessionId));
  const hasLinkedStoreTools = useComposerStateStore((state) => getComposerHasLinkedTools(state, props.sessionId));
  // 任务自带的工具：会话工具列表里可能还没标成「已连接」（新自动工作区），但任务执行时
  // 已把连接器注册成 MCP，这里按「会话已选中该工具」点亮绿点，避免显示与实际不一致。
  const [taskToolIds, setTaskToolIds] = useState<string[]>([]);
  const hasLinkedTools =
    hasLinkedStoreTools
    || taskToolIds.length > 0;
  const selectedKnowledgeBaseIds = useComposerStateStore((state) => getComposerSelectedKnowledgeBaseIds(state, props.sessionId));
  const setComposerDraft = useComposerStateStore((state) => state.setDraft);
  const setComposerAttachments = useComposerStateStore((state) => state.setAttachments);
  const setComposerMentions = useComposerStateStore((state) => state.setMentions);
  const setComposerPasteParts = useComposerStateStore((state) => state.setPasteParts);
  const toggleToolSelection = useComposerStateStore((state) => state.toggleToolSelection);
  const reconcileToolSelection = useComposerStateStore((state) => state.reconcileToolSelection);
  const toggleKnowledgeBaseSelection = useComposerStateStore((state) => state.toggleKnowledgeBaseSelection);
  const handleToggleTool = useCallback(
    (toolId: string, selected: boolean) => toggleToolSelection(props.sessionId, toolId, selected),
    [props.sessionId, toggleToolSelection],
  );
  const handleReconcileTools = useCallback(
    (tools: ComposerToolState[]) => reconcileToolSelection(props.sessionId, tools),
    [props.sessionId, reconcileToolSelection],
  );
  // 自动化任务创建的会话：任务里选的工具/专家只在执行时生效，会话页的选择态默认空。
  // 这里按任务绑定补齐一次，让「工具」「专家」的显示与实际执行一致；用户已在会话里
  // 选过工具/专家时不覆盖。
  const automationConfigSeededRef = useRef("");
  useEffect(() => {
    const sessionId = props.sessionId;
    const workspaceId = props.workspaceId;
    if (!sessionId || !workspaceId) return;
    const seedKey = `${workspaceId}::${sessionId}`;
    // 会话页重挂载（切换/恢复）或 runner 先写了显示状态时，回填任务工具，绿点不闪没。
    const cachedTaskTools = automationTaskToolsFor(sessionId);
    if (cachedTaskTools.length) setTaskToolIds(cachedTaskTools);
    if (automationConfigSeededRef.current === sessionId) return;
    automationConfigSeededRef.current = sessionId;
    void (async () => {
      // 新会话刚创建时任务↔会话的关联可能还没落盘，重试几次再放弃。
      let config = await resolveAutomationSessionConfig(accountId, sessionId);
      for (let attempt = 0; attempt < 3 && !config; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 700));
        config = await resolveAutomationSessionConfig(accountId, sessionId);
      }
      if (!config) return;
      if (automationSeededSessions.has(seedKey)) return;
      automationSeededSessions.add(seedKey);
      try {
        const store = useComposerStateStore.getState();
        if (
          config.connectors.length > 0 &&
          getComposerSelectedToolIds(store, sessionId).length === 0
        ) {
          for (const connectorId of config.connectors) {
            store.toggleToolSelection(sessionId, connectorId, true);
          }
        }
        // 任务工具无论本次是否由这里写入选择，都记下来用于点亮绿点（runner/重挂载都能读到）。
        if (config.connectors.length > 0) {
          rememberAutomationTaskTools(sessionId, config.connectors);
          setTaskToolIds(config.connectors);
        }
        // 任务专家：引擎侧在执行时已绑定，这里补一条「已召唤」显示状态（packageInstalled
        // 视为已装，避免会话页 eager 安装报错）；用户自己在会话里选过专家时不覆盖。
        const scope = { kind: "session" as const, workspaceId, sessionId };
        if (
          config.summon &&
          !getSessionActiveLeadAgent(workspaceId, sessionId) &&
          !peekPendingExpertPreset(scope)
        ) {
          void seedAutomationSessionExpertDisplay({
            workspaceId,
            sessionId,
            summon: config.summon,
          }).catch(() => false);
        }
      } catch {
        /* 回显补齐失败不影响会话使用 */
      }
    })();
  }, [accountId, props.sessionId, props.workspaceId]);
  const handleToggleKnowledgeBase = useCallback(
    (knowledgeBaseId: string, selected: boolean) => {
      toggleKnowledgeBaseSelection(props.sessionId, knowledgeBaseId, selected);
      // toggle 内部同步 set，getState() 已是切换后的最新集合；上报上层落库 metadata.kn_id。
      props.persistKnowledgeSelection?.(
        props.sessionId,
        getComposerSelectedKnowledgeBaseIds(useComposerStateStore.getState(), props.sessionId),
      );
    },
    [props.persistKnowledgeSelection, props.sessionId, toggleKnowledgeBaseSelection],
  );
  const [error, setError] = useState<SessionError | null>(null);
  const [networkDiagnosticsOpen, setNetworkDiagnosticsOpen] = useState(false);
  const [sending, setSending] = useState(false);
  /**
   * sendDraft 种下乐观用户消息后写入待置顶 messageId；下方 effect 在乐观气泡
   * 渲染提交后取出并调用 scrollMessageToTop，把该用户消息置顶到可视区域顶部。
   * 用 ref（非 state）避免 sendDraft 引发额外渲染，也避免 deps 顺序问题
   * （sendDraft 定义早于 sessionScroll）。
   */
  const pendingPinMessageIdRef = useRef<string | null>(null);
  // Locally queued follow-up drafts. MobileWork has no server-side queue, so we
  // hold these client-side and auto-send the first one once the session goes
  // idle (see the drain effect below).
  //
  // 归属在 store 而不是本组件：本组件的挂载受 session-page 的加载态支配，切走再切回
  // 会整块卸载，队列会跟着消失；不卸载的那条路径又会让 A 会话的队列落到 B 会话头上。
  // 详见 session-queue-store.ts 头注。
  const queuedDrafts = useSessionQueueStore(
    (state) => state.queues[sessionQueueKey(props.workspaceId, props.sessionId)] ?? EMPTY_QUEUED_DRAFTS,
  );
  const queuedDraftSequenceRef = useRef(0);
  const [showDelayedLoading, setShowDelayedLoading] = useState(false);
  // currentSnapshot 的同会话镜像（query data 短暂缺失时兜底）。key={sessionId}
  // 重挂载后实例只服务本会话，不再携带跨会话 sessionId 标签。
  const [rendered, setRendered] = useState<OpenworkSessionSnapshot | null>(null);
  // 子会话查看：非空时中间对话流切到该子会话、隐藏输入框（见 ④ 决策）。
  const [viewSubSessionId, setViewSubSessionId] = useState<string | null>(null);
  const [verifiedOpenTargetsSnapshot, setVerifiedOpenTargetsSnapshot] = useState<OpenTargetsSnapshot>({
    fingerprint: "",
    targets: [],
  });
  // result_file 交付目录由服务端按每条记录选择 source/outbox。快照带请求指纹，
  // 任务切换或 run 状态变化时，旧目录不能短暂串入当前任务。
  const [artifactCatalogSnapshot, setArtifactCatalogSnapshot] = useState<OpenTargetsSnapshot>({
    fingerprint: "",
    targets: [],
  });
  const composerShellRef = useRef<HTMLDivElement>(null);

  // 步骤条溢出状态：由父组件比较 scrollWidth 与容器宽度后设置。
  // true = 步骤条移到胶囊行上方；false = 步骤条放在胶囊行右侧（同行）。
  // 设计：SubsessionPills 只上报 scrollWidth（内容固有宽度，永远稳定），
  // 父组件用 pillsSectionRef.clientWidth（容器宽度，不受步骤条位置影响）做比较，
  // 彻底消除反馈循环。
  const [stepPillAbove, setStepPillAbove] = useState(false);
  const [pillsScrollWidth, setPillsScrollWidth] = useState(0);
  const [stepPillWidth, setStepPillWidth] = useState(0);
  const pillsSectionRef = useRef<HTMLDivElement>(null);
  // 「第 N 步 / 共 M 步」步骤数据，从 todo 列表计算；无有效 todo 时为 null（不渲染）。
  const todoStep = useMemo(() => computeTodoStep(props.todos ?? []), [props.todos]);

  const abortRequestsRef = useRef(new Map<string, Promise<boolean>>());
  const replacementRequestsRef = useRef(new Map<string, Promise<void>>());
  // 挂载点复合 key（workspaceId+sessionId，见 session-page.tsx）保证实例存活期间
  // 两者恒定：single-flight map 是实例内的，key 用实例内常量即可；异步续段的写入
  // 目标全部按 (workspaceId, sessionId) 键控（外置 store）或为已卸载实例的
  // setState（no-op），不再需要会话标签守卫。

  const snapshotQueryKey = useMemo(
    () => ["react-session-snapshot", props.workspaceId, props.sessionId],
    [props.workspaceId, props.sessionId],
  );
  // 首屏快照窗口：只拉最新一窗，更早的历史由「向上滚动加载更多」按页补。
  const snapshotQuery = useQuery<OpenworkSessionSnapshot>({
    queryKey: snapshotQueryKey,
    queryFn: async () => {
      const runGenerationAtReadStart = useSessionActivityStore
        .getState()
        .getRun(props.workspaceId, props.sessionId)
        .generation;
      const snapshot = (await props.client.getSessionSnapshot(props.serverWorkspaceId, props.sessionId, { limit: SESSION_SNAPSHOT_PAGE_SIZE })).item;
      await seedSessionState(props.workspaceId, snapshot, { runGenerationAtReadStart });
      return snapshot;
    },
    staleTime: 500,
  });
  const capabilitiesQuery = useQuery({
    queryKey: serverCapabilitiesQueryKey(props.workspaceId),
    queryFn: () => props.client.capabilities(),
    staleTime: 60_000,
    retry: transientRequestRetry,
  });

  // queryKey 含 workspaceId + sessionId，data 必属于本会话，无需再按 id 防守。
  const currentSnapshot = snapshotQuery.data ?? null;
  const snapshot = resolveRenderedSessionSnapshot({
    currentSnapshot,
    cachedRendered: rendered,
  });
  const {
    activityStatus: sessionActivityStatus,
    retryNetworkGate,
    recovery: sessionRecovery,
    liveStatus,
    renderedMessages,
    transcriptState,
    chatStreaming,
    threadStatus: status,
  } = useSessionRuntimeState({
    workspaceId: props.workspaceId,
    sessionId: props.sessionId,
    snapshotStatus: snapshot?.status,
    sending,
  });

  useEffect(() => {
    if (!currentSnapshot) return;
    setRendered(currentSnapshot);
  }, [currentSnapshot]);

  // 快照阶段：一次快照请求的四种事实（未就绪/离线暂停/已就绪/失败），
  // 与「历史补全」解耦，供统一内容阶段选择器消费。
  const snapshotPhase: SnapshotPhase = currentSnapshot
    ? "present"
    : snapshotQuery.isError
      ? "error"
      : snapshotQuery.fetchStatus === "paused"
        ? "paused"
        : "pending";
  const rawSnapshotMessageCount = currentSnapshot?.messages.length ?? 0;

  // 历史补全：首屏快照头部游标 + 有界窗口扩展（自动 4096 / 手动上限 16384）。
  const historyRevertMessageId = useMemo(
    () => (currentSnapshot ? snapshotRevertMessageId(currentSnapshot.session) : null),
    [currentSnapshot],
  );
  const history = useTranscriptHistoryBackfill({
    client: props.client,
    serverWorkspaceId: props.serverWorkspaceId,
    workspaceId: props.workspaceId,
    sessionId: props.sessionId,
    snapshotMessages: currentSnapshot?.messages ?? null,
    initialWindowSize: SESSION_SNAPSHOT_PAGE_SIZE,
    revertMessageId: historyRevertMessageId,
    autoEligible: snapshotPhase === "present"
      && rawSnapshotMessageCount > 0
      && renderedMessages.length === 0,
  });

  // Publish a composer inspector slice so external drivers can read draft
  // state, attachments, mentions, and sending status from the running app.
  useEffect(() => {
    const dispose = publishInspectorSlice("composer", () => ({
      workspaceId: props.workspaceId,
      sessionId: props.sessionId,
      draft,
      draftLength: draft.length,
      attachments: attachments.map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        size: attachment.size,
        kind: attachment.kind,
      })),
      mentions,
      pasteParts: pasteParts.map((part) => ({
        id: part.id,
        label: part.label,
        lines: part.lines,
      })),
      sending,
      error,
    }));
    return dispose;
  }, [
    attachments,
    draft,
    error,
    mentions,
    pasteParts,
    props.sessionId,
    props.workspaceId,
    sending,
  ]);

  // 挂载点复合 key（workspaceId+sessionId）保证两者在实例内恒定，此 effect 每次
  // 挂载只跑一次；deps 保留两值仅为声明数据来源。
  useEffect(() => {
    recordInspectorEvent("session.mounted", {
      workspaceId: props.workspaceId,
      sessionId: props.sessionId,
    });
  }, [props.sessionId, props.workspaceId]);

  useLayoutEffect(() => {
    props.onSessionAgentTranscript(transcriptState);
  }, [props.onSessionAgentTranscript, transcriptState]);

  // session.model is the last model actually used by this session. Mirror it
  // into the route's session-scoped selection before paint so an older session
  // never flashes or sends with the workspace/new-task fallback.
  const sessionModelId = currentSnapshot?.session.model?.id;
  const sessionModelProviderId = currentSnapshot?.session.model?.providerID;
  const sessionModelRef = useMemo<ModelRef | null>(() => {
    if (
      typeof sessionModelId !== "string" || !sessionModelId ||
      typeof sessionModelProviderId !== "string" || !sessionModelProviderId
    ) {
      return null;
    }
    return { providerID: sessionModelProviderId, modelID: sessionModelId };
  }, [sessionModelId, sessionModelProviderId]);

  useLayoutEffect(() => {
    if (!sessionModelRef) return;
    props.onSessionModelSnapshot(sessionModelRef);
  }, [props.onSessionModelSnapshot, props.sessionId, sessionModelRef]);
  const desktopOfflineRecoveryVisible = window.__MOBILEWORK_ELECTRON__?.meta?.platform === "windows"
    && sessionRecovery?.errorCategory === "offline"
    && (sessionRecovery.phase === "waiting" || sessionRecovery.phase === "reconnecting");
  // 「执行已中断」恢复卡片与异常卡一样固定在输入框上方（不再随消息滚动），
  // 输入框上方的恢复条不再重复展示该状态。
  const interruptedRecoveryCardVisible = sessionRecovery?.phase === "paused"
    && sessionRecovery.pauseReason === "interrupted";
  // 子会话查看：按需拉取该 child session 快照并 seed 进 transcript 缓存（复用工作台
  // 既有能力），再从共享缓存读出其消息，由中间流渲染。全局只订阅当前选中的一个子会话。
  useQuery<OpenworkSessionSnapshot>({
    queryKey: ["react-session-snapshot", props.workspaceId, viewSubSessionId ?? "__none__"],
    queryFn: async () => {
      const runGenerationAtReadStart = useSessionActivityStore
        .getState()
        .getRun(props.workspaceId, viewSubSessionId!)
        .generation;
      const snap = (await props.client.getSessionSnapshot(props.serverWorkspaceId, viewSubSessionId!, { limit: 200 })).item;
      await seedSessionState(props.workspaceId, snap, { runGenerationAtReadStart });
      return snap;
    },
    enabled: Boolean(viewSubSessionId),
    staleTime: 500,
  });
  // 把当前查看的子会话登记为「已跟踪」会话，使 SSE 的 message.part.updated/delta
  // 实时写入其 transcript 缓存 —— 否则子会话只有首屏快照、无流式更新（需点开切走再
  // 切回才刷新）。卸载时释放。工作区级订阅由 ReactSessionRuntime 用相同 input 建立。
  useEffect(() => {
    if (!viewSubSessionId) return;
    return trackWorkspaceSessionSyncByWorkspace(props.workspaceId, viewSubSessionId);
  }, [viewSubSessionId, props.workspaceId]);
  // 子会话视图与主会话共用同一读模型（Slice 5.3）：transcript 来源、空壳过滤、
  // streaming/threadStatus 口径、halted recovery 收敛全部由 useSessionRuntimeState
  // 给出，不再手工另组一份。未选中子会话时用 "__none__" 哨兵 id，各 store/缓存查不到
  // 即回落 idle/空 transcript，与原先手工拼的 "__none__" 查询键等价。子视图没有
  // composer，sending 恒 false。
  const {
    activityStatus: childActivity,
    renderedMessages: childRenderMessages,
    chatStreaming: childStreaming,
    threadStatus: childThreadStatus,
  } = useSessionRuntimeState({
    workspaceId: props.workspaceId,
    sessionId: viewSubSessionId ?? "__none__",
    sending: false,
  });
  // 会话维度聚合全部 `task` 子会话，驱动输入框上方的胶囊条 + 子任务状态条。
  // 处理复杂回合时，一条消息会喷出数百个子会话事件；renderedMessages 每帧换新引用，
  // 朴素 useMemo 会每帧重建整个 items 数组，让 memo 化的胶囊条 + 每个 Base UI tooltip
  // 子树每帧全量重渲染（即「对话流快了、胶囊还慢」的根因之一）。这里复用上一帧中
  // 「胶囊可见字段未变」的 item 对象引用，使 memo 化的胶囊只 reconcile 真正变化的那个；
  // 整体未变时连数组引用一并复用，让胶囊条整体跳过重渲染。
  const subagentItemsRef = useRef<SubagentItem[]>([]);
  const subagentItems = useMemo<SubagentItem[]>(() => {
    const next = aggregateSubagents(collectSessionTaskParts(renderedMessages), () => undefined);
    const prevById = new Map(subagentItemsRef.current.map((item) => [item.id, item]));
    const stable = next.map((item) => {
      const prev = prevById.get(item.id);
      // result（子会话流式 transcript）不在胶囊上展示，忽略其变化以免胶囊抖动。
      return prev &&
        prev.status === item.status &&
        prev.task === item.task &&
        prev.prompt === item.prompt &&
        prev.subagentType === item.subagentType &&
        prev.childSessionId === item.childSessionId
        ? prev
        : item;
    });
    const unchanged =
      stable.length === subagentItemsRef.current.length &&
      stable.every((item, i) => item === subagentItemsRef.current[i]);
    const result = unchanged ? subagentItemsRef.current : stable;
    subagentItemsRef.current = result;
    return result;
  }, [renderedMessages]);

  // 父组件做溢出判定：用外层容器宽度（pillsSectionRef.clientWidth，不受步骤条位置影响）
  // 与 SubsessionPills 上报的 scrollWidth（内容固有宽度）+ 步骤条实测宽度做比较。
  // 空间判定标准：步骤条宽度 + 10px 间距 <= 专家团右侧可用宽度（section.clientWidth - pillsScrollWidth）。
  // 两者都是稳定值，彻底消除反馈循环。
  const onStepPillWidthChange = useCallback((w: number) => setStepPillWidth(w), []);
  useEffect(() => {
    if (subagentItems.length === 0 || !todoStep) return;
    const section = pillsSectionRef.current;
    if (!section || pillsScrollWidth === 0) return;
    const STEP_PILL_GAP = 10;
    const check = () => {
      setStepPillAbove(pillsScrollWidth + stepPillWidth + STEP_PILL_GAP > section.clientWidth);
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(section);
    return () => observer.disconnect();
  }, [subagentItems.length, todoStep, pillsScrollWidth, stepPillWidth]);

  // Map running subagents (subagentType = agent id slug) to their Chinese display
  // names from the active team's manifest, so the pills show e.g. 市场分析Agent
  // instead of `market-analyst`. Falls back to the slug when no team matches.
  //
  // 预设团队清单是安装器资源级静态数据（desktop bridge / web manifest，与
  // account/workspace 无关），走 React Query 全局缓存：后续 SessionSurface 按
  // key={sessionId} 重挂载时直接命中缓存，不再每次切换重拉。缓存未命中/失败时
  // 回落空数组（胶囊暂显英文 slug），与原 effect 的单次尝试语义一致。
  const presetTeamsQuery = useQuery<PresetTeam[]>({
    queryKey: ["preset-teams"],
    queryFn: listPresetTeams,
    staleTime: Infinity,
    retry: false,
  });
  const presetTeams = presetTeamsQuery.data ?? EMPTY_PRESET_TEAMS;
  const [activeLeadAgentId, setActiveLeadAgentId] = useState<string | null>(
    () => getSessionActiveLeadAgent(props.activeLeadWorkspaceId, props.sessionId)?.agentId ?? null,
  );
  useEffect(() => {
    const handler = () => setActiveLeadAgentId(getSessionActiveLeadAgent(props.activeLeadWorkspaceId, props.sessionId)?.agentId ?? null);
    handler();
    window.addEventListener(ACTIVE_LEAD_AGENT_EVENT, handler);
    return () => window.removeEventListener(ACTIVE_LEAD_AGENT_EVENT, handler);
  }, [props.activeLeadWorkspaceId, props.sessionId]);
  const subagentDisplayNames = useMemo<Record<string, string>>(() => {
    if (!activeLeadAgentId) return {};
    const team = presetTeams.find((t) => t.primaryAgentId === activeLeadAgentId);
    if (!team) return {};
    const map: Record<string, string> = {};
    for (const s of team.subagents ?? []) {
      // manifest title is "显示名 · 职业"; take the short display name before " · ".
      map[s.id] = (s.title ?? "").split(" · ")[0] || s.id;
    }
    return map;
  }, [presetTeams, activeLeadAgentId]);
  const activeSubagent = useMemo(
    () => (viewSubSessionId ? subagentItems.find((item) => item.childSessionId === viewSubSessionId) ?? null : null),
    [subagentItems, viewSubSessionId],
  );
  const handleSelectMainSession = useCallback(() => setViewSubSessionId(null), []);
  // 上浮到本会话展示的审批请求来自哪个子智能体（同会话自身的请求为 null）。找不到对应
  // 胶囊时退化为通用文案 —— 宁可说「来自子智能体」，也不要让用户面对一张不知归属的卡。
  const activePermissionOriginLabel = useMemo(() => {
    const requestSessionId = props.activePermission?.sessionID;
    if (!requestSessionId || requestSessionId === props.sessionId) return null;
    const owner = subagentItems.find((item) => item.childSessionId === requestSessionId);
    return owner?.task?.trim() || t("session.permission_subagent_fallback");
  }, [props.activePermission, props.sessionId, subagentItems]);
  const handleSelectSubSession = useCallback((item: SubagentItem) => {
    if (item.childSessionId) setViewSubSessionId(item.childSessionId);
  }, []);
  const openTargets = useMemo(() => deriveOpenTargets(renderedMessages), [renderedMessages]);
  const openTargetsFingerprint = useMemo(
    () => openTargets.map((target) => `${target.kind}:${target.value}:${target.confidence}`).join("|"),
    [openTargets],
  );
  // 「每轮交付文件」汇总卡片：渲染期派生，只喂给 <MessageList>，不污染 renderedMessages
  // （fork / watchdog 仍用原始数组）。最后一轮需 run 结束才插卡。
  // 用 status（threadStatus）而非 chatStreaming 判断：HITL 等待期 chatStreaming=false
  // （composer 可交互）但 status="streaming"（run 未完成），runFinished 应为 false。
  const runFinished = status === "ready";
  // 目录指纹只绑任务身份。run 起停另用 reloadToken 触发刷新，避免指纹翻转把
  // merge 打成空列表 → hasOutput 空闪 → 右栏 580↔340 钉宽抖动。
  const artifactCatalogFingerprint = `${props.workspaceId}\u0000${props.sessionId}`;
  const artifactCatalogReloadToken = runFinished ? "finished" : "running";
  const verifiedOpenTargets =
    verifiedOpenTargetsSnapshot.fingerprint === openTargetsFingerprint
      ? verifiedOpenTargetsSnapshot.targets
      : [];
  const artifactCatalogTargets =
    artifactCatalogSnapshot.fingerprint === artifactCatalogFingerprint
      ? artifactCatalogSnapshot.targets
      : [];
  const explicitResultFilePaths = useMemo(
    () => resultFilePathsFromOpenTargets(openTargets),
    [openTargets],
  );
  // 交付物合并 SSOT：服务端目录决定路径身份（本地新记录=source，历史/远程=outbox），
  // transcript 核验只补目录未登记的刮取目标。两份快照都按请求指纹键控。
  const combinedOpenTargets = useMemo(
    () => mergeResolvedDeliverableOpenTargets({
      currentVerifiedFingerprint: openTargetsFingerprint,
      currentCatalogFingerprint: artifactCatalogFingerprint,
      verifiedSnapshot: verifiedOpenTargetsSnapshot,
      catalogSnapshot: artifactCatalogSnapshot,
    }),
    [
      artifactCatalogFingerprint,
      artifactCatalogSnapshot,
      openTargetsFingerprint,
      verifiedOpenTargetsSnapshot,
    ],
  );
  const visibleWorkbenchTargets = useMemo(
    () => selectWorkbenchDeliverableTargets({
      merged: combinedOpenTargets,
      explicitResultFilePaths,
    }),
    [combinedOpenTargets, explicitResultFilePaths],
  );
  // 本会话用户上传的落盘附件。上传走「落盘 + `[附件文件:<路径>]` 文本标记」路线
  // （见 prompt-attachment-parts.ts），不产生 file/source-document part，所以
  // deriveOpenTargets 派生不出来，这里从用户消息文本单独解析——仍只来自当前
  // 会话记录，不做全工作区搜索。
  const attachmentMentionFiles = useMemo(() => {
    const paths: string[] = [];
    for (const message of renderedMessages) {
      if (message.role !== "user") continue;
      for (const part of message.parts) {
        if (part.type === "text" && typeof part.text === "string") {
          paths.push(...extractAttachmentFilePaths(part.text));
        }
      }
    }
    return paths;
  }, [renderedMessages]);
  // Keep current-session uploads and deliverables as supplemental candidates.
  const sessionMentionFiles = useMemo(() => {
    const files = combinedOpenTargets
      .filter((target) => target.kind === "file" && target.exists !== false)
      .map((target) => target.value);
    const seen = new Set(files.map((file) => file.replace(/\\/g, "/").toLowerCase()));
    for (const path of attachmentMentionFiles) {
      const normalized = path.replace(/\\/g, "/");
      const key = normalized.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      files.push(normalized);
    }
    return files;
  }, [attachmentMentionFiles, combinedOpenTargets]);
  const searchMentionFiles = useCallback(async (query: string) => {
    const files = [...await props.searchFiles(query)];
    const seen = new Set(files.map((file) => file.replace(/\\/g, "/").toLowerCase()));

    for (const path of sessionMentionFiles) {
      const normalized = path.replace(/\\/g, "/");
      if (!isWorkspaceMentionPath(normalized)) continue;
      const key = normalized.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      files.push(normalized);
    }

    return files;
  }, [props.searchFiles, sessionMentionFiles]);
  const messagesWithDeliverables = useMemo(
    () => withDeliverableCards(renderedMessages, {
      runFinished,
      verifiedTargets: verifiedOpenTargets,
      catalogTargets: artifactCatalogTargets,
      backendFinalizer:
        capabilitiesQuery.data?.toolProviders?.files?.resultFileFinalizer === true,
    }),
    [
      renderedMessages,
      runFinished,
      verifiedOpenTargets,
      artifactCatalogTargets,
      capabilitiesQuery.data?.toolProviders?.files?.resultFileFinalizer,
    ],
  );
  // SessionRunState is the sole authority for both the footer and the empty
  // transcript waiting card. Do not reconstruct a second lifecycle from
  // message counts or local timers.
  const effectiveActivityStatus = usePresentedSessionActivity(props.workspaceId, props.sessionId, sessionActivityStatus);
  // 会话主区内容阶段：唯一空态决策源。快照阶段/原始与可展示消息数/历史补全事实/
  // 运行态全部作为输入，SessionSurface 只按派生结果选择页面分支；MessageList 与
  // TaskSuggestions 不再自行判断「会话为空」。
  const sessionContentPhase = selectSessionContentPhase({
    snapshotPhase,
    rawMessageCount: rawSnapshotMessageCount,
    // 跨挂载也保留「曾见过 raw」：canonical transcript 里还留着消息就说明不是新任务。
    hasSeenRawMessages: history.state.hasSeenRawMessages || transcriptState.length > 0,
    renderedMessageCount: renderedMessages.length,
    history: {
      exhaustion: history.state.exhaustion,
      failure: history.state.failure,
      capped: history.state.capped,
      loading: history.state.loading,
      reachedHardLimit: history.reachedHardLimit,
    },
    // 恢复已收口/断网 gate 时不再把残留 activity 当成「运行中」，避免与中断卡同屏。
    runtimeBusy: effectiveActivityStatus !== "idle"
      && !isSessionRecoveryHaltedRun(sessionRecovery)
      && retryNetworkGate === null,
  });
  const pendingSessionLoad = sessionContentPhase === "initial-loading";
  const showNewTaskWelcome = canShowNewTaskWelcome({
    phase: sessionContentPhase,
    welcomeAllowed: shellConfig.starterCards,
  });
  // 已有内容时的补全提示：失败可重试、达到上限可继续、能力缺失/到硬上限明确说明。
  // 无内容时的同名语义由主区 SessionContentNotice 承担。
  const inlineHistoryNotice = (() => {
    if (renderedMessages.length === 0) return null;
    if (history.state.failure === "retryable") {
      return {
        message: t("session.history_error"),
        actionLabel: t("session.history_retry"),
        onAction: () => { void history.retry(); },
      };
    }
    if (history.state.failure === "unsupported") {
      return { message: t("session.history_unsupported"), actionLabel: undefined, onAction: undefined };
    }
    if (history.reachedHardLimit) {
      return { message: t("session.history_hard_limit"), actionLabel: undefined, onAction: undefined };
    }
    if (history.state.capped) {
      return {
        message: t("session.history_capped"),
        actionLabel: history.canContinueSearch ? t("session.history_continue") : undefined,
        onAction: history.canContinueSearch ? () => { void history.continueSearch(); } : undefined,
      };
    }
    return null;
  })();
  const assistantActivityIndicatorStatus =
    retryNetworkGate || isSessionRecoveryHaltedRun(sessionRecovery)
    ? null
    : resolveAssistantActivityIndicatorStatus(effectiveActivityStatus);
  useReactRenderWatchdog("SessionSurface", {
    sessionId: props.sessionId,
    workspaceId: props.workspaceId,
    messageCount: renderedMessages.length,
    liveStatus: liveStatus.type,
    sending,
    pendingSessionLoad,
    assistantActivityIndicatorStatus,
    hasSnapshot: Boolean(snapshot),
  });

  useEffect(() => {
    let cancelled = false;

    async function verifyTargets() {
      if (!openTargets.length) {
        setVerifiedOpenTargetsSnapshot({ fingerprint: openTargetsFingerprint, targets: [] });
        return;
      }
      try {
        const response = await props.client.resolveArtifacts(props.serverWorkspaceId, openTargets, props.sessionId);
        if (!cancelled) {
          const nextTargets = withRemoteFileTargets(response.items as OpenTarget[], openTargets);
          setVerifiedOpenTargetsSnapshot({ fingerprint: openTargetsFingerprint, targets: nextTargets });
        }
      } catch {
        if (!cancelled) {
          const nextTargets = withRemoteFileTargets(
            openTargets.map((target) => ({ ...target, exists: target.kind === "url" })),
            openTargets,
          );
          setVerifiedOpenTargetsSnapshot({ fingerprint: openTargetsFingerprint, targets: nextTargets });
        }
      }
    }
    void verifyTargets();
    return () => { cancelled = true; };
  }, [openTargetsFingerprint, props.client, props.sessionId, props.workspaceId]);

  // result_file 交付目录：source 模式从 transcript 元数据列源路径；outbox 模式与
  // 无新模式标记的历史任务列副本。任务结束或切换时刷新；同会话刷新保留上一份
  // （stale-while-revalidate），失败时也保留，避免空闪带动右栏宽度抖动。
  useEffect(() => {
    let cancelled = false;
    setArtifactCatalogSnapshot((prev) => (
      prev.fingerprint === artifactCatalogFingerprint
        ? prev
        : { fingerprint: artifactCatalogFingerprint, targets: [] }
    ));
    async function loadArtifactCatalog() {
      try {
        const res = await props.client.listArtifacts(props.serverWorkspaceId, props.sessionId);
        if (cancelled) return;
        const items = Array.isArray(res?.items) ? res.items : [];
        const targets = items
          .map((item) => (item.path ? fileTargetFromCatalogPath(item.path) : null))
          .filter((t): t is OpenTarget => t !== null);
        setArtifactCatalogSnapshot({
          fingerprint: artifactCatalogFingerprint,
          targets,
        });
      } catch {
        if (!cancelled) {
          setArtifactCatalogSnapshot((prev) => (
            prev.fingerprint === artifactCatalogFingerprint
              ? prev
              : { fingerprint: artifactCatalogFingerprint, targets: [] }
          ));
        }
      }
    }
    void loadArtifactCatalog();
    return () => { cancelled = true; };
  }, [
    artifactCatalogFingerprint,
    artifactCatalogReloadToken,
    props.client,
    props.sessionId,
    props.workspaceId,
  ]);

  useEffect(() => {
    usePanelTabStore.getState().syncTranscriptArtifacts(props.sessionId, visibleWorkbenchTargets);
  }, [props.sessionId, visibleWorkbenchTargets]);

  useEffect(() => {
    if (!pendingSessionLoad) {
      setShowDelayedLoading(false);
      return;
    }
    const id = window.setTimeout(() => setShowDelayedLoading(true), 2000);
    return () => window.clearTimeout(id);
  }, [pendingSessionLoad]);

  const model = deriveSessionRenderModel({
    intendedSessionId: props.sessionId,
    renderedSessionId: renderedMessages.length > 0 || snapshot ? props.sessionId : null,
    hasSnapshot: Boolean(snapshot) || renderedMessages.length > 0,
    isFetching: snapshotQuery.isFetching,
    isError: snapshotQuery.isError || Boolean(error),
  });

  // 历史提问只关心 user 消息。流式更新时 renderedMessages 每帧都换新引用
  // （deriveRenderedSessionMessages 每次重建消息对象），直接回传会让父级
  // SessionPage 每帧整体重渲染；这里按 user 消息内容签名做稳定化，签名未变
  // 则复用上一帧的数组引用（与上方 subagentItems 的引用稳定化同一思路）。
  const historyMessagesRef = useRef<{ signature: string; messages: UIMessage[] }>({
    signature: "",
    messages: [],
  });
  const historyMessages = useMemo(() => {
    const userMessages = renderedMessages.filter((message) => message.role === "user");
    const signature = userMessages
      .map((message) => {
        const textLength = message.parts.reduce(
          (total, part) => (part.type === "text" ? total + part.text.length : total),
          0,
        );
        return `${message.id}:${message.parts.length}:${textLength}`;
      })
      .join("|");
    if (signature === historyMessagesRef.current.signature) {
      return historyMessagesRef.current.messages;
    }
    historyMessagesRef.current = { signature, messages: userMessages };
    return userMessages;
  }, [renderedMessages]);

  useEffect(() => {
    props.onRenderedMessagesChange?.(historyMessages);
  }, [props.onRenderedMessagesChange, historyMessages]);

  const buildDraft = useCallback(
    (text: string, nextAttachments: ComposerAttachment[]): ComposerDraft =>
      buildComposerDraft({ text, attachments: nextAttachments, mentions, pasteParts }),
    [mentions, pasteParts],
  );

  const handleComposerDraftChange = useCallback((value: string) => {
    setComposerDraft(props.sessionId, value);
  }, [props.sessionId, setComposerDraft]);

  const validateCompactDraft = useCallback((nextDraft: ComposerDraft): boolean => {
    if (!isCompactCommand(nextDraft.command?.name)) return true;
    try {
      assertManualCompactionAllowed({
        available: !viewSubSessionId,
        hasContext: contextUsageRefreshKey(renderedMessages) !== null,
        busy: chatStreaming || isBusySessionActivityStatus(useSessionActivityStore.getState().getStatus(props.workspaceId, props.sessionId)),
        arguments: nextDraft.command?.arguments ?? "",
        attachmentCount: nextDraft.attachments.length,
      });
      return true;
    } catch (error) {
      if (!(error instanceof CompactionValidationError)) throw error;
      toast.error(t(`context_usage.${error.reason}`));
      return false;
    }
  }, [viewSubSessionId, props.workspaceId, props.sessionId, renderedMessages, chatStreaming]);

  // Core sender shared by initial sends, drained queue entries, and explicit
  // per-entry intervention after the current run has been stopped.
  const sendDraft = useCallback(async (
    nextDraft: ComposerDraft,
    draftAttachments: ComposerAttachment[],
    options?: { skipBalancePreflight?: boolean; restoreComposerOnFailure?: boolean },
  ): Promise<"sent" | "blocked"> => {
    const assertCurrent = captureIdentityGuard();
    if (!validateCompactDraft(nextDraft)) return "blocked";
    // 用户自建模型跳过 exceeded 软闸与余额预检；平台模型走统一入口。
    // handleSend 已在清空输入框前预检过时仅做 soft-gate，避免重复打余额接口。
    const balanceAllows = await ensureTokenBalanceAllowsSend(props.sessionId, {
      providerId: props.selectedModel.providerID,
      skipBalanceCheck: options?.skipBalancePreflight === true,
    });
    assertCurrent();
    if (!balanceAllows) return "blocked";
    setError(null);
    const promptMessageId = nextDraft.mode === "prompt" && !nextDraft.command
      ? nextDraft.promptMessageId ?? createPromptMessageId()
      : undefined;
    const submittedDraft = promptMessageId ? { ...nextDraft, promptMessageId } : nextDraft;
    setSending(true);
    if (promptMessageId) dismissInterruptedSessionRecovery(props.workspaceId, props.sessionId);
    perfSendStart(props.workspaceId, props.sessionId);
    // 多轮与首发同权：发送即种下乐观气泡（0ms 反馈），真实 user 消息回显或快照
    // 对账时由 event-router / seedSessionState 自动回收；失败在 catch 里移除。
    if (!isCompactCommand(nextDraft.command?.name)) seedOptimisticUserMessage(
      props.workspaceId,
      props.sessionId,
      nextDraft.resolvedText ?? nextDraft.text,
      promptMessageId,
      { markBusy: false },
    );
    // 记录待置顶 messageId —— 乐观气泡渲染提交后由下方 effect 取出置顶。
    if (promptMessageId) {
      pendingPinMessageIdRef.current = promptMessageId;
    }
    try {
      await props.onSendDraft(submittedDraft, props.sessionId);
      assertCurrent();
      draftAttachments.forEach(revokeAttachmentPreview);
      setSending(false);
      return "sent";
    } catch (nextError) {
      assertCurrent();
      if (nextError instanceof CompactionValidationError) {
        toast.error(t(`context_usage.${nextError.reason}`));
        if (options?.restoreComposerOnFailure !== false) setComposerDraft(props.sessionId, nextDraft.text);
        setSending(false);
        return "blocked";
      }
      clearOptimisticUserMessage(props.workspaceId, props.sessionId);
      if (nextError instanceof LingxiSendAbortedError) {
        // 检索中途灵犀授权失效且用户取消重新授权：静默中止，回填文字与附件，不报错。
        if (options?.restoreComposerOnFailure !== false) {
          setComposerDraft(props.sessionId, nextDraft.text);
          setComposerAttachments(props.sessionId, draftAttachments);
        }
        setSending(false);
        throw nextError;
      }
      const parsed = parseSessionError(nextError);
      captureAnalyticsEvent("task_send_failed", {});
      setError(parsed);
      useSessionActivityStore.getState().setError(
        props.workspaceId,
        props.sessionId,
        undefined,
        parsed.presentation,
      );
      // 压缩失败只展示错误；队列失败由队列保留草稿，其余发送仍恢复输入。
      if (options?.restoreComposerOnFailure !== false && !isCompactCommand(nextDraft.command?.name)) {
        setComposerDraft(props.sessionId, nextDraft.text);
      }
      setSending(false);
      throw nextError;
    }
  }, [props.onSendDraft, props.selectedModel.providerID, props.sessionId, props.workspaceId, renderedMessages.length, setComposerAttachments, setComposerDraft, validateCompactDraft]);

  // Initial send (agent idle) and explicit "Steer" follow-up (agent busy)
  // share the same immediate path.
  const handleSend = useCallback(async (draftOverride?: string) => {
    const identitySignal = executionIdentitySignal();
    if (props.modelUnavailable) return;
    const snapshot = useComposerStateStore.getState().sessions[props.sessionId];
    if (!snapshot) return;
    const text = (draftOverride ?? snapshot.draft).trim();
    if (!text && snapshot.attachments.length === 0) return;
    const nextDraft = buildComposerDraft({ text, attachments: snapshot.attachments, mentions: snapshot.mentions, pasteParts: snapshot.pasteParts });
    if (!validateCompactDraft(nextDraft)) return;
    // 预检在认领之前：被余额/授权拦截时输入框原样保留。
    const balanceAllows = await ensureTokenBalanceAllowsSend(props.sessionId, {
      providerId: props.selectedModel.providerID,
    });
    if (!balanceAllows || identitySignal.aborted) return;
    // 选了灵犀知识库时先确认授权；取消即中止，输入框原样保留（尚未清空）。
    const isLingxiReady = await ensureLingxiAuthorizedForSend(
      getComposerSelectedKnowledgeBaseIds(useComposerStateStore.getState(), props.sessionId),
    );
    if (!isLingxiReady || identitySignal.aborted) return;
    // 预检通过后重新取一次草稿：这里冻结的才是真正要发的内容。
    const fresh = useComposerStateStore.getState().sessions[props.sessionId];
    if (!fresh) return;
    const freshText = (draftOverride ?? fresh.draft).trim();
    if (!freshText && fresh.attachments.length === 0) return;
    // 在途发送/增强运行中时不要认领（认领会清空输入并作废增强）。
    if (getActiveSendAttempt(useComposerStateStore.getState(), props.sessionId)
      || isComposerEnhancing(useComposerStateStore.getState(), props.sessionId)) return;
    const claimed = claimComposerPayload(props.sessionId, buildComposerDraft({
      text: freshText,
      attachments: fresh.attachments,
      mentions: fresh.mentions,
      pasteParts: fresh.pasteParts,
    }));
    const attempt = useComposerStateStore.getState().beginSendAttempt({
      kind: "session-send",
      scope: props.sessionId,
      draft: claimed.draft,
      clearedDraftRevision: claimed.clearedDraftRevision,
    });
    if (!attempt) {
      // 已有在途发送（或增强运行中）：输入原样放回，静默不重发。
      restoreComposerPayload(props.sessionId, claimed);
      return;
    }
    props.onDraftChange(buildDraft("", []));
    try {
      const outcome = await sendDraft(claimed.draft, claimed.attachments, {
        skipBalancePreflight: true,
        restoreComposerOnFailure: false,
      });
      if (outcome === "blocked") {
        useComposerStateStore.getState().failSendAttempt(props.sessionId, new Error("send_blocked"), attempt.id);
        restoreComposerPayload(props.sessionId, claimed);
        return;
      }
      useComposerStateStore.getState().acceptSendAttempt(props.sessionId, attempt.id);
    } catch (error) {
      useComposerStateStore.getState().failSendAttempt(props.sessionId, error, attempt.id);
      restoreComposerPayload(props.sessionId, claimed);
    }
  }, [buildDraft, props.modelUnavailable, props.onDraftChange, props.selectedModel.providerID, props.sessionId, sendDraft, validateCompactDraft]);

  const handleQueue = useCallback(async () => {
    if (props.modelUnavailable) return;
    const snapshot = useComposerStateStore.getState().sessions[props.sessionId];
    if (!snapshot) return;
    const text = snapshot.draft.trim();
    if (!text && snapshot.attachments.length === 0) return;
    const nextDraft = buildComposerDraft({ text, attachments: snapshot.attachments, mentions: snapshot.mentions, pasteParts: snapshot.pasteParts });
    if (!validateCompactDraft(nextDraft)) return;
    // 入队只认领（冻结 + 清空），attempt 在 drain 时才开：排队中的内容不再是「在途发送」。
    const claimed = claimComposerPayload(props.sessionId, nextDraft);
    const id = `${props.sessionId}:${Date.now()}:${queuedDraftSequenceRef.current++}`;
    useSessionQueueStore.getState().enqueue(props.workspaceId, props.sessionId, { id, draft: claimed.draft });
    props.onDraftChange(buildDraft("", []));
  }, [buildDraft, props.modelUnavailable, props.onDraftChange, props.sessionId, props.workspaceId, validateCompactDraft]);

  /** 从队列里丢弃一条。`revoke` 为 false 表示这条草稿要接着用（编辑回输入框 /
   *  立即发送），附件预览 URL 得留着，否则回到输入框的图片就是坏图。 */
  const dropQueuedDraft = useCallback((id: string, revoke: boolean) => {
    if (revoke) {
      const entry = getSessionQueue(props.workspaceId, props.sessionId).find((item) => item.id === id);
      entry?.draft.attachments.forEach(revokeAttachmentPreview);
    }
    useSessionQueueStore.getState().remove(props.workspaceId, props.sessionId, id);
  }, [props.sessionId, props.workspaceId]);

  const removeQueuedDraft = useCallback((id: string) => {
    dropQueuedDraft(id, true);
  }, [dropQueuedDraft]);

  const restoreQueuedDraftToComposer = useCallback((nextDraft: ComposerDraft) => {
    const nextMentions: Record<string, "agent" | "file"> = {};
    const nextPasteParts: ComposerPastePart[] = [];
    for (const part of nextDraft.parts) {
      if (part.type === "agent") nextMentions[part.name] = "agent";
      if (part.type === "file") nextMentions[part.path] = "file";
      if (part.type === "paste") nextPasteParts.push(part);
    }

    setComposerDraft(props.sessionId, nextDraft.text);
    setComposerAttachments(props.sessionId, nextDraft.attachments);
    setComposerMentions(props.sessionId, nextMentions);
    setComposerPasteParts(props.sessionId, nextPasteParts);
    window.dispatchEvent(new Event("openwork:focusPrompt"));
  }, [props.sessionId, setComposerAttachments, setComposerDraft, setComposerMentions, setComposerPasteParts]);

  const editQueuedDraft = useCallback((id: string) => {
    const entry = queuedDrafts.find((candidate) => candidate.id === id);
    if (!entry) return;
    dropQueuedDraft(id, false);
    restoreQueuedDraftToComposer(entry.draft);
  }, [dropQueuedDraft, queuedDrafts, restoreQueuedDraftToComposer]);

  const moveQueuedDraftEntry = useCallback((sourceId: string, targetId: string) => {
    useSessionQueueStore.getState().move(props.workspaceId, props.sessionId, sourceId, targetId);
  }, [props.sessionId, props.workspaceId]);

  // 批注条计数已前移（sendDraft 之前），这里不再重复订阅。

  // One label per queued draft, kept index-aligned with `queuedDrafts` so the
  // panel's remove action targets the correct entry. Attachment-only drafts
  // (no text) fall back to a count label instead of being dropped.
  const queuedMessages = useMemo(
    () =>
      queuedDrafts.map((entry) => {
        const text = entry.draft.text.trim();
        return {
          id: entry.id,
          label: text || t("composer.queued_attachments_only", { count: entry.draft.attachments.length }),
        };
      }),
    [queuedDrafts],
  );

  /**
   * MAF 暂停流程恢复后重发原提示词。文本由 session-sync 在 revert 之前取出交回——
   * revert 之后它已经不在转录里了。「重新连接」成功与「关闭校验」两条路径共用。
   */
  const resendMafPausedPrompt = useCallback((text: string) => {
    void props.onSendDraft(
      { mode: "prompt", text, parts: [{ type: "text", text }], attachments: [] },
      props.sessionId,
    );
  }, [props.onSendDraft, props.sessionId]);

  const handleAbort = useCallback((
    force = false,
    onUnconfirmed?: () => void,
    intervention = false,
    /** 用户手势发起为真；权限等待超时等内部终止为假，不写入用户停止账本。 */
    userInitiated = true,
  ): Promise<boolean> => {
    if (!chatStreaming && !force) return Promise.resolve(false);
    return runKeyedSingleFlight(abortRequestsRef.current, "abort", async () => {
      setError(null);
      try {
        const result = await terminateWorkspaceSessionRun(props.workspaceId, props.sessionId, intervention, userInitiated);
        // stale/unconfirmed：abort 已发出但确认竞态时，人工介入传入恢复回调，
        // 等会话回 idle 后由恢复 effect 自动续发；普通停止仍走 sessionStopFailed。
        const decision = resolveSessionStopDecision({
          result,
          hasIdleResume: Boolean(onUnconfirmed),
        });
        if (decision.kind === "await_idle") {
          onUnconfirmed?.();
          return false;
        }
        if (decision.kind === "failed") {
          if (decision.showStopFailedError) {
            setError({ presentation: resolveMobileWorkError("sessionStopFailed") });
          }
          return false;
        }
        captureAnalyticsEvent("task_run_stopped", {});
        return true;
      } catch (nextError) {
        console.warn("[session] stop run failed", nextError);
        setError({ presentation: resolveMobileWorkError("sessionStopFailed") });
        return false;
      }
    });
  }, [chatStreaming, props.sessionId, props.workspaceId]);

  // 重试横幅(attempt ≥ 阈值)上的「终止」:停止本次请求,引擎回 idle 后横幅消失。
  const handleRetryStop = useCallback(() => {
    void handleAbort(true);
  }, [handleAbort]);

  // 重试横幅上的「重新发送」:先终止,再撤销本轮到用户消息、原样重发。
  const handleRetryResend = useCallback(() => (
    runKeyedSingleFlight(replacementRequestsRef.current, "retry-resend", async () => {
      const stopped = await handleAbort(true);
      if (!stopped) return;
      const text = await revertLastUserTurnForResend(props.workspaceId, props.sessionId);
      if (text) {
        resendMafPausedPrompt(text);
      }
    })
  ), [handleAbort, props.workspaceId, props.sessionId, resendMafPausedPrompt]);

  /**
   * 卡片动作的可用性：流式输出、思考、等待权限/提问、压缩都算「本轮仍在跑」。
   * 只看 chatStreaming 不够——等权限应答时 chatStreaming 为 false，但这时候再发
   * 一条续跑指令会和挂在服务端的工具调用打架。
   */
  const failureActionsDisabled = chatStreaming || isBusySessionActivityStatus(sessionActivityStatus);

  const handleInterruptedContinue = useCallback((text: string) => {
    if (failureActionsDisabled || props.modelUnavailable) return;
    return runKeyedSingleFlight(replacementRequestsRef.current, "interrupted-continue", async () => {
      try {
        await sendDraft(
          { mode: "prompt", text, parts: [{ type: "text", text }], attachments: [] },
          [],
          { restoreComposerOnFailure: false },
        );
      } catch {
        // sendDraft 已呈现提交错误；保留用户尚未发送的草稿。
      }
    });
  }, [failureActionsDisabled, props.modelUnavailable, sendDraft]);

  /**
   * 卡片上的「继续执行」：引擎没有断点续跑接口，这里显式重发一条续跑指令，
   * 由模型从已保留的进度继续；不承诺工具不重复执行。
   */
  const handleFailureContinue = useCallback(() => {
    if (failureActionsDisabled) return;
    const text = SESSION_CONTINUATION_TEXT;
    void props.onSendDraft(
      { mode: "prompt", text, parts: [{ type: "text", text }], attachments: [] },
      props.sessionId,
    );
  }, [failureActionsDisabled, props.onSendDraft, props.sessionId]);

  /**
   * 「切换模型」浮层：点击瞬间按钮的矩形（按钮随后可能因卡片收起而卸载，不能再量），
   * 以及这条失败在「已处理」标记里的键——选中模型时按它收起对应的卡片。
   */
  const [failureModelPick, setFailureModelPick] = useState<{
    rect: FailurePickerAnchorRect;
    cardKey: string;
  } | null>(null);
  /** 当前轮异常卡的挂载点：输入框上方的槽位（高保「会话异常信息」在对话框上方）。 */
  const [failureCardTarget, setFailureCardTarget] = useState<HTMLDivElement | null>(null);

  const handleFailureAction = useCallback((
    action: SessionFailureAction,
    anchor?: HTMLElement | null,
    cardKey?: string,
  ) => {
    switch (action) {
      case "resend":
        if (failureActionsDisabled) return;
        void handleRetryResend();
        break;
      case "continue":
        handleFailureContinue();
        break;
      case "change-model": {
        const rect = anchor?.getBoundingClientRect();
        setFailureModelPick(rect
          ? {
              rect: { top: rect.top, right: rect.right, bottom: rect.bottom },
              cardKey: cardKey ?? SESSION_FAILURE_CARD_SESSION_KEY,
            }
          : null);
        break;
      }
      case "network-check":
        setNetworkDiagnosticsOpen(true);
        break;
      case "enable-full-access":
        props.onEnableFullAccess?.(props.sessionId);
        break;
      default:
        break;
    }
  }, [
    failureActionsDisabled,
    handleFailureContinue,
    handleRetryResend,
    props.onEnableFullAccess,
    props.sessionId,
  ]);

  /**
   * 权限卡等待超时（SRS 4.1 BR-06 / 4.2.3 A3）：10 分钟无应答按拒绝处理并中止本轮。
   * 只作用于会话权限卡；沙箱审批与提问面板各有自己的策略/交互。
   */
  const permissionTimeoutRef = useRef<{ id: string; timer: number } | null>(null);
  useEffect(() => {
    const permission = props.activePermission;
    const current = permissionTimeoutRef.current;
    if (!permission) {
      if (current) window.clearTimeout(current.timer);
      permissionTimeoutRef.current = null;
      return;
    }
    if (current?.id === permission.id) return;
    if (current) window.clearTimeout(current.timer);
    const timer = window.setTimeout(() => {
      if (props.activePermission?.id !== permission.id) return;
      markSessionAbortReason(props.workspaceId, props.sessionId, "permission-timeout");
      props.respondPermission?.(permission.id, "reject");
      void handleAbort(true, undefined, false, false);
    }, SESSION_PERMISSION_WAIT_TIMEOUT_MS);
    permissionTimeoutRef.current = { id: permission.id, timer };
  }, [
    handleAbort,
    props.activePermission,
    props.respondPermission,
    props.sessionId,
    props.workspaceId,
  ]);
  useEffect(() => () => {
    if (permissionTimeoutRef.current) window.clearTimeout(permissionTimeoutRef.current.timer);
  }, []);

  const pendingInterventionRef = useRef<PendingQueuedIntervention | null>(null);
  const [interventionTick, setInterventionTick] = useState(0);
  const mafConnectionPhase = useMafConnectionStore(
    (state) => state.phases[mafConnectionKey(props.workspaceId, props.sessionId)] ?? null,
  );

  // Per-entry intervention: stop the current run, remove the chosen item from
  // the queue, and send it immediately with the existing conversation history.
  // If the new termination flow needs to wait for the realtime idle event, the
  // same click is resumed by the effect below instead of requiring a second click.
  // 队列条目真正发送时才开 queued-send attempt；入队阶段只是认领。
  const runQueuedEntrySend = useCallback(async (entry: QueuedDraftEntry): Promise<"sent" | "blocked"> => {
    const attempt = useComposerStateStore.getState().beginSendAttempt({
      kind: "queued-send",
      scope: props.sessionId,
      draft: entry.draft,
    });
    if (!attempt) return "blocked";
    try {
      const outcome = await sendDraft(entry.draft, entry.draft.attachments);
      if (outcome === "sent") useComposerStateStore.getState().acceptSendAttempt(props.sessionId, attempt.id);
      else useComposerStateStore.getState().failSendAttempt(props.sessionId, new Error("send_blocked"), attempt.id);
      return outcome;
    } catch (error) {
      useComposerStateStore.getState().failSendAttempt(props.sessionId, error, attempt.id);
      throw error;
    }
  }, [props.sessionId, sendDraft]);

  const finishQueuedIntervention = useCallback(async (id: string) => {
    const identitySignal = executionIdentitySignal();
    const entry = takeQueuedDraft(props.workspaceId, props.sessionId, id);
    if (!entry) {
      pendingInterventionRef.current = null;
      setInterventionTick(tick => tick + 1);
      return;
    }
    pendingInterventionRef.current = { id, phase: "sending" };
    try {
      if (await runQueuedEntrySend(entry) === "blocked") {
        useSessionQueueStore.getState().unshift(props.workspaceId, props.sessionId, entry);
      }
    } catch {
      if (!identitySignal.aborted) restoreQueuedDraftToComposer(entry.draft);
    } finally {
      pendingInterventionRef.current = null;
      setInterventionTick(tick => tick + 1);
    }
  }, [props.workspaceId, props.sessionId, runQueuedEntrySend, restoreQueuedDraftToComposer]);

  const handleQueuedIntervene = useCallback((id: string) => (
    runKeyedSingleFlight(replacementRequestsRef.current, `intervene:${id}`, async () => {
      if (pendingInterventionRef.current !== null) return;
      if (!getSessionQueue(props.workspaceId, props.sessionId).some(entry => entry.id === id)) return;
      // 在任何 await 之前阻止 FIFO 取队；恢复 effect 在 stopping 阶段不得抢先发送。
      pendingInterventionRef.current = { id, phase: "stopping" };
      drainSeqRef.current += 1;
      let awaitingIdle = false;
      const stopped = await handleAbort(true, () => {
        awaitingIdle = true;
        pendingInterventionRef.current = { id, phase: "await_idle" };
        setInterventionTick(tick => tick + 1);
      }, true);
      if (stopped) {
        await finishQueuedIntervention(id);
      } else if (!awaitingIdle) {
        pendingInterventionRef.current = null;
        setInterventionTick(tick => tick + 1);
      }
    })
  ), [handleAbort, finishQueuedIntervention, props.workspaceId, props.sessionId]);

  useEffect(() => {
    const pending = pendingInterventionRef.current;
    if (!canResumeQueuedIntervention({
      pending, chatStreaming, liveStatusType: liveStatus.type, sessionActivityStatus, mafConnectionPhase,
    }) || !pending) return;
    // 同步推进 sending，重复 effect 不得再次认领同一条。
    pendingInterventionRef.current = { id: pending.id, phase: "sending" };
    void finishQueuedIntervention(pending.id);
  }, [chatStreaming, interventionTick, liveStatus.type, mafConnectionPhase, queuedDrafts,
    finishQueuedIntervention, sessionActivityStatus]);

  const handleDismissError = useCallback(() => {
    setError(null);
    useSessionActivityStore.getState().clearError(props.workspaceId, props.sessionId);
  }, [props.sessionId, props.workspaceId]);

  useEffect(() => {
    if (sessionActivityStatus === "idle") setSending(false);
  }, [sessionActivityStatus]);

  // Drain queued follow-ups one at a time. Pops the first item, sends it,
  // then awaits the session returning to idle before popping the next.
  //
  // Gate: drainGateRef prevents the effect from re-entering when the store
  // write changes queuedDrafts (an effect dependency). Without it the effect
  // can fire again before chatStreaming flips to true, popping the second item
  // concurrently and losing the first.
  const drainGateRef = useRef(false);
  const drainSeqRef = useRef(0);
  // 一轮 drain 结束后重新评估 effect。本轮跑完时会话早已回到 idle，那些状态依赖
  // 不会再变；没有这个显式的「踢一脚」，闸门放开后就再没有东西唤醒下一条。
  const [drainTick, setDrainTick] = useState(0);

  // Invalidate any in-flight drain (deferred send / idle poll) when the surface
  // unmounts（复合 key 重挂载 = 旧实例卸载；实例内 workspaceId/sessionId 恒定，
  // 纯 unmount cleanup 即可）。
  useEffect(() => {
    return () => {
      drainSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (drainGateRef.current) return;
    if (queuedDrafts.length === 0) return;
    if (shouldBlockQueueDrainForIntervention(pendingInterventionRef.current)) return;
    if (chatStreaming || liveStatus.type !== "idle") return;
    if (!canDrainQueuedDraft(queuedDrafts[0], sessionActivityStatus === "error")) return;
    // MAF 不可用时本会话停在「连接暂停」流程里（MafConnectionBar 等用户选重连 /
    // 关闭校验 / 结束任务），期间的拦截与重发由输出门控与 reconnectWorkspaceMaf
    // 统一收口。此时继续 drain 会绕过这套收口，把整队静默消耗成一串没有正常
    // 回答的消息，而用户以为队还排着。
    if (getMafConnectionPhase(props.workspaceId, props.sessionId) !== null) return;
    // Token 超额闸门由 sendDraft → ensureTokenBalanceAllowsSend 统一处理
    //（自建模型豁免）；blocked 时下方会 restore 队首。

    const workspaceId = props.workspaceId;
    const sessionId = props.sessionId;
    const identitySignal = executionIdentitySignal();
    const seq = ++drainSeqRef.current;
    const restore = (entry: QueuedDraftEntry) => {
      if (identitySignal.aborted) return;
      useSessionQueueStore.getState().unshift(workspaceId, sessionId, entry);
    };

    drainGateRef.current = true;
    // 取走队首与实际发送之间隔着一次 React 提交，所以「读+删」必须原子完成，
    // 否则同一条可能被弹两次（见 takeQueueHead）。
    const nextEntry = takeQueueHead(workspaceId, sessionId);
    if (!nextEntry) {
      drainGateRef.current = false;
      return;
    }

    // Defer the actual send so React commits the queue write + any state
    // changes from sendDraft (setSending) before the next effect tick.
    setTimeout(async () => {
      if (identitySignal.aborted) return;
      if (seq !== drainSeqRef.current || pendingInterventionRef.current !== null) {
        restore(nextEntry);
        drainGateRef.current = false;
        setDrainTick(tick => tick + 1);
        return;
      }
      const attempt = useComposerStateStore.getState().beginSendAttempt({
        kind: "queued-send",
        scope: sessionId,
        draft: nextEntry.draft,
      });
      if (!attempt) {
        drainGateRef.current = false;
        restore(nextEntry);
        return;
      }
      const advance = await drainQueuedDraft(nextEntry, {
        isCurrent: () => !identitySignal.aborted && seq === drainSeqRef.current,
        send: (draft) => sendDraft(draft, draft.attachments, { restoreComposerOnFailure: false }),
        restore,
        waitUntilSettled: async () => {
          while (!identitySignal.aborted && seq === drainSeqRef.current) {
            await sleep(DRAIN_POLL_INTERVAL_MS);
            if (getMafConnectionPhase(workspaceId, sessionId) !== null) break;
            const run = useSessionActivityStore.getState().getRun(workspaceId, sessionId);
            if (resolveDrainWait(run) === "done") break;
          }
        },
      });
      if (advance) useComposerStateStore.getState().acceptSendAttempt(sessionId, attempt.id);
      else useComposerStateStore.getState().failSendAttempt(sessionId, new Error("queued_send_not_accepted"), attempt.id);
      drainGateRef.current = false;
      if (advance) setDrainTick((tick) => tick + 1);
    }, 0);
  }, [queuedDrafts, drainTick, interventionTick, chatStreaming, liveStatus.type, sessionActivityStatus, mafConnectionPhase, sendDraft, props.workspaceId, props.sessionId]);

  useEffect(() => {
    props.onDraftChange(buildDraft(draft, attachments));
  }, [attachments, buildDraft, draft, props.onDraftChange]);

  const handleAttachFiles = (files: File[]) => {
    if (!props.attachmentsEnabled) {
      toast.warning(props.attachmentsDisabledReason ?? "Attachments are unavailable.");
      return;
    }
    if (!files.length) return;
    const next = buildComposerAttachments(files);
    setComposerAttachments(props.sessionId, [...attachments, ...next]);
  };

  const handleRemoveAttachment = (id: string) => {
    const target = attachments.find((item) => item.id === id);
    if (target?.previewUrl) {
      URL.revokeObjectURL(target.previewUrl);
    }
    setComposerAttachments(props.sessionId, attachments.filter((item) => item.id !== id));
  };

  const handleInsertMention = (kind: "agent" | "file", value: string) => {
    setComposerDraft(props.sessionId, draft.replace(/@([^\s@]*)$/, `@${encodeComposerMentionValue(value)} `));
    setComposerMentions(props.sessionId, { ...mentions, [value]: kind });
  };

  // 文件卡片「引用」按钮：将文件路径以 @mention 形式插入输入框。
  // 实现收敛在 artifact-actions.quoteFileToComposer（产物右键菜单的
  // 「添加到对话框」也走同一份逻辑）。
  const handleQuoteFile = useCallback((filePath: string) => {
    quoteFileToComposer(props.sessionId, filePath);
  }, [props.sessionId]);

  // 产物右键菜单「添加到对话框」引用值同源：产物行统一经引擎文件列表匹配取
  // @ 同形态的工作区相对路径再插入；工作区外绝对路径（source 交付）经服务端
  // 授权核验后引用原路径，失败 toast 且不插入。实现收敛在 artifact-actions
  // （FILE-33 单一来源）；searchFiles 复用 composer @ 引用的同一数据源（30s 缓存）。
  const handleQuoteFileMatched = useCallback((filePath: string, sessionId: string) => {
    void quoteArtifactFileMatched({
      searchFiles: props.searchFiles,
      sessionId,
      path: filePath,
      client: props.client,
      workspaceId: props.serverWorkspaceId,
    });
  }, [props.searchFiles, props.client, props.serverWorkspaceId]);

  // 产物右键菜单桥接：reveal/saveAs 的实现收敛在 artifact-actions（单一权威
  // 来源），这里只绑定当前会话上下文。远端工作区/Web 端不注入 onRevealArtifact，
  // 消息列表菜单项随之置灰。
  const handleRevealArtifact = useCallback((filePath: string, sessionId: string) => {
    void revealArtifactInFolder({
      client: props.client,
      workspaceId: props.serverWorkspaceId,
      sessionId,
      path: filePath,
      remoteWorkspace: props.isRemoteWorkspace,
    });
  }, [props.client, props.serverWorkspaceId, props.isRemoteWorkspace]);

  const handleSaveArtifactAs = useCallback((input: ArtifactSaveInput, sessionId: string) => {
    void saveArtifactAs({
      client: props.client,
      workspaceId: props.serverWorkspaceId,
      sessionId,
      input,
    });
  }, [props.client, props.serverWorkspaceId]);

  const handleQuoteUrl = useCallback((url: string) => {
    quoteArtifactToComposer(props.sessionId, { kind: "url", value: url });
  }, [props.sessionId]);

  const canBridgeRevealArtifact = isElectronRuntime() && !props.isRemoteWorkspace;

  // 产物 Tooltip 绝对路径解析：与「打开所在文件夹」同一服务端解析通道
  // （workspace-file-path 单一入口），外加进程内缓存；失败返回 null，
  // 卡片回退相对路径展示，不影响任何点击行为。
  const handleResolveArtifactAbsolutePath = useCallback(async (filePath: string, sessionId: string) => {
    return resolveWorkspaceFileAbsolutePathCached({
      client: props.client,
      workspaceId: props.serverWorkspaceId,
      sessionId,
      path: filePath,
    });
  }, [props.client, props.serverWorkspaceId]);

  // 文件卡片「大小」查询：按工作区相对路径 stat，失败/不存在返回 null（卡片显示 —）。
  // sessionId 由调用侧传入（scratch 工作区按会话子目录隔离文件路由）。
  const handleStatFile = useCallback(async (filePath: string, sessionId: string) => {
    try {
      const stat = await props.client.statWorkspaceFile(props.serverWorkspaceId, filePath, sessionId);
      return stat.ok && stat.exists && typeof stat.size === "number" ? stat.size : null;
    } catch {
      return null;
    }
  }, [props.client, props.serverWorkspaceId]);

  const handleRemoveMention = (value: string) => {
    const token = `@${encodeComposerMentionValue(value)}`;
    const next = draft.includes(`${token} `) ? draft.replace(`${token} `, "") : draft.replace(token, "");
    setComposerDraft(props.sessionId, next);
    const nextMentions = { ...mentions };
    delete nextMentions[value];
    setComposerMentions(props.sessionId, nextMentions);
  };

  // 输入框里文件引用胶囊的「单击即预览」：引用值来自引擎文件列表的工作区相对路径，
  // 直接在已核验产物集里命中目标后，复用会话页既有的 onOpenTarget 通道落工作台
  // （不另写第二条打开通道，FILE-33 同源）。命不中（文件已删、尚未核验）就不打开，
  // 避免把失效路径带进预览报 File not found。
  const handleOpenMention = useCallback((value: string) => {
    const target = resolveCollectibleTargetByPath(value, combinedOpenTargets);
    if (target) props.onOpenTarget?.(target);
  }, [combinedOpenTargets, props.onOpenTarget]);

  const handlePasteText = (text: string) => {
    const id = `paste-${Math.random().toString(36).slice(2)}`;
    const label = `${id.slice(-4)} · ${text.split(/\r?\n/).length} lines`;
    setComposerPasteParts(props.sessionId, [...pasteParts, { id, label, text, lines: text.split(/\r?\n/).length }]);
    setComposerDraft(props.sessionId, `${draft}[pasted text ${label}]`);
  };

  const handleExpandPastedText = (id: string) => {
    const part = pasteParts.find((item) => item.id === id);
    if (!part) return;
    setComposerDraft(props.sessionId, draft.replace(`[pasted text ${part.label}]`, part.text));
    setComposerPasteParts(props.sessionId, pasteParts.filter((item) => item.id !== id));
  };

  const handleRemovePastedText = (id: string) => {
    const target = pasteParts.find((item) => item.id === id);
    if (!target) return;
    setComposerDraft(props.sessionId, draft.replace(`[pasted text ${target.label}]`, ""));
    setComposerPasteParts(props.sessionId, pasteParts.filter((item) => item.id !== id));
  };

  const handleUnsupportedFileLinks = (links: string[]) => {
    if (!links.length) return;
    setComposerDraft(props.sessionId, `${draft}${draft && !draft.endsWith("\n") ? "\n" : ""}${links.join("\n")}`);
  };

  const typeComposerText = useCallback(async (text: string) => {
    window.dispatchEvent(new Event("openwork:focusPrompt"));
    setComposerDraft(props.sessionId, text);
    await waitForControl(40);
  }, [props.sessionId, setComposerDraft]);

  useEffect(() => {
    const handleVoiceTranscript = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const detail: unknown = event.detail;
      if (!detail || typeof detail !== "object" || Array.isArray(detail) || !("text" in detail) || typeof detail.text !== "string") return;
      const text = detail.text;
      void typeComposerText(text);
      props.onDraftChange(buildDraft(text, attachments));
      recordInspectorEvent("voice.transcript.applied", {
        workspaceId: props.workspaceId,
        sessionId: props.sessionId,
        length: text.length,
      });
    };
    window.addEventListener("openwork:voice-transcript", handleVoiceTranscript);
    return () => window.removeEventListener("openwork:voice-transcript", handleVoiceTranscript);
  }, [attachments, buildDraft, props.onDraftChange, props.sessionId, props.workspaceId, typeComposerText]);

  const composerSetTextControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "composer.set_text",
    label: "Type into the composer",
    description: "Replace the current session draft and type the supplied text visibly.",
    sideEffect: "none",
    requiresArgs: true,
    args: [{ name: "text", type: "string", required: true, description: "Prompt text to place in the composer." }],
    previewArgs: { text: DEFAULT_COMPOSER_CONTROL_TEXT },
    targetRef: composerShellRef,
    execute: async (args, helpers) => {
      const text = controlTextArgument(args);
      helpers.setNarration(`Typing ${text.length.toLocaleString()} characters into the composer…`);
      await typeComposerText(text);
      props.onDraftChange(buildDraft(text, attachments));
      return { draftLength: text.length };
    },
  }), [attachments, buildDraft, props.onDraftChange, typeComposerText]);
  useControlAction(composerSetTextControlAction);

  const composerEnhancing = useComposerStateStore((state) => isComposerEnhancing(state, props.sessionId));
  const composerSendControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "composer.send",
    label: "Send the composer prompt",
    description: "Send the currently visible composer draft to the active session.",
    sideEffect: "mutation",
    disabled: composerEnhancing || props.modelUnavailable || (!draft.trim() && attachments.length === 0) || model.transitionState !== "idle",
    targetRef: composerShellRef,
    execute: async () => {
      await handleSend();
      return true;
    },
  }), [attachments.length, composerEnhancing, draft, handleSend, model.transitionState, props.modelUnavailable]);
  useControlAction(composerSendControlAction);

  const composerStopControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "composer.stop",
    label: "Stop the current run",
    description: "Stop the current streaming session run.",
    sideEffect: "mutation",
    disabled: !chatStreaming,
    targetRef: composerShellRef,
    execute: async () => {
      await handleAbort();
      return true;
    },
  }), [chatStreaming, handleAbort]);
  useControlAction(composerStopControlAction);

  const skillDisplayQueryKey = useMemo(
    () => skillDisplayStateQueryKey(props.workspaceId, accountId),
    [props.workspaceId, accountId],
  );

  // 技能列表 + 显示名走共享 React Query 缓存（键含 workspaceId + accountId，
  // 与数据作用域一致；首页 draft 技能选择器消费同一键，见 shared/skill-display-query.ts）。
  // staleTime: Infinity：「切 workspace/账户才重拉」；运行期技能增删的失效挂在
  // 引擎 reload 成功的 invalidate 上（技能安装/同步的权威落地信号），composer
  // 打开 `/` 菜单/技能选择器时的 listSkills() 强制刷新兜底（见下）。
  // refetch 失败时 React Query 保留上一份数据 —— 与原 effect「瞬时失败不清空
  // 正在渲染的显示名」的语义一致；placeholderData 保持切 workspace 时沿用上一份
  // 直到新数据落地（原 useState 的滞留行为）。
  const skillDisplayQuery = useQuery<SessionSkillDisplayState>({
    queryKey: skillDisplayQueryKey,
    queryFn: () => fetchSessionSkillDisplayState({
      client: props.client,
      workspaceId: props.workspaceId,
      serverWorkspaceId: props.serverWorkspaceId,
      accountId,
    }),
    staleTime: Infinity,
    // 瞬态失败（超时/网络/冷启动 5xx）有界重试，业务错误不重；错误兜底由可用性
    // 恢复重拉（refetchErroredWorkspaceRuntimeQueries）接管。
    retry: transientRequestRetry,
    placeholderData: keepPreviousData,
  });
  // 合成技能卡片（专家管理者入口）按会话实时叠加，不进缓存（跨会话泄漏）。
  const skillDisplayState = useMemo(
    () => overlaySyntheticSkillCard(
      skillDisplayQuery.data ?? EMPTY_SKILL_DISPLAY_STATE,
      props.getSyntheticSkillCard?.() ?? null,
    ),
    [skillDisplayQuery.data, props.getSyntheticSkillCard],
  );
  // 交给输入框技能选择器的两档列表（用户技能 + 内置技能）；会话气泡反解析仍用
  // skillDisplayState.skills（未收窄），避免被隐藏技能丢展示名。
  const toolSkills = skillDisplayState.pickerSkills;
  const skillDisplayNames = skillDisplayState.displayNames;

  // 技能「生效 / 未生效」标识：判据唯一来自服务端应用状态（pendingSkillIds），
  // 与技能列表缓存同一批失效点刷新（见 shared/skill-application-query.ts）。
  const skillApplication = useSkillApplicationState({ client: props.client });
  // 徽标里的「立即生效」：工作区忙时 requestEngineReload(mode:"prompt") 会弹出三选一，
  // 用户选「等待」则保持未生效；重载真正落地后由 reload 成功处的失效点清掉徽标。
  const applyPendingSkill = useCallback(async () => {
    await requestEngineReload(props.workspaceId, { mode: "prompt", promptOrigin: "user", ifChanged: true });
    await invalidateSkillApplicationState();
  }, [props.workspaceId]);

  const queryClient = useQueryClient();
  // composer 打开 `/` 菜单 / 技能选择器时调用：强制拉新（staleTime: 0 绕过
  // Infinity 缓存）并写回同一缓存键，useQuery 观察者同步拿到最新技能列表。
  const listSkills = useCallback(async (): Promise<SkillCard[]> => {
    const next = await refreshSessionSkillDisplayState(queryClient, {
      client: props.client,
      workspaceId: props.workspaceId,
      serverWorkspaceId: props.serverWorkspaceId,
      accountId,
    });
    return overlaySyntheticSkillCard(next, props.getSyntheticSkillCard?.() ?? null).pickerSkills;
  }, [accountId, queryClient, props.client, props.getSyntheticSkillCard, props.workspaceId]);

  const handleUploadInboxFiles = async (files: File[]) => {
    const input = files.filter(Boolean);
    if (!input.length) return;
    try {
      const results = await Promise.all(input.map((file) => props.client.uploadInbox(props.serverWorkspaceId, file)));
      return results;
    } catch (nextError) {
      toast.warning(nextError instanceof Error ? nextError.message : "Shared folder upload failed");
      throw nextError;
    }
  };

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const sessionScroll = useSessionScrollController({
    selectedSessionId: props.sessionId,
    renderedMessages,
    containerRef: scrollRef,
    contentRef,
  });

  // 「向上滚动加载更多」：补页前记录视口锚点，旧消息 prepend 进列表后按
  // scrollHeight 差补偿 scrollTop，视口停留在原消息上不跳动。锚点取后即清，
  // 流式追加不触发补偿；空转（游标未就绪 / 无更早消息）时丢弃锚点。
  const olderPagesAnchorRef = useRef<{ height: number; top: number } | null>(null);
  const historyLoadOlder = history.loadOlder;
  const historyCanLoadOlder = history.canLoadOlder;
  const historyLoading = history.state.loading;
  const loadOlderWithAnchor = useCallback(async () => {
    const container = scrollRef.current;
    if (container) olderPagesAnchorRef.current = { height: container.scrollHeight, top: container.scrollTop };
    const applied = await historyLoadOlder();
    if (!applied) olderPagesAnchorRef.current = null;
  }, [historyLoadOlder]);
  // 滚动哨：接近顶部且还能加载更早历史时触发补全；补全内部 single-flight，
  // 自动补全与手动滚顶共享同一个在飞请求。
  const loadOlderAtTop = useCallback((container: HTMLDivElement | null) => {
    if (!container || container.scrollTop > 80 || !historyCanLoadOlder || historyLoading) return;
    void loadOlderWithAnchor();
  }, [historyCanLoadOlder, historyLoading, loadOlderWithAnchor]);
  useLayoutEffect(() => {
    const anchor = olderPagesAnchorRef.current;
    const container = scrollRef.current;
    if (!anchor || !container) return;
    olderPagesAnchorRef.current = null;
    const delta = container.scrollHeight - anchor.height;
    if (delta > 0) container.scrollTop = anchor.top + delta;
  }, [renderedMessages]);

  // 用户发送新消息后置顶：sendDraft 写入 pendingPinMessageIdRef，乐观气泡
  // 渲染提交后（renderedMessages 变化触发本 effect）取出，双 rAF 等布局结算，
  // 调用 scrollMessageToTop 平滑滚到该用户消息顶部。取后即清空 ref，避免
  // 流式追加 assistant 消息时重复置顶。切会话时 ref 由上方 session 切换逻辑
  // 自然失效（新会话首次 effect 运行时 ref 为空）。
  useEffect(() => {
    const id = pendingPinMessageIdRef.current;
    if (!id) return;
    pendingPinMessageIdRef.current = null;
    const raf = window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        sessionScroll.scrollMessageToTop(id, "smooth");
      });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [renderedMessages, sessionScroll.scrollMessageToTop]);

  // 流式结束（chatStreaming true→false）后清空 content 撑开的 minHeight，
  // 避免短回复底部撑开空白残留。副作用：若 assistant 内容 < clientHeight，
  // scrollableDistance 归 0，浏览器夹回 scrollTop=0，用户消息从视窗顶回到
  // 自然位置——符合「消息结束不再强制置顶」语义。assistant 内容 ≥ minHeight
  // 时 min-height 已自动失效，清空无视觉变化。
  const prevStreamingRef = useRef(false);
  useEffect(() => {
    if (prevStreamingRef.current && !chatStreaming) {
      sessionScroll.clearPinExpansion();
    }
    prevStreamingRef.current = chatStreaming;
  }, [chatStreaming, sessionScroll.clearPinExpansion]);

  const handleMessageListDispatchAction = useCallback((action: DispatchAction) => {
    if (action.target === "settings" && action.action === "open") {
      props.onOpenSettingsSection?.(action.section);
    }
  }, [props.onOpenSettingsSection]);

  const handleMessageListSetPrompt = useCallback((prompt: string) => {
    void typeComposerText(prompt);
  }, [typeComposerText]);

  const handleRevertToUserMessage = useCallback((messageId: string) => {
    props.onRevertToMessage?.(messageId, props.sessionId);
  }, [props.onRevertToMessage, props.sessionId]);

  const handleForkAtMessage = useCallback((messageId: string) => {
    props.onForkAtMessage?.(messageId, props.sessionId);
  }, [props.onForkAtMessage, props.sessionId]);

  const sessionScrollTopControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "session.scroll_top",
    label: "Go to the top of the session",
    description: "Scroll the visible session transcript to the first messages.",
    sideEffect: "none",
    execute: () => {
      const container = scrollRef.current;
      if (!container) return { ok: false, error: "Session transcript is not mounted" };
      container.scrollTo({ top: 0, behavior: "smooth" });
      return { ok: true, position: "top" };
    },
  }), []);
  useControlAction(sessionScrollTopControlAction);

  const sessionScrollBottomControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "session.scroll_bottom",
    label: "Go to the bottom of the session",
    description: "Scroll the visible session transcript to the newest messages and composer area.",
    sideEffect: "none",
    execute: () => {
      sessionScroll.jumpToLatest("smooth");
      return { ok: true, position: "bottom" };
    },
  }), [sessionScroll.jumpToLatest]);
  useControlAction(sessionScrollBottomControlAction);

  const sessionLatestMessageControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "session.latest_message",
    label: "Read the latest session message",
    description: "Return the latest visible message in the current session transcript.",
    sideEffect: "none",
    execute: () => {
      const message = renderedMessages[renderedMessages.length - 1];
      if (!message) return { ok: false, error: "No messages are visible in this session" };
      return {
        ok: true,
        sessionId: props.sessionId,
        index: renderedMessages.length - 1,
        role: message.role,
        text: messageToReadableText(message),
      };
    },
  }), [props.sessionId, renderedMessages]);
  useControlAction(sessionLatestMessageControlAction);

  const sessionReadTranscriptControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "session.read_transcript",
    label: "Read the current session transcript",
    description: "Return the last messages from the current session transcript as readable text, including the session ID, title, and message count.",
    sideEffect: "none",
    args: [{ name: "count", type: "number", required: false, description: "Number of recent messages to return, from 1 to 30. Defaults to 10." }],
    execute: (args) => {
      const count = typeof args === "object" && args !== null && "count" in args && typeof (args as { count?: unknown }).count === "number"
        ? Math.min(Math.max(1, (args as { count: number }).count), 30)
        : 10;
      const total = renderedMessages.length;
      const slice = renderedMessages.slice(-count);
      if (!slice.length) return { ok: false, error: "No messages in this session" };
      return {
        ok: true,
        sessionId: props.sessionId,
        messageCount: total,
        returned: slice.length,
        messages: slice.map((message, index) => ({
          index: total - slice.length + index,
          role: message.role,
          text: messageToReadableText(message),
        })),
      };
    },
  }), [props.sessionId, renderedMessages]);
  useControlAction(sessionReadTranscriptControlAction);
  const columnInsetClass = props.sidePanelOpen ? SESSION_COLUMN_INSET_OPEN : SESSION_COLUMN_INSET_CLOSED;
  const columnFrameClass = props.sidePanelOpen ? SESSION_COLUMN_FRAME_OPEN : SESSION_COLUMN_FRAME_CLOSED;
  const pillsFrameClass = props.sidePanelOpen ? SESSION_PILLS_FRAME_OPEN : SESSION_PILLS_FRAME_CLOSED;
  // 底部半透明遮罩：仅内容可滚动且未吸底时显示（浏览中 / 滚到一半）。
  const sessionCanScroll = useSessionScrollStore((state) =>
    selectSessionCanScroll(state.canScrollById, props.sessionId),
  );
  const sessionStickyBottom = useSessionScrollStore((state) =>
    selectSessionIsStickyBottom(state.sessions, props.sessionId),
  );
  const showBottomFadeMask = sessionCanScroll && !sessionStickyBottom;

  return (
    <DevProfiler id="SessionSurface">
    <div className="flex h-full min-h-0 flex-col [font-family:var(--mw-font-family-cn)]">
      {model.transitionState === "switching" && showDelayedLoading ? (
        <div className="flex justify-center px-6 pt-4">
          <div className="rounded-full border border-dls-border bg-dls-hover/80 px-3 py-1 text-xs text-dls-secondary">
            {t("session.switching")}
          </div>
        </div>
      ) : null}

      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          data-session-messages="true"
          aria-hidden={Boolean(viewSubSessionId)}
          onWheel={(event) => {
            sessionScroll.markScrollGesture(event.target);
          }}
          onTouchStart={(event) => {
            sessionScroll.markScrollGesture(event.target);
          }}
          onTouchMove={(event) => {
            sessionScroll.markScrollGesture(event.target);
          }}
          onPointerDown={(event) => {
            if (event.target !== event.currentTarget) return;
            sessionScroll.markScrollGesture(event.currentTarget);
          }}
          onScroll={(event) => {
            sessionScroll.handleScroll(event);
            loadOlderAtTop(event.currentTarget);
          }}
          className={`absolute inset-x-0 bottom-0 overscroll-y-contain ${SESSION_SCROLLBAR_GUTTER_ALIGN} ${columnInsetClass} py-4 top-6`}
        >
          <div ref={contentRef} className={columnFrameClass}>
            {pendingSessionLoad ? (
              // 冷缓存切换窗口：立即给骨架占位（此前此处落空到 MessageList 空数组
              // → WelcomeHero 闪现）。离线暂停时给等待网络的明确说明，避免无限骨架；
              // 超 2s 的慢加载升级为「正在打开任务…」明示卡。
              snapshotPhase === "paused" ? (
                <SessionContentNotice message={t("session.history_offline")} />
              ) : showDelayedLoading ? (
                <div className="px-6 py-16">
                  <div className="mx-auto max-w-sm rounded-3xl border border-dls-border bg-dls-hover/60 px-8 py-10 text-center">
                    <div className="text-sm text-dls-secondary">{t("session.opening")}</div>
                  </div>
                </div>
              ) : (
                <SessionTranscriptSkeleton />
              )
            ) : (snapshotQuery.isError || error) && !snapshot && renderedMessages.length === 0 ? (
              <div className="px-6 py-8">
                {error ? (
                  <SessionErrorCard
                    error={error}
                    onDismiss={handleDismissError}
                    onChangeModel={props.onChangeModel}
                    onFailureAction={handleFailureAction}
                    actionsDisabled={failureActionsDisabled}
                    reportSession={{ workspaceId: props.workspaceId, sessionId: props.sessionId }}
                  />
                ) : (
                  <div className="mx-auto max-w-[862px]">
                    <SessionFailureCard
                      record={presentationFailureRecord(resolveMobileWorkError("sessionFailed"))}
                      session={{ workspaceId: props.workspaceId, sessionId: props.sessionId }}
                    />
                  </div>
                )}
                {snapshotQuery.isError ? (
                  <div className="mt-3 flex justify-center">
                    <button
                      type="button"
                      onClick={() => { void snapshotQuery.refetch(); }}
                      className="rounded-lg border border-[var(--mw-brand)]/30 bg-[var(--mw-brand-bg)] px-4 py-2 text-sm font-medium text-[var(--mw-brand)]"
                    >
                      {t("session.history_retry")}
                    </button>
                  </div>
                ) : null}
              </div>
            ) : sessionContentPhase === "running" ? (
              <div className="px-6 py-12">
                <AssistantWaitingCard label={getSessionActivityStatusLabel(effectiveActivityStatus)} />
              </div>
            ) : renderedMessages.length === 0 && snapshot && snapshot.messages.length === 0 && error ? (
              <SessionErrorCard
                error={error}
                onDismiss={handleDismissError}
                onChangeModel={props.onChangeModel}
                onFailureAction={handleFailureAction}
                actionsDisabled={failureActionsDisabled}
                reportSession={{ workspaceId: props.workspaceId, sessionId: props.sessionId }}
              />
            ) : sessionContentPhase === "backfilling" ? (
              <SessionContentNotice message={t("session.history_backfilling")} loading />
            ) : sessionContentPhase === "capped" ? (
              <SessionContentNotice
                message={history.canContinueSearch ? t("session.history_capped") : t("session.history_hard_limit")}
                actionLabel={history.canContinueSearch ? t("session.history_continue") : undefined}
                onAction={history.canContinueSearch ? () => { void history.continueSearch(); } : undefined}
              />
            ) : sessionContentPhase === "no-renderable-content" ? (
              <SessionContentNotice message={t("session.history_no_renderable")} />
            ) : sessionContentPhase === "unsupported" ? (
              <SessionContentNotice message={t("session.history_unsupported")} />
            ) : sessionContentPhase === "error" ? (
              <SessionContentNotice
                message={t("session.history_error")}
                actionLabel={t("session.history_retry")}
                onAction={() => { void history.retry(); }}
              />
            ) : (
              <DevProfiler id="MessageList">
                <OpenTargetProvider
                  openTargets={combinedOpenTargets}
                  onOpenTarget={props.onOpenTarget}
                >
                  <MessageListProvider
                    workspaceId={props.workspaceId}
                    sessionId={props.sessionId}
                    showThinking={showThinking}
                    developerMode={props.developerMode}
                    providerConnectedCount={props.providerConnectedCount ?? 0}
                    dispatchAction={handleMessageListDispatchAction}
                    setPrompt={handleMessageListSetPrompt}
                    onFailureAction={handleFailureAction}
                    failureActionsDisabled={failureActionsDisabled}
                    failureCardTarget={viewSubSessionId ? null : failureCardTarget}
                    interruptedRecoveryCardVisible={interruptedRecoveryCardVisible}
                    onRevertToUserMessage={handleRevertToUserMessage}
                    onForkAtMessage={handleForkAtMessage}
                    skillDisplayNames={skillDisplayNames}
                    onQuoteFile={handleQuoteFile}
                    onQuoteFileMatched={handleQuoteFileMatched}
                    onRevealArtifact={canBridgeRevealArtifact ? handleRevealArtifact : undefined}
                    onResolveArtifactAbsolutePath={handleResolveArtifactAbsolutePath}
                    onSaveArtifactAs={handleSaveArtifactAs}
                    onQuoteUrl={handleQuoteUrl}
                    statFile={handleStatFile}
                    expertProposal={props.expertProposal}
                    // MobileWork: 对话中的 step 默认展开。
                    defaultStepsOpen
                    searchQuery={props.searchQuery}
                  >
                    <>
                      {history.state.loading ? (
                        <div className="flex items-center justify-center gap-2 py-3 text-xs text-dls-secondary">
                          <Loader2 className="size-3.5 animate-spin" />
                          {t("session.history_backfilling")}
                        </div>
                      ) : null}
                      {renderedMessages.length > 0 && inlineHistoryNotice !== null ? (
                        <div className="flex items-center justify-center gap-2 py-2 text-xs text-dls-secondary">
                          <span>{inlineHistoryNotice.message}</span>
                          {inlineHistoryNotice.actionLabel && inlineHistoryNotice.onAction ? (
                            <button
                              type="button"
                              onClick={inlineHistoryNotice.onAction}
                              className="font-medium text-[var(--mw-brand)] hover:underline"
                            >
                              {inlineHistoryNotice.actionLabel}
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                      <MessageList
                        messages={messagesWithDeliverables}
                        showEmptyWelcome={showNewTaskWelcome}
                        status={status}
                        retryStatus={!retryNetworkGate && liveStatus.type === "retry" ? liveStatus : null}
                        networkGate={retryNetworkGate}
                        onRetryStop={handleRetryStop}
                        onRetryResend={handleRetryResend}
                        // 转录末尾活动指示：thinking / responding / waiting 分档文案。
                        assistantActivityStatus={assistantActivityIndicatorStatus}
                      />
                      {isNetworkDiagnosticsEnabled() ? (
                        <NetworkDiagnosticsDialog
                          open={networkDiagnosticsOpen}
                          onClose={() => setNetworkDiagnosticsOpen(false)}
                        />
                      ) : null}
                    </>
                  </MessageListProvider>
                </OpenTargetProvider>
              </DevProfiler>
            )}
            {/* 滚动浮层随内容渲染在末尾：夹在消息列尾部之后，滚到底时它落在内容流里
                （不再覆盖消息尾部的消耗统计行），浏览中仍吸在视口底部。 */}
            <SessionScrollOverlay
              sessionId={props.sessionId}
              isStreaming={chatStreaming}
              hasTranscript={renderedMessages.length > 0}
              onJumpToLatest={sessionScroll.jumpToLatest}
              onJumpToStartOfMessage={sessionScroll.jumpToStartOfMessage}
            />
          </div>
        </div>
        {showBottomFadeMask ? (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-[30px] bg-gradient-to-t from-[var(--mw-home-pane)] via-[var(--mw-home-pane)]/70 to-transparent"
          />
        ) : null}
        {viewSubSessionId ? (
          <div className="absolute inset-0 z-30 flex flex-col bg-dls-surface">
            <div
              data-session-messages="true"
              className={`min-h-0 flex-1 overflow-x-hidden overflow-y-auto bg-[var(--mw-surface)] ${columnInsetClass} py-4 dark:bg-dls-surface`}
            >
              <div className={columnFrameClass}>
                {childRenderMessages.length === 0 ? (
                  <div className="flex flex-col items-center gap-2 px-6 py-16 text-center text-sm text-dls-secondary">
                    <Loader2 className="size-5 animate-spin text-[var(--mw-brand)]" />
                    {childStreaming ? "子任务运行中，正在生成…" : "正在载入子任务…"}
                  </div>
                ) : (
                  <OpenTargetProvider openTargets={combinedOpenTargets} onOpenTarget={props.onOpenTarget}>
                    <MessageListProvider
                      workspaceId={props.workspaceId}
                      sessionId={viewSubSessionId}
                      // 工作台仍绑定主会话；子会话工具点开时面板开在主会话、读子会话 transcript。
                      workbenchSessionId={props.sessionId}
                      showThinking={showThinking}
                      developerMode={props.developerMode}
                      providerConnectedCount={props.providerConnectedCount ?? 0}
                      dispatchAction={handleMessageListDispatchAction}
                      setPrompt={handleMessageListSetPrompt}
                      onRevertToUserMessage={noopMessageAction}
                      onForkAtMessage={noopMessageAction}
                      skillDisplayNames={skillDisplayNames}
                      onQuoteFile={handleQuoteFile}
                      onQuoteFileMatched={handleQuoteFileMatched}
                      onRevealArtifact={canBridgeRevealArtifact ? handleRevealArtifact : undefined}
                      onResolveArtifactAbsolutePath={handleResolveArtifactAbsolutePath}
                      onSaveArtifactAs={handleSaveArtifactAs}
                      onQuoteUrl={handleQuoteUrl}
                      statFile={handleStatFile}
                      defaultStepsOpen
                      searchQuery={props.searchQuery}
                    >
                      <MessageList
                        messages={childRenderMessages}
                        status={childThreadStatus}
                        retryStatus={null}
                        assistantActivityStatus={resolveAssistantActivityIndicatorStatus(childActivity)}
                      />
                    </MessageListProvider>
                  </OpenTargetProvider>
                )}
              </div>
            </div>
          </div>
        ) : null}
      </div>

      <div ref={composerShellRef} className="shrink-0 px-0 pb-2 pt-2">
        <div className={columnInsetClass}>
          {/*
            pillsSectionRef 包裹整个专家胶囊 + 步骤条区域，其 clientWidth 不受步骤条位置影响。
            SubsessionPills 只上报 scrollWidth（内容固有宽度），父组件在此做比较。
            这样彻底消除因步骤条位置变化导致的反馈循环。

            步骤条渲染三种情况：
            1. 无专家团（subagentItems 为空）：SubsessionPills 返回 null，步骤条单独占一行，同时绝对定位不侵占消息列表高度空间。
            2. 有专家团 + 空间不够（stepPillAbove=true）：步骤条放在胶囊行上方右上角。
            3. 有专家团 + 空间够（stepPillAbove=false）：步骤条放在胶囊行右侧（同行）。

            空间判定标准：步骤条实测宽度 + 10px 间距 <= 专家团右侧可用宽度。
            位置切换时通过 motion.div 的淡入过渡实现平滑切换。
          */}
          <div ref={pillsSectionRef} className={pillsFrameClass}>
            {todoStep && subagentItems.length === 0 ? (
              <div className="flex justify-end border-b border-dls-border py-2 absolute right-0 bottom-0 z-10">
                <motion.div
                  key="todo-step-pill"
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.18, ease: "easeOut" }}
                >
                  <TodoStepPill current={todoStep.current} total={todoStep.total} sessionId={props.sessionId} onWidthChange={onStepPillWidthChange} />
                </motion.div>
              </div>
            ) : null}
            {subagentItems.length > 0 && todoStep && stepPillAbove ? (
              <div
                className="absolute right-0 z-10 flex justify-end pb-2.5"
                style={{ bottom: TODO_STEP_PILL_ABOVE_SUBSESSION_BOTTOM_PX }}
              >
                <motion.div
                  key="todo-step-pill"
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.18, ease: "easeOut" }}
                >
                  <TodoStepPill current={todoStep.current} total={todoStep.total} sessionId={props.sessionId} onWidthChange={onStepPillWidthChange} />
                </motion.div>
              </div>
            ) : null}
            {subagentItems.length > 0 ? (
              <div className="flex items-start gap-2.5">
                <div className="flex-1 min-w-0">
                  <SubsessionPills
                    items={subagentItems}
                    activeSubSessionId={viewSubSessionId}
                    onSelectMain={handleSelectMainSession}
                    onSelectSub={handleSelectSubSession}
                    displayNames={subagentDisplayNames}
                    onScrollWidthChange={setPillsScrollWidth}
                  />
                </div>
                {!stepPillAbove && todoStep ? (
                  <div className="shrink-0 pt-2">
                    <motion.div
                      key="todo-step-pill"
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.18, ease: "easeOut" }}
                    >
                      <TodoStepPill current={todoStep.current} total={todoStep.total} sessionId={props.sessionId} onWidthChange={onStepPillWidthChange} />
                    </motion.div>
                  </div>
                ) : null}
              </div>
            ) : null /* subagentItems.length === 0 时 SubsessionPills 返回 null，无需渲染 */}
          </div>
        </div>
        {(props.providerConnectedCount ?? 0) === 0 &&
        props.modelReadiness?.status !== "loading" &&
        props.modelReadiness?.status !== "retrying" ? (
          <button
            type="button"
            className="mx-3 mb-2 flex w-[calc(100%-1.5rem)] items-center gap-2 rounded-lg border border-amber-7/40 bg-amber-2/30 px-3 py-2 text-left text-xs text-amber-11 transition-colors hover:bg-amber-3/40"
            onClick={() => {
              if (props.modelReadiness?.status === "unreachable") {
                props.onModelReadinessRetry?.();
                return;
              }
              if (
                props.modelReadiness?.status === "empty" ||
                props.modelReadiness?.status === "auth-required"
              ) {
                props.onModelReadinessResolve?.();
                return;
              }
              props.onOpenSettingsSection?.("providers");
            }}
          >
            <span className="font-medium">
              {props.modelReadiness?.status === "auth-required"
                ? props.modelReadiness.failureReason === "worker-auth"
                  ? t("model_readiness.worker_auth_required")
                  : t("model_readiness.auth_required")
                : props.modelReadiness?.status === "unreachable"
                  ? t("model_readiness.unreachable")
                  : t("model_readiness.empty")}
            </span>
            <span className="text-amber-11/70">
              {props.modelReadiness?.status === "unreachable"
                ? t("model_readiness.retry_now")
                : props.modelReadinessResolveLabel ??
                  t("model_readiness.open_settings")}
            </span>
          </button>
        ) : null}
        {/* 不加 SESSION_SCROLLBAR_GUTTER_ALIGN：见常量注释；工具栏浮层需溢出可见。 */}
        <div className={`relative ${columnInsetClass}`}>
          <div className={columnFrameClass}>
          {/* 当前轮异常卡的落点：卡在输入框上方，不随消息流滚走；空时零高度。 */}
          <div ref={setFailureCardTarget} className="mb-3 empty:mb-0" />
          {/* 「执行已中断」恢复卡：与异常卡同位置、同一样式，卡在输入框上方。 */}
          {!viewSubSessionId && interruptedRecoveryCardVisible ? (
            <SessionInterruptedCard
              onContinue={handleInterruptedContinue}
              continueDisabled={failureActionsDisabled || Boolean(props.modelUnavailable)}
              onEndRun={async () => {
                const stopped = await stopWorkspaceSessionRecovery(props.workspaceId, props.sessionId);
                if (stopped) await handleAbort(true);
              }}
            />
          ) : null}
          {/* 会话恢复 / 安全校验 / 沙箱异常：与异常卡同一位置、同一套卡片样式。 */}
          {desktopOfflineRecoveryVisible || (!viewSubSessionId && !interruptedRecoveryCardVisible) ? (
            <SessionRecoveryBar
              workspaceId={props.workspaceId}
              sessionId={props.sessionId}
              onRetry={() => retryWorkspaceSessionRecovery(props.workspaceId, props.sessionId)}
              onStop={() => stopWorkspaceSessionRecovery(props.workspaceId, props.sessionId)}
              onEndRun={async () => {
                const stopped = await stopWorkspaceSessionRecovery(props.workspaceId, props.sessionId);
                if (stopped) await handleAbort(true);
              }}
              onTerminateTool={async () => {
                const recovery = getSessionRecovery(props.workspaceId, props.sessionId);
                if (recovery?.phase !== "paused" || recovery.pauseReason !== "tool") return;
                await terminateToolAndContinue(
                  () => handleAbort(true),
                  () => forceRetryWorkspaceSessionRecovery(props.workspaceId, recovery),
                );
              }}
            />
          ) : null}
          {!viewSubSessionId ? (
            <MafConnectionBar
              workspaceId={props.workspaceId}
              sessionId={props.sessionId}
              onReconnect={() => reconnectWorkspaceMaf(props.workspaceId, props.sessionId, resendMafPausedPrompt)}
              onDisableCheck={() => {
                void disableMafForSession(props.workspaceId, props.sessionId, resendMafPausedPrompt);
              }}
              onEndTask={() => endMafPausedTask(props.workspaceId, props.sessionId)}
            />
          ) : null}
          {!viewSubSessionId && sandbox && sandboxFault ? (
            <SandboxFaultCard
              message={sandboxFaultText(sandboxFault.message, t("sandbox.fault.fallback"))}
              onDismiss={sandbox.dismissFault}
              onOpenFeedback={() => {
                void openHelpFeedback(() => { toast.error(t("mw_settings.common.open_link_failed")); });
              }}
              onReport={() => openIssueFeedbackReport({
                defaultContent: t("sandbox.fault.report_content", {
                  type: sandboxFault.type,
                  message: sandboxFault.message,
                  timestamp: sandboxFault.timestamp,
                }),
                session: { workspaceId: props.workspaceId, sessionId: props.sessionId },
              })}
              onDisable={sandbox.disableSandbox}
            />
          ) : null}
          {!viewSubSessionId ? <TokenQuotaBar providerId={props.selectedModel.providerID} /> : null}
        <DevProfiler id="SessionComposer">
        <ReactSessionComposer
          composerScope={props.sessionId}
          allowContextCompaction={!viewSubSessionId && contextUsageRefreshKey(renderedMessages) !== null}
          contextUsage={!viewSubSessionId ? <ContextUsageIndicator workspaceId={props.workspaceId} serverWorkspaceId={props.serverWorkspaceId} sessionId={props.sessionId} client={props.client} messages={renderedMessages} compacting={sessionActivityStatus === "compacting"} streaming={chatStreaming} /> : undefined}
          draft={draft}
          mentions={mentions}
          sendMessageShortcut={local.prefs.sendMessageShortcut}
          onDraftChange={handleComposerDraftChange}
        onSend={handleSend}
        onQueue={handleQueue}
        onStop={() => { void handleAbort(); }}
        busy={chatStreaming}
        permissionMode={props.permissionMode}
        onPermissionModeChange={props.onPermissionModeChange}
homeChrome
        flushGutter
        contentMaxWidthClassName="w-full max-w-none"
        disabled={!snapshot || model.transitionState !== "idle" || Boolean(viewSubSessionId)}
        showInputMask={Boolean(viewSubSessionId)}
        onInputMaskAction={handleSelectMainSession}
        modelUnavailable={Boolean(props.modelUnavailable)}
        modelPreparing={Boolean(props.modelPreparing)}
        modelReadiness={props.modelReadiness}
        onModelReadinessRetry={props.onModelReadinessRetry}
        onModelReadinessResolve={props.onModelReadinessResolve}
        modelReadinessResolveLabel={props.modelReadinessResolveLabel}
        statusLabel={statusLabel(snapshot ?? undefined, chatStreaming)}
        modelPickerOpen={props.modelPickerOpen}
        selectedModel={props.selectedModel}
        allowAutoModel={props.allowAutoModel}
        onModelPickerOpenChange={props.onModelPickerOpenChange}
        onModelBehaviorOpenChange={props.onModelBehaviorOpenChange}
        onModelChange={props.onModelChange}
        attachments={attachments}
        onAttachFiles={handleAttachFiles}
        onRemoveAttachment={handleRemoveAttachment}
        attachmentsEnabled={props.attachmentsEnabled}
        attachmentsDisabledReason={props.attachmentsDisabledReason}
        modelVariantLabel={props.modelVariantLabel}
        modelVariant={props.modelVariant}
        modelBehaviorOptions={props.modelBehaviorOptions}
        onModelVariantChange={props.onModelVariantChange}
        agentLabel={props.agentLabel}
        selectedAgent={props.selectedAgent}
        activeLeadSessionId={props.sessionId}
        activeLeadWorkspaceId={props.activeLeadWorkspaceId}
        listAgents={props.listAgents}
        onSelectAgent={props.onSelectAgent}
        listCommands={props.listCommands}
        listSkills={listSkills}
        skills={toolSkills}
        skillPendingNames={skillApplication.pendingSkillIds}
        onApplyPendingSkill={applyPendingSkill}
        workspaceId={props.workspaceId}
        selectedToolIds={selectedToolIds}
        hasLinkedTools={hasLinkedTools}
        onToggleTool={handleToggleTool}
        onReconcileTools={handleReconcileTools}
        selectedKnowledgeBaseIds={selectedKnowledgeBaseIds}
        onToggleKnowledgeBase={handleToggleKnowledgeBase}
        onToggleConnector={props.onToggleConnector}
        onToggleInternalConnector={handleToggleInternalConnector}
        onNavigateToConnectors={props.onNavigateToConnectors}
        onNavigateToExperts={props.onNavigateToExperts}
        onNavigateToMyExperts={props.onNavigateToMyExperts}
        onOpenSettingsSection={props.onOpenSettingsSection}
        recentFiles={props.recentFiles}
        searchFiles={searchMentionFiles}
        onInsertMention={handleInsertMention}
        onRemoveMention={handleRemoveMention}
        onOpenMention={props.onOpenTarget ? handleOpenMention : undefined}
        onPasteText={handlePasteText}
        onUnsupportedFileLinks={handleUnsupportedFileLinks}
        pastedText={pasteParts}
        onExpandPastedText={handleExpandPastedText}
        onRemovePastedText={handleRemovePastedText}
        isRemoteWorkspace={props.isRemoteWorkspace}
          isSandboxWorkspace={props.isSandboxWorkspace}
          onUploadInboxFiles={props.onUploadInboxFiles ?? handleUploadInboxFiles}
          compactTopSpacing={Boolean(props.activeQuestion || props.activePermission || queuedMessages.length > 0)}
          hideInput={Boolean(props.activePermission || props.activeQuestion)}
          topAccessory={
            props.activeQuestion || props.activePermission || queuedMessages.length > 0 || sandboxApprovalPanel ? (
              <div>
                {queuedMessages.length > 0 ? (
                  <QueuedMessagesPanel
                    items={queuedMessages}
                    onIntervene={handleQueuedIntervene}
                    onEdit={editQueuedDraft}
                    onRemove={removeQueuedDraft}
                    onMove={moveQueuedDraftEntry}
                  />
                ) : null}
                {props.activeQuestion && !sandboxPanelWins && !props.activePermission ? (
                  <QuestionPanel
                    questions={props.activeQuestion.questions}
                    busy={props.questionReplyBusy ?? false}
                    onReply={(answers) => {
                      if (props.activeQuestion) {
                        props.respondQuestion?.(props.activeQuestion.id, answers);
                      }
                    }}
                  />
                ) : null}
                {!sandboxPanelWins && props.activePermission ? (
                  <PermissionApprovalPanel
                    permission={props.activePermission}
                    decision={props.activePermissionDecision ?? null}
                    originLabel={activePermissionOriginLabel}
                    workspaceRoot={props.workspaceRoot}
                    busy={props.permissionReplyBusy}
                    respondPermission={props.respondPermission}
                    onEnableFullAccess={props.onEnableFullAccess}
                    safeStringify={props.safeStringify}
                  />
                ) : null}
                {sandboxPanelWins ? sandboxApprovalPanel : null}
              </div>
            ) : null
          }
        />
        </DevProfiler>
        {/* AI 生成内容提示 */}
        <p className="mx-auto mt-1 max-w-[800px] px-4 text-center text-[14px] text-[var(--mw-gray-4)]">
          {t("composer.disclaimer")}
        </p>
          </div>
        </div>
      </div>
      {/* 异常卡「切换模型」：贴着卡片按钮弹出，内容与输入框的模型下拉同源。 */}
      {failureModelPick ? (
        <FailureModelPicker
          anchorRect={failureModelPick.rect}
          workspaceId={props.workspaceId}
          value={props.selectedModel}
          allowAuto={props.allowAutoModel}
          readiness={props.modelReadiness}
          onReadinessRetry={props.onModelReadinessRetry}
          onReadinessResolve={props.onModelReadinessResolve}
          readinessResolveLabel={props.modelReadinessResolveLabel}
          onConfigureModels={() => props.onOpenSettingsSection?.("models")}
          onChange={(model) => {
            props.onModelChange(model);
            // 真的选了模型才算处理过这次失败：按点开浮层的那条失败收起卡片。
            // 只是打开浮层又放弃时（onClose 不清标记）卡片保留，用户可以接着重发。
            dismissSessionFailureCard(props.workspaceId, props.sessionId, failureModelPick.cardKey);
          }}
          onClose={() => setFailureModelPick(null)}
        />
      ) : null}
      {/* Error display moved inline into the session conversation area */}
      {props.developerMode ? <SessionDebugPanel model={model} snapshot={snapshot} /> : null}
    </div>
    </DevProfiler>
  );
}
