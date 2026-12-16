import { captureIdentityGuard, qualifyIdentityResult } from "@/app/lib/execution-identity";
import { runManualCompaction, seedManualCompactionSnapshot } from "./manual-compaction";
import { claimComposerPayload, restoreComposerPayload } from "../surface/composer/claim-composer-payload";
import { isComposerEnhancing } from "../surface/composer/prompt-enhancement-state";
import { getSendAttempt } from "../surface/composer/send-attempt-store";
import { assertSendAttemptActive, type SendAttemptPhase } from "../surface/composer/send-attempt";
import { resolveComposerAgent } from "../surface/composer/work-mode";
import { resolveSessionDirectory } from "@/app/lib/session-directory-registry";
import { assertManualCompactionAllowed } from "../usage/manual-compaction-validation";
import { isCompactCommand } from "../surface/composer/slash-command";
// session-route 的发送编排组合根(Slice 3 PR 3.1 逐字下沉,零行为变化):续发
// (sendDraft,原 surfaceProps 内联 onSendDraft)与首发链(prepareFirstSend →
// createFirstSendSession → initializeFirstSendSession → submitFirstSend →
// registerFirstSendSession,加 resolveFirstSendTarget / runFirstSendRequest /
// sendNewTaskDraft,原 handleSendNewTaskDraft)。overlay 表现层(重试/返回草稿/
// 步骤与错误标题)仍留在 session-route。
//
// 依赖注入形状:route 每次 render 把依赖快照写入 depsRef(useEffect 同步,与
// workspaceOpencodeClientRef 同一 ref 桥模式),本模块方法在调用时读
// depsRef.current 并就地解构——方法身份恒定,且读取时点不早于原 useCallback
// 闭包(React 处理 discrete 事件前会先 flush passive effects)。下游消费方全部
// 是事件处理链(session-surface 的 submitDraft / resendMafPausedPrompt /
// handleRetryResend、new-task-draft 的 handleSend、route 的 retryFirstSend /
// enterCreatedFirstSendTask,均为 useCallback deps),没有任何 useEffect 依赖这
// 9 个函数的身份,故恒定身份无可观测差异。函数体逐字保留(含注释与既有缩进
// 风格),仅捕获变量改为各方法开头的 prelude 解构。
// 例外(Slice 3 PR 3.3):createFirstSendSession 末尾的「规则集缓存 + 档位登记」
// 两行改经 deps.actions.seedCreatedSessionPermission 调用 —— 权限控制已集中下沉到
// permission-controller,由 route 装配层注入其动作,两个 controller 互不感知;
// 写入内容(ruleset/mode)与先后顺序(先 mirror 后档位)不变。
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { Session } from "@opencode-ai/sdk/v2/client";
import { toast } from "@/components/ui/sonner";
import { captureAnalyticsEvent, markTaskRunStart } from "@/app/lib/analytics";
import type { OpenworkServerInfo } from "@/app/lib/desktop";
import { createClient, unwrap } from "@/app/lib/opencode";
import { compactSession, runSessionCommand, shellInSession } from "@/app/lib/opencode-session";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import {
  resolveWorkspaceEndpoint,
  workspaceOpencodeAuth,
  type ResolvedWorkspaceEndpoint,
} from "@/app/lib/workspace-endpoint";
import type { Client, ComposerDraft, ModelRef } from "@/app/types";
import { isDesktopRuntime } from "@/app/utils";
import { t } from "@/i18n";
import { requestEngineReload } from "@/react-app/kernel/engine-reload";
import { recordSkillUsage } from "@/react-app/domains/shared/skill-usage";
import { readSkillTokens } from "@/react-app/domains/session/surface/composer/skill-tokens";
import type { LocalContextValue } from "@/react-app/kernel/local-provider";
import {
  consumePendingExpertPreset,
  getDraftActiveLeadAgent,
  peekPendingExpertPreset,
  reportAgentTypeForPending,
  reportAssetIdForPending,
  setDraftActiveLeadAgent,
  setPendingExpertPreset,
  transferDraftActiveLeadAgentToSession,
  type PendingExpert,
} from "@/react-app/domains/experts/expert-handoff";
import {
  getSessionExpertBinding,
  type SessionExpertBinding,
} from "@/react-app/domains/experts/expert-manager-session";
import { beginMyExpertSend } from "@/react-app/domains/experts/expert-package-lifecycle";
import { reloadAndVerifyAssetPrimaryAgent } from "@/react-app/domains/experts/expert-summon-runtime";
import { markExpertPendingConfigItems } from "@/react-app/domains/experts/expert-pending-identity";
import { prepareAssetExpertSummon } from "@/react-app/domains/experts/asset-expert-summon";
import {
  installExpertOrTeamFromAssetPackage,
  installSkillFromAssetPackageWithProgress,
} from "@/react-app/domains/experts/install-from-asset-package";
import {
  collectPresetUpdateAssets,
  type CollectedPresetAsset,
} from "@/react-app/domains/experts/preset-update-collect";
import { runPresetUpdates } from "@/react-app/domains/experts/preset-update-run";
import {
  checkPresetUpdates,
  type PresetUpdate,
} from "@/react-app/domains/shared/preset-update-check";
import { resolveAssetInstallPackageVersion } from "@/react-app/domains/shared/assets-api";
import {
  expertsFinalizeAssetInstallation,
  expertsInspectAssetInstallation,
  listPresets,
  readPresetAssetMapping,
  readPresetVersionRecords,
  writePresetVersionRecord,
} from "@/react-app/domains/auth/mobilework-client";
import {
  createMobileWorkPresentationError,
  formatMobileWorkErrorTitle,
} from "@/react-app/domains/shared/errors/mobilework-error";
import {
  suppressSelfReloadEvents,
  type SelfReloadSuppression,
} from "@/react-app/domains/shared/session-skill-reconciliation";
import type {
  WorkspaceModelPrepareOptions,
  WorkspaceModelReadinessSnapshot,
} from "@/react-app/domains/connections/workspace-model-readiness";
import { NEW_TASK_DRAFT_SCOPE } from "@/react-app/domains/session/chat/new-task-draft";
import { resolveNewTaskFirstSendModel } from "@/react-app/domains/session/new-task-model-selection";
import {
  sessionBasePermissionRuleset,
  type SessionPermissionRuleset,
} from "@/react-app/domains/session/permission-ruleset";
import { resolveNewTaskDraftWorkspaceId } from "@/react-app/domains/session/resolve-default-new-task-workspace";
import { ensureTokenBalanceAllowsSend } from "@/react-app/domains/session/status/token-quota-preflight";
import {
  DRAFT_SEEDANCE_PANEL_SCOPE,
  activateSeedanceMode,
  clearSeedancePanelParams,
  getSeedanceModeParams,
  getSeedancePanelParams,
  isSeedanceVideoModeActive,
  type SeedanceModeParams,
} from "@/react-app/domains/session/seedance/seedance-mode-store";
import { sendSeedanceDraft } from "@/react-app/domains/session/seedance/seedance-driver";
import { registerSessionRecoveryRun } from "@/react-app/domains/session/status/session-recovery-store";
import { isBusySessionActivityStatus, useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store";
import { getComposerSelectedKnowledgeBaseIds, getComposerSelectedToolIds, useComposerStateStore } from "@/react-app/domains/session/surface/composer-state-store";
import { knowledgeMetadataFromIds } from "@/react-app/domains/session/knowledge-binding";
import { shouldEnterConversationBeforeLingxiRetrieve } from "@/react-app/domains/knowledge/lingxi-types";
import { isKnowledgeCenterEnabled } from "@/react-app/kernel/mock-flags";
import {
  buildToolSelectionPermissionRules,
  getConnectedConnectorIds,
  syncSessionToolSelectionPermissions,
} from "@/react-app/domains/session/surface/composer/tool-selection-permissions";
import type { PermissionMode } from "@/react-app/domains/session/surface/composer/permission-picker";
import { perfMark, perfSendBegin, perfSendPhase, perfSendStart, type SendTiming } from "@/react-app/domains/session/sync/perf-trace";
import type { AttachmentUploader, ModelInputCaps } from "@/react-app/domains/session/sync/prompt-attachment-parts";
import { createPromptMessageId } from "@/react-app/domains/session/sync/prompt-request-id";
import {
  clearOptimisticUserMessage,
  ensureWorkspaceSessionSync,
  seedOptimisticUserMessage,
  seedSessionState,
  trackWorkspaceSessionSync,
} from "@/react-app/domains/session/sync/session-sync";
import {
  createFirstSendSnapshotBackstop,
  type FirstSendSnapshotBackstop,
} from "@/react-app/shell/first-send-backstop";
import {
  MyExpertSourceNotFoundError,
  type PendingExpertPreparationResult,
} from "@/react-app/shell/pending-expert-preparation";
import {
  DEFAULT_WORKSPACE_NAME,
  ensureScratchWorkspace,
} from "@/react-app/shell/scratch-workspace";
import { writeActiveWorkspaceId, writeLastSessionFor, writeNewTaskHomepageWorkspaceId } from "@/react-app/shell/session-memory";
import { seedanceImagesFromDraft } from "@/react-app/shell/session-route-draft";
import {
  describeTaskCreateError,
  preferEngineSessionError,
} from "@/react-app/shell/session-route-errors";
import {
  dispatchPrompt,
  preparePromptRequest,
} from "@/react-app/shell/session-route-prompt";
import {
  ensurePromptAgentRegistered,
  focusPromptSoon,
} from "@/react-app/shell/session-route-session-utils";
import type { RouteWorkspace } from "@/react-app/shell/session-route-workspaces";
import {
  runFirstSendFlow,
  type FirstSendGate,
  type FirstSendPhase,
} from "./first-send-flow";
import {
  FirstSendModelUnreachableError,
  firstSendModelFailureMessage,
  runFirstSendPrepareWithRetry,
} from "./first-send-prepare-retry";
import { logModelReadinessDiagnostic } from "@/react-app/domains/connections/model-readiness-diagnostics";
import type { FirstSendSessionRegistry } from "./first-send-session-registry";

// 首发编排的跨步骤载荷/请求类型(自 shell/session-route-session-utils.ts 逐字
// 移入,使本模块自足;RouteWorkspace 等 shell 类型按既有先例 type-only 引用)。
export type PreparedFirstSend = {
  target: RouteWorkspace;
  endpoint: ResolvedWorkspaceEndpoint;
  workspaceClient: Client;
  workspaceRoot: string;
  model: ModelRef;
  agentForSend: string | null;
  seedanceModeParams: SeedanceModeParams | null;
};
export type FirstSendOverlayRequest = {
  draft: ComposerDraft;
  model: ModelRef | null;
  target: RouteWorkspace | null;
  phase: FirstSendPhase;
  session: Session | null;
  error: string | null;
  expertSelectionCleared?: boolean;
  /** 内置 preset 动态更新（PRD §4/§5）：checkPresetUpdates 判定需更新的资源；
   * null = 无更新/检查失败（fail-open），浮层保持原 5 步。 */
  presetUpdates?: PresetUpdate[] | null;
  /** 收集产物（技能条目带 skillId），供 updating-resources 执行器路由安装。 */
  presetUpdateCollected?: CollectedPresetAsset[] | null;
  /** 「下载最新资源」步骤的实时进度描述（字节进度刷新；null = 默认文案）。 */
  presetUpdateDetail?: string | null;
};

export type SessionSendControllerDeps = {
  /** 连接与客户端快照。 */
  clients: {
    baseUrl: string;
    token: string;
    /** 本地 openwork-server 客户端(system prompt 环境上下文来源)。 */
    client: OpenworkServerClient | null;
    /** 当前选中工作区的引擎客户端(续发路径)。 */
    opencodeClient: Client | null;
    selectedWorkspaceEndpoint: ResolvedWorkspaceEndpoint | null;
    openworkServerHostInfoState: OpenworkServerInfo | null;
  };
  /** 选择与偏好快照(按值,调用时即当帧最新)。 */
  selection: {
    accountId: string;
    local: LocalContextValue;
    workspaces: RouteWorkspace[];
    selectedWorkspaceId: string;
    selectedWorkspace: RouteWorkspace | null;
    selectedWorkspaceRoot: string;
    selectedSessionId: string | null;
    selectedSessionModel: ModelRef | null;
    selectedSessionModelUnavailable: boolean;
    selectedSessionAgent: string | null;
    draftSelectedModel: ModelRef | null;
    draftSelectedModelUnavailable: boolean;
    defaultNewTaskWorkspaceId: string;
    draftPermissionMode: PermissionMode;
    modelVariantValue: string | null;
  };
  /** route 既有动作与 hook 产物(均为 useCallback/useMemo 的稳定引用)。 */
  actions: {
    setSessionModel: (workspaceId: string, sessionId: string, model: ModelRef | null) => void;
    setSessionAgent: (workspaceId: string, sessionId: string, agent: string | null) => void;
    markSessionAgentSubmitted: (workspaceId: string, sessionId: string, agent: string, messageId: string) => void;
    setDraftSelectedAgent: (agent: string | null) => void;
    setDraftSelectedModel: (model: ModelRef | null) => void;
    buildAttachmentContext: (
      endpoint: ResolvedWorkspaceEndpoint | null,
      sessionId: string | null,
      selectedModel?: ModelRef | null,
    ) => { caps: ModelInputCaps; uploadFile: AttachmentUploader };
    ensureSessionExpertRevision: (
      workspaceId: string,
      sessionId: string,
      workspaceRoot: string,
      endpoint: ResolvedWorkspaceEndpoint,
    ) => Promise<SessionExpertBinding | null>;
    prepareDraftExpert: (
      pending: PendingExpert,
      workspaceRoot: string,
      endpoint: ResolvedWorkspaceEndpoint,
    ) => Promise<PendingExpertPreparationResult>;
    prepareWorkspaceModels: (
      target: RouteWorkspace,
      options?: WorkspaceModelPrepareOptions,
    ) => Promise<WorkspaceModelReadinessSnapshot>;
    refreshRouteState: () => Promise<void>;
    rememberPendingCreatedSession: (workspaceId: string, sessionId: string) => void;
    setNewTaskDraftWorkspace: (workspaceId: string | null) => void;
    endpointForWorkspace: (workspace: RouteWorkspace | null | undefined) => ResolvedWorkspaceEndpoint | null;
    navigateToWorkspaceSession: (
      workspaceId: string,
      sessionId?: string | null,
      options?: { replace?: boolean },
    ) => void;
    handleRuntimeSessionUpdated: (update: { sessionId: string; info: Record<string, unknown> }) => void;
    /**
     * 首发建会话的规则集缓存/档位登记:由 route 装配层注入 permission-controller
     * 的同名动作 —— 两个 controller 互不感知。
     */
    seedCreatedSessionPermission: (args: {
      workspaceId: string;
      sessionId: string;
      ruleset: SessionPermissionRuleset;
      mode: PermissionMode;
    }) => void;
  };
  /** React state setters(身份天然稳定)。 */
  setters: {
    setFirstSendOverlay: Dispatch<SetStateAction<FirstSendOverlayRequest | null>>;
    setLegacySelectedWorkspaceId: Dispatch<SetStateAction<string>>;
    setSessionsByWorkspaceId: Dispatch<SetStateAction<Record<string, Session[]>>>;
    setCompactModelPickerOpen: Dispatch<SetStateAction<boolean>>;
  };
  /** route 持有的可变 ref;控制器与 route 共享同一实例。 */
  refs: {
    firstSendGateRef: RefObject<FirstSendGate>;
    firstSendResumeRef: RefObject<{ target: RouteWorkspace; session: Session } | null>;
    firstSendSessionRegistryRef: RefObject<FirstSendSessionRegistry<Session>>;
    firstSendBackstopRef: RefObject<FirstSendSnapshotBackstop | null>;
    draftSelectedAgentRef: RefObject<string | null>;
    selfReloadSuppressionRef: RefObject<SelfReloadSuppression>;
    newTaskDraftWorkspaceRef: RefObject<string | null>;
    sessionsByWorkspaceIdRef: RefObject<Record<string, Session[]>>;
  };
};

/** 首发浮层阶段 → SendAttempt 阶段；进度只能前进，重复/回退由状态机忽略。 */
const FIRST_SEND_ATTEMPT_PHASE: Partial<Record<FirstSendOverlayRequest["phase"], SendAttemptPhase>> = {
  "preparing-workspace": "preparing",
  "creating-session": "preparing",
  "initializing-session": "initializing",
  "sending-message": "dispatching",
  "finalizing-session": "dispatching",
};

export type SessionSendController = {
  /** 续发(session 表面的 onSendDraft)。 */
  sendDraft: (draft: ComposerDraft, sessionId: string) => Promise<void>;
  /** 新增任务草稿首发(new-task-draft 的 onSend)。 */
  sendNewTaskDraft: (draft: ComposerDraft) => Promise<void>;
  /** 首发请求主链;route 的 retryFirstSend 经它重试。 */
  runFirstSendRequest: (request: FirstSendOverlayRequest, sendTiming?: SendTiming, attemptId?: string) => Promise<void>;
  /** 首发落库后登记;route 的 enterCreatedFirstSendTask 复用。 */
  registerFirstSendSession: (target: RouteWorkspace, session: Session) => void;
};

export function createSessionSendController(
  depsRef: RefObject<SessionSendControllerDeps>,
): SessionSendController {
  const sendDraft = async (draft: ComposerDraft, sessionId: string): Promise<void> => {
    const assertCurrent = captureIdentityGuard();
    const sendTiming = perfSendBegin(draft.promptMessageId);
    perfSendPhase(sendTiming, "send-preparing");
    const { clients, selection, actions, refs } = depsRef.current;
    const { client, opencodeClient, selectedWorkspaceEndpoint, openworkServerHostInfoState } = clients;
    const {
      accountId,
      local,
      selectedWorkspaceId,
      selectedWorkspace,
      selectedWorkspaceRoot,
      selectedSessionId,
      selectedSessionModel,
      selectedSessionModelUnavailable,
      selectedSessionAgent,
      modelVariantValue,
    } = selection;
    const { ensureSessionExpertRevision, buildAttachmentContext, prepareWorkspaceModels } = actions;
    const { setCompactModelPickerOpen } = depsRef.current.setters;
    const { selfReloadSuppressionRef } = refs;
    // 续发只经 surfaceProps 渲染的会话表面可达——原 surfaceProps 顶部的 null
    // 闸门(client/endpoint/opencodeClient 等齐备才返回非 null props)保证了这两
    // 个值非空;此处以等价早退恢复类型收窄,行为不变(表面不渲染即无调用)。
    if (!opencodeClient || !selectedWorkspaceEndpoint) return;
    setCompactModelPickerOpen(false);
    const targetSessionId = sessionId.trim() || selectedSessionId;
    if (!targetSessionId) return;
    perfSendStart(selectedWorkspaceEndpoint.localWorkspaceId, targetSessionId, draft.promptMessageId, sendTiming);
    // 新一轮发送开始：清掉上一轮的会话错误，失败兜底（preferEngineSessionError）
    // 只会读到本轮的 session.error。
    useSessionActivityStore.getState().clearError(
      selectedWorkspaceEndpoint?.localWorkspaceId ?? selectedWorkspaceId,
      targetSessionId,
    );
    const text = (draft.resolvedText ?? draft.text).trim();
    if (!text && draft.attachments.length === 0) return;
    if (selectedSessionModelUnavailable) {
      throw createMobileWorkPresentationError("composerModelUnavailable");
    }

    if (isCompactCommand(draft.command?.name)) {
      assertManualCompactionAllowed({
        available: true,
        hasContext: true,
        busy: isBusySessionActivityStatus(useSessionActivityStore.getState().getStatus(selectedWorkspaceEndpoint.localWorkspaceId, targetSessionId)),
        arguments: draft.command?.arguments ?? "",
        attachmentCount: draft.attachments.length,
      });
      if (!selectedSessionModel) throw createMobileWorkPresentationError("composerModelUnavailable");
      const activity = useSessionActivityStore.getState();
      const workspaceId = selectedWorkspaceEndpoint.localWorkspaceId;
      // 手动压缩没有普通 prompt 的 beginRun，先登记无 generation 的运行态。
      activity.setRunStatus(workspaceId, targetSessionId, { type: "busy" });
      activity.beginCompaction(workspaceId, targetSessionId, "manual");
      const startedAt = Date.now();
      const compactionAtStart = activity.getCompaction(workspaceId, targetSessionId);
      const finishManualCompaction = () => {
        // 完成事件可能已经收尾；不能用迟到回执清掉用户后来启动的普通任务。
        if (activity.getCompaction(workspaceId, targetSessionId) !== compactionAtStart) return;
        activity.endCompaction(workspaceId, targetSessionId);
        activity.setRunStatus(workspaceId, targetSessionId, { type: "idle" });
      };
      try {
        const result = await qualifyIdentityResult(runManualCompaction({
          startedAt,
          send: () => compactSession(opencodeClient, targetSessionId, selectedSessionModel, {
            directory: resolveSessionDirectory(workspaceId, targetSessionId) ?? undefined,
          }),
          readSnapshot: async () => (await qualifyIdentityResult(selectedWorkspaceEndpoint.client
            .getSessionSnapshot(selectedWorkspaceEndpoint.workspaceId, targetSessionId, { limit: 140 }), assertCurrent)).item,
        }), assertCurrent);
        if (result.snapshot && activity.getCompaction(workspaceId, targetSessionId) === compactionAtStart) {
          const runGenerationAtReadStart = activity.getRun(workspaceId, targetSessionId).generation;
          const snapshot = result.snapshot;
          await qualifyIdentityResult(seedManualCompactionSnapshot(() => seedSessionState(workspaceId, snapshot, { runGenerationAtReadStart })), assertCurrent);
        }
        if (result.status === "completed") finishManualCompaction();
        if (result.status === "unconfirmed" && activity.getCompaction(workspaceId, targetSessionId) === compactionAtStart) {
          toast.info(t("context_usage.confirming_compaction"));
        }
      } catch (error) {
      assertCurrent();
        finishManualCompaction();
        throw error;
      }
      return;
    }

    const syncSelectedTools = async () => {
      const workspaceId = selectedWorkspaceEndpoint?.localWorkspaceId ?? selectedWorkspaceId;
      await qualifyIdentityResult(syncSessionToolSelectionPermissions({
        client: opencodeClient,
        command: Boolean(draft.command),
        directory: selectedWorkspaceRoot || undefined,
        sessionId: targetSessionId,
        connectedIds: await qualifyIdentityResult(getConnectedConnectorIds(accountId, workspaceId), assertCurrent),
        selectedIds: getComposerSelectedToolIds(useComposerStateStore.getState(), targetSessionId),
      }), assertCurrent);
    };

    // Seedance video mode: divert to the A2A flow instead of the engine.
    if (isSeedanceVideoModeActive(targetSessionId)) {
      const wsId = selectedWorkspaceEndpoint?.localWorkspaceId ?? selectedWorkspaceId;
      if (wsId) {
        await qualifyIdentityResult(sendSeedanceDraft({
          accountId,
          workspaceId: wsId,
          sessionId: targetSessionId,
          text,
          images: seedanceImagesFromDraft(draft),
        }), assertCurrent);
      }
      return;
    }

    const referencedSkillIds = readSkillTokens(text);
    // 记录技能最近使用时间，供首页技能选择器排序（不阻塞发送）。
    void recordSkillUsage(accountId, referencedSkillIds);

    if (draft.command || draft.mode === "shell") {
      useSessionActivityStore.getState().setRunStatus(selectedWorkspaceEndpoint.localWorkspaceId, targetSessionId, { type: "busy" });
    }
    captureAnalyticsEvent("task_message_sent", {
      mode: draft.mode ?? "prompt",
      is_command: Boolean(draft.command),
      attachment_count: draft.attachments.length,
      text_length: text.length,
      workspace_type: selectedWorkspace?.workspaceType ?? "unknown",
      provider_id: selectedSessionModel?.providerID ?? null,
      model_id: selectedSessionModel?.modelID ?? null,
    });
    markTaskRunStart(targetSessionId);
    // Den org adoption signal (auth-gated inside; no-op when signed out).
    // Lives here — the live send choke point — because its previous call
    // site was in the orphaned actions-store and never fired.

    if (draft.mode === "shell") {
      const agent = resolveComposerAgent(selectedSessionAgent);
      const messageId = await qualifyIdentityResult(shellInSession(opencodeClient, targetSessionId, text, {
        agent, model: selectedSessionModel ?? undefined,
      }), assertCurrent);
      if (messageId) actions.markSessionAgentSubmitted(selectedWorkspaceId, targetSessionId, agent, messageId);
      return;
    }

    if (draft.command) {
      await qualifyIdentityResult(syncSelectedTools(), assertCurrent);
      const messageID = draft.promptMessageId ?? createPromptMessageId();
      actions.markSessionAgentSubmitted(selectedWorkspaceId, targetSessionId, resolveComposerAgent(selectedSessionAgent), messageID);
      await qualifyIdentityResult(runSessionCommand(opencodeClient, {
        sessionID: targetSessionId,
        messageID,
        command: draft.command.name,
        arguments: draft.command.arguments,
        agent: selectedSessionAgent,
        model: selectedSessionModel,
        variant: modelVariantValue,
      }), assertCurrent);
      return;
    }

    // 输入侧合规审核（含「云端配置在不在」）由 opencode 插件侧闸门统一把关
    // （shell / command 分支亦同），渲染层不做发送前预检。
    await qualifyIdentityResult(syncSelectedTools(), assertCurrent);
    const releaseMyExpertSend = beginMyExpertSend(
      getSessionExpertBinding(selectedWorkspaceId, targetSessionId),
    );
    try {
    // 专家修改不再由发送路径判断意图：模型自己用 mobilework_expert_* 工具发起,
    // 提案由用户在消息流里的确认卡拍板(见 docs/designs/expert-manager-tool-native.md)。
    // 这里只保证本次发送用的是与源包同版本的工作区投影。
    await qualifyIdentityResult(ensureSessionExpertRevision(
      selectedWorkspaceId,
      targetSessionId,
      selectedWorkspaceRoot,
      selectedWorkspaceEndpoint,
    ), assertCurrent);

    // 保持召唤的专家为本轮执行者。
    const agentForSend = resolveComposerAgent(selectedSessionAgent);
    // 知识库选择单独读取：systemPrompt 注入与 dispatchPrompt 共用同一份。
    const selectedKnowledgeBaseIds = getComposerSelectedKnowledgeBaseIds(useComposerStateStore.getState(), targetSessionId);
    // 附件直传判定与模型行为档位都取自引擎 provider.list（capabilities / variants）。
    // 工作区就绪展示走 catalog 读（零引擎），冷工作区到这里还没有运行时元数据；
    // 发送是明确要用引擎的时刻，这里补一次运行时读回。热快照直接命中不产生额外
    // 请求；失败不拦发送——真正的引擎错误由 dispatchPrompt 呈现，附件退化为保守
    // 的「落盘 + 路径」（见 buildAttachmentContext 的注释）。
    if (selectedWorkspace) {
      await qualifyIdentityResult(prepareWorkspaceModels(selectedWorkspace, { purpose: "runtime" }).catch(
        () => undefined,
      ), assertCurrent);
    }
    const preparedRequest = await qualifyIdentityResult(preparePromptRequest({
      workspaceId: selectedWorkspaceEndpoint?.localWorkspaceId ?? selectedWorkspaceId,
      sessionId: targetSessionId,
      draft,
      workspaceRoot: selectedWorkspaceRoot,
      accountId,
      attachment: buildAttachmentContext(selectedWorkspaceEndpoint, targetSessionId),
      // 续发同样兜底：引擎重启/跨工作区后 session 绑定的 agent 可能已不在
      // 注册表里，直接发会撞 UnknownError。先校验，缺失就 reload 一次再拦。
      // 校验触发的罕见 reload 只会让并行的 tool.ids 失败，而 denylist 本就
      // fail-open（便利功能非安全边界）。
      // C6（指南 §4.5 隐患整改）：兜底 reload 用 defer 而非裸 force——实证注册
      // 随 reload 不丢（文件在盘实例重启即重读），defer 在 idle 下立即执行等效
      // 自愈；busy 时排队不打断其他会话的 run，不再把单次发送放大成全工作区
      // dispose。deferred 时本次复查按现状判定（缺 agent 抛可读错误，idle 补做
      // 后重试即恢复）。
      extraParallel: () =>
        ensurePromptAgentRegistered({
          client: opencodeClient,
          agentId: agentForSend,
          reloadEngine: async () => {
            const reload = await qualifyIdentityResult(requestEngineReload(selectedWorkspaceEndpoint.localWorkspaceId, { mode: "defer" }), assertCurrent);
            if (reload.reloaded) {
              suppressSelfReloadEvents(selfReloadSuppressionRef.current, selectedWorkspaceEndpoint.localWorkspaceId, reload.eventCursor);
              return;
            }
            if (reload.deferred) return;
            throw new Error("引擎 reload 失败。");
          },
        }),
      systemPrompt: {
        client,
        hostInfo: openworkServerHostInfoState,
        agentForSend,
        prefs: local.prefs,
        selectedKnowledgeBaseIds,
        promptText: text,
      },
      messageId: draft.promptMessageId,
      perf: {
        onPartsDone: () =>
          perfMark(selectedWorkspaceEndpoint?.localWorkspaceId ?? selectedWorkspaceId, targetSessionId, "attachments-ready"),
        onSystemReady: () =>
          perfMark(selectedWorkspaceEndpoint?.localWorkspaceId ?? selectedWorkspaceId, targetSessionId, "system-ready"),
      },
    }), assertCurrent);
    perfSendStart(selectedWorkspaceEndpoint.localWorkspaceId, targetSessionId, preparedRequest.promptRequest.messageID, sendTiming);
    perfMark(selectedWorkspaceEndpoint.localWorkspaceId, targetSessionId, "prompt-dispatch-entered");
    depsRef.current.actions.markSessionAgentSubmitted(selectedWorkspaceId, targetSessionId, agentForSend, preparedRequest.promptRequest.messageID);
    await qualifyIdentityResult(dispatchPrompt({
      client: opencodeClient,
      workspaceId: selectedWorkspaceEndpoint?.localWorkspaceId ?? selectedWorkspaceId,
      sessionId: targetSessionId,
      prepared: preparedRequest,
      model: selectedSessionModel ?? undefined,
      agent: agentForSend,
      variant: modelVariantValue,
      mark: () =>
        perfMark(selectedWorkspaceEndpoint?.localWorkspaceId ?? selectedWorkspaceId, targetSessionId, "prompt-dispatch-accepted"),
    }), assertCurrent);
    } finally {
      releaseMyExpertSend();
    }
  };

  const prepareFirstSend = async (
    target: RouteWorkspace,
    existingSession: Session | null,
    requestedModel: ModelRef | null,
    // 显式端点：由调用方（runFirstSendPrepareWithRetry → resolveFirstSendEndpoint）
    // 在**本次尝试的起点**解析一次，同时用于建 workspaceClient 与模型就绪读回。
    // 不再在内部第二次解析：同一逻辑动作内解析两次会各自读不同的时间点，端点 ref
    // 在两次解析之间被断开态清空时，就会以「模型运行时不可达」失败（见
    // first-send-prepare-retry.ts 模块注释）。
    endpoint: ResolvedWorkspaceEndpoint,
  ): Promise<PreparedFirstSend> => {
    const assertCurrent = captureIdentityGuard();
    const { selection, actions, refs } = depsRef.current;
    const { local } = selection;
    const { prepareWorkspaceModels, setDraftSelectedAgent, prepareDraftExpert } = actions;
    const { draftSelectedAgentRef, selfReloadSuppressionRef } = refs;
    const workspaceRoot = endpoint.opencodeDirectory;
    const workspaceClient = createClient(
      endpoint.opencodeBaseUrl,
      workspaceRoot || undefined,
      workspaceOpencodeAuth(endpoint),
      { assertCurrent: endpoint.assertCurrent },
    );
    const runtimeModels = await qualifyIdentityResult(prepareWorkspaceModels(target, {
      purpose: "runtime",
      endpoint,
    }), assertCurrent);
    // 不 force(见 prepareWorkspaceModels):就绪快照(fingerprint 缓存)命中时直接
    // 返回,避免每次首发都串行重读 /provider。模型/配置变更会经设置页与刷新事件
    // invalidate 协调器,下一次发送重新走完整 prepare,新值即时生效。
    if (runtimeModels.status !== "ready") {
      throw new FirstSendModelUnreachableError(
        runtimeModels.status,
        firstSendModelFailureMessage(runtimeModels),
      );
    }
    const model = resolveNewTaskFirstSendModel({
      explicitModel: requestedModel,
      rememberedModel: local.prefs.lastSwitchedModel,
      isDesktop: isDesktopRuntime(),
      workspaceType: target.workspaceType,
      workspaceId: target.id,
      workspaceModelById: local.prefs.workspaceModelById,
      globalDefault: local.prefs.defaultModel,
      runtimeDefault: runtimeModels.runtimeDefault,
      options: runtimeModels.options,
    });
    if (!model) throw new Error("The selected draft model is not available in this workspace");

    let agentForSend = resolveComposerAgent(draftSelectedAgentRef.current ?? getDraftActiveLeadAgent()?.agentId);
    const pendingExpert = peekPendingExpertPreset({ kind: "draft" });
    const seedanceModeParams = existingSession
      ? getSeedanceModeParams(existingSession.id)
      : pendingExpert?.videoMode === "seedance"
        ? pendingExpert.seedanceParams ?? null
        : null;
    if (pendingExpert?.videoMode === "seedance") {
      agentForSend = pendingExpert.agentId;
      setDraftSelectedAgent(agentForSend);
      consumePendingExpertPreset({ kind: "draft" });
    } else if (pendingExpert) {
      const preparedExpert = await qualifyIdentityResult(prepareDraftExpert(pendingExpert, workspaceRoot, endpoint), assertCurrent);
      if (!preparedExpert.accepted) {
        if (peekPendingExpertPreset({ kind: "draft" })) {
          throw new Error("专家选择已变更，请重新发送。");
        }
        agentForSend = resolveComposerAgent(draftSelectedAgentRef.current);
      } else {
        agentForSend = preparedExpert.agentId;
        // 上报身份 id：资产专家用资产平台 assetId；预置包没有资产身份，回退包
        // slug（团队/单专家），否则内置专家/专家团永远进不了 expert-meta 上报
        // 映射，上报侧 expertGroupList 恒空、expertName 只能落裸 agent id。
        const reportAssetId = reportAssetIdForPending(pendingExpert);
        const agentType = reportAgentTypeForPending(pendingExpert);
        if (reportAssetId) {
          try {
            await qualifyIdentityResult(endpoint.client.registerExpertMeta({
              agentId: preparedExpert.agentId,
              assetId: reportAssetId,
              assetName: pendingExpert.name,
              kind: pendingExpert.kind === "team" ? "group" : "expert",
              ...(pendingExpert.memberIds?.length
                ? { memberIds: pendingExpert.memberIds }
                : {}),
              ...(agentType === 2 ? { agentType } : {}),
            }), assertCurrent);
          } catch {
      assertCurrent();
            // 注册失败仅影响上报展示，不阻塞发送；服务端 fallback 为 mode。
          }
        }
      }
    } else {
      // 内置专家/专家团，无云端更新（未从服务端下载过任何版本）：仅当有 assetId
      // 才上报身份，规则与 pending 分支一致（按 agentId 覆盖、失败不阻塞）。
      const lead = getDraftActiveLeadAgent();
      if (lead?.assetId) {
        const agentType = reportAgentTypeForPending(lead);
        try {
          await qualifyIdentityResult(endpoint.client.registerExpertMeta({
            agentId: lead.agentId,
            assetId: lead.assetId,
            assetName: lead.name,
            kind: lead.kind === "team" ? "group" : "expert",
            ...(agentType === 2 ? { agentType } : {}),
            // 内置 lead 无 memberIds（已知缺口），不传。
          }), assertCurrent);
        } catch {
      assertCurrent();
          // 注册失败仅影响上报展示，不阻塞发送；服务端 fallback 为 mode。
        }
      }
    }

    // 发送前兜底：agent 没注册就直接拦下（可读错误），不把请求打给引擎撞
    // UnknownError。覆盖 chip 残留、跨工作区/引擎重启后注册丢失等 pending
    // 之外的裸引用路径。Seedance 视频模式的 agentId 不是引擎 agent（从不走
    // promptAsync），跳过校验。reload 语义同上（C6：defer 替代裸 force）。
    if (!seedanceModeParams) {
      await qualifyIdentityResult(ensurePromptAgentRegistered({
        client: workspaceClient,
        agentId: agentForSend,
        reloadEngine: async () => {
          const reload = await qualifyIdentityResult(requestEngineReload(endpoint.localWorkspaceId, { mode: "defer" }), assertCurrent);
          if (reload.reloaded) {
            suppressSelfReloadEvents(selfReloadSuppressionRef.current, endpoint.localWorkspaceId, reload.eventCursor);
            return;
          }
          if (reload.deferred) return;
          throw new Error("引擎 reload 失败。");
        },
      }), assertCurrent);
    }

    return {
      target,
      endpoint,
      workspaceClient,
      workspaceRoot,
      model,
      agentForSend,
      seedanceModeParams,
    };
  };

  const createFirstSendSession = async (prepared: PreparedFirstSend): Promise<Session> => {
    const assertCurrent = captureIdentityGuard();
    const { selection, actions } = depsRef.current;
    const { accountId, draftPermissionMode } = selection;
    const { setSessionModel, seedCreatedSessionPermission } = actions;
    // 会话规则集与档位无关（SRS v1.1 4.1.7）：恒为「放行打底 + bash/edit/write/凭据
    // read 显式 ask」，档位只存在客户端策略层。这样完全访问下 L2/L3 仍会产生请求、由
    // 客户端后台放行（产品 20261027 确认不弹权限卡）。自动化作业的完全访问是另一条
    // 路径（无人值守，仍用引擎侧整类放行，见 automation-runner）。
    const draftRuleset = sessionBasePermissionRuleset();
    const toolRuleset = buildToolSelectionPermissionRules({
      connectedIds: await qualifyIdentityResult(getConnectedConnectorIds(accountId, prepared.target.id), assertCurrent),
      selectedIds: getComposerSelectedToolIds(useComposerStateStore.getState(), NEW_TASK_DRAFT_SCOPE),
    });
    const sessionRuleset = [...draftRuleset, ...toolRuleset];
    // 草稿 scope 的知识库选择随 session 一并落库（Session.metadata.kn_id），
    // 与 draftRuleset 同构：不写则重开会话后选择丢失。知识中心开关关闭时
    // 不携带 kn_id，避免影响正常会话。
    const draftKnowledgeIds = isKnowledgeCenterEnabled()
      ? getComposerSelectedKnowledgeBaseIds(
          useComposerStateStore.getState(),
          NEW_TASK_DRAFT_SCOPE,
        )
      : [];
    const session = unwrap(
      await qualifyIdentityResult(prepared.workspaceClient.session.create({
        directory: prepared.workspaceRoot || undefined,
        permission: sessionRuleset,
        model: {
          id: prepared.model.modelID,
          providerID: prepared.model.providerID,
        },
        ...(draftKnowledgeIds.length ? { metadata: knowledgeMetadataFromIds(draftKnowledgeIds) } : {}),
      }), assertCurrent),
    );
    setSessionModel(prepared.target.id, session.id, prepared.model);
    // 镜像整体覆盖 + 档位回填(Slice 3 PR 3.3 起经注入动作完成,保持原有的
    // 「先 mirror 后档位」写入顺序)。
    seedCreatedSessionPermission({
      workspaceId: prepared.target.id,
      sessionId: session.id,
      ruleset: sessionRuleset,
      mode: draftPermissionMode,
    });
    captureAnalyticsEvent("task_created", {
      source: "new_task_draft",
      workspace_type: prepared.target.workspaceType ?? "unknown",
    });
    return session;
  };

  const initializeFirstSendSession = async (
    prepared: PreparedFirstSend,
    session: Session,
  ): Promise<void> => {
    captureIdentityGuard();
    const { actions, setters, refs } = depsRef.current;
    const { handleRuntimeSessionUpdated } = actions;
    const { setFirstSendOverlay } = setters;
    const { firstSendSessionRegistryRef } = refs;
    // Use a lease-owned wrapper instead of registering the React runtime's
    // listener directly. session-sync stores listeners in a Set, so releasing
    // the same function identity would also remove the runtime's subscription.
    const forwardSessionUpdate = (update: { sessionId: string; info: Record<string, unknown> }) => {
      firstSendSessionRegistryRef.current.merge(
        prepared.target.id,
        update.sessionId,
        (current) => ({ ...current, ...update.info, id: update.sessionId }),
      );
      handleRuntimeSessionUpdated(update);
    };
    const syncInput = {
      workspaceId: prepared.target.id,
      serverWorkspaceId: prepared.endpoint.workspaceId,
      assertCurrent: prepared.endpoint.assertCurrent,
      baseUrl: prepared.endpoint.opencodeBaseUrl,
      opencodeAuth: prepared.endpoint.opencodeAuth,
      onSessionUpdated: forwardSessionUpdate,
    };
    const releaseWorkspace = ensureWorkspaceSessionSync(syncInput);
    const releaseSession = trackWorkspaceSessionSync(syncInput, session.id);
    let released = false;
    const releaseTracking = () => {
      if (released) return;
      released = true;
      releaseSession();
      releaseWorkspace();
    };
    firstSendSessionRegistryRef.current.begin(
      prepared.target.id,
      session,
      releaseTracking,
    );
    setFirstSendOverlay((current) => current ? { ...current, session } : current);
  };

  const submitFirstSend = async (
    prepared: PreparedFirstSend,
    session: Session,
    draft: ComposerDraft,
    sendTiming: SendTiming | null,
    options?: {
      /**
       * 灵犀检索前切入对话页：乐观气泡已种下后、preparePromptRequest（含 MCP 问答）之前调用。
       * 避免 BrandProgressOverlay 卡在「正在发送」。
       */
      onBeforePromptPrepare?: () => void;
    },
  ): Promise<void> => {
    const assertCurrent = captureIdentityGuard();
    const { clients, selection, actions, refs } = depsRef.current;
    const { client, openworkServerHostInfoState } = clients;
    const { accountId, local, modelVariantValue } = selection;
    const { setSessionModel, buildAttachmentContext, refreshRouteState, setSessionAgent, setDraftSelectedAgent, setDraftSelectedModel } = actions;
    const { firstSendSessionRegistryRef, firstSendBackstopRef } = refs;
    const text = (draft.resolvedText ?? draft.text).trim();
    setSessionModel(prepared.target.id, session.id, prepared.model);
    setSessionAgent(prepared.target.id, session.id, prepared.agentForSend);
    perfSendStart(prepared.target.id, session.id, undefined, sendTiming);
    if (prepared.seedanceModeParams) {
      // 面板覆盖参数写在草稿作用域（首发前还没有 sessionId），激活时并入本会话并清草稿。
      const draftPanel = getSeedancePanelParams(DRAFT_SEEDANCE_PANEL_SCOPE);
      activateSeedanceMode(session.id, { ...prepared.seedanceModeParams, ...(draftPanel ?? {}) });
      clearSeedancePanelParams(DRAFT_SEEDANCE_PANEL_SCOPE);
      await qualifyIdentityResult(sendSeedanceDraft({
        accountId,
        workspaceId: prepared.target.id,
        sessionId: session.id,
        text,
        images: seedanceImagesFromDraft(draft),
      }), assertCurrent);
    } else {
      const referencedSkillIds = readSkillTokens(text);
      // 记录技能最近使用时间，供首页技能选择器排序（不阻塞发送）。
      void recordSkillUsage(accountId, referencedSkillIds);
      const seedLatestSnapshot = async () => {
        const runGenerationAtReadStart = useSessionActivityStore
          .getState()
          .getRun(prepared.target.id, session.id)
          .generation;
        const snapshot = await qualifyIdentityResult(prepared.endpoint.client
          .getSessionSnapshot(prepared.endpoint.workspaceId, session.id, { limit: 140 })
          .catch(() => null), assertCurrent);
        if (!snapshot?.item) return;
        firstSendSessionRegistryRef.current.merge(
          prepared.target.id,
          session.id,
          (current) => ({
            ...current,
            ...snapshot.item.session,
            id: session.id,
          }),
        );
        await qualifyIdentityResult(seedSessionState(prepared.target.id, snapshot.item, { runGenerationAtReadStart }), assertCurrent);
      };
      const promptMessageId = draft.mode !== "shell"
        ? draft.promptMessageId ?? createPromptMessageId()
        : undefined;
      let recoveryRegistration: ReturnType<typeof registerSessionRecoveryRun> | null = null;
      try {
        // 新一轮发送开始：清掉上一轮的会话错误，失败兜底只读本轮的 session.error。
        useSessionActivityStore.getState().clearError(prepared.target.id, session.id);
        // 乐观气泡必须在 promptAsync 之前种下——发送之后服务端会立刻流式返回
        // 助手回复，若气泡在发送后才进列表，就会落在助手回复下面（顺序反转）。
        seedOptimisticUserMessage(
          prepared.target.id,
          session.id,
          text,
          promptMessageId,
        );
        if (draft.mode === "shell") {
          const agent = resolveComposerAgent(prepared.agentForSend);
          const messageId = await qualifyIdentityResult(shellInSession(prepared.workspaceClient, session.id, text, { agent, model: prepared.model }), assertCurrent);
          if (messageId) actions.markSessionAgentSubmitted(prepared.target.id, session.id, agent, messageId);
        } else if (draft.command) {
          const messageID = promptMessageId ?? createPromptMessageId();
          actions.markSessionAgentSubmitted(prepared.target.id, session.id, resolveComposerAgent(prepared.agentForSend), messageID);
          await qualifyIdentityResult(runSessionCommand(prepared.workspaceClient, {
            sessionID: session.id,
            messageID,
            command: draft.command.name,
            arguments: draft.command.arguments,
            agent: prepared.agentForSend,
            model: prepared.model,
            variant: modelVariantValue,
          }), assertCurrent);
        } else {
          // 首发路径：知识库选择还在草稿 scope（发送成功后才会 transfer 到 session.id）。
          const selectedKnowledgeBaseIds = getComposerSelectedKnowledgeBaseIds(
            useComposerStateStore.getState(),
            NEW_TASK_DRAFT_SCOPE,
          );
          // 灵犀 MCP 问答可能数十秒：先让调用方关掉进度条并进入对话页，再 await 检索。
          options?.onBeforePromptPrepare?.();
          const preparedRequest = await qualifyIdentityResult(preparePromptRequest({
            workspaceId: prepared.target.id,
            sessionId: session.id,
            draft,
            workspaceRoot: prepared.workspaceRoot,
            accountId,
            attachment: buildAttachmentContext(prepared.endpoint, session.id, prepared.model),
            systemPrompt: {
              client,
              hostInfo: openworkServerHostInfoState,
              agentForSend: prepared.agentForSend,
              prefs: local.prefs,
              selectedKnowledgeBaseIds,
              promptText: text,
            },
            messageId: promptMessageId,
          }), assertCurrent);
          perfSendStart(prepared.target.id, session.id, preparedRequest.promptRequest.messageID, sendTiming);
          perfMark(prepared.target.id, session.id, "prompt-dispatch-entered");
          recoveryRegistration = preparedRequest.recoveryRegistration;
          actions.markSessionAgentSubmitted(prepared.target.id, session.id, resolveComposerAgent(prepared.agentForSend), preparedRequest.promptRequest.messageID);
          await qualifyIdentityResult(dispatchPrompt({
            client: prepared.workspaceClient,
            workspaceId: prepared.target.id,
            sessionId: session.id,
            prepared: preparedRequest,
            model: prepared.model,
            agent: prepared.agentForSend,
            variant: modelVariantValue,
            firstSend: true,
            mark: () => perfMark(prepared.target.id, session.id, "prompt-dispatch-accepted"),
          }), assertCurrent);
        }
      } catch (error) {
      assertCurrent();
        recoveryRegistration?.failed();
        throw preferEngineSessionError(error, prepared.target.id, session.id);
      } finally {
        await qualifyIdentityResult(seedLatestSnapshot(), assertCurrent);
        void refreshRouteState();
      }
      // 只在提交成功路径排补拉时刻表（失败/输入被拦路径不排）；防御性先取消
      // 同一会话可能残留的旧 backstop，再排新的。取消锚点在 firstSendBackstopRef。
      firstSendBackstopRef.current?.cancel();
      firstSendBackstopRef.current = createFirstSendSnapshotBackstop({
        readActivity: () => useSessionActivityStore.getState().getStatus(
          prepared.target.id,
          session.id,
        ),
        pull: seedLatestSnapshot,
      });
      markTaskRunStart(session.id);
    }
    captureAnalyticsEvent("task_message_sent", {
      mode: draft.mode ?? "prompt",
      is_command: Boolean(draft.command),
      attachment_count: draft.attachments.length,
      text_length: text.length,
      workspace_type: prepared.target.workspaceType ?? "unknown",
      provider_id: prepared.model.providerID,
      model_id: prepared.model.modelID,
    });
    transferDraftActiveLeadAgentToSession(prepared.target.id, session.id, prepared.agentForSend);
    // 草稿页的工具选择显式带入新会话(替代已删除的 lastSelectedToolIds 全局继承)。
    useComposerStateStore.getState().transferToolSelection(NEW_TASK_DRAFT_SCOPE, session.id);
    // 草稿页的知识库选择显式带入新会话。
    useComposerStateStore.getState().transferKnowledgeBaseSelection(NEW_TASK_DRAFT_SCOPE, session.id);
    // Freeze homepage model/workspace; drop mode / expert / pending preset so
    // the next visit to 新建任务 only keeps those two selections.
    setDraftSelectedModel({ providerID: prepared.model.providerID, modelID: prepared.model.modelID });
    setDraftSelectedAgent(null);
    consumePendingExpertPreset({ kind: "draft" });
  };

  const registerFirstSendSession = (target: RouteWorkspace, session: Session): void => {
    const { actions, setters, refs } = depsRef.current;
    const { rememberPendingCreatedSession, setNewTaskDraftWorkspace } = actions;
    const { setLegacySelectedWorkspaceId, setSessionsByWorkspaceId } = setters;
    const { sessionsByWorkspaceIdRef } = refs;
    setLegacySelectedWorkspaceId(target.id);
    writeActiveWorkspaceId(target.id || null);
    writeLastSessionFor(target.id, session.id);
    rememberPendingCreatedSession(target.id, session.id);
    setSessionsByWorkspaceId((current) => {
      if ((current[target.id] ?? []).some((item) => item?.id === session.id)) return current;
      const next = { ...current, [target.id]: [session, ...(current[target.id] ?? [])] };
      sessionsByWorkspaceIdRef.current = next;
      return next;
    });
    writeNewTaskHomepageWorkspaceId(target.id);
    setNewTaskDraftWorkspace(null);
  };

  /**
   * 现场解析首发目标工作区的端点（每次尝试都重解析：重试的全部意义就是拿到刷新后
   * 的连接快照）。解析失败给 `connection lost` —— 与历史语义一致，且被重试层
   * 归为可重试的瞬态。
   */
  const resolveFirstSendEndpoint = (target: RouteWorkspace): ResolvedWorkspaceEndpoint => {
    const { clients } = depsRef.current;
    const endpoint = resolveWorkspaceEndpoint(target, {
      baseUrl: clients.baseUrl,
      token: clients.token,
    });
    if (!endpoint) throw new Error("connection lost");
    return endpoint;
  };

  const resolveFirstSendTarget = async (
    request: FirstSendOverlayRequest,
  ): Promise<RouteWorkspace> => {
    const assertCurrent = captureIdentityGuard();
    const { clients, selection } = depsRef.current;
    const { client } = clients;
    const { workspaces, local } = selection;
    if (request.target) return request.target;
    const scratch = await qualifyIdentityResult(ensureScratchWorkspace({
      client,
      workspaces,
      scratchPref: local.prefs.scratchFolderPath,
    }), assertCurrent);
    if (!scratch) throw new Error(t("session.create_or_connect_workspace"));
    // 收敛后落点就是默认工作区:优先复用列表里的真实工作区(带真实名),不再改标为「快速对话」。
    const existing = workspaces.find((workspace) => workspace.id === scratch.workspaceId);
    if (existing) return existing;
    return {
      id: scratch.workspaceId,
      name: DEFAULT_WORKSPACE_NAME,
      path: scratch.path,
      preset: "starter",
      workspaceType: "local",
      displayNameResolved: DEFAULT_WORKSPACE_NAME,
    };
  };

  // ---- 内置 preset 动态更新（docs/prd/builtin-preset-dynamic-update.md §4/§5）----

  /**
   * 浮层显示前的版本判断（PRD §2/§3.5）：收集本次发送引用的内置资源并对云端做
   * 版本比对。整条链路 fail-open——收集/检查任何异常都按「无更新」返回，首发
   * 直通原 5 步浮层；3s 超时与退避窗口由 checkPresetUpdates 内部处理。
   */
  const collectAndCheckPresetUpdates = async (
    draftText: string,
  ): Promise<{ collected: CollectedPresetAsset[]; updates: PresetUpdate[] | null }> => {
    const assertCurrent = captureIdentityGuard();
    try {
      const collected = await qualifyIdentityResult(collectPresetUpdateAssets(
        { draftText },
        {
          peekPending: () => peekPendingExpertPreset({ kind: "draft" }),
          readDraftLead: getDraftActiveLeadAgent,
          listPresetSkills: async () => (await qualifyIdentityResult(listPresets(), assertCurrent)).skills,
          readAssetMapping: readPresetAssetMapping,
        },
      ), assertCurrent);
      const result = await qualifyIdentityResult(checkPresetUpdates(
        { assets: collected },
        {
          readRecords: readPresetVersionRecords,
          writeRecord: (assetId, record) =>
            writePresetVersionRecord(assetId, record).then(() => undefined),
          fetchRemoteVersion: resolveAssetInstallPackageVersion,
        },
      ), assertCurrent);
      return {
        collected,
        updates: result.status === "update-available" ? result.updates : null,
      };
    } catch {
      assertCurrent();
      return { collected: [], updates: null };
    }
  };

  /**
   * updating-resources 阶段执行（PRD §5/§6.2/§6.4）：下载安装新包并重写身份。
   * 调用方已把浮层 phase 切到 updating-resources；本阶段任何资源失败都由
   * runPresetUpdates 内部降级（warn-and-proceed），不中断首发。
   */
  const runPresetUpdatePhase = async (
    target: RouteWorkspace,
    request: FirstSendOverlayRequest,
    updates: PresetUpdate[],
  ): Promise<void> => {
    const assertCurrent = captureIdentityGuard();
    const { clients, actions, setters } = depsRef.current;
    const { baseUrl, token } = clients;
    const { setDraftSelectedAgent } = actions;
    const { setFirstSendOverlay } = setters;
    const endpoint = resolveWorkspaceEndpoint(target, { baseUrl, token });
    // 目标工作区不可达：prepareFirstSend 会以 connection lost 失败并按原步骤
    // 呈现错误；更新阶段直接跳过（降级为内置包，不重复报错）。
    if (!endpoint) return;
    const outcome = await qualifyIdentityResult(runPresetUpdates(
      {
        updates,
        collected: request.presetUpdateCollected ?? [],
        pending: peekPendingExpertPreset({ kind: "draft" }),
        draftLead: getDraftActiveLeadAgent(),
        workspaceRoot: endpoint.opencodeDirectory,
        onProgress: (description) =>
          setFirstSendOverlay((current) =>
            current ? { ...current, presetUpdateDetail: description } : current,
          ),
      },
      {
        summon: prepareAssetExpertSummon,
        summonDeps: {
          inspect: (_workspaceRoot, assetId, packageVersion) =>
            expertsInspectAssetInstallation({ assetId, packageVersion }),
          install: installExpertOrTeamFromAssetPackage,
          // 首发的目标工作区不一定是 store 里的 active workspace（草稿可改目标），
          // verifyRuntime 按本次发送的 endpoint 解析，不套用 tabs-experts 的
          // active-workspace 默认绑定；reload 必须走 prompt 门禁（0806 契约）。
          verifyRuntime: async (workspaceRoot, primaryAgentId) => {
            const outcome = await qualifyIdentityResult(reloadAndVerifyAssetPrimaryAgent(workspaceRoot, primaryAgentId, {
              resolveWorkspace: async () => ({
                workspaceId: endpoint.localWorkspaceId,
                opencodeBaseUrl: endpoint.opencodeBaseUrl,
                opencodeDirectory: endpoint.opencodeDirectory || workspaceRoot,
                auth: workspaceOpencodeAuth(endpoint),
              }),
              listAgents: async (input) => {
                const client = createClient(
                  input.opencodeBaseUrl,
                  input.opencodeDirectory,
                  input.auth,
                  { assertCurrent: endpoint.assertCurrent },
                );
                return unwrap(await qualifyIdentityResult(client.app.agents(), assertCurrent));
              },
              requestReload: (workspaceId) =>
                requestEngineReload(workspaceId, { mode: "prompt" }),
            }), assertCurrent);
            // 预置包更新只能延后重载时同样算「未生效」：这里只拿得到主 Agent 身份，
            // 卡片读取的候选里它排在首位，命中足够（见 expert-pending-identity）。
            if (outcome.deferred) markExpertPendingConfigItems({ primaryAgentId }, endpoint.localWorkspaceId);
            return outcome;
          },
          finalize: (_workspaceRoot, installation, runtimePrimaryAgentId) =>
            expertsFinalizeAssetInstallation({ ...installation, runtimePrimaryAgentId }),
        },
        installSkill: installSkillFromAssetPackageWithProgress,
        writeRecord: (assetId, record) =>
          writePresetVersionRecord(assetId, record).then(() => undefined),
        registerMeta: (meta) => endpoint.client.registerExpertMeta(meta),
        setPending: setPendingExpertPreset,
        setDraftLead: setDraftActiveLeadAgent,
        onAgentUpdated: setDraftSelectedAgent,
      },
    ), assertCurrent);
    // 阶段收口：清掉字节进度描述，回落默认文案；失败资源降级仅记日志，不中断、不再弹 toast。
    setFirstSendOverlay((current) =>
      current ? { ...current, presetUpdateDetail: null } : current,
    );
    if (outcome.failed.length > 0) {
      console.warn("[first-send] preset resources degraded, using built-in fallback:", outcome.failed);
    }
  };

  const runFirstSendRequest = async (
    request: FirstSendOverlayRequest,
    sendTiming = perfSendBegin(),
    attemptId?: string,
  ): Promise<void> => {
    const assertCurrent = captureIdentityGuard();
    const { actions, setters, refs } = depsRef.current;
    const {
      endpointForWorkspace,
      navigateToWorkspaceSession,
      refreshRouteState,
      setSessionModel,
    } = actions;
    const { setFirstSendOverlay } = setters;
    const { firstSendResumeRef, firstSendSessionRegistryRef } = refs;
    let target: RouteWorkspace;
    let resolvedModel = request.model;
    try {
      target = await qualifyIdentityResult(resolveFirstSendTarget(request), assertCurrent);
      setFirstSendOverlay({ ...request, target, error: null });
    } catch (error) {
      assertCurrent();
      setFirstSendOverlay({
        ...request,
        phase: "preparing-workspace",
        error: describeTaskCreateError(error),
      });
      throw error;
    }

    // updating-resources 阶段（PRD §5）：判过需更新时先下载安装新包，再进入
    // preparing-workspace；失败资源内部已降级，这里不感知错误。重试路径可能带着
    // 上一次的字节进度残留，进入本阶段时一并清掉。
    const presetUpdates = request.presetUpdates ?? null;
    if (presetUpdates && presetUpdates.length > 0) {
      setFirstSendOverlay((current) =>
        current
          ? { ...current, target, phase: "updating-resources", error: null, presetUpdateDetail: null }
          : current,
      );
      await qualifyIdentityResult(runPresetUpdatePhase(target, request, presetUpdates), assertCurrent);
    }

    // 选了灵犀时：乐观气泡种下后立刻进对话页，MCP 检索在会话 busy 态等待，不卡进度条。
    const draftKnowledgeIds = getComposerSelectedKnowledgeBaseIds(
      useComposerStateStore.getState(),
      NEW_TASK_DRAFT_SCOPE,
    );
    const enterConversationBeforeLingxi = shouldEnterConversationBeforeLingxiRetrieve(draftKnowledgeIds);
    let enteredConversationEarly = false;
    const enterConversationForLingxiWait = (session: Session) => {
      assertCurrent();
      if (enteredConversationEarly) return;
      enteredConversationEarly = true;
      // 先把草稿勾选带到会话，对话页等待期间知识库选择可见。
      useComposerStateStore.getState().transferToolSelection(NEW_TASK_DRAFT_SCOPE, session.id);
      useComposerStateStore.getState().transferKnowledgeBaseSelection(NEW_TASK_DRAFT_SCOPE, session.id);
      if (resolvedModel) {
        setSessionModel(target.id, session.id, resolvedModel);
      }
      registerFirstSendSession(target, session);
      navigateToWorkspaceSession(target.id, session.id);
      focusPromptSoon();
      setFirstSendOverlay(null);
    };

    const result = await qualifyIdentityResult(runFirstSendFlow({
      existingSession: request.session,
      prepare: async () => {
        // 静默重试（浮层停在 preparing-workspace，不闪错）：只重试「刚校验过端点、
        // 随即不可达」这类传输层瞬态，业务终态（auth-required / empty）与确定性
        // 失败（专家冲突、模型不在工作区）立即抛出。见 first-send-prepare-retry.ts。
        let retries = 0;
        try {
          const prepared = await qualifyIdentityResult(runFirstSendPrepareWithRetry(
            () => {
              assertCurrent();
              return prepareFirstSend(target, request.session, resolvedModel, resolveFirstSendEndpoint(target));
            },
            {
              refresh: () => { assertCurrent(); return refreshRouteState(); },
              onRetry: () => {
                retries += 1;
              },
            },
          ), assertCurrent);
          resolvedModel = { ...prepared.model };
          setFirstSendOverlay((current) =>
            current ? { ...current, target, model: resolvedModel, error: null } : current,
          );
          return prepared;
        } catch (error) {
      assertCurrent();
          // 诊断：首发最终失败。`retries` 是本次静默重试实际发生的次数——它直接回答
          // 「这条错误多频繁、静默重试有没有把它挡住」。workspaceId 用 target.id，
          // 与就绪诊断同口径，便于对账。
          logModelReadinessDiagnostic({
            event: "first-send-failed",
            workspaceId: target.id,
            workspaceKind: target.workspaceType === "remote" ? "remote" : "local",
            status:
              error instanceof FirstSendModelUnreachableError ? error.status : undefined,
            retries,
            error: error instanceof Error ? error.message : String(error),
          });
          throw error;
        }
      },
      createSession: async (prepared) => {
        assertCurrent();
        const session = await qualifyIdentityResult(createFirstSendSession(prepared), assertCurrent);
        if (attemptId) useComposerStateStore.getState().attachSendAttemptSession(NEW_TASK_DRAFT_SCOPE, session.id, attemptId);
        return session;
      },
      initializeSession: (prepared, session) => { assertCurrent(); return initializeFirstSendSession(prepared, session); },
      send: (prepared, session) => {
        assertCurrent();
        if (attemptId) {
          assertSendAttemptActive(
            getSendAttempt(useComposerStateStore.getState(), NEW_TASK_DRAFT_SCOPE),
            attemptId,
          );
        }
        return submitFirstSend(prepared, session, request.draft, sendTiming, {
          onBeforePromptPrepare: enterConversationBeforeLingxi
            ? () => enterConversationForLingxiWait(session)
            : undefined,
        });
      },
      onPhase: (phase) => {
        assertCurrent();
        perfSendPhase(sendTiming, phase);
        if (attemptId) {
          const attemptPhase = FIRST_SEND_ATTEMPT_PHASE[phase];
          if (attemptPhase) useComposerStateStore.getState().advanceSendAttempt(NEW_TASK_DRAFT_SCOPE, attemptPhase, attemptId);
        }
        // 已提前进对话页后浮层已关，勿再把 phase 写回已清空的 overlay。
        if (enteredConversationEarly) return;
        setFirstSendOverlay((current) => current ? { ...current, target, phase, error: null } : current);
      },
    }), assertCurrent);
    if (!result.ok) {
      const runtimeWorkspaceId = target.id;
      const latestSession = result.session
        ? firstSendSessionRegistryRef.current.get(runtimeWorkspaceId, result.session.id) ?? result.session
        : result.session;
      // 已进对话页：失败留在会话里处理（清乐观气泡、回填输入），不再拉起进度条错误态。
      if (enteredConversationEarly && latestSession) {
        firstSendResumeRef.current = null;
        setFirstSendOverlay(null);
        clearOptimisticUserMessage(runtimeWorkspaceId, latestSession.id);
        useSessionActivityStore.getState().completeRun(
          runtimeWorkspaceId,
          latestSession.id,
          request.draft.promptMessageId,
        );
        useSessionActivityStore.getState().setError(
          runtimeWorkspaceId,
          latestSession.id,
          describeTaskCreateError(result.error),
        );
        useComposerStateStore.getState().setDraft(
          latestSession.id,
          (request.draft.resolvedText ?? request.draft.text).trim(),
        );
        throw result.error;
      }
      firstSendResumeRef.current = latestSession ? { target, session: latestSession } : null;
      setFirstSendOverlay((current) => current ? {
        ...current,
        target,
        model: resolvedModel,
        phase: result.phase,
        session: latestSession,
        error: describeTaskCreateError(result.error),
        expertSelectionCleared: result.error instanceof MyExpertSourceNotFoundError,
      } : current);
      throw result.error;
    }

    firstSendResumeRef.current = null;
    const runtimeWorkspaceId = target.id;
    const latestSession = firstSendSessionRegistryRef.current.consume(runtimeWorkspaceId, result.session.id) ?? result.session;
    if (enteredConversationEarly) {
      // 灵犀路径已在检索前进入会话；此处只收尾 registry，不再二次导航。
      setFirstSendOverlay(null);
      return;
    }
    setFirstSendOverlay((current) => current ? { ...current, phase: "finalizing-session" } : current);
    if (resolvedModel) {
      setSessionModel(target.id, latestSession.id, resolvedModel);
    }
    registerFirstSendSession(target, latestSession);
    navigateToWorkspaceSession(target.id, latestSession.id);
    focusPromptSoon();
    setFirstSendOverlay(null);
  };

  // The composer's onSend in draft mode: validate model, resolve the target
  // workspace (default, else scratch), then create + send.
  const sendNewTaskDraft = async (draft: ComposerDraft): Promise<void> => {
    const assertCurrent = captureIdentityGuard();
    if (isCompactCommand(draft.command?.name)) throw new Error(t("context_usage.empty"));
    const sendTiming = perfSendBegin();
    perfSendPhase(sendTiming, "send-preparing");
    const { selection, setters, refs } = depsRef.current;
    const {
      workspaces,
      local,
      defaultNewTaskWorkspaceId,
      selectedWorkspaceId,
      draftSelectedModel,
      draftSelectedModelUnavailable,
    } = selection;
    const { setCompactModelPickerOpen, setFirstSendOverlay } = setters;
    const { firstSendGateRef, firstSendResumeRef, newTaskDraftWorkspaceRef } = refs;
    setCompactModelPickerOpen(false);
    const text = (draft.resolvedText ?? draft.text).trim();
    if (!text && draft.attachments.length === 0) return;

    // 发送前查用量余额；不足则弹限额提示并拦截，不进入会话/思考。
    // 必须 throw：NewTaskDraft 在调用 onSend 前就已清空输入框，静默 return 会让用户输入被误清掉。
    // 用户自建模型不纳入管控。未显式选择时按切换记忆的模型判定(首发默认值来源)。
    const balanceAllows = await qualifyIdentityResult(ensureTokenBalanceAllowsSend("new-task", {
      providerId:
        (draftSelectedModel ?? local.prefs.lastSwitchedModel)?.providerID,
    }), assertCurrent);
    if (!balanceAllows) {
      throw new Error("token-quota-blocked");
    }

    const releaseMyExpertSend = beginMyExpertSend(getDraftActiveLeadAgent());
    if (!firstSendGateRef.current.tryEnter()) {
      releaseMyExpertSend();
      return;
    }
    try {
    const draftRef = newTaskDraftWorkspaceRef.current?.trim() ?? "";
    const resolved = resolveNewTaskDraftWorkspaceId({
      executionMode: local.prefs.defaultExecutionMode,
      workspaces,
      draftWorkspaceId: draftRef,
      defaultWorkspaceId: defaultNewTaskWorkspaceId,
    });
    if (resolved.missingRemote) {
      toast.warning("未连接云端工作区，将使用本地工作区发送任务");
    }

    const resumable = firstSendResumeRef.current;
    const resolvedTarget = workspaces.find((workspace) => workspace.id === resolved.workspaceId) ?? null;
    if (
      resolvedTarget?.id === selectedWorkspaceId &&
      draftSelectedModelUnavailable
    ) {
      const unavailable = createMobileWorkPresentationError("composerModelUnavailable");
      toast.warning(formatMobileWorkErrorTitle(unavailable.presentation));
      throw unavailable;
    }
    const target = resolvedTarget ?? (
      resumable && (!resolved.workspaceId || resumable.target.id === resolved.workspaceId)
        ? resumable.target
        : null
    );
    const resumableSession = target && resumable?.target.id === target.id
      ? resumable.session
      : null;
    // 浮层显示前的版本判断（PRD §2）：需更新时步骤条首位多出「下载最新资源」，
    // 步骤数组出现即最终形态；检查链路 fail-open，任何异常按无更新直通。
    const presetUpdate = await qualifyIdentityResult(collectAndCheckPresetUpdates(text), assertCurrent);
    // 增强运行中不要认领（认领会清空输入并作废增强）。
    if (isComposerEnhancing(useComposerStateStore.getState(), NEW_TASK_DRAFT_SCOPE)) return;
    // 认领（冻结内容 + 清空输入）与提交身份都从这里开始；失败回填由 attempt 收尾。
    const claimed = claimComposerPayload(NEW_TASK_DRAFT_SCOPE, draft);
    const attempt = useComposerStateStore.getState().beginSendAttempt({
      kind: "first-send",
      scope: NEW_TASK_DRAFT_SCOPE,
      draft: claimed.draft,
      model: draftSelectedModel ? { ...draftSelectedModel } : null,
      sessionId: resumableSession?.id ?? null,
      clearedDraftRevision: claimed.clearedDraftRevision,
    });
    if (!attempt) {
      restoreComposerPayload(NEW_TASK_DRAFT_SCOPE, claimed);
      return;
    }
    const request: FirstSendOverlayRequest = {
      draft: claimed.draft,
      model: draftSelectedModel ? { ...draftSelectedModel } : null,
      target,
      phase: "preparing-workspace",
      session: resumableSession,
      error: null,
      presetUpdates: presetUpdate.updates,
      presetUpdateCollected: presetUpdate.collected,
      presetUpdateDetail: null,
    };
    setFirstSendOverlay(request);
    try {
      await qualifyIdentityResult(runFirstSendRequest(request, sendTiming, attempt.id), assertCurrent);
      useComposerStateStore.getState().acceptSendAttempt(NEW_TASK_DRAFT_SCOPE, attempt.id);
    } catch (error) {
      assertCurrent();
      useComposerStateStore.getState().failSendAttempt(NEW_TASK_DRAFT_SCOPE, error, attempt.id);
      restoreComposerPayload(NEW_TASK_DRAFT_SCOPE, claimed);
      throw error;
    }
    } finally {
      releaseMyExpertSend();
      firstSendGateRef.current.leave();
    }
  };

  return {
    sendDraft,
    sendNewTaskDraft,
    runFirstSendRequest,
    registerFirstSendSession,
  };
}
