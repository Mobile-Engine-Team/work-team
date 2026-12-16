import { useQueryCacheState } from "@/react-app/infra/use-query-cache-state";
import { currentWorkspaceSync } from "../domains/session/sync/sync-registry";
import { captureIdentityGuard, getIdentitySnapshot, qualifyIdentityResult } from "@/app/lib/execution-identity";
import { observeSessionAgent, submitSessionAgent, type SessionAgentSelection } from "@/react-app/domains/session/session-agent-selection";
import { EXECUTION_AGENT, resolveComposerAgent } from "@/react-app/domains/session/surface/composer/work-mode";
import { SandboxProvider } from "@/react-app/domains/session/sandbox-provider";
/** @jsxImportSource react */
import { GuardApprovalHost } from "@/react-app/domains/session/guard-approval/host";
import { resolveOpenworkConnection } from "./openwork-connection";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { UIMessage } from "ai";
import { Outlet, useLocation, useNavigate, useParams } from "react-router-dom";
import { toast } from "@/components/ui/sonner";
import type { ModuleShellOutletContext } from "./module-shell-context";
import type { Session } from "@opencode-ai/sdk/v2/client";
import { captureAnalyticsEvent } from "@/app/lib/analytics";
import { createClient, unwrap } from "@/app/lib/opencode";
import { collectWorkspaceMentionFiles } from "@/react-app/domains/session/workspace-mention-files";
import type { PermissionMode } from "@/react-app/domains/session/surface/composer/permission-picker";
import { buildComposerAttachments } from "@/react-app/domains/session/surface/composer/attachments";
import { sessionBasePermissionRuleset } from "@/react-app/domains/session/permission-ruleset";
import { classifyPendingPermission } from "@/react-app/domains/session/permission-decision-context";
import {
  clearSessionPermissionPolicy,
  getSessionPermissionMode,
} from "@/react-app/domains/session/permission-policy";
import { useActivePermission } from "@/react-app/domains/session/use-active-permission";
import { clearPermissionObservationForSession } from "@/react-app/domains/session/permission-observation";
import { clearCachedSessionRuleset } from "@/react-app/domains/session/permission-session-rules";
import { clearPermissionDecisionsForSession } from "@/react-app/domains/session/permission-decision-log";
import { forkSession, listCommands, setSessionArchived } from "@/app/lib/opencode-session";
import { useSessionManagementStore as sessionManagementStore } from "@/react-app/domains/session/sidebar/session-management-store";
import { markSessionViewed, useViewedAtById } from "@/react-app/domains/session/sidebar/session-view-state-store";
import {
  buildOpenworkWorkspaceBaseUrl,
  MOBILEWORK_SESSION_LIST_INITIAL_TIMEOUT_MS,
  readOpenworkServerSettings,
  type OpenworkServerClient,
  type OpenworkSessionSnapshot,
} from "@/app/lib/openwork-server";
import {
  resolveWorkspaceEndpoint,
  workspaceOpencodeAuth,
  workspaceServerId,
  type ResolvedWorkspaceEndpoint,
} from "@/app/lib/workspace-endpoint";
import { buildOpenworkEnvRuntimeKey } from "@/app/lib/openwork-env-runtime";
import {
  desktopPathExists,
  engineInfo,
  revealDesktopItemInDir,
  pickDirectory,
  resolveWorkspaceListSelectedId,
  type EngineInfo,
  type OpenworkServerInfo,
  type WorkspaceList,
} from "@/app/lib/desktop";
import { exponentialDelays, sleep } from "@/app/lib/backoff";
import type {
  ComposerDraft,
  ComposerPart,
  ModelOption,
  ModelRef,
  PendingPermission,
  PendingQuestion,
  SkillCard,
  SlashCommandOption,
  TodoItem,
  WorkspacePreset,
  WorkspaceConnectionState,
  Client,
  WorkspaceDisplay,
} from "@/app/types";
import { buildFeedbackUrl } from "@/app/lib/feedback";
import {
  getWorkspaceTaskLoadErrorDisplay,
  isDesktopRuntime,
  isSandboxWorkspace,
  normalizeDirectoryPath,
  resolveModelDisplayName,
  safeStringify,
} from "@/app/utils";
import { t } from "@/i18n";
import { openIssueFeedbackReport } from "@/react-app/domains/settings/mobilework/components/issue-feedback-host";
import { useLocal } from "@/react-app/kernel/local-provider";
import { refreshWorkspaceModels } from "@/react-app/domains/shared/refresh-workspace-models";
import { isKnowledgeCenterEnabled, isLingxiKbEnabled } from "@/react-app/kernel/mock-flags";
import {
  ensureLingxiAuthorizedForSessionOpen,
  LINGXI_SESSION_WAITING_ID,
} from "@/react-app/domains/knowledge/lingxi-auth-gate";
import { fetchLingxiAuthStatus } from "@/react-app/domains/knowledge/lingxi-client";
import { isLingxiKnowledgeId } from "@/react-app/domains/knowledge/lingxi-types";
import { usePlatform } from "@/react-app/kernel/platform";
import { SessionPage } from "@/react-app/domains/session/chat/session-page";
import { AppShellLayout } from "./app-shell-layout";
import { AppShellSidebar } from "./app-shell-sidebar";
import { isDesktopProviderBlocked, NO_DESKTOP_RESTRICTIONS } from "@/app/lib/desktop-restrictions";
import { ReactSessionRuntime } from "@/react-app/domains/session/sync/runtime-sync";
import { isBusySessionActivityStatus, subscribeWorkspaceActivitySettled, useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store";
import { useSessionActivityPresentation } from "@/react-app/domains/session/status/session-activity-presentation";
import { buildOpenworkEnvSystemContext } from "@/react-app/domains/session/sync/env-context";
import {
  WORKSPACE_SESSIONS_CHANGED_EVENT,
  readWorkspaceSessionsChangedDetail,
  readWorkspaceSessionsChangedDirectory,
} from "@/react-app/domains/session/sync/workspace-sessions-changed";
import { matchesCombo } from "@/react-app/domains/settings/mobilework/lib/shortcuts";
import {
  formatMobileWorkError,
  resolveMobileWorkConnectorError,
} from "@/react-app/domains/shared/errors/mobilework-error";
import {
  clearActiveLeadAgent,
  clearExpertSelectionEverywhere,
  consumePendingExpertPreset,
  composerDraftTextForPendingExpert,
  EXPERT_SELECTED_EVENT,
  getDraftActiveLeadAgent,
  getSessionActiveLeadAgent,
  markExpertPrefillApplied,
  peekPendingExpertPreset,
  readAppliedExpertPrefillText,
  reportAgentTypeForPending,
  reportAssetIdForPending,
  shouldApplyExpertPrefillToDraft,
  transferDraftActiveLeadAgentToSession,
  updateSessionActiveLeadAgent,
  type PendingExpert,
} from "@/react-app/domains/experts/expert-handoff";
import type { CatalogEntry as InternalCatalogEntry } from "@/react-app/domains/experts/tabs-connectors";
import {
  consumePendingSkillTryoutDraft,
  peekPendingSkillTryoutDraft,
} from "@/react-app/domains/experts/skill-tryout-handoff";
import { buildComposerDraft } from "@/react-app/domains/session/surface/composer/build-draft";
import {
  clearPendingManagerComposerHandoff,
  consumePendingManagerComposerHandoff,
  formatManagerComposerHandoff,
  managerHandoffMatchesRoute,
  managerHandoffNavigationRequestId,
  peekPendingManagerComposerHandoff,
} from "@/react-app/domains/experts/manager-composer-handoff";
import {
  expertManagerInvocationError,
  finalizeExpertManagerTransaction,
  expertManagerSkillCard,
  getEffectiveExpertRevision,
  getSessionExpertBinding,
  setEffectiveExpertRevision,
  shouldReloadExpertProjection,
  updateSessionExpertBindingRevision,
} from "@/react-app/domains/experts/expert-manager-session";
import { beginMyExpertSend } from "@/react-app/domains/experts/expert-package-lifecycle";
import { markExpertPendingConfigItems, pendingExpertPendingIdentity } from "@/react-app/domains/experts/expert-pending-identity";
import { reuseCloudInstalledPreset } from "@/react-app/domains/experts/preset-cloud-reuse";
import { reloadAndVerifyAssetPrimaryAgent } from "@/react-app/domains/experts/expert-summon-runtime";
import { deferExpertPoolReloadAllWorkspaces } from "@/react-app/domains/experts/expert-reload-fanout-runtime";
import {
  bindExpertSession,
  cancelExpertManagerProposal,
  commitExpertManagerProposal,
  deleteAutomationRun,
  unlinkAutomationJobSession,
  describeExpertManagerProposal,
  engineInstallExpert,
  engineInstallTeam,
  engineRegisterConnector,
  expertsInspectAssetInstallation,
  listAutomationRuns,
  listPresets,
  inspectMyExpertPackage,
  listModels,
  readPresetVersionRecords,
  syncMyExpertPackage,
} from "@/react-app/domains/auth/mobilework-client";
import { reloadActiveWorkspaceEngine } from "@/react-app/domains/shared/use-workspace-root";
import { refreshSessionSkillDisplayState } from "@/react-app/domains/shared/skill-display-query";
import {
  notifySkillRegistryChanged,
} from "@/react-app/domains/shared/skill-registry-events";
import {
  createSelfReloadSuppression,
  suppressSelfReloadEvents,
} from "@/react-app/domains/shared/session-skill-reconciliation";
import {
  handleWorkspaceReloadEvents,
  reloadWorkspaceAndReconcile,
} from "@/react-app/domains/shared/skill-reconcile-triggers";
import { useWorkspaceSkillReconciliation } from "@/react-app/domains/shared/use-workspace-skill-reconciliation";
import { useAccountId } from "@/react-app/domains/auth/auth-provider";
import { resolveAutomationSessionConfig } from "@/react-app/domains/automation/session-config";
import { automationRunsForSession, automationRunsInWorkspace } from "@/react-app/domains/automation/automation-run-listing";
import { shouldResetSessionOnAccountChange } from "@/react-app/domains/auth/auth-events";
import {
  permissionKey as reactPermissionKey,
  questionKey as reactQuestionKey,
  refreshPendingHitlRequests,
  todoKey as reactTodoKey,
  transcriptKey as reactTranscriptKey,
} from "@/react-app/domains/session/sync/session-sync";
import { registerSessionDirectory } from "@/app/lib/session-directory-registry";
import { resolveSessionParent } from "@/app/lib/session-parent-registry";
import { loadMafConfig, loadMafModelPolicy } from "@/react-app/domains/session/maf/maf-runtime";
import {
  buildAttachmentParts,
  resolveModelInputCaps,
  type AttachmentUploader,
} from "@/react-app/domains/session/sync/prompt-attachment-parts";
import { CreateRemoteWorkspaceModal } from "@/react-app/domains/workspace/create-remote-workspace-modal";
import { CreateWorkspaceModal } from "@/react-app/domains/workspace/create-workspace-modal";
import { createProviderAuthStore, useProviderAuthStoreSnapshot } from "@/react-app/domains/connections/provider-auth/store";
import { useMcpConnectedCount } from "@/react-app/domains/connections/use-mcp-connected-count";
import { useRemoteAccessRestart } from "@/react-app/domains/workspace/remote-access-restart";
import { RenameWorkspaceModal } from "@/react-app/domains/workspace/rename-workspace-modal";
import { useRemoteWorkspaceConnectionEditor } from "@/react-app/domains/workspace/use-remote-workspace-connection-editor";
import {
  diagnoseRemoteWorkspaceTaskLoadFailure,
  getRemoteWorkspaceConnectionKey,
  testRemoteWorkspaceConnection,
} from "@/react-app/domains/workspace/remote-workspace-diagnostics";
import { useShareWorkspaceState } from "@/react-app/domains/workspace/share-workspace-state";
import { ModelPickerModal } from "@/react-app/domains/session/modals/model-picker-modal";
import { CommandPalette, type SessionOption as PaletteSessionOption } from "./command-palette";
import { getDisplaySessionTitle } from "@/app/lib/session-title";
import { usePendingSessionTitleStore } from "@/react-app/domains/session/status/pending-session-title-store";
import { sessionBelongsToWorkspaceStrict } from "@/app/lib/session-scope";
import { useBootState } from "./boot-state";
import { BrandProgressOverlay } from "./brand-progress-overlay";
import {
  withPresetUpdateStep,
  type ProgressOverlayAction,
  type ProgressOverlayStep,
} from "./progress-overlay-model";
import { createTaskIndexLoader, type TaskIndexLoadResult } from "./task-index-load";
import { useRefreshRouteState } from "./use-refresh-route-state";
import { useOpenworkStore } from "../kernel/store";
import {
  forgetWorkspaceMemory,
  readActiveWorkspaceId,
  readDefaultWorkspaceId,
  readLastSessionFor,
  readNewTaskDraftWorkspaceId,
  readNewTaskHomepageWorkspaceId,
  readWorkspaceOrderIds,
  resolveNewTaskGuideChromeGate,
  writeActiveWorkspaceId,
  writeDefaultWorkspaceId,
  writeLastSessionFor,
  writeNewTaskDraftWorkspaceId,
  writeNewTaskHomepageWorkspaceId,
  writeWorkspaceOrderIds,
} from "./session-memory";
import {
  publishInspectorSlice,
} from "./app-inspector";
import { getComposerAttachments, getComposerDraft, getComposerSelectedKnowledgeBaseIds, useComposerStateStore } from "@/react-app/domains/session/surface/composer-state-store";
import {
  knowledgeIdsFromMetadata,
  knowledgeMetadataFromIds,
  normalizeKnowledgeSelection,
} from "@/react-app/domains/session/knowledge-binding";
import { connectorSecretsReady, presetMcpToConnector, resolveMcpServer, useConnectorRegistry, type ConnectorOverrides, type ConnectorWithStatus } from "@/react-app/domains/connectors/use-connector-registry";
import { fetchConnectorAssetPreset } from "@/react-app/domains/connectors/use-connector-assets";
import { registerConnectorToolMeta } from "@/react-app/domains/connectors/register-tool-meta";
import { McpKeyModal } from "@/react-app/domains/connectors/mcp-key-modal";
import { connectMcpServer, disableMcpServer } from "@/react-app/domains/connectors/connect-connector";
import type { ConnectorPreset } from "@/react-app/domains/shared/builtin-presets";
import { useControlAction, type OpenworkControlAction } from "./control/control-provider";
import { useReactRenderWatchdog } from "./react-render-watchdog";


import { openModelPickerEvent, pendingModelPickerProviderIdsKey } from "./new-providers-toast";
import { isHiddenMemorySession } from "../domains/settings/mobilework/lib/conversation-memory";
import { getModelBehaviorSummary } from "@/app/lib/model-behavior";
import { useReloadCoordinator } from "./reload-coordinator";
import { requestEngineReload, requestWorkspaceActivate, isWorkspaceBusy, isEngineReloadCancelledError, type EngineReloadOrigin, type EngineReloadResult } from "@/react-app/kernel/engine-reload";
import { onWorkspaceIdle } from "@/react-app/kernel/workspace-idle";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { useSessionControlActions } from "@/react-app/domains/session/control/session-control-actions";
import { legacySessionRoute, workspaceSessionRoute } from "./workspace-routes";
import { resolveMwSettingsSectionFromLegacyPath } from "../domains/settings/mobilework/sections";
import { useSettingsUiStore } from "../domains/settings/mobilework/settings-ui-store";
import {
  resolveDefaultNewTaskWorkspaceId,
  resolveNewTaskHomepageWorkspaceId,
} from "@/react-app/domains/session/resolve-default-new-task-workspace";
import { NEW_TASK_DRAFT_SCOPE, type NewTaskDraftProps } from "@/react-app/domains/session/chat/new-task-draft";
import {
  createFirstSendGate,
  type FirstSendPhase,
} from "@/react-app/domains/session/chat/first-send-flow";
import { createFirstSendSessionRegistry } from "@/react-app/domains/session/chat/first-send-session-registry";
import {
  type FirstSendSnapshotBackstop,
} from "./first-send-backstop";
import { useModelReadinessWiring } from "./use-model-readiness-wiring";
import { useSessionProviderState } from "./session-provider-state";
import {
  filterAutoModelOptions,
  isAutoModelAllowed,
  isComposerModelUnavailable,
  resolveNewTaskDraftDisplayModel,
  resolvePrecreatedSessionModel,
} from "@/react-app/domains/session/new-task-model-selection";
import {
  rememberModelSwitch,
  seedSessionModelRegistryFromMemory,
} from "@/react-app/domains/session/model-switch-memory";
import {
  applySessionModelSnapshot,
  setSessionModelSelection,
} from "@/react-app/domains/session/session-model-snapshot";
import {
  listDisabledCustomProviderIds,
  modelPickerPolicy,
} from "@/react-app/domains/shared/model-picker-options";
import { preparePendingExpertForSend } from "./pending-expert-send";
import {
  createPendingExpertPreparationCoordinator,
  finalizePendingExpertPreparation,
  isSamePendingExpertSelection,
  myExpertSourceNotFoundError,
  pendingExpertSelectionKey,
  type PendingExpertPreparationResult,
} from "./pending-expert-preparation";

import { WorkspaceProvider } from "@/react-app/kernel/workspace-provider";
import type { OpenTarget } from "@/react-app/domains/session/artifacts/open-target";
import { refreshProviderListQueries } from "@/react-app/domains/connections/provider-list-query";
import {
  getWorkspaceAvailability,
  probeEngineEndpoint,
  refetchErroredWorkspaceRuntimeQueries,
  type WorkspaceAvailabilityTransition,
} from "@/react-app/kernel/workspace-availability";
import { shouldRecoverWorkspaceRuntime } from "./workspace-runtime-recovery";
import { engineEndpointKey, isTransientRequestFailure, serverEndpointKey } from "@/app/lib/runtime-availability";
import {
  WORKSPACE_MODEL_PURPOSES,
  WorkspaceModelReadinessCoordinator,
  resolveWorkspaceModelReadinessAction,
  resolveWorkspaceModelSelection,
  workspaceModelPrepareKey,
  type WorkspaceModelOptionMetadata,
  type WorkspaceModelReadinessSnapshot,
} from "@/react-app/domains/connections/workspace-model-readiness";
import {
  dispatchWorkspaceModelsInvalidated,
  workspaceModelsInvalidationApplies,
  workspaceModelsInvalidatedEvent,
  type WorkspaceModelsInvalidatedDetail,
} from "@/app/lib/provider-events";
import { describeRouteError,
  describeTaskCreateError,
  describeWorkspaceCreateError,
  isTransientStartupError,
  isTransientTaskCreateError,
  serializeSDKError,
} from "./session-route-errors";
import { replyPermissionSessionless, replyQuestionSessionless } from "./hitl-reply";
import {
  downloadWorkspaceJson,
  emptyWorkspaceDisplay,
  folderNameFromPath,
  orderRouteWorkspaces,
  toSessionGroups,
  workspaceExportFilename,
  workspaceLabel,
  type RouteWorkspace,
} from "./session-route-workspaces";
import { expertManagerSourceMatches } from "./session-route-expert-runs";
import { resolveScratchFolderPath } from "./scratch-workspace";
import {
  createWorkspaceByLocalFolder,
  createWorkspaceInDefaultStorage,
} from "@/react-app/domains/workspace/create-workspace-actions";
import {
  defaultWorkspaceDirFromList,
  resolveDefaultStorageDir,
} from "@/react-app/domains/workspace/default-workspace-storage";
import { CreateInDefaultStorageDialog } from "@/react-app/domains/workspace/create-in-default-storage-dialog";
import {
  assertExpertReloadWouldNotInterrupt,
  emptyModelBehaviorOptions,
  emptyPendingPermissions,
  emptyPendingQuestions,
  emptyTodos,
  focusPromptSoon,
  getSessionStatus,
  isActiveSessionStatus,
  isModuleShellPath,
  modelRefFromSession,
  permissionKey,
  sessionModelKey,
} from "./session-route-session-utils";
import {
  createSessionSendController,
  type FirstSendOverlayRequest,
  type SessionSendControllerDeps,
} from "@/react-app/domains/session/chat/session-send-controller";
import {
  createPermissionController,
  type PermissionControllerDeps,
} from "@/react-app/domains/session/permission-controller";

/**
 * 发送/专家链路 reload 前的 busy 组合判定 `assertExpertReloadWouldNotInterrupt`
 * 已移入 ./session-route-session-utils（SSOT，发送控制器与本组件共用）。
 */

// All workspace-scoped server URLs/clients/tokens come from
// `resolveWorkspaceEndpoint` in apps/app/src/app/lib/workspace-endpoint.ts.
// Don't compose `<baseUrl>/workspace/<id>` here.

export function SessionRoute() {
  const navigate = useNavigate();
  const openSettings = useSettingsUiStore((state) => state.openSettings);
  const location = useLocation();
  const showModuleOutlet = isModuleShellPath(location.pathname);
  const platform = usePlatform();
  const local = useLocal();
  const accountId = useAccountId();
  const reloadCoordinator = useReloadCoordinator();
  const checkDesktopRestriction = NO_DESKTOP_RESTRICTIONS;
  const params = useParams<{ workspaceId?: string; sessionId?: string }>();
  const routeWorkspaceId = params.workspaceId?.trim() || "";
  const selectedSessionId = params.sessionId?.trim() || null;
  // selectedSessionId 的读取通道(ref):refreshRouteState 经它读现值而不落依赖,
  // 同工作区切会话不再使回调身份变化、不再触发整轮 route refresh(否则状态条
  // 闪 boot 级 "Preparing workspace")。权威源仍是 URL param;两个写点:
  // ① navigateToWorkspaceSession 乐观写(navigate 后的同步调用立即读到新值);
  // ② 下方同步 effect 权威回写(兜住 popstate/外部深链等不经 wrapper 的导航)。
  const selectedSessionIdRef = useRef(selectedSessionId);
  useEffect(() => {
    selectedSessionIdRef.current = selectedSessionId;
  }, [selectedSessionId]);
  const navigateToWorkspaceSession = useCallback((workspaceId: string, sessionId?: string | null, options?: { replace?: boolean }) => {
    const id = workspaceId.trim();
    // 打开某会话即记「已查看」——侧栏据此把「已完成未查看」转为「已查看」。
    const sid = sessionId?.trim();
    if (sid) markSessionViewed(sid);
    selectedSessionIdRef.current = sid || null;
    if (!id) {
      navigate(legacySessionRoute(sessionId), options);
      return;
    }
    navigate(workspaceSessionRoute(id, sessionId), options);
  }, [navigate]);

  const {
    status: bootStatus,
    markRouteReady: markBootRouteReady,
    setStep: bootSetStep,
    setBootError,
    getBootStatus,
    setTaskIndexRetry,
    setBootstrapping: setBootBootstrapping,
  } = useBootState();
  const [loading, setLoading] = useState(true);
  const [firstSendOverlay, setFirstSendOverlay] = useState<FirstSendOverlayRequest | null>(null);
  const [draftSelectedModel, setDraftSelectedModel] = useState<ModelRef | null>(null);
  const firstSendGateRef = useRef(createFirstSendGate());
  const firstSendResumeRef = useRef<{ target: RouteWorkspace; session: Session } | null>(null);
  const firstSendSessionRegistryRef = useRef(createFirstSendSessionRegistry<Session>());
  useEffect(() => () => firstSendSessionRegistryRef.current.releaseAll(), []);
  const firstSendBackstopRef = useRef<FirstSendSnapshotBackstop | null>(null);
  // 路由切换/卸载时取消尚未触发的首发补拉（原裸 setTimeout 无生命周期锚点）。
  useEffect(() => () => firstSendBackstopRef.current?.cancel(), []);
  const [client, setClient] = useState<OpenworkServerClient | null>(null);
  const [baseUrl, setBaseUrl] = useState("");
  const [token, setToken] = useState("");
  const [workspaces, setWorkspaces] = useState<RouteWorkspace[]>([]);
  const [workspaceOrderIds, setWorkspaceOrderIds] = useState<string[]>(() => readWorkspaceOrderIds());
  // P2(C1):默认工作区的唯一事实源是 server 的 isDefault 标记;localStorage
  // (openwork.react.defaultWorkspace) 仅作首帧闪烁缓存,不再参与判断。
  const [storedDefaultWorkspaceId] = useState<string>(() => readDefaultWorkspaceId() ?? "");
  const defaultWorkspaceId = useMemo(() => {
    const serverDefault = workspaces.find(
      (workspace) => workspace.isDefault === true && workspace.workspaceType === "local",
    );
    return serverDefault?.id || storedDefaultWorkspaceId;
  }, [workspaces, storedDefaultWorkspaceId]);
  const [sessionsByWorkspaceId, setSessionsByWorkspaceId] = useState<Record<string, any[]>>({});
  const [errorsByWorkspaceId, setErrorsByWorkspaceId] = useState<Record<string, string | null>>({});
  // per-session 交付物汇总(result_file),按工作区分桶。best-effort:端点缺失/失败
  // 时保持空,侧栏据此把「已完成未查看」降级为「已查看」。见 sidebar PRD §5。
  const [deliverablesByWorkspaceId, setDeliverablesByWorkspaceId] = useState<
    Record<string, Record<string, { count: number; lastAt: number; errored?: boolean }>>
  >({});
  const [workspaceConnectionOverrides, setWorkspaceConnectionOverrides] = useState<Record<string, WorkspaceConnectionState>>({});
  const [routeError, setRouteError] = useState<string | null>(null);
  const [legacySelectedWorkspaceId, setLegacySelectedWorkspaceId] = useState<string>(() => readActiveWorkspaceId() ?? "");
  const selectedWorkspaceId = routeWorkspaceId || legacySelectedWorkspaceId;
  const selectedWorkspace = useMemo(
    () => workspaces.find((workspace) => workspace.id === selectedWorkspaceId) ?? (selectedWorkspaceId ? null : workspaces[0] ?? null),
    [selectedWorkspaceId, workspaces],
  );
  const previousAccountIdRef = useRef<string | null>(null);
  useEffect(() => {
    const previousAccountId = previousAccountIdRef.current;
    if (
      shouldResetSessionOnAccountChange(previousAccountId, accountId)
      && selectedSessionId
      && selectedWorkspaceId
    ) {
      navigateToWorkspaceSession(selectedWorkspaceId, null, { replace: true });
    }
    previousAccountIdRef.current = accountId;
  }, [accountId, navigateToWorkspaceSession, selectedSessionId, selectedWorkspaceId]);
  // Publish the resolved workspace list + active id into the global store so
  // module pages outside the session route (skills/connectors/models) can read
  // the active workspace path via selectActiveWorkspace / useActiveWorkspaceRoot.
  useEffect(() => {
    useOpenworkStore.getState().setWorkspaces(workspaces);
  }, [workspaces]);
  useEffect(() => {
    useOpenworkStore.getState().setActiveWorkspaceId(selectedWorkspace?.id ?? null);
  }, [selectedWorkspace?.id]);
  useEffect(() => {
    useOpenworkStore.getState().setSelectedSessionId(selectedSessionId);
  }, [selectedSessionId]);
  // Workspace-scoped API calls (sessions, events, activate, opencode/*) must
  // hit the worker that owns the workspace, not the user's local server. The
  // single source of truth for that routing is `resolveWorkspaceEndpoint`.
  //
  // We read the latest local server's baseUrl/token through a ref so the
  // `endpointForWorkspace` callback stays permanently stable. Otherwise it
  // would change on every `setBaseUrl`/`setToken`, which used to cascade up
  // through `loadWorkspaceSessionsInBackground` and `refreshRouteState` and
  // produce a tight render-refresh-setWorkspaces loop.
  const localServerRef = useRef<{ baseUrl: string; token: string }>({ baseUrl: "", token: "" });
  useEffect(() => {
    localServerRef.current = { baseUrl, token };
  }, [baseUrl, token]);
  const endpointForWorkspace = useCallback(
    (workspace: RouteWorkspace | null | undefined): ResolvedWorkspaceEndpoint | null =>
      resolveWorkspaceEndpoint(workspace, localServerRef.current),
    [],
  );
  const [draftSelectedAgent, setDraftSelectedAgentState] = useState<string | null>(
    () => getDraftActiveLeadAgent()?.agentId ?? null,
  );
  const draftSelectedAgentRef = useRef(draftSelectedAgent);
  const setDraftSelectedAgent = useCallback((agent: string | null) => {
    draftSelectedAgentRef.current = agent;
    setDraftSelectedAgentState(agent);
  }, []);
  const [sessionAgentById, setSessionAgentById] = useState<Record<string, SessionAgentSelection>>({});
  // 启动种子:把会话级「最后切换模型」记忆种进 registry,历史任务打开即勾选
  // 记忆值;observedServerByKey 留空使引擎快照不覆盖(见 seedSessionModelRegistryFromMemory)。
  const [sessionModelRegistry, setSessionModelRegistry] = useState(() =>
    seedSessionModelRegistryFromMemory(local.prefs.sessionLastModelByKey));
  const sessionModelById = sessionModelRegistry.selectedByKey;
  const setSessionModel = useCallback((
    workspaceId: string,
    sessionId: string,
    model: ModelRef | null,
  ) => {
    const targetWorkspaceId = workspaceId.trim();
    const targetSessionId = sessionId.trim();
    if (!targetWorkspaceId || !targetSessionId) return;
    const key = sessionModelKey(targetWorkspaceId, targetSessionId);
    setSessionModelRegistry((current) => setSessionModelSelection(current, key, model));
  }, []);
  const observeSessionModelSnapshot = useCallback((
    workspaceId: string,
    sessionId: string,
    model: ModelRef,
  ) => {
    const targetWorkspaceId = workspaceId.trim();
    const targetSessionId = sessionId.trim();
    if (!targetWorkspaceId || !targetSessionId) return;
    const key = sessionModelKey(targetWorkspaceId, targetSessionId);
    setSessionModelRegistry((current) => applySessionModelSnapshot(current, key, model));
  }, []);
  const setSessionAgent = useCallback((workspaceId: string, sessionId: string, agent: string | null) => {
    const targetWorkspaceId = workspaceId.trim();
    const targetSessionId = sessionId.trim();
    if (!targetWorkspaceId || !targetSessionId) return;
    const key = permissionKey(targetWorkspaceId, targetSessionId);
    setSessionAgentById((current) => ({
      ...current,
      [key]: { ...current[key], pending: { agent: agent?.trim() || EXECUTION_AGENT } },
    }));
  }, []);
  const observeSessionAgentTranscript = useCallback((workspaceId: string, sessionId: string, messages: UIMessage[]) => {
    const key = permissionKey(workspaceId, sessionId);
    setSessionAgentById((current) => {
      const previous = current[key] ?? {};
      const next = observeSessionAgent(previous, messages);
      return next === previous ? current : { ...current, [key]: next };
    });
  }, []);
  const markSessionAgentSubmitted = useCallback((workspaceId: string, sessionId: string, agent: string, messageId: string) => {
    const key = permissionKey(workspaceId, sessionId);
    setSessionAgentById((current) => {
      const previous = current[key] ?? {};
      const next = submitSessionAgent(previous, agent, messageId);
      return next === previous ? current : { ...current, [key]: next };
    });
  }, []);
  const sessionAgentSelection = selectedSessionId
    ? sessionAgentById[permissionKey(selectedWorkspaceId, selectedSessionId)]
    : undefined;
  const selectedSessionAgent = resolveComposerAgent(
    sessionAgentSelection?.pending?.agent
    ?? sessionAgentSelection?.observed?.agent
    ?? (selectedSessionId ? getSessionActiveLeadAgent(selectedWorkspaceId, selectedSessionId)?.agentId : undefined)
  );
  const expertPreparationCoordinatorRef = useRef(createPendingExpertPreparationCoordinator());
  // One-way latch for "a refreshRouteState is currently running"; prevents
  // overlapping route refreshes from queueing up when the user clicks fast.
  const refreshInFlightRef = useRef(false);
  const refreshGenerationRef = useRef(0);
  // 首启 owner-token 握手竞态的自愈重试计数(见 refreshRouteState catch:遇「Invalid bearer
  // token」重新解析连接取新 token 重试,而不是把 routeError 定死要用户手动重启)。
  const bearerRetryCountRef = useRef(0);
  const reloadEventCursorByWorkspaceRef = useRef<Record<string, number | null>>({});
  const selfReloadSuppressionRef = useRef(createSelfReloadSuppression());
  const workspacesRef = useRef<RouteWorkspace[]>([]);
  const workspaceOrderIdsRef = useRef(workspaceOrderIds);
  const remoteWorkspaceCheckRunRef = useRef<Record<string, string>>({});
  const remoteWorkspaceCheckRunCounterRef = useRef(0);
  const sessionsByWorkspaceIdRef = useRef<Record<string, any[]>>({});
  // 「已加载」的权威记账:仅当 fetchOnce 拿到服务端权威应答(成功)才写入。
  // 不能用 sessionsByWorkspaceIdRef 的 key 代替 —— refreshRouteState 会给所有工作区
  // 预置空数组,按 key 判断会让「从未加载 / 加载失败」的工作区被永久豁免重拉
  // (冷启动拿到假空后,空一次 = 空到退出)。
  const loadedWorkspaceIdsRef = useRef<Set<string>>(new Set());
  const pendingCreatedSessionIdsRef = useRef<Record<string, Record<string, number>>>({});
  // Set to a workspace id when the user explicitly opens the new-task draft
  // (sidebar button / Cmd+N) for that workspace by clearing the active session.
  // The "restore last session" effect consults this so it doesn't immediately
  // re-navigate back to the previous task (which produced a flash + no-op).
  const newTaskDraftWorkspaceRef = useRef<string | null>(readNewTaskDraftWorkspaceId());
  // 用户点击打开会话的 pending 意图（handleOpenSession 设置）。
  // restore effect 看到它就早退，避免在 URL 变更生效前用 remembered 覆盖点击目标。
  // selectedSessionId 变非空（URL 生效）后由 effect 清除。
  // 不复用 newTaskDraftWorkspaceRef：那是草稿态守卫，条件依赖 selectedWorkspaceId
  // （= routeWorkspaceId || legacySelectedWorkspaceId），跨工作区点击时 routeWorkspaceId
  // 还是旧值，守卫 draftRef === selectedWorkspaceId 会误判失效。
  const pendingOpenSessionRef = useRef<{ workspaceId: string; sessionId: string } | null>(null);
  // 用户点击「新建任务」的 pending 意图（handleStartNewTaskDraft 设置）。
  // URL 过渡期内 routeWorkspaceId 还是旧值，restore effect 用
  // newTaskDraftWorkspaceRef.current === selectedWorkspaceId 的守卫会误判失效，
  // 进而去读 remembered 覆盖目标工作区。等 URL 生效后由 selectedSessionId 变化 effect 清除。
  const pendingNewTaskDraftRef = useRef<string | null>(null);
  const setNewTaskDraftWorkspace = useCallback((workspaceId: string | null) => {
    const normalized = workspaceId?.trim() || null;
    newTaskDraftWorkspaceRef.current = normalized;
    writeNewTaskDraftWorkspaceId(normalized);
    if (normalized) writeNewTaskHomepageWorkspaceId(normalized);
  }, []);
  const lastSelectedSessionIdRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = lastSelectedSessionIdRef.current;
    if (prev !== selectedSessionId) {
      lastSelectedSessionIdRef.current = selectedSessionId;
    }
    if (selectedSessionId) {
      setNewTaskDraftWorkspace(null);
      // URL 已生效，pending 导航意图完成，清除。
      if (pendingOpenSessionRef.current) {
        pendingOpenSessionRef.current = null;
      }
    }
    // 新建任务草稿：URL 已切到目标工作区（无 sessionId），清除 pending。
    if (pendingNewTaskDraftRef.current) {
      if (selectedSessionId === null && routeWorkspaceId === pendingNewTaskDraftRef.current) {
        pendingNewTaskDraftRef.current = null;
      }
    }
  }, [selectedSessionId, setNewTaskDraftWorkspace, routeWorkspaceId, selectedWorkspaceId, location.pathname]);

  // 打开会话的统一入口（侧栏点击、命令面板共用）—— SSOT。
  // 不立即清除草稿标记为 null，而是设为当前 workspaceId。
  // 原因：setNewTaskDraftWorkspace(null) 同步把 ref.current 设为 null，
  // 但 navigateToWorkspaceSession 的 URL 变更可能还没生效。在过渡期的重渲染中，
  // restore effect 重跑时 selectedSessionId 仍为 null，草稿守卫
  // (newTaskDraftWorkspaceRef.current === selectedWorkspaceId) 不满足，
  // 于是 restore effect 导航到 readLastSessionFor() 返回的 remembered session，
  // 覆盖了用户点击的目标任务。设为 workspaceId 让守卫在过渡期仍然满足，
  // 等 URL 变更生效后，已有的 useEffect(if selectedSessionId → setNewTaskDraftWorkspace(null))
  // 会自动清除草稿标记。
  // 历史背景：CommandPalette 的 onOpenSession 曾只调 navigateToWorkspaceSession，
  // 漏掉这套过渡守卫，导致从命令面板打开会话时被 restore effect 用 remembered 覆盖。
  const handleOpenSession = useCallback((workspaceId: string, sessionId: string) => {
    // 标记 pending 导航意图，让 restore effect 在 URL 生效前不要用 remembered 覆盖。
    const wId = workspaceId.trim();
    const sId = sessionId.trim();
    pendingOpenSessionRef.current = { workspaceId: wId, sessionId: sId };
    setNewTaskDraftWorkspace(wId);
    setLegacySelectedWorkspaceId(wId);
    writeActiveWorkspaceId(wId || null);
    writeLastSessionFor(wId, sId);
    navigateToWorkspaceSession(wId, sId);
  }, [navigateToWorkspaceSession, routeWorkspaceId, selectedSessionId, legacySelectedWorkspaceId, setNewTaskDraftWorkspace]);
  // 「新建工作空间」进行中。创建过程要 await 多个异步步骤(建空间 / 设为活跃 /
  // refreshRouteState),React 会在这些 await 之间刷新渲染并执行 effect;而此刻 URL 仍指向
  // 旧工作空间,restore effect 会把用户弹回旧空间记住的历史会话 —— 表现为「新建空间后
  // 直接进了最近的一个会话」。整个创建窗口内抑制恢复。
  const creatingWorkspaceRef = useRef(false);
  const newTaskDraftStableWorkspaceIdRef = useRef<string>(selectedWorkspaceId);
  useEffect(() => {
    if (!loading && selectedWorkspaceId) {
      newTaskDraftStableWorkspaceIdRef.current = selectedWorkspaceId;
    }
  }, [loading, selectedWorkspaceId]);
  const assertedDefaultWorkspaceRef = useRef<string>("");
  const modelReadinessCoordinatorRef = useRef(
    new WorkspaceModelReadinessCoordinator(),
  );
  // 在飞的 prepareWorkspaceModels 按工作区去重:coordinator.prepare 重入不查在飞
  // 调用,一律 cancel 前一次再重跑(见 workspace-model-readiness prepare())——boot
  // 门控 await 的 prepare 若被就绪 effect 重入 cancel,会提前以非终态快照返回。
  const modelPrepareInFlightRef = useRef(
    new Map<string, Promise<WorkspaceModelReadinessSnapshot>>(),
  );
  const [modelReadinessVersion, setModelReadinessVersion] = useState(0);
  const startupRetryTimerRef = useRef<number | null>(null);
  // Poll the route refresh while the local engine/server is still coming up
  // (first sign-in starts it asynchronously); cleared once connected.
  const connectRetryTimerRef = useRef<number | null>(null);
  const connectRetryCountRef = useRef(0);
  const [retryingWorkspaceIds, setRetryingWorkspaceIds] = useState<string[]>([]);
  const launchActivatedWorkspaceIdsRef = useRef(new Set<string>());
  const [createWorkspaceOpen, setCreateWorkspaceOpen] = useState(false);
  const [createWorkspaceBusy, setCreateWorkspaceBusy] = useState(false);
  const [createWorkspaceError, setCreateWorkspaceError] = useState<string | null>(null);
  const [createWorkspaceRemoteBusy, setCreateWorkspaceRemoteBusy] = useState(false);
  const [createWorkspaceRemoteError, setCreateWorkspaceRemoteError] = useState<string | null>(null);
  // Sidebar「添加工作空间」下拉的「默认存储空间创建」弹窗状态。
  const [addWorkspaceDialogOpen, setAddWorkspaceDialogOpen] = useState(false);
  const [addWorkspaceBusy, setAddWorkspaceBusy] = useState(false);
  const [addWorkspaceError, setAddWorkspaceError] = useState<string | null>(null);
  const [draftPermissionMode, setDraftPermissionMode] = useState<PermissionMode>("default");
  const [renameWorkspaceId, setRenameWorkspaceId] = useState<string | null>(null);
  const [renamingWorkspaceId, setRenamingWorkspaceId] = useState<string | null>(null);
  const [renameWorkspaceTitle, setRenameWorkspaceTitle] = useState("");
  const [renameWorkspaceBusy, setRenameWorkspaceBusy] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [paletteAccessibleTargets, setPaletteAccessibleTargets] = useState<OpenTarget[]>([]);
  // Model picker modal state (ported from settings-route; previously the
  // session "Pick a model" button navigated to /settings/general, which is a
  // dead-end). Loads providers lazily when the modal opens.
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  // initialTab removed — model picker no longer has tabs
  // 输入框工具栏的模型浮层开关（composer 内部面板，作用于本会话）。
  // 异常卡的「切换模型」不走这里：它由 SessionSurface 贴着卡片按钮自己弹浮层。
  const [compactModelPickerOpen, setCompactModelPickerOpen] = useState(false);
  const [modelPickerQuery, setModelPickerQuery] = useState("");
  const [modelOptions, setModelOptions] = useState<ModelOption[]>([]);

  // 这里曾声明会话页的服务商状态（providers / providerDefaults /
  // providerConnectedIds / disabledProviderIds）：读取已随片 21 搬进
  // useSessionProviderState（冷/热双路径，见 session-provider-state.ts），
  // 状态由该 hook 持有并在 modelReadiness 之后取用。

  // Provider IDs that were just added — used to highlight them as
  // "Recently added" in the model picker even after they've been
  // marked as seen in localStorage.
  const [recentProviderIds, setRecentProviderIds] = useState<Set<string>>(new Set());
  // Open model picker when the global toast's "Pick a new default?" is clicked
  useEffect(() => {
    const handler = (event: Event) => {
      try {
        window.localStorage.removeItem(pendingModelPickerProviderIdsKey);
      } catch {}
      const detail = (event as CustomEvent<{ newProviderIds?: string[]; initialTab?: "default" | "available" }>).detail;
      const ids = detail?.newProviderIds;
      if (ids && ids.length > 0) {
        setRecentProviderIds(new Set(ids));
      }
      setModelPickerOpen(true);
    };
    window.addEventListener(openModelPickerEvent, handler);
    return () => window.removeEventListener(openModelPickerEvent, handler);
  }, []);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(pendingModelPickerProviderIdsKey);
      if (!raw) return;
      window.localStorage.removeItem(pendingModelPickerProviderIdsKey);
      const parsed = JSON.parse(raw);
      const ids = Array.isArray(parsed) ? parsed : parsed?.newProviderIds;
      if (Array.isArray(ids) && ids.every((id) => typeof id === "string")) {
        setRecentProviderIds(new Set(ids));
      }
      setModelPickerOpen(true);
    } catch {
      window.localStorage.removeItem(pendingModelPickerProviderIdsKey);
    }
  }, []);
  useEffect(() => {
    setPaletteAccessibleTargets([]);
  }, [selectedSessionId, selectedWorkspaceId]);

  const [permissionReplyBusy, setPermissionReplyBusy] = useState(false);
  const permissionReplyBusyRef = useRef(false);
  const [questionReplyBusy, setQuestionReplyBusy] = useState(false);
  const questionReplyBusyRef = useRef(false);
  const [openworkServerHostInfoState, setOpenworkServerHostInfoState] = useState<OpenworkServerInfo | null>(null);
  useReactRenderWatchdog("SessionRoute", {
    selectedSessionId,
    selectedWorkspaceId,
    loading,
    workspaceCount: workspaces.length,
    sessionGroupCount: Object.keys(sessionsByWorkspaceId).length,
    commandPaletteOpen,
    modelPickerOpen,
  });
  const [openworkServerSettingsVersion, setOpenworkServerSettingsVersion] = useState(0);
  const [engineReloadVersion, setEngineReloadVersion] = useState(0);
  const [routeEngineInfo, setRouteEngineInfo] = useState<EngineInfo | null>(null);

  const openworkServerSettings = useMemo(
    () => readOpenworkServerSettings(),
    [openworkServerSettingsVersion],
  );

  const shareWorkspaceState = useShareWorkspaceState({
    workspaces,
    openworkServerHostInfo: openworkServerHostInfoState,
    openworkServerSettings,
    engineInfo: routeEngineInfo,
    exportWorkspaceBusy: false,
    openLink: (url) => platform.openLink(url),
    workspaceLabel,
  });

  const sessionActivityByWorkspaceId = useSessionActivityStore((state) => state.statusesByWorkspaceId);
  const pendingSessionTitles = usePendingSessionTitleStore((state) => state.byId);
  const activeReloadBlockingSessions = useMemo(
    () => {
      // busy 判定以 session-activity-store 实时态为唯一来源(SSOT,指南 §3):
      // sessionsByWorkspaceId 的缓存 status 滞后于 SSE,进会话窗口期会误判空闲,
      // 放行进会话瞬间的 reload 打断引擎。缓存列表只用于取会话标题做展示。
      const titleBySessionId = new Map<string, string>();
      for (const session of Object.values(sessionsByWorkspaceId).flat()) {
        const id = String(session?.id ?? "");
        if (!id || titleBySessionId.has(id)) continue;
        titleBySessionId.set(
          id,
          String(session?.title ?? session?.slug ?? session?.id ?? "").trim(),
        );
      }
      return Object.values(sessionActivityByWorkspaceId).flatMap((statuses) =>
        Object.entries(statuses).flatMap(([id, status]) =>
          isBusySessionActivityStatus(status)
            ? [{ id, title: titleBySessionId.get(id) || t("session.untitled") }]
            : [],
        ),
      );
    },
    [sessionActivityByWorkspaceId, sessionsByWorkspaceId],
  );
  const activeSelectedWorkspaceSessionIds = useMemo(
    () =>
      (sessionsByWorkspaceId[selectedWorkspaceId] ?? []).flatMap((session: any) => {
        if (!isActiveSessionStatus(getSessionStatus(session))) return [];
        const id = String(session?.id ?? "").trim();
        return id ? [id] : [];
      }),
    [selectedWorkspaceId, sessionsByWorkspaceId],
  );
  const backgroundSessionLoadInFlight = useRef(createTaskIndexLoader());
  /** 未知会话触发的列表刷新合并：同一工作区一个 50ms 窗口内只补拉一次。 */
  const discoveryReloadTimers = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    const loader = backgroundSessionLoadInFlight.current;
    const timers = discoveryReloadTimers.current;
    return () => {
      loader.clear();
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, [accountId]);
  const rememberPendingCreatedSession = useCallback((workspaceId: string, sessionId: string) => {
    const id = sessionId.trim();
    if (!workspaceId || !id) return;
    pendingCreatedSessionIdsRef.current[workspaceId] = {
      ...(pendingCreatedSessionIdsRef.current[workspaceId] ?? {}),
      [id]: Date.now(),
    };
  }, []);
  const mergeFetchedSessionsWithPending = useCallback((workspaceId: string, fetched: any[], current: any[]) => {
    // 记忆生成的临时会话是实现细节,在数据入库点丢弃:生成窗口内的任何 listSessions
    // 快照(发送消息后 refreshRouteState、切回前台等)都不会把它写进左边栏状态,
    // 删除临时会话后也就不存在「记录已摘、残留项变可见」的泄漏。isHiddenMemorySession
    // 取「服务端 metadata 标记 ∪ ephemeral id 名单 ∪ 引擎自建记忆子会话(标题+parentID)」
    // 并集;渲染层 toSessionGroups 仍保留过滤,兜住入库前已存在的残留项。
    const visibleFetched = fetched.filter((session: any) => !isHiddenMemorySession(session));
    const pending = pendingCreatedSessionIdsRef.current[workspaceId];
    if (!pending) return visibleFetched;

    const now = Date.now();
    const fetchedIds = new Set(visibleFetched.flatMap((session: any) => session?.id ? [String(session.id)] : []));
    const pendingIds = Object.keys(pending);

    for (const id of pendingIds) {
      if (fetchedIds.has(id)) {
        delete pending[id];
      }
    }

    const preserved = current.filter((session: any) => {
      const id = String(session?.id ?? "");
      if (!id || fetchedIds.has(id)) return false;
      const createdAt = pending[id];
      if (typeof createdAt !== "number") return false;
      if (now - createdAt > 30_000) {
        delete pending[id];
        return false;
      }
      return true;
    });

    if (Object.keys(pending).length === 0) {
      delete pendingCreatedSessionIdsRef.current[workspaceId];
    }

    return preserved.length > 0 ? [...preserved, ...visibleFetched] : visibleFetched;
  }, []);
  const loadWorkspaceSessionsInBackground = useCallback(
    async (workspaces: RouteWorkspace[], options?: { requireFresh?: boolean }) => {
      const MAX_ATTEMPTS = 6;
      const retryDelaysMs = exponentialDelays({ baseMs: 500, maxMs: 4_000, attempts: MAX_ATTEMPTS });

      const fetchOnce = async (
        workspace: RouteWorkspace,
        attempt: number,
        isCurrent: () => boolean,
      ): Promise<TaskIndexLoadResult> => {
        const isRemoteOpenworkWorkspace = workspace.workspaceType === "remote" && workspace.remoteType !== "opencode";
        const endpoint = endpointForWorkspace(workspace);
        if (!endpoint) {
          const message = workspace.workspaceType === "remote"
            ? "Remote worker URL is missing. Edit connection and add a server URL."
            : t("app.error_connect_first");
          if (workspace.workspaceType === "remote") {
            setErrorsByWorkspaceId((current) => ({ ...current, [workspace.id]: message }));
            setWorkspaceConnectionOverrides((current) => ({
              ...current,
              [workspace.id]: {
                status: "error",
                message,
                checkedAt: Date.now(),
              },
            }));
            setRetryingWorkspaceIds((current) =>
              current.includes(workspace.id) ? current.filter((id) => id !== workspace.id) : current,
            );
          }
          return { ok: false, message };
        }
        if (isRemoteOpenworkWorkspace) {
          setWorkspaceConnectionOverrides((current) => ({
            ...current,
            [workspace.id]: {
              status: "connecting",
              message: t("workspace_list.loading_remote_tasks"),
              checkedAt: null,
            },
          }));
        }
        try {
          const isDefaultWorkspace = workspace.isDefault === true && workspace.workspaceType === "local";
          // 首次权威加载给足契约延迟窗口(§2.9):per-directory 实例冷启期间请求在引擎内
          // 挂起、实例就绪即完成 —— 请求完成本身就是就绪通知,无需轮询;12s 的稳态超时
          // 会把「等待就绪」切断成假超时。仅首次 attempt 用长预算:重试针对的是快失败
          // (503/传输瞬时),不需要再等一个完整冷启窗口。
          const isInitialLoad = !loadedWorkspaceIdsRef.current.has(workspace.id);
          const listTimeoutMs =
            isInitialLoad && attempt === 0 ? MOBILEWORK_SESSION_LIST_INITIAL_TIMEOUT_MS : undefined;
          const response = isDefaultWorkspace
            ? await endpoint.client.listSessions(endpoint.workspaceId, { timeoutMs: listTimeoutMs })
            : await endpoint.client.listSessions(endpoint.workspaceId, { limit: 200, timeoutMs: listTimeoutMs });
          if (!isCurrent()) return { ok: true };
          const fetchedItems = response.items ?? [];
          const workspaceRoot = normalizeDirectoryPath(workspace.path ?? "");
          // 列表过滤升级为 sessionBelongsToWorkspaceStrict:默认工作空间路径 X 下
          // 注册了子空间 A(X/A)时,A 的会话不能再被 X 归属。候选根使用全部本地工作区
          // 的 path(remote 工作区的 path 为空,自动被 filter 跳过),保持唯一归属。
          const candidateRoots = workspaces.map((w) => w.path);
          const items = workspaceRoot && !isRemoteOpenworkWorkspace
            ? fetchedItems.filter((session: any) =>
                sessionBelongsToWorkspaceStrict({
                  sessionDirectory: session?.directory,
                  workspaceRoot: workspace.path,
                  candidateWorkspaceRoots: candidateRoots,
                }),
              )
            : fetchedItems;
          setSessionsByWorkspaceId((current) => {
            if (!isCurrent()) return current;
            const nextItems = mergeFetchedSessionsWithPending(workspace.id, items, current[workspace.id] ?? []);
            const next = { ...current, [workspace.id]: nextItems };
            sessionsByWorkspaceIdRef.current = next;
            return next;
          });
          // 拿到服务端权威应答(即使 0 条也是权威空)才记账「已加载」;失败的工作区
          // 保持未加载,后续任何 refresh 都会真实重拉(见 workspacesToLoad 过滤)。
          loadedWorkspaceIdsRef.current.add(workspace.id);
          // 交付物汇总:随会话列表刷新一并拉取(server 端按 sessionId+updated 缓存,
          // 重复调用廉价)。best-effort、不 await、不阻塞会话渲染;端点缺失即忽略。
          void endpoint.client
            .deliverablesSummary(endpoint.workspaceId)
            .then((result) => {
              if (!isCurrent()) return;
              setDeliverablesByWorkspaceId((current) => isCurrent() ? ({
                ...current,
                [workspace.id]: result.sessions ?? {},
              }) : current);
            })
            .catch(() => {});
          setErrorsByWorkspaceId((current) => ({ ...current, [workspace.id]: null }));
          setWorkspaceConnectionOverrides((current) => {
            if (isRemoteOpenworkWorkspace) {
              return {
                ...current,
                [workspace.id]: {
                  status: "connected",
                  message: items.length > 0
                    ? t("workspace_list.connected_loaded_tasks", { count: items.length })
                    : t("workspace.connected_no_tasks"),
                  checkedAt: Date.now(),
                },
              };
            }
            if (current[workspace.id]?.status !== "error") return current;
            const next = { ...current };
            delete next[workspace.id];
            return next;
          });
          setRetryingWorkspaceIds((current) =>
            current.includes(workspace.id) ? current.filter((id) => id !== workspace.id) : current,
          );
          return { ok: true };
        } catch (error) {
          const message = error instanceof Error ? error.message : t("app.unknown_error");
          if (!isCurrent()) return { ok: false, message };
          // 超时/瞬态判定走 runtime-availability SSOT（语言无关的稳定 name 与
          // 状态码白名单），文案子串仅兜底未结构化的错误文本——否则冷启动超时
          // （本地化文案「请求超时…」）会跳过这套静默重试、被升级成永久的工作
          // 空间错误（把 opencodeClient 钉成 null → 模型永远「不可用」）。
          if (
            attempt + 1 < MAX_ATTEMPTS &&
            (isTransientRequestFailure(error) ||
              isTransientStartupError(message))
          ) {
            await sleep(retryDelaysMs[attempt]);
            if (!isCurrent()) return { ok: false, message };
            return fetchOnce(workspace, attempt + 1, isCurrent);
          }
          // Final failure: keep local workspace startup quiet, but give
          // remote workers a precise endpoint/token/workspace diagnostic.
          if (workspace.workspaceType === "remote") {
            const connectionState = await diagnoseRemoteWorkspaceTaskLoadFailure(workspace, message);
            if (!isCurrent()) return { ok: false, message };
            setErrorsByWorkspaceId((current) => ({
              ...current,
              [workspace.id]: connectionState.message ?? "Remote worker connection failed.",
            }));
            setWorkspaceConnectionOverrides((current) => {
              return {
                ...current,
                [workspace.id]: connectionState,
              };
            });
          }
          setRetryingWorkspaceIds((current) =>
            current.includes(workspace.id) ? current.filter((id) => id !== workspace.id) : current,
          );
          return { ok: false, message };
        }
      };

      return Promise.all(workspaces.map((workspace) => {
        const endpoint = endpointForWorkspace(workspace);
        const source = JSON.stringify([endpoint?.baseUrl, endpoint?.workspaceId, endpoint?.token, workspace.path]);
        return backgroundSessionLoadInFlight.current.request(
          workspace.id, source, (isCurrent) => fetchOnce(workspace, 0, isCurrent), options?.requireFresh,
        );
      }));
    },
    [endpointForWorkspace, mergeFetchedSessionsWithPending],
  );

  useEffect(() => {
    const workspace = selectedWorkspace;
    if (!workspace) return;
    const serverId = workspaceServerId(workspace);
    return subscribeWorkspaceActivitySettled(
      serverId && serverId !== workspace.id ? [workspace.id, serverId] : [workspace.id],
      () => {
        // 当前工作区不参与后台轮询；运行结算后刷新汇总，旧报错不能覆盖本轮结果。
        // requireFresh 同时作废在途旧快照，沿用列表读取的串行合并与身份守卫。
        void loadWorkspaceSessionsInBackground([workspace], { requireFresh: true });
      },
    );
  }, [selectedWorkspace, loadWorkspaceSessionsInBackground]);

  // 目录展示与发送前核对共用协调器和在途去重；启动不等待模型准备。
  const { prepareWorkspaceModels, invalidateWorkspaceModels } = useModelReadinessWiring({
    endpointForWorkspace,
    modelReadinessCoordinatorRef,
    modelPrepareInFlightRef,
  });

  // refreshRouteState 本体已拆到 use-refresh-route-state.ts(P3c Slice 2 零行为变化);
  // 共享 ref / setter 仍归本组件所有,经分组参数注入 —— force-clear 路径
  // (visibilitychange / settings-changed / 重试定时器)与任务加载也在读写它们。
  const refreshRouteState = useRefreshRouteState({
    refs: {
      refreshInFlightRef,
      refreshGenerationRef,
      workspacesRef,
      workspaceOrderIdsRef,
      sessionsByWorkspaceIdRef,
      loadedWorkspaceIdsRef,
      localServerRef,
      connectRetryCountRef,
      connectRetryTimerRef,
      bearerRetryCountRef,
      launchActivatedWorkspaceIdsRef,
      selectedSessionIdRef,
    },
    setters: {
      setLoading,
      setRouteError,
      setOpenworkServerHostInfoState,
      setClient,
      setBaseUrl,
      setToken,
      setWorkspaces,
      setSessionsByWorkspaceId,
      setErrorsByWorkspaceId,
      setRetryingWorkspaceIds,
      setLegacySelectedWorkspaceId,
      setBootError,
    },
    boot: {
      bootSetStep,
      getBootStatus,
      markBootRouteReady,
      loadWorkspaceSessionsInBackground,
    },
    routeWorkspaceId,
  });

  useEffect(() => {
    setTaskIndexRetry(refreshRouteState);
    return () => setTaskIndexRetry(null);
  }, [refreshRouteState, setTaskIndexRetry]);

  const remoteAccessRestart = useRemoteAccessRestart({
    isEnabled: () => openworkServerSettings.remoteAccessEnabled === true,
    onHostInfo: setOpenworkServerHostInfoState,
    onSettingsChanged: () => setOpenworkServerSettingsVersion((value) => value + 1),
  });

  const selectedWorkspaceRoot = selectedWorkspace?.path?.trim() || "";
  const selectedWorkspaceEndpoint = useMemo(
    () => resolveWorkspaceEndpoint(selectedWorkspace, { baseUrl, token }),
    [baseUrl, selectedWorkspace, token],
  );
  const reconcileSelectedWorkspaceSkills = useWorkspaceSkillReconciliation({
    accountId,
    workspaceId: selectedWorkspaceEndpoint?.localWorkspaceId ?? "",
    serverWorkspaceId: selectedWorkspaceEndpoint?.workspaceId ?? "",
    client: selectedWorkspaceEndpoint?.client ?? null,
  });

  const reloadWorkspaceEngineFromUi = useCallback(async (origin: EngineReloadOrigin) => reloadWorkspaceAndReconcile(async () => {
    if (!client || !selectedWorkspaceId) {
      return { reloaded: false, deferred: false, cancelled: false, failure: "unavailable" } satisfies EngineReloadResult;
    }
    const endpoint = endpointForWorkspace(selectedWorkspace);
    if (!endpoint) {
      return { reloaded: false, deferred: false, cancelled: false, failure: "unavailable" } satisfies EngineReloadResult;
    }
    // 指南 §5.2:force 仅限用户显式场景(manual);auto 用 defer,busy 时排队而非打断 run。
    const reload = await requestEngineReload(endpoint.localWorkspaceId, { mode: origin === "manual" ? "force" : "defer", ifChanged: true });
    if (!reload.reloaded) {
      return reload;
    }
    await refreshProviderListQueries(getReactQueryClient());
    setEngineReloadVersion((v) => v + 1);
    try {
      window.dispatchEvent(new CustomEvent("openwork-server-settings-changed"));
    } catch {
      // ignore browser event dispatch failures
    }
    await refreshRouteState();
    return reload;
  }, reconcileSelectedWorkspaceSkills), [client, endpointForWorkspace, reconcileSelectedWorkspaceSkills, refreshRouteState, selectedWorkspace, selectedWorkspaceId]);

  useEffect(() => {
    return reloadCoordinator.registerWorkspaceReloadControls({
      canReloadWorkspaceEngine: () => Boolean(client && selectedWorkspaceId),
      reloadWorkspaceEngine: reloadWorkspaceEngineFromUi,
      activeSessions: () => activeReloadBlockingSessions,
    });
  }, [activeReloadBlockingSessions, client, reloadCoordinator, reloadWorkspaceEngineFromUi, selectedWorkspaceId]);

  useEffect(() => {
    if (!client || !selectedWorkspaceId) return;
    const endpoint = endpointForWorkspace(selectedWorkspace);
    if (!endpoint) return;
    let cancelled = false;

    const pollReloadEvents = async () => {
      const currentCursor = reloadEventCursorByWorkspaceRef.current[selectedWorkspaceId];
      try {
        const response = await endpoint.client.listReloadEvents(
          endpoint.workspaceId,
          typeof currentCursor === "number" ? { since: currentCursor } : undefined,
        );
        if (cancelled) return;
        reloadEventCursorByWorkspaceRef.current[selectedWorkspaceId] =
          typeof response.cursor === "number"
            ? response.cursor
            : Math.max(currentCursor ?? 0, ...((response.items ?? []).map((item: any) => Number(item.seq) || 0)));
        // The first poll establishes the server cursor so historical reload
        // events don't show a stale toast on route entry. Subsequent polls mark
        // new filesystem/server-side mutations, including skills created by an
        // agent while the session page is open.
        if (currentCursor === undefined || currentCursor === null) return;
        // The cursor was already advanced above, so suppressed events are acked
        // and won't re-appear; we just skip surfacing the toast for changes the
        // app made itself (a 召唤 install + engine reload).
        await handleWorkspaceReloadEvents({
          workspaceId: endpoint.localWorkspaceId,
          events: response.items ?? [],
          suppression: selfReloadSuppressionRef.current,
          markReloadRequired: reloadCoordinator.markReloadRequired,
        });
      } catch {
        // Reload-event polling is best-effort; normal route health checks still
        // surface connection failures.
      }
    };

    void pollReloadEvents();
    const interval = window.setInterval(() => void pollReloadEvents(), 3000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [client, endpointForWorkspace, reconcileSelectedWorkspaceSkills, reloadCoordinator, selectedWorkspace, selectedWorkspaceId]);

  // 左边栏状态兜底:选中工作区的执行中/待确认走 SSE 实时流(ReactSessionRuntime),
  // 其余工作区没有实时流。这里对**非选中且已连接**的工作区做低频轮询——每 20s 各拉
  // 一次 activity-summary(服务端把 3 个 opencode 调用聚合成一次 HTTP),校准其活跃态。
  // 无长连接、页面隐藏时跳过。报错态不在兜底内(切过去/打开该会话即准)。见 sidebar PRD §8。
  useEffect(() => {
    if (!client) return;
    let cancelled = false;

    const pollBackgroundActivity = async () => {
      if (typeof document !== "undefined" && document.hidden) return;
      const liveWorkspaceId = selectedWorkspaceId.trim();
      const targets = workspacesRef.current.filter((workspace) => workspace.id !== liveWorkspaceId);
      await Promise.all(targets.map(async (workspace) => {
        const endpoint = endpointForWorkspace(workspace);
        if (!endpoint) return;
        // 执行中/待确认:实时活跃态(session.status + permission/question)。
        try {
          const result = await endpoint.client.activitySummary(endpoint.workspaceId);
          if (cancelled) return;
          const busy = new Set<string>();
          const waiting = new Set<string>();
          for (const [sessionId, kind] of Object.entries(result.sessions ?? {})) {
            if (kind === "waiting") waiting.add(sessionId);
            else busy.add(sessionId);
          }
          useSessionActivityStore.getState().applyPolledActivity(endpoint.localWorkspaceId, busy, waiting);
          // 跨工作区补偿(permission-auto-resolver 的盲区):非选中工作区没有 SSE,
          // pending 不进缓存,后台放行订阅无从触发 —— 切走工作区后引擎继续 asked
          // 会永久停在 Deferred。轮询命中 waiting 时按会话真实目录补拉 pending
          // (写缓存 → resolver 订阅按策略自动应答;L2/L3 留给用户确认)。
          // 目录解析不到就跳过:不能用工作区 root 盲拉,空快照会把 pending
          // 重播种成空、徽章消了引擎却还停着。
          for (const sessionId of waiting) {
            if (cancelled) break;
            const sessionDirectory = sessionsByWorkspaceIdRef.current[endpoint.localWorkspaceId]
              ?.find((session) => session?.id === sessionId)
              ?.directory?.trim();
            if (!sessionDirectory) continue;
            const owner = currentWorkspaceSync(endpoint.localWorkspaceId);
            void refreshPendingHitlRequests({
              client: createClient(
                endpoint.opencodeBaseUrl,
                undefined,
                workspaceOpencodeAuth(endpoint),
                { assertCurrent: endpoint.assertCurrent },
              ),
              workspaceId: endpoint.localWorkspaceId,
              sessionId,
              directory: sessionDirectory,
              isCurrent: () => !cancelled && currentWorkspaceSync(endpoint.localWorkspaceId) === owner
                && workspacesRef.current.some(item => item.id === endpoint.localWorkspaceId),
            });
          }
        } catch {
          // best-effort:后台工作区状态兜底失败不影响其它工作区与选中工作区的实时流。
        }
        // 报错 + 交付物:非选中工作区没有实时 error 流,靠 deliverables-summary 里的
        // errored 兜底(服务端按 sessionId+updated 缓存,重复拉取廉价)。
        try {
          const deliverables = await endpoint.client.deliverablesSummary(endpoint.workspaceId);
          if (cancelled) return;
          setDeliverablesByWorkspaceId((current) => ({
            ...current,
            [workspace.id]: deliverables.sessions ?? {},
          }));
        } catch {
          // best-effort:忽略。
        }
      }));
    };

    void pollBackgroundActivity();
    const interval = window.setInterval(() => void pollBackgroundActivity(), 20_000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [client, endpointForWorkspace, selectedWorkspaceId]);

  const handleRuntimeSessionUpdated = useCallback((update: { sessionId: string; info: Record<string, unknown> }) => {
    if (!selectedWorkspaceId) return;
    const runtimeWorkspaceId = selectedWorkspaceEndpoint?.localWorkspaceId ?? "";
    if (runtimeWorkspaceId) {
      firstSendSessionRegistryRef.current.merge(runtimeWorkspaceId, update.sessionId, (session) => ({
        ...session,
        ...update.info,
        id: update.sessionId,
      }));
    }
    const known = sessionsByWorkspaceIdRef.current[selectedWorkspaceId]?.some((session) => session?.id === update.sessionId);
    if (!known) {
      if (runtimeWorkspaceId && resolveSessionParent(runtimeWorkspaceId, update.sessionId) !== null) return;
      // 被列表过滤掉的事件（记忆整理临时会话、嵌套工作区）不能每条 update 都触发
      // 一次全量读取：只做 50ms 尾部合并。刻意不做 sessionId 负缓存——旧实现把
      // “一次读取结果不含它”当成永久隐藏，会让真实新会话最长 30s 进不了侧栏。
      const workspace = workspacesRef.current.find((item) => item.id === selectedWorkspaceId);
      if (!workspace) return;
      if (discoveryReloadTimers.current.has(selectedWorkspaceId)) return;
      const timer = window.setTimeout(() => {
        discoveryReloadTimers.current.delete(selectedWorkspaceId);
        void loadWorkspaceSessionsInBackground([workspace], { requireFresh: true }).catch(() => undefined);
      }, 50);
      discoveryReloadTimers.current.set(selectedWorkspaceId, timer);
      return;
    }
    setSessionsByWorkspaceId((current) => {
      const list = current[selectedWorkspaceId] ?? [];
      const index = list.findIndex((session: any) => session?.id === update.sessionId);
      if (index < 0) return current;
      const nextSession = { ...list[index], ...update.info, id: update.sessionId };
      if (JSON.stringify(nextSession) === JSON.stringify(list[index])) return current;
      const nextList = [...list];
      nextList[index] = nextSession;
      const next = { ...current, [selectedWorkspaceId]: nextList };
      sessionsByWorkspaceIdRef.current = next;
      return next;
    });
  }, [loadWorkspaceSessionsInBackground, selectedWorkspaceEndpoint?.localWorkspaceId, selectedWorkspaceId]);

  useEffect(() => {
    workspacesRef.current = workspaces;
  }, [workspaces]);

  useEffect(() => {
    workspaceOrderIdsRef.current = workspaceOrderIds;
  }, [workspaceOrderIds]);

  useEffect(() => {
    const activeWorkspaceIds = new Set(workspaces.map((workspace) => workspace.id));
    setWorkspaceConnectionOverrides((current) => {
      let changed = false;
      const next: Record<string, WorkspaceConnectionState> = {};
      for (const [workspaceId, state] of Object.entries(current)) {
        if (activeWorkspaceIds.has(workspaceId)) {
          next[workspaceId] = state;
        } else {
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [workspaces]);

  useEffect(() => {
    sessionsByWorkspaceIdRef.current = sessionsByWorkspaceId;
  }, [sessionsByWorkspaceId]);

  const handleRemoteWorkspaceConnectionSaved = useCallback(
    async (workspaceId: string) => {
      delete remoteWorkspaceCheckRunRef.current[workspaceId];
      setWorkspaceConnectionOverrides((current) => {
        const next = { ...current };
        delete next[workspaceId];
        return next;
      });
      setErrorsByWorkspaceId((current) => ({ ...current, [workspaceId]: null }));
      setRetryingWorkspaceIds((current) => current.filter((id) => id !== workspaceId));
      await refreshRouteState();
    },
    [refreshRouteState],
  );

  const remoteWorkspaceConnectionEditor = useRemoteWorkspaceConnectionEditor({
    workspaces,
    onSaved: handleRemoteWorkspaceConnectionSaved,
    serverUpdater: client,
  });

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        if (cancelled) return;
        await refreshRouteState();
      } finally {
        if (cancelled) return;
      }
    })();

    const handleSettingsChange = () => {
      setOpenworkServerSettingsVersion((value) => value + 1);
      // P2(C1)后 defaultWorkspaceId 派生自 server 列表,下面的 refresh 即完成同步,
      // 不再需要 localStorage → state 的手动对账。
      // Self-heal: if the previous refresh got stuck mid-flight (e.g. macOS
      // backgrounded the webview and never let a fetch resolve), clear the
      // guard so a re-entry after resume actually goes through.
      void refreshRouteState();
    };
    window.addEventListener("openwork-server-settings-changed", handleSettingsChange);

    // 定向刷新单个工作空间:refreshRouteState 只重载「选中 / 从未加载过」的空间(见
    // workspacesToLoad 过滤),自动化等后台流程在其它空间新建会话时不会被它捞到。
    // 定位优先按 workspaceId;对话记忆等只持有目录的派发方走 directory 路径匹配。
    const handleWorkspaceSessionsChanged = (event: Event) => {
      const workspaceId = readWorkspaceSessionsChangedDetail(event);
      const directory = readWorkspaceSessionsChangedDirectory(event);
      const workspace = workspaceId
        ? workspacesRef.current.find((item) => item.id === workspaceId)
        : directory
          ? workspacesRef.current.find(
              (item) =>
                normalizeDirectoryPath(item.path ?? "") === normalizeDirectoryPath(directory),
            )
          : undefined;
      if (!workspace) return;
      void loadWorkspaceSessionsInBackground([workspace], { requireFresh: true });
    };
    window.addEventListener(WORKSPACE_SESSIONS_CHANGED_EVENT, handleWorkspaceSessionsChanged);

    // Also retry on visibility flip independently — even when nobody else
    // dispatches the settings event.
    const handleVisibility = () => {
      if (typeof document === "undefined") return;
      if (document.visibilityState !== "visible") return;
      void refreshRouteState();
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibility);
    }

    return () => {
      cancelled = true;
      if (startupRetryTimerRef.current !== null) {
        window.clearTimeout(startupRetryTimerRef.current);
        startupRetryTimerRef.current = null;
      }
      if (connectRetryTimerRef.current !== null) {
        window.clearTimeout(connectRetryTimerRef.current);
        connectRetryTimerRef.current = null;
      }
      window.removeEventListener("openwork-server-settings-changed", handleSettingsChange);
      window.removeEventListener(WORKSPACE_SESSIONS_CHANGED_EVENT, handleWorkspaceSessionsChanged);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibility);
      }
    };
  }, [refreshRouteState, loadWorkspaceSessionsInBackground]);

  // 定向索引解析:会话 URL 变化 → 只重拉选中工作区的任务列表(单一入口
  // loadWorkspaceSessionsInBackground,内部 5s 在飞去重),不置 route loading、
  // 不进 boot 门控、不触发 activate —— 同工作区切会话状态条保持「可接受新任务」。
  // 这是 refreshRouteState 去掉 selectedSessionId 依赖后的语义等价替代:旧版每次
  // 切会话经整轮 refresh 附带重拉选中工作区列表(workspacesToLoad 恒含选中项),
  // 新鲜度窗口不变。sessionIndexResolution 同时承担两个消费方:
  // ① routeNotFoundMessage 的 not-found 抑制(解析在飞时未知 ≠ 不存在);
  // ② sessionLoadingById 的 per-session loading 指示(侧栏 + 聊天区 1s 延迟态)。
  // useLayoutEffect:render → layout effect 同步 setState → 重渲染 → paint,
  // 「未找到该会话」的首帧不被绘制(popstate 等不经 wrapper 的导航同样覆盖)。
  const [sessionIndexResolution, setSessionIndexResolution] = useState<{ sessionId: string } | null>(null);
  useLayoutEffect(() => {
    if (!selectedSessionId || !selectedWorkspaceId) return;
    const workspace = workspacesRef.current.find((item) => item.id === selectedWorkspaceId);
    if (!workspace) return;
    setSessionIndexResolution({ sessionId: selectedSessionId });
    void loadWorkspaceSessionsInBackground([workspace]).finally(() => {
      setSessionIndexResolution((current) =>
        current?.sessionId === selectedSessionId ? null : current,
      );
    });
  }, [selectedSessionId, selectedWorkspaceId, loadWorkspaceSessionsInBackground]);

  useEffect(() => {
    if (!isDesktopRuntime()) return;
    let cancelled = false;
    void engineInfo()
      .then((info) => {
        if (!cancelled) setRouteEngineInfo(info as EngineInfo | null);
      })
      .catch(() => {
        if (!cancelled) setRouteEngineInfo(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Inspector wiring: publish the route's current state so an external
  // operator (or an AI driver using browser tools) can call
  // `window.__openwork.snapshot()` or `window.__openwork.slice("route")` and
  // see workspaces / sessions / connection info without walking the DOM.
  useEffect(() => {
    const dispose = publishInspectorSlice("route", () => ({
      loading,
      retryingWorkspaceIds,
      baseUrl,
      tokenPresent: token.length > 0,
      connected: Boolean(client),
      routeError,
      selectedSessionId,
      selectedWorkspaceId,
      persistedActiveWorkspaceId: readActiveWorkspaceId(),
      workspaces: workspaces.map((workspace) => ({
        id: workspace.id,
        displayNameResolved: workspace.displayNameResolved,
        workspaceType: workspace.workspaceType,
        path: workspace.path,
        sessionCount: (sessionsByWorkspaceId[workspace.id] ?? []).length,
        loading: retryingWorkspaceIds.includes(workspace.id),
        error: errorsByWorkspaceId[workspace.id] ?? null,
      })),
      sessionsByWorkspaceId: Object.fromEntries(
        Object.entries(sessionsByWorkspaceId).map(([wsId, items]) => [
          wsId,
          (items ?? []).map((session: any) => ({
            id: session?.id ?? null,
            title: session?.title ?? null,
            directory: session?.directory ?? null,
          })),
        ]),
      ),
    }));
    return dispose;
  }, [
    baseUrl,
    client,
    errorsByWorkspaceId,
    loading,
    retryingWorkspaceIds,
    selectedSessionId,
    selectedWorkspaceId,
    routeError,
    sessionsByWorkspaceId,
    token,
    workspaces,
  ]);

  // Once workspaces + sessions are loaded and the URL has no sessionId, try to
  // restore the last session the user opened in the active workspace.
  useEffect(() => {
    // 用户刚点了打开会话（handleOpenSession），URL 变更尚未生效——
    // 绝不能用 remembered 覆盖点击目标。等 selectedSessionId 变非空后 effect 自动清 ref。
    if (pendingOpenSessionRef.current) {
      return;
    }
    // 用户刚点了「新建任务」（handleStartNewTaskDraft），URL 变更尚未生效——
    // routeWorkspaceId 还是旧值，newTaskDraftWorkspaceRef 守卫会误判失效，
    // 绝不能去读 remembered 覆盖目标工作区。等 URL 生效后由变化 effect 清 ref。
    if (pendingNewTaskDraftRef.current) {
      return;
    }
    if (loading) {
      return;
    }
    // Feature-module routes (/projects, /experts, …) live under the same shell
    // but are not session URLs — never "normalize" them back to /session.
    if (showModuleOutlet) {
      return;
    }
    if (routeWorkspaceId && workspaces.length > 0 && !workspaces.some((workspace) => workspace.id === routeWorkspaceId)) {
      const fallbackWorkspaceId = workspaces.some((workspace) => workspace.id === legacySelectedWorkspaceId)
        ? legacySelectedWorkspaceId
        : workspaces[0]?.id || "";
      if (fallbackWorkspaceId) {
        navigateToWorkspaceSession(fallbackWorkspaceId, selectedSessionId, { replace: true });
      }
      return;
    }
    if (!routeWorkspaceId && selectedWorkspaceId) {
      navigateToWorkspaceSession(selectedWorkspaceId, selectedSessionId, { replace: true });
      return;
    }
    if (selectedSessionId) {
      // A session may still be active for one render while navigating from an
      // existing task into the new-task draft. Preserve that explicit draft
      // target so sending from an empty workspace still creates the task there.
      return;
    }
    // 新建工作空间进行中:URL 尚未切到新空间,这里恢复的会是**旧**空间的历史会话,
    // 把用户从「新建空间 → 新建任务」的流程里弹走。等创建流程自己导航。
    if (creatingWorkspaceRef.current) {
      return;
    }
    if (!selectedWorkspaceId) {
      return;
    }
    // A summoned expert or a skill 试一试 hand-off belongs to the new-task
    // draft. Mark this workspace as an explicit draft target before restoring
    // the previously opened session.
    const pendingManagerHandoff = peekPendingManagerComposerHandoff();
    if (
      getDraftActiveLeadAgent()
      || peekPendingExpertPreset({ kind: "draft" })
      || (
        pendingManagerHandoff
        && managerHandoffMatchesRoute(pendingManagerHandoff, {
          workspaceId: selectedWorkspaceId,
          sessionId: null,
          navigationState: location.state,
        })
      )
      || peekPendingSkillTryoutDraft() !== null
    ) {
      setNewTaskDraftWorkspace(selectedWorkspaceId);
      return;
    }
    // The user deliberately opened the new-task draft for this workspace —
    // don't auto-restore their previous task on top of it.
    if (newTaskDraftWorkspaceRef.current === selectedWorkspaceId) {
      return;
    }
    const remembered = readLastSessionFor(selectedWorkspaceId);
    if (!remembered) {
      return;
    }
    const sessions = sessionsByWorkspaceId[selectedWorkspaceId] ?? [];
    const matched = sessions.some((session: any) => session?.id === remembered);
    if (!matched) {
      return;
    }
    navigateToWorkspaceSession(selectedWorkspaceId, remembered, { replace: true });
  }, [
    loading,
    legacySelectedWorkspaceId,
    location.state,
    navigateToWorkspaceSession,
    routeWorkspaceId,
    selectedSessionId,
    selectedWorkspaceId,
    setNewTaskDraftWorkspace,
    sessionsByWorkspaceId,
    showModuleOutlet,
    workspaces,
  ]);



  // P2(C4):server isDefault → localStorage 首帧缓存的单向同步(供下次启动首帧
  // 使用);组件内的默认取值在上方 useMemo 派生自 server 列表,不再 setState。
  useEffect(() => {
    const serverDefault = workspaces.find(
      (workspace) => workspace.isDefault === true && workspace.workspaceType === "local",
    );
    if (!serverDefault) return;
    if (readDefaultWorkspaceId() === serverDefault.id) return;
    writeDefaultWorkspaceId(serverDefault.id);
  }, [workspaces]);

  // NOTE: Starter-session seeding was removed from the route: it fired on every
  // workspace change and cascaded setState updates. Empty workspaces show
  // "No tasks yet." and the user creates the first session explicitly.

  const workspaceSessionGroups = useMemo(() => {
    const groups = toSessionGroups(workspaces, sessionsByWorkspaceId, errorsByWorkspaceId, new Set(retryingWorkspaceIds));
    if (groups.length === 0) return groups;
    // Pin the default workspace at index 0 so the "任务" section always
    // shows the user's chosen default, regardless of which workspace is
    // currently active. Without this, a server that returns workspaces
    // in "last-active-first" order would cause the default to jump around
    // whenever the user switches workspaces.
    const defaultId = defaultWorkspaceId?.trim() ?? "";
    if (!defaultId) return groups;
    const defaultIdx = groups.findIndex((g) => g.workspace.id === defaultId);
    if (defaultIdx <= 0) return groups; // already first or not found
    const pinned = groups[defaultIdx];
    const next = [...groups];
    next.splice(defaultIdx, 1);
    next.unshift(pinned);
    return next;
  }, [defaultWorkspaceId, errorsByWorkspaceId, retryingWorkspaceIds, sessionsByWorkspaceId, workspaces]);

  // P2(C2):「默认被删/从未设置时取首项编造默认」的 effect 已删除 —— 客户端不再
  // 编造默认;server 无默认时保持无默认,直到用户显式选择或 C3 迁移路径补断言。
  const defaultNewTaskWorkspaceId = useMemo(
    () =>
      resolveDefaultNewTaskWorkspaceId({
        executionMode: local.prefs.defaultExecutionMode,
        workspaces,
        pinnedWorkspaceId: workspaceSessionGroups[0]?.workspace.id ?? "",
        workspaceHealthy: (workspaceId) => !errorsByWorkspaceId[workspaceId]?.trim(),
      }),
    [workspaceSessionGroups, local.prefs.defaultExecutionMode, workspaces, errorsByWorkspaceId],
  );
  const seedWorkspaceActivitySessions = useSessionActivityStore((state) => state.seedWorkspaceSessions);

  useEffect(() => {
    for (const group of workspaceSessionGroups) {
      seedWorkspaceActivitySessions(group.workspace.id, group.sessions);
      const serverId = workspaceServerId(group.workspace);
      if (serverId && serverId !== group.workspace.id) {
        seedWorkspaceActivitySessions(serverId, group.sessions);
      }
    }
  }, [seedWorkspaceActivitySessions, workspaceSessionGroups]);

  const presentedSessionActivity = useSessionActivityPresentation();
  const sidebarSessionStatusById = useMemo(() => {
    const next: Record<string, string> = {};
    for (const group of workspaceSessionGroups) {
      const serverId = workspaceServerId(group.workspace);
      const workspaceStatuses = {
        ...(presentedSessionActivity[group.workspace.id] ?? {}),
        ...(serverId ? presentedSessionActivity[serverId] ?? {} : {}),
      };
      for (const session of group.sessions) {
        const status = workspaceStatuses[session.id];
        if (status) next[session.id] = status;
      }
    }
    return next;
  }, [presentedSessionActivity, workspaceSessionGroups]);

  const sidebarDeliverableById = useMemo(() => {
    const next: Record<string, { count: number; lastAt: number; errored?: boolean }> = {};
    for (const group of workspaceSessionGroups) {
      const summary = deliverablesByWorkspaceId[group.workspace.id];
      if (!summary) continue;
      for (const session of group.sessions) {
        const entry = summary[session.id];
        if (entry) next[session.id] = entry;
      }
    }
    return next;
  }, [deliverablesByWorkspaceId, workspaceSessionGroups]);

  const sidebarViewedAtById = useViewedAtById();

  const sidebarActiveWorkspaceId = useMemo(() => {
    const sessionId = selectedSessionId?.trim() ?? "";
    if (sessionId) {
      const owner = workspaceSessionGroups.find((group) =>
        group.sessions.some((session: any) => session?.id === sessionId),
      );
      if (owner?.workspace.id) return owner.workspace.id;
    }
    return selectedWorkspaceId;
  }, [selectedSessionId, selectedWorkspaceId, workspaceSessionGroups]);

  const workspaceConnectionStateById = useMemo(() => {
    const next: Record<string, WorkspaceConnectionState> = { ...workspaceConnectionOverrides };
    for (const workspace of workspaces) {
      if (workspace.workspaceType !== "remote") continue;
      const error = errorsByWorkspaceId[workspace.id]?.trim();
      if (!error || next[workspace.id]?.status === "connecting") continue;
      next[workspace.id] ??= {
        status: "error",
        message: getWorkspaceTaskLoadErrorDisplay(workspace, error).message || error,
        checkedAt: null,
      };
    }
    return next;
  }, [errorsByWorkspaceId, workspaceConnectionOverrides, workspaces]);

  const selectedWorkspaceOpencodeAuth = useMemo(
    () =>
      selectedWorkspaceEndpoint
        ? workspaceOpencodeAuth(selectedWorkspaceEndpoint)
        : undefined,
    [selectedWorkspaceEndpoint],
  );
  const opencodeBaseUrl = selectedWorkspaceEndpoint?.opencodeBaseUrl ?? "";
  // Connectors the user added/connected on the connectors page — surfaced in the
  // new-task composer's tool menu so they're visible before a session exists.
  // Workspace-scoped: each workspace keeps its own connector connection state.
  const { connectors: registryConnectors, overrides: connectorOverrides, setKey: setConnectorKey } = useConnectorRegistry(selectedWorkspaceId);

  /**
   * Auto-connect a summoned team's declared MCP connectors (pending.requiredConnectors)
   * via the SAME path as the manual 连接器 toggle: resolve {{token}} (user override
   * or preset default) → engineRegisterConnector → mark connected in the overlay.
   * Idempotent: skips connectors already connected (never clobbers a user-edited
   * token). Best-effort: failures are logged, not surfaced as blocking errors.
   */
  const autoConnectRequiredConnectors = useCallback(
    async (ids: string[] | undefined) => {
      const assertCurrent = captureIdentityGuard();
      if (!ids?.length || !selectedWorkspaceRoot) return;
      // registryConnectors loads async; fall back to a direct preset read if empty.
      let connectors = registryConnectors as ConnectorWithStatus[];
      if (connectors.length === 0) {
        try {
          const presets = await qualifyIdentityResult(listPresets(), assertCurrent);
          connectors = presets.mcp.map(presetMcpToConnector) as ConnectorWithStatus[];
        } catch {
      assertCurrent();
          connectors = [];
        }
      }
      for (const id of ids) {
        if (connectorOverrides[id]?.connected) continue;
        const connector = connectors.find((c) => c.id === id);
        if (!connector) continue;
        const server = resolveMcpServer(connector, connectorOverrides);
        if (!server) continue;
        try {
          const result = await qualifyIdentityResult(engineRegisterConnector(selectedWorkspaceRoot, id, { ...server, enabled: true }), assertCurrent);
          if (result.ok) {
            await qualifyIdentityResult(setConnectorKey(id, {
              ...connectorOverrides[id],
              connected: true,
              lifecycleState: "connected",
            }), assertCurrent);
            void registerConnectorToolMeta(connector);
          }
        } catch (error) {
      assertCurrent();
          console.warn(`[session-route] auto-connect connector ${id} failed:`, error);
        }
      }
    },
    [connectorOverrides, registryConnectors, selectedWorkspaceRoot, setConnectorKey],
  );
  const prepareDraftExpert = useCallback((
    pending: PendingExpert,
    workspaceRoot: string,
    endpoint: ResolvedWorkspaceEndpoint,
  ): Promise<PendingExpertPreparationResult> => {
    const assertCurrent = captureIdentityGuard();
    const selectionKey = pendingExpertSelectionKey(pending);
    const preparationKey = `${endpoint.localWorkspaceId}::${selectionKey}`;
    const draftWorkspaceAtStart = newTaskDraftWorkspaceRef.current;
    return expertPreparationCoordinatorRef.current.run(preparationKey, async () => {
      assertCurrent();
      // 与召唤 verifyRuntime 完全相同的 prompt 门禁语义（软校验 → mode:"prompt"
      // reload → 读回；deferred 放行、用户取消抛 EngineReloadCancelledError）。
      // 发送/预置路径与召唤共用 reloadAndVerifyAssetPrimaryAgent：busy 时交给
      // 用户选择，不再 force reload、不再 busy 硬抛（busy 契约见 #588）。
      const verifyExpertRuntime = async (
        primaryAgentId: string,
        opts?: { requireReload?: boolean },
      ) => {
        assertCurrent();
        const outcome = await qualifyIdentityResult(reloadAndVerifyAssetPrimaryAgent(workspaceRoot, primaryAgentId, {
          resolveWorkspace: async () => ({
            workspaceId: endpoint.localWorkspaceId,
            opencodeBaseUrl: endpoint.opencodeBaseUrl,
            opencodeDirectory: workspaceRoot || endpoint.opencodeDirectory,
            auth: workspaceOpencodeAuth(endpoint),
          }),
          listAgents: async (input) => {
            assertCurrent();
            const agentsClient = createClient(input.opencodeBaseUrl, input.opencodeDirectory, input.auth, { assertCurrent: endpoint.assertCurrent });
            return unwrap(await qualifyIdentityResult(agentsClient.app.agents(), assertCurrent));
          },
          requestReload: async (workspaceId) => {
            assertCurrent();
            const reload = await qualifyIdentityResult(requestEngineReload(workspaceId, { mode: "prompt" }), assertCurrent);
            // 自写入事件的 seq ack 跟随 reload 挂到本 reload 点：预置在 session 页
            // 轮询活跃期间发生，不 ack 会误弹「需要重新加载」。
            if (reload.reloaded) {
              suppressSelfReloadEvents(selfReloadSuppressionRef.current, workspaceId, reload.eventCursor);
            }
            return reload;
          },
        }, opts), assertCurrent);
        // 门禁只能延后（用户选「等待」或工作区忙）：投影已落盘、引擎还没拾取，按本项身份
        // 标「未生效」。步 1 的发送准备与召唤后的草稿预置都走这里，两条链路口径必须一致，
        // 否则同一操作会出现「有时亮有时不亮」。
        if (outcome.deferred) {
          markExpertPendingConfigItems(pendingExpertPendingIdentity(pending), endpoint.localWorkspaceId);
        }
        return outcome;
      };

      let primary: string;
      let preparedName: string | undefined;
      let preparedRevision: string | undefined;
      if (pending.packageSource === "my-experts") {
        if (endpoint.isRemote) throw new Error("远程工作空间暂不支持召唤“我的专家”。");
        const slug = pending.teamSlug ?? pending.expertSlug ?? pending.id;
        const throwIfSourceNotFound = (result: { ok: boolean; errorCode?: string }) => {
          const sourceNotFound = myExpertSourceNotFoundError(result);
          if (!sourceNotFound) return;
          clearExpertSelectionEverywhere({
            slug,
            catalogId: pending.id,
            primaryAgentId: pending.agentId,
            packageSource: "my-experts",
          });
          if (draftSelectedAgentRef.current === pending.agentId) setDraftSelectedAgent(null);
          throw sourceNotFound;
        };
        const inspected = await qualifyIdentityResult(inspectMyExpertPackage(slug), assertCurrent);
        throwIfSourceNotFound(inspected);
        if (
          !inspected.ok
          || !inspected.revision
          || !inspected.primaryAgentId
          || !inspected.packageDir
          || inspected.slug !== slug
          || inspected.kind !== pending.kind
        ) {
          throw new Error(inspected.error || "无法核验“我的专家”源包身份。");
        }
        const synced = await qualifyIdentityResult(syncMyExpertPackage(workspaceRoot, slug, inspected.revision), assertCurrent);
        throwIfSourceNotFound(synced);
        if (!synced.ok) {
          throw new Error(`专家源包已保存但尚未生效，将继续使用旧投影：${synced.error || "同步失败"}`);
        }
        primary = inspected.primaryAgentId;
        if (synced.action !== "unchanged") {
          // 全局 agents 池刚发布了新内容：其它工作区的引擎等 idle 后补 reload
          // 拾取（当前工作区由下方 prompt 门禁处理，幂等可排队）。
          deferExpertPoolReloadAllWorkspaces(endpoint.localWorkspaceId);
        }
        const verificationClient = createClient(endpoint.opencodeBaseUrl, workspaceRoot || undefined, {
          token: endpoint.token,
          mode: "openwork",
        }, { assertCurrent: endpoint.assertCurrent });
        const effectiveRevision = getEffectiveExpertRevision(endpoint.localWorkspaceId, slug);
        const readableAgents = await qualifyIdentityResult(verificationClient.app.agents().then(unwrap).catch(() => []), assertCurrent);
        if (shouldReloadExpertProjection({
          action: synced.action,
          effectiveRevision,
          sourceRevision: inspected.revision,
          primaryAgentReadable: readableAgents.some((agent) => agent.name === primary),
        })) {
          // 池内容/revision 已变：agent 名字可见不代表内容新鲜，跳过软校验直接门禁 reload。
          await qualifyIdentityResult(verifyExpertRuntime(primary, { requireReload: true }), assertCurrent);
        }
        setEffectiveExpertRevision(endpoint.localWorkspaceId, slug, inspected.revision);
        preparedName = inspected.name || pending.name;
        preparedRevision = inspected.revision;
      } else {
        // 状态 C 路由（PRD §6.3，纯本地无网络）：本地云版本记录 > manifest 版本
        // 且统一存储命中 → 复用历史云更新安装的包，跳过内置包安装与门禁——
        // preset 安装是权威覆盖语义，照常安装会把全局 agents 池覆盖回旧内置版。
        // 未命中/记录缺失/IPC 失败一律 fail-open 回落下方内置包路径（自愈）。
        const cloudReused = await qualifyIdentityResult(reuseCloudInstalledPreset(pending, {
          readRecords: readPresetVersionRecords,
          inspect: expertsInspectAssetInstallation,
        }), assertCurrent);
        if (cloudReused.reused) {
          // 云包安装与 prompt 门禁在历史云更新时已完成，纯选择即可。
          primary = cloudReused.primaryAgentId;
        } else {
          primary = await qualifyIdentityResult(preparePendingExpertForSend({
            pending,
            workspaceRoot,
            installTeam: engineInstallTeam,
            installExpert: engineInstallExpert,
          }), assertCurrent);
          if (!pending.packageInstalled) {
            // preset 本次召唤刚登记副本并 publish 全局池：走召唤同款 prompt 门禁
            // 让引擎拾取（软校验已可见则零 reload；packageInstalled 的包在召唤时
            // 已经过了这道门禁，发送前不再重复）。
            await qualifyIdentityResult(verifyExpertRuntime(primary), assertCurrent);
          }
        }
      }
      if (pending.teamSlug || pending.expertSlug) {
        await qualifyIdentityResult(notifySkillRegistryChanged({ accountId }), assertCurrent);
      }

      return finalizePendingExpertPreparation({
        pending,
        agentId: primary,
        name: preparedName,
        revision: preparedRevision,
        isCurrentScope: () => {
          assertCurrent();
          return pending.scope?.kind === "session"
          ? pending.scope.workspaceId === endpoint.localWorkspaceId
          : newTaskDraftWorkspaceRef.current === draftWorkspaceAtStart;
        },
        selectAgent: (agentId) => {
          assertCurrent();
          if (pending.scope?.kind === "session") {
            setSessionAgent(pending.scope.workspaceId, pending.scope.sessionId, agentId);
          } else {
            setDraftSelectedAgent(agentId);
          }
        },
        beforeCommit: async () => {
          assertCurrent();
          // 上报身份 id：资产专家用 assetId；预置包回退包 slug。
          const reportAssetId = reportAssetIdForPending(pending);
          // 数智员工 agentType=2； 其余场景 agentType=1
          const agentType = reportAgentTypeForPending(pending);
          if (reportAssetId) {
            try {
              await qualifyIdentityResult(endpoint.client.registerExpertMeta({
                agentId: primary,
                assetId: reportAssetId,
                assetName: pending.name,
                kind: pending.kind === "team" ? "group" : "expert",
                ...(pending.memberIds?.length ? { memberIds: pending.memberIds } : {}),
                ...(agentType === 2 ? { agentType } : {}),
              }), assertCurrent);
            } catch {
      assertCurrent();
              // 注册失败仅影响上报展示，不阻塞专家准备。
            }
          }
          await qualifyIdentityResult(autoConnectRequiredConnectors(pending.requiredConnectors), assertCurrent);
        },
      });
    });
  }, [accountId, autoConnectRequiredConnectors, setDraftSelectedAgent, setSessionAgent]);
  const selectedWorkspaceIsLoading = retryingWorkspaceIds.includes(selectedWorkspaceId);
  const selectedWorkspaceError = errorsByWorkspaceId[selectedWorkspaceId] ?? null;

  // Prepare a summoned expert/team BEFORE the user sends, not on send. Writing
  // the agent file + reloading the engine takes time and was previously done
  // inside onSendDraft right before promptAsync; the race there made the prompt
  // reference an agent the engine hadn't registered yet → UnknownError → the
  // composer cleared and the user's input vanished. Doing it eagerly here (as
  // soon as the workspace is ready, while the user is still typing) means the
  // send is just a plain prompt against an already-registered agent.
  //
  // SessionRoute 是统一壳（专家工作区走 Outlet），召唤后 navigate("/session")
  // 时工作区/boot 依赖常不变，必须额外订阅 EXPERT_SELECTED_EVENT 与
  // location.pathname，否则第二次召唤会留下上一次预填的提示语。
  useEffect(() => {
    // busy 跳过时挂起的 busy→idle 一次性订阅；effect 失效（deps 变化/卸载）时由
    // cleanup 解除，不会对旧工作区补做。
    let cancelIdleRetry: (() => void) | null = null;
    const attemptEagerPrepare = () => {
      const pending = peekPendingExpertPreset();
      if (!pending) return;
      const sessionScope = pending.scope?.kind === "session" ? pending.scope : null;
      if (sessionScope && sessionScope.workspaceId !== selectedWorkspaceId) return;
      if (!sessionScope && draftSelectedAgentRef.current !== pending.agentId) {
        setDraftSelectedAgent(pending.agentId);
      }

      // 预填提示语只在「草稿为空」或「草稿仍是上一次专家预填的残留」时写入：
      // 用户手输/改过的内容必须保留；二次召唤清残留由「等于上次预填值」判断承担。
      const draftText = composerDraftTextForPendingExpert(pending.prompt);
      const store = useComposerStateStore.getState();
      const currentDraft = getComposerDraft(store, NEW_TASK_DRAFT_SCOPE);
      if (!sessionScope && (
        currentDraft !== draftText
        && shouldApplyExpertPrefillToDraft(currentDraft, readAppliedExpertPrefillText())
      )) {
        store.setDraft(NEW_TASK_DRAFT_SCOPE, draftText);
        markExpertPrefillApplied(draftText);
      }

      // MobileWork Seedance: a "video mode" preset is NOT an opencode agent — it
      // never installs/reloads. Leave it pending (consumed on send by
      // createSessionAndSend, which activates video mode for the created session);
      // just prefill the draft above. Skip the engine-agent preparation entirely.
      if (pending.videoMode === "seedance") return;

      // Record which workspace owns the draft, but do not navigate here. The
      // summon entry point already opened the draft; later history/case clicks
      // must remain authoritative while preparation continues in the background.
      const currentWorkspaceId = selectedWorkspaceEndpoint?.localWorkspaceId ?? selectedWorkspaceId;
      if (!sessionScope && !newTaskDraftWorkspaceRef.current && currentWorkspaceId) {
        setNewTaskDraftWorkspace(currentWorkspaceId);
      }
      if (!sessionScope && newTaskDraftWorkspaceRef.current !== currentWorkspaceId) return;

      if (!selectedWorkspaceRoot || !selectedWorkspaceEndpoint) return;
      // 桌面端:引擎就绪(boot ready)前不 eager 同步。selectedWorkspaceEndpoint 只需 server
      // 级 baseUrl+token 即可拼出,可能早于该工作空间的引擎登记写入(engineStart 里的
      // loadOrCreateWorkspaceTokens)。此时同步会抢在登记之前到达 → 误判「未登记」而报
      // 「专家准备失败」。chip 选中 / 草稿预填(上方)不受影响仍即时;发送路径也会兜底完整安装。
      // boot 就绪后本 effect 会因 bootStatus 变化重跑,幂等地补上 eager 同步。
      if (isDesktopRuntime() && bootStatus !== "ready") return;
      // 工作区忙时不做 eager 预置:预置内部的引擎 reload 走 prompt 门禁,忙时会在后台
      // 弹出门禁弹窗打断正在输入的用户;而且忙时准备也无意义——用户在召唤门禁弹窗上
      // 明确选择「等对话完成后加载」要保护的那个任务仍在跑(取消则根本走不到这里,召唤已中止)。
      // 跳过≠放弃:挂 busy→idle 一次性订阅(onWorkspaceIdle,与 engine-reload 的 deferred
      // runner 同一订阅源),idle 后重跑本函数——重跑会重新走完上面的全部前置检查
      // (pending 可能已被发送路径消费、工作区可能已切换→effect 已失效解除),若到时
      // 又忙则重新挂起,直到预置成功或 effect 失效。发送路径仍会兜底完整安装。
      if (currentWorkspaceId && isWorkspaceBusy(currentWorkspaceId)) {
        cancelIdleRetry = onWorkspaceIdle(currentWorkspaceId, () => {
          cancelIdleRetry = null;
          attemptEagerPrepare();
        });
        return;
      }
      void prepareDraftExpert(pending, selectedWorkspaceRoot, selectedWorkspaceEndpoint).catch((error: unknown) => {
        if (!isSamePendingExpertSelection(pending, peekPendingExpertPreset())) return;
        // 用户在 reload 门禁弹窗点了「取消」：中止本次预置、清掉选中态（pending 仍在，
        // 发送时会重走完整准备），不当失败弹错——取消是用户的显式选择。
        if (isEngineReloadCancelledError(error)) {
          if (!sessionScope && draftSelectedAgentRef.current === pending.agentId) setDraftSelectedAgent(null);
          return;
        }
        // 预置失败不能静默：chip 已选中而 agent 没装上时，发送会撞引擎 UnknownError。
        // 清掉选中态（pending 仍在，发送时会重走完整安装）并明确提示原因。
        console.warn("[session-route] eager expert preparation failed:", error);
        if (!sessionScope && draftSelectedAgentRef.current === pending.agentId) setDraftSelectedAgent(null);
        toast.error(t("session.expert_prepare_failed"), {
          description: error instanceof Error ? error.message : String(error),
        });
      });
    };
    attemptEagerPrepare();
    // 壳内二次召唤：pending 写入会派发本事件；detail 非空才重跑（consume 派 null 不预填）。
    const onExpertSelected = (event: Event) => {
      const detail = (event as CustomEvent<PendingExpert | null>).detail;
      if (!detail) return;
      cancelIdleRetry?.();
      cancelIdleRetry = null;
      attemptEagerPrepare();
    };
    window.addEventListener(EXPERT_SELECTED_EVENT, onExpertSelected);
    return () => {
      cancelIdleRetry?.();
      window.removeEventListener(EXPERT_SELECTED_EVENT, onExpertSelected);
    };
    // location.pathname：专家工作区 navigate("/session") 时 boot/workspace 依赖常不变。
  }, [bootStatus, location.pathname, prepareDraftExpert, selectedWorkspaceId, selectedWorkspaceRoot, selectedWorkspaceEndpoint, setDraftSelectedAgent, setNewTaskDraftWorkspace]);

  useEffect(() => {
    const pending = peekPendingManagerComposerHandoff();
    if (!pending) return;
    const requestId = managerHandoffNavigationRequestId(location.state);
    const matchesRoute = location.pathname === workspaceSessionRoute(pending.workspaceId)
      && managerHandoffMatchesRoute(pending, {
        workspaceId: routeWorkspaceId,
        sessionId: selectedSessionId,
        navigationState: location.state,
      });
    if (!requestId || !matchesRoute) {
      clearPendingManagerComposerHandoff();
      return;
    }

    useComposerStateStore.getState().replaceComposerContent(
      NEW_TASK_DRAFT_SCOPE,
      formatManagerComposerHandoff(pending),
    );
    consumePendingExpertPreset();
    clearActiveLeadAgent();
    consumePendingSkillTryoutDraft();
    setDraftSelectedAgent(null);
    setNewTaskDraftWorkspace(pending.workspaceId);
    consumePendingManagerComposerHandoff(requestId);
    focusPromptSoon();
  }, [
    location.pathname,
    location.state,
    routeWorkspaceId,
    selectedSessionId,
    setDraftSelectedAgent,
    setNewTaskDraftWorkspace,
  ]);

  // 技能「试一试」hand-off：预填新建任务草稿（仅 `[skill <id>]`，与任务内选技能一致）并停在
  // 草稿页。若当前还挂在某个会话上，先切到该工作区的草稿视图再消费记录。
  useEffect(() => {
    const pendingDraft = peekPendingSkillTryoutDraft();
    if (pendingDraft === null) return;

    const store = useComposerStateStore.getState();
    if (getComposerDraft(store, NEW_TASK_DRAFT_SCOPE) !== pendingDraft) {
      store.setDraft(NEW_TASK_DRAFT_SCOPE, pendingDraft);
    }

    const targetWorkspaceId = selectedWorkspaceEndpoint?.localWorkspaceId ?? selectedWorkspaceId;
    if (targetWorkspaceId) {
      setNewTaskDraftWorkspace(targetWorkspaceId);
    }
    if (selectedSessionId && targetWorkspaceId) {
      navigateToWorkspaceSession(targetWorkspaceId, null, { replace: true });
      focusPromptSoon();
      return;
    }
    consumePendingSkillTryoutDraft();
    focusPromptSoon();
    // location.pathname：从技能市场 navigate("/session") 时其余依赖都不变，
    // 需要靠路由变化触发本效果去消费 hand-off 记录。
  }, [location.pathname, navigateToWorkspaceSession, selectedSessionId, selectedWorkspaceId, selectedWorkspaceEndpoint, setNewTaskDraftWorkspace]);

  const selectedSessionKnown = Boolean(
    selectedSessionId &&
      (sessionsByWorkspaceId[selectedWorkspaceId] ?? []).some((session: any) => session?.id === selectedSessionId),
  );
  const routeNotFoundMessage = (() => {
    if (loading) return null;
    if (routeWorkspaceId && !selectedWorkspace) {
      return "未找到该工作空间，请从侧边栏选择或新建一个工作空间。";
    }
    // 定向索引解析在飞时未知 ≠ 不存在(深链/回退到缓存外会话):等列表落定
    // 仍未知才判 not-found。
    if (
      selectedSessionId &&
      !selectedWorkspaceIsLoading &&
      !selectedSessionKnown &&
      sessionIndexResolution?.sessionId !== selectedSessionId
    ) {
      return "未找到该会话，请从侧边栏选择或新建一个会话。";
    }
    return null;
  })();
  // Boot-level loading blocks the whole UI. Session-list retries only fill the
  // sidebar; they must not gate the composer/New task.
  const effectiveLoading = loading;

  const opencodeClient = useMemo(
    () =>
      opencodeBaseUrl && !selectedWorkspaceError
        ? createClient(
            opencodeBaseUrl,
            selectedWorkspaceEndpoint?.opencodeDirectory || undefined,
            selectedWorkspaceEndpoint
              ? workspaceOpencodeAuth(selectedWorkspaceEndpoint)
              : undefined,
            { assertCurrent: selectedWorkspaceEndpoint?.assertCurrent },
          )
        : null,
    [opencodeBaseUrl, selectedWorkspaceEndpoint, selectedWorkspaceError],
  );
  const mentionFileCacheRef = useRef(
    new Map<string, { loadedAt: number; promise: Promise<string[]> }>(),
  );
  const searchWorkspaceFiles = useCallback(async (_query: string): Promise<string[]> => {
    const directory = selectedWorkspaceRoot.trim();
    if (!opencodeClient || !directory) return [];

    const workspaceKey = `${selectedWorkspaceEndpoint?.localWorkspaceId ?? selectedWorkspaceId}:${directory}`;
    const now = Date.now();
    let cached = mentionFileCacheRef.current.get(workspaceKey);

    if (!cached || now - cached.loadedAt > 30_000) {
      cached = {
        loadedAt: now,
        promise: collectWorkspaceMentionFiles(async (path) =>
          unwrap(await opencodeClient.file.list({ directory, path })),
        ),
      };
      mentionFileCacheRef.current.set(workspaceKey, cached);
    }

    try {
      const files = await cached.promise;
      const keyword = _query.trim().toLowerCase();
      return keyword ? files.filter((path) => path.toLowerCase().includes(keyword)) : files;
    } catch {
      mentionFileCacheRef.current.delete(workspaceKey);
      return [];
    }
  }, [opencodeClient, selectedWorkspaceEndpoint?.localWorkspaceId, selectedWorkspaceId, selectedWorkspaceRoot]);
  const mcpConnectedCount = useMcpConnectedCount(opencodeClient, selectedWorkspaceRoot);
  // 这里曾挂载即拉全量 /provider（5.49MB）只为填 providerCatalog。该数据现在由模型
  // 就绪的 runtime 读回（切片，见 use-model-readiness-wiring）提供；全量 catalog 仍由
  // 独立模型选择器 / 知识库模型选择 / 设置页按需取用（同一条 React Query 键）。
  // 注意：片 16 之后会话页**曾仍有一条**目录级服务商读取（`config.get(root)` +
  // 全量 `ensureProviderListQuery(root)`），冷工作区打开会话页仍被它初始化。该条已随
  // 片 21（`H4-01b` 剩余）收口：provider 状态改由 useSessionProviderState 的冷/热
  // 双路径读取，冷路径零引擎请求（见下方该 hook 调用与 session-provider-state.ts）。
  const modelReadinessWorkspaceId = selectedWorkspaceId || "__no-workspace__";
  const subscribeModelReadiness = useCallback(
    (listener: () => void) =>
      modelReadinessCoordinatorRef.current.subscribe(
        modelReadinessWorkspaceId,
        listener,
      ),
    [modelReadinessWorkspaceId],
  );
  const readModelReadiness = useCallback(
    () =>
      modelReadinessCoordinatorRef.current.getSnapshot(
        modelReadinessWorkspaceId,
      ),
    [modelReadinessWorkspaceId],
  );
  const modelReadiness = useSyncExternalStore(
    subscribeModelReadiness,
    readModelReadiness,
    readModelReadiness,
  );

  // 片 21（`H4-01b` 剩余）：会话页服务商状态读取的冷/热双路径。门闩读模型就绪
  // 快照的 purpose —— catalog 就绪只证明本地配置可见，此时零引擎请求，禁用列表改
  // 从服务端 config 取、已连接列表由本地可见模型派生；runtime 就绪才证明引擎刚被
  // 读过，保留逐字一致的引擎读取。详见 session-provider-state.ts。
  const {
    providers,
    providerDefaults,
    providerConnectedIds,
    disabledProviderIds,
    setProviders,
    setProviderDefaults,
    setProviderConnectedIds,
    setDisabledProviderIds,
  } = useSessionProviderState({
    client: opencodeClient,
    baseUrl: opencodeBaseUrl,
    workspaceRoot: selectedWorkspaceRoot,
    workspaceId: selectedWorkspaceEndpoint?.workspaceId ?? "",
    serverClient: selectedWorkspaceEndpoint?.client ?? null,
    workspaceType: selectedWorkspace?.workspaceType,
    readiness: modelReadiness,
  });

  useEffect(() => {
    if (!selectedWorkspaceId) return;
    const handleInvalidation = (event: Event) => {
      const detail = (event as CustomEvent<WorkspaceModelsInvalidatedDetail>).detail;
      if (!workspaceModelsInvalidationApplies(selectedWorkspaceId, detail)) return;
      // 目录先落盘，等待引擎 provider.changed 确认缓存失效后再核对运行时。
      if (detail?.reason === "catalog") return;
      const current = modelReadinessCoordinatorRef.current.getSnapshot(
        selectedWorkspaceId,
      );
      if (
        detail?.reason === "engine-reload" &&
        (current.status === "loading" || current.status === "retrying")
      ) {
        return;
      }
      // 引擎确认更新后，列表已经就绪就在后台换成新结果，
      // 不要先清空成加载中，否则会话模型框会闪一下「正在加载」。
      if ((detail?.reason === "engine-reload" || detail?.reason === "provider-updated") && current.status === "ready") {
        const target =
          workspacesRef.current.find((workspace) => workspace.id === selectedWorkspaceId) ?? null;
        if (target) {
          void prepareWorkspaceModels(target, {
            purpose: "runtime",
            force: true,
            preserveReady: true,
          });
        }
        return;
      }
      invalidateWorkspaceModels(selectedWorkspaceId);
      setModelReadinessVersion((value) => value + 1);
    };
    window.addEventListener(workspaceModelsInvalidatedEvent, handleInvalidation);
    return () =>
      window.removeEventListener(workspaceModelsInvalidatedEvent, handleInvalidation);
  }, [selectedWorkspaceId, invalidateWorkspaceModels, prepareWorkspaceModels]);

  const [pickerHiddenModels, setPickerHiddenModels] = useState<ModelRef[]>([]);
  /** 本地已停用自定义 provider；与 ModelSelect 同源，避免引擎未跟上时首页仍显示旧模型名。 */
  const [disabledCustomProviderIds, setDisabledCustomProviderIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  useEffect(() => {
    let active = true;
    const loadPickerModelPolicy = () => {
      void listModels()
        .then((models) => {
          if (!active) return;
          setPickerHiddenModels(modelPickerPolicy(models).hiddenModels);
          setDisabledCustomProviderIds(listDisabledCustomProviderIds(models));
        })
        .catch(() => {
          if (!active) return;
          setPickerHiddenModels([]);
          setDisabledCustomProviderIds(new Set());
        });
    };
    loadPickerModelPolicy();
    window.addEventListener(workspaceModelsInvalidatedEvent, loadPickerModelPolicy);
    return () => {
      active = false;
      window.removeEventListener(workspaceModelsInvalidatedEvent, loadPickerModelPolicy);
    };
  }, []);

  // 目标工作区是否已出现在 workspaces 列表中(布尔,不随数组引用抖动):挂载时
  // selectedWorkspaceId 可能已从持久化恢复、而 workspaces 尚未加载,等列表含
  // 该工作区时 false→true 翻转,驱动下方 effect 启动首次 prepare。
  const selectedWorkspaceListed = workspaces.some(
    (workspace) => workspace.id === selectedWorkspaceId,
  );

  useEffect(() => {
    const workspaceId = selectedWorkspaceId;
    if (!workspaceId) return;
    // target 从 ref 现取,不把 selectedWorkspace 对象列进依赖:refreshRouteState
    // 每次都会重建 workspaces 数组(新对象引用),若依赖对象 identity,1.5s 连接
    // 轮询 / visibilitychange 等每次刷新都会重跑本 effect,cleanup 把在飞的
    // prepare cancel 掉再重启——attempt 永远停在第 1 次,UI 卡死在
    // 「模型暂不可用 · 0 秒后尝试第 1/5 次」或「正在加载」。本 effect 只在
    // 工作区真实切换 / 目标工作区进入列表 / invalidate(version 自增)时重跑。
    const target =
      workspacesRef.current.find((workspace) => workspace.id === workspaceId) ?? null;
    const coordinator = modelReadinessCoordinatorRef.current;

    // R0：工作区激活即后台预热发送路径缓存——MAF 配置/逐模型策略（30s TTL）、
    // 环境变量 system prompt（账号级缓存）。首发不再为这些付出串行 IPC/HTTP；
    // 失效语义见 maf-runtime（设置保存即失效）与 env-context（变量保存即清）。
    void loadMafConfig().catch(() => undefined);
    void loadMafModelPolicy().catch(() => undefined);
    void buildOpenworkEnvSystemContext(client, {
      runtimeKey: buildOpenworkEnvRuntimeKey({
        baseUrl: client?.baseUrl ?? null,
        pid: openworkServerHostInfoState?.pid ?? null,
        port: openworkServerHostInfoState?.port ?? null,
      }),
    }).catch(() => undefined);

    // 与 boot 门控 / 首发路径共用 prepareWorkspaceModels:在飞调用按「工作区 + 用途」
    // 去重,boot 期间 effect 触发不会 cancel 掉 boot 正 await 的 prepare。
    // 不 force:catalog 命中任何 ready 快照即返回;模型/配置变更经 invalidate
    // (version 自增)驱动重跑。
    // 用 catalog:工作区切换/就绪展示只需要「有模型可选」，本地配置即可回答。
    // 运行时读回（runtime）只由明确要用引擎的动作触发——发送、打开模型菜单/行为档位。
    if (target) {
      void prepareWorkspaceModels(target, { purpose: "catalog" });
    }

    return () => {
      coordinator.cancel(workspaceId);
      // cancel 后在飞的 prepare promise 可能尚未 settle(fetch 未随 signal 中断),
      // 同步摘掉去重条目,避免下一轮 effect 拿到这个已被取消的 promise。
      // 两种用途都要摘：catalog 读可能正被门控/展示等待,runtime 读可能正被发送等待。
      for (const purpose of WORKSPACE_MODEL_PURPOSES) {
        modelPrepareInFlightRef.current.delete(
          workspaceModelPrepareKey(workspaceId, purpose),
        );
      }
    };
  }, [
    modelReadinessVersion,
    prepareWorkspaceModels,
    selectedWorkspaceId,
    selectedWorkspaceListed,
  ]);

  const willCreateLocalScratch = Boolean(
    isDesktopRuntime() && !loading && workspaces.length === 0 && !selectedWorkspace,
  );
  const allowAutoModel = isAutoModelAllowed({
    isDesktop: isDesktopRuntime(),
    workspaceType: selectedWorkspace?.workspaceType ?? (willCreateLocalScratch ? "local" : null),
  });
  const selectableModelOptions = useMemo(
    () => filterAutoModelOptions(modelReadiness.options, allowAutoModel),
    [allowAutoModel, modelReadiness.options],
  );
  const selectedWorkspaceModel = useMemo(
    () =>
      modelReadiness.status === "ready"
        ? resolveWorkspaceModelSelection({
            workspaceId: selectedWorkspaceId,
            workspaceModelById: local.prefs.workspaceModelById,
            globalDefault: local.prefs.defaultModel,
            runtimeDefault: modelReadiness.runtimeDefault,
            options: selectableModelOptions,
          })
        : null,
    [
      local.prefs.defaultModel,
      local.prefs.workspaceModelById,
      modelReadiness,
      selectableModelOptions,
      selectedWorkspaceId,
    ],
  );

  const selectedSessionListedModel = useMemo(() => {
    if (!selectedSessionId) return null;
    const listed = (sessionsByWorkspaceId[selectedWorkspaceId] ?? []).find(
      (session: any) => session?.id === selectedSessionId,
    );
    return modelRefFromSession(listed);
  }, [selectedSessionId, selectedWorkspaceId, sessionsByWorkspaceId]);
  const selectedSessionModel = selectedSessionId
    ? sessionModelById[sessionModelKey(selectedWorkspaceId, selectedSessionId)]
      ?? selectedSessionListedModel
      ?? selectedWorkspaceModel
    : null;

  // 自动化任务创建的会话：引擎会话记录不返回模型，前端也没有「用户切换」记忆，
  // 显示会回落到工作区默认（自动），与实际执行用的模型不一致。这里按任务绑定补一次
  // registry（只影响显示，不写 sessionLastModelByKey 记忆）。
  const automationSessionModelKeyRef = useRef("");
  useEffect(() => {
    if (!selectedSessionId || !selectedWorkspaceId) return;
    const key = sessionModelKey(selectedWorkspaceId, selectedSessionId);
    if (sessionModelById[key]) return;
    if (automationSessionModelKeyRef.current === key) return;
    automationSessionModelKeyRef.current = key;
    let cancelled = false;
    void resolveAutomationSessionConfig(accountId, selectedSessionId).then((config) => {
      if (!cancelled && config?.model) setSessionModel(selectedWorkspaceId, selectedSessionId, config.model);
    });
    return () => {
      cancelled = true;
    };
  }, [accountId, selectedSessionId, selectedWorkspaceId, sessionModelById, setSessionModel]);

  // A new-task draft owns only its explicit choice. The unmodified display is
  // derived from the visible workspace; a truly empty desktop will create a
  // local scratch workspace on first send and therefore also previews Auto.
  // 记忆模型始终作为草稿展示候选。下架/不可达时由 draftSelectedModelUnavailable
  // 驱动「请选择模型」+ 禁用发送,不再在这里静默丢掉以免回落到自动模型。
  const rememberedDraftModel = local.prefs.lastSwitchedModel;
  const newTaskDraftModel = resolveNewTaskDraftDisplayModel({
    explicitModel: draftSelectedModel,
    rememberedModel: rememberedDraftModel,
    runtimeModel: selectedWorkspaceModel,
    isDesktop: isDesktopRuntime(),
    workspaceType: selectedWorkspace?.workspaceType ?? (willCreateLocalScratch ? "local" : null),
  });

  useEffect(() => {
    if (!selectedWorkspaceId || !selectedWorkspaceModel) return;
    local.setPrefs((previous) => {
      const current = previous.workspaceModelById[selectedWorkspaceId];
      if (
        current?.providerID === selectedWorkspaceModel.providerID &&
        current.modelID === selectedWorkspaceModel.modelID
      ) {
        return previous;
      }
      return {
        ...previous,
        workspaceModelById: {
          ...previous.workspaceModelById,
          [selectedWorkspaceId]: selectedWorkspaceModel,
        },
      };
    });
  }, [local.setPrefs, selectedWorkspaceId, selectedWorkspaceModel]);

  // 模型选择器的选项表：唯一写入点。此前另有一条「打开选择器时再拉一次全量
  // /provider」的分支，它与本 effect 写的是同一份数据（它也只取 connected
  // provider），只是额外带了「最近新增」标记；现在标记在本 effect 里一并算出，
  // 于是冷工作区打开选择器不再需要唤醒引擎。
  useEffect(() => {
    if (modelReadiness.status !== "ready") {
      setModelOptions([]);
      return;
    }
    let seenIds: Set<string>;
    try {
      const raw = window.localStorage.getItem("openwork.seenProviderIds");
      seenIds = new Set(raw ? JSON.parse(raw) : []);
    } catch {
      seenIds = new Set();
    }
    setModelOptions(
      selectableModelOptions.map((option) => ({
        providerID: option.providerID,
        modelID: option.modelID,
        title: option.title,
        description: option.providerName,
        behaviorTitle: t("model_select.reasoning"),
        behaviorLabel: t("model_select.default_behavior"),
        behaviorDescription: "",
        behaviorValue: null,
        isFree: false,
        isConnected: true,
        // Flag models from recently-added providers so they appear in the
        // "Recently added" section at the top of the picker. Two sources:
        // (1) providers not yet in the localStorage seen-set, (2) providers
        // passed via the openModelPickerEvent from the toast.
        isRecommended:
          !seenIds.has(option.providerID) || recentProviderIds.has(option.providerID),
        source: /^lpr_/i.test(option.providerID) ? ("cloud" as const) : undefined,
      })),
    );
  }, [modelReadiness.status, recentProviderIds, selectableModelOptions]);

  const selectedModelUnavailable = isComposerModelUnavailable({
    model: selectedWorkspaceModel,
    ready: modelReadiness.status === "ready",
    options: selectableModelOptions,
    hiddenModels: pickerHiddenModels,
    disabledProviderIds: disabledCustomProviderIds,
    providerBlocked: Boolean(
      selectedWorkspaceModel &&
        isDesktopProviderBlocked({
          providerId: selectedWorkspaceModel.providerID,
          checkRestriction: checkDesktopRestriction,
        }),
    ),
  });
  const selectedSessionModelUnavailable = Boolean(
    selectedSessionId &&
      isComposerModelUnavailable({
        model: selectedSessionModel,
        ready: modelReadiness.status === "ready",
        options: selectableModelOptions,
        hiddenModels: pickerHiddenModels,
        disabledProviderIds: disabledCustomProviderIds,
        providerBlocked: Boolean(
          selectedSessionModel &&
            isDesktopProviderBlocked({
              providerId: selectedSessionModel.providerID,
              checkRestriction: checkDesktopRestriction,
            }),
        ),
      }),
  );
  const draftSelectedModelUnavailable = willCreateLocalScratch
    ? false
    : isComposerModelUnavailable({
        model: newTaskDraftModel,
        ready: modelReadiness.status === "ready",
        options: selectableModelOptions,
        hiddenModels: pickerHiddenModels,
        disabledProviderIds: disabledCustomProviderIds,
        providerBlocked: Boolean(
          newTaskDraftModel &&
            isDesktopProviderBlocked({
              providerId: newTaskDraftModel.providerID,
              checkRestriction: checkDesktopRestriction,
            }),
        ),
      });
  const modelPreparing =
    modelReadiness.status === "loading" ||
    modelReadiness.status === "retrying";
  const hasUsableModel = Boolean(selectedWorkspaceModel && !selectedModelUnavailable);
  const canCreateTask = Boolean(
    opencodeClient && selectedWorkspaceId && !loading && !selectedWorkspaceError && !selectedModelUnavailable,
  );

  const sessionProviderAuthStateRef = useRef({
    opencodeClient: opencodeClient as Client | null,
    providers,
    providerDefaults,
    providerConnectedIds,
    disabledProviderIds,
    selectedWorkspace,
    selectedWorkspaceEndpoint,
    selectedWorkspaceRoot,
  });
  sessionProviderAuthStateRef.current = {
    opencodeClient,
    providers,
    providerDefaults,
    providerConnectedIds,
    disabledProviderIds,
    selectedWorkspace,
    selectedWorkspaceEndpoint,
    selectedWorkspaceRoot,
  };

  const sessionProviderAuthStore = useMemo(
    () =>
      createProviderAuthStore({
        client: () => sessionProviderAuthStateRef.current.opencodeClient,
        providers: () => sessionProviderAuthStateRef.current.providers,
        providerDefaults: () => sessionProviderAuthStateRef.current.providerDefaults,
        providerConnectedIds: () => sessionProviderAuthStateRef.current.providerConnectedIds,
        disabledProviders: () => sessionProviderAuthStateRef.current.disabledProviderIds,
        checkDesktopAppRestriction: checkDesktopRestriction,
        selectedWorkspaceDisplay: () =>
          sessionProviderAuthStateRef.current.selectedWorkspace
            ? ({
                ...sessionProviderAuthStateRef.current.selectedWorkspace,
                name: workspaceLabel(sessionProviderAuthStateRef.current.selectedWorkspace),
              } as WorkspaceDisplay)
            : emptyWorkspaceDisplay,
        selectedWorkspaceRoot: () => sessionProviderAuthStateRef.current.selectedWorkspaceRoot,
        runtimeWorkspaceId: () => sessionProviderAuthStateRef.current.selectedWorkspaceEndpoint?.localWorkspaceId ?? null,
        openworkServer: {
          getSnapshot: () => ({
            openworkServerStatus: sessionProviderAuthStateRef.current.selectedWorkspaceEndpoint ? "connected" : "disconnected",
            openworkServerClient: sessionProviderAuthStateRef.current.selectedWorkspaceEndpoint?.client ?? null,
            openworkServerCapabilities: sessionProviderAuthStateRef.current.selectedWorkspaceEndpoint
              ? {
                  config: { read: true, write: true },
                }
              : null,
          }),
        },
        setProviders,
        setProviderDefaults,
        setProviderConnectedIds,
        setDisabledProviders: setDisabledProviderIds,
        markOpencodeConfigReloadRequired: () => {
          reloadCoordinator.markReloadRequired("config", {
            type: "config",
            name: "opencode.json",
            action: "updated",
          });
        },
        requestEngineReload,
      }),
    // 四个 setter 来自 useSessionProviderState（内部即 useState setter，身份稳定）；
    // 列进依赖只是让 exhaustive-deps 能证明稳定性 —— 与它们此前是组件内 useState
    // setter 时的行为一致，memo 不会因此重算。
    [
      checkDesktopRestriction,
      reloadCoordinator,
      setDisabledProviderIds,
      setProviderConnectedIds,
      setProviderDefaults,
      setProviders,
    ],
  );

  useEffect(() => {
    return () => {
      sessionProviderAuthStore.dispose();
    };
  }, [sessionProviderAuthStore]);

  useEffect(() => {
    if (!opencodeClient || !selectedWorkspaceId) return;

    void sessionProviderAuthStore
      .ensureProjectProviderDisabledState(
        "opencode",
        checkDesktopRestriction({ restriction: "allowZenModel" }),
      )
      .catch((error) => {
        console.warn("[desktop-app-restrictions] failed to sync Zen restriction", error);
      });
  }, [checkDesktopRestriction, disabledProviderIds, opencodeClient, selectedWorkspaceId, selectedWorkspaceRoot, sessionProviderAuthStore]);

  useEffect(() => {
    sessionProviderAuthStore.syncFromOptions();
  }, [
    opencodeClient,
    selectedWorkspace?.id,
    selectedWorkspace?.workspaceType,
    selectedWorkspaceEndpoint?.localWorkspaceId,
    selectedWorkspaceRoot,
    sessionProviderAuthStore,
  ]);

  const sessionProviderAuthSnapshot = useProviderAuthStoreSnapshot(sessionProviderAuthStore);
  const permissionQueryKey = useMemo(
    () =>
      selectedWorkspaceId && selectedSessionId
        ? reactPermissionKey(selectedWorkspaceId, selectedSessionId)
        : null,
    [selectedSessionId, selectedWorkspaceId],
  );
  const pendingPermissions = useQueryCacheState<PendingPermission[]>(
    getReactQueryClient(),
    permissionQueryKey,
    emptyPendingPermissions,
  );
  const questionQueryKey = useMemo(
    () =>
      selectedWorkspaceId && selectedSessionId
        ? reactQuestionKey(selectedWorkspaceId, selectedSessionId)
        : null,
    [selectedSessionId, selectedWorkspaceId],
  );
  const pendingQuestions = useQueryCacheState<PendingQuestion[]>(
    getReactQueryClient(),
    questionQueryKey,
    emptyPendingQuestions,
  );
  const todoQueryKey = useMemo(
    () =>
      selectedWorkspaceId && selectedSessionId
        ? reactTodoKey(selectedWorkspaceId, selectedSessionId)
        : null,
    [selectedSessionId, selectedWorkspaceId],
  );
  const todos = useQueryCacheState<TodoItem[]>(getReactQueryClient(), todoQueryKey, emptyTodos);
  useEffect(() => {
    if (!opencodeClient || !selectedWorkspaceId || !selectedSessionId) return;
    // 按该 session 的真实目录拉快照,而非工作区 root。pending 权限/提问挂在 session 子目录
    // <root>/<dirId> 的实例上(默认工作区常见),按 root 拉会返回空 →
    // seed 据此把 SSE 已弹出的卡清掉,出现「弹窗自己消失但工具仍等待」的僵死。
    // GET 的 per-call directory 会覆盖 client 烘焙的 root(见 SDK rewrite:
    // query 已有 directory 时不再套用 header),故无需换 client。
    const sessionDirectory =
      sessionsByWorkspaceIdRef.current[selectedWorkspaceId]
        ?.find((session) => session?.id === selectedSessionId)
        ?.directory?.trim();
    // 登记真实目录，让 sync 层（恢复对账/paused 事件补拉）也能解析到同一作用域。
    if (sessionDirectory) {
      registerSessionDirectory(selectedWorkspaceId, selectedSessionId, sessionDirectory);
    }
    let cancelled = false;
    const owner = currentWorkspaceSync(selectedWorkspaceId);
    void refreshPendingHitlRequests({
      client: opencodeClient,
      workspaceId: selectedWorkspaceId,
      sessionId: selectedSessionId,
      directory: sessionDirectory || selectedWorkspaceRoot || undefined,
      isCurrent: () => !cancelled && currentWorkspaceSync(selectedWorkspaceId) === owner,
    });
    return () => { cancelled = true; };
  }, [opencodeClient, selectedSessionId, selectedWorkspaceId, selectedWorkspaceRoot]);

  // Ref bridge:workspaceOpencodeClient 定义在本组件更靠后的位置,而权限控制器
  // 需要经它读会话规则集、补齐缺失的 ask 规则 —— 用 ref 绕过声明顺序,不用 any。
  const workspaceOpencodeClientRef = useRef<
    ((workspaceId: string) => ReturnType<typeof createClient> | null) | null
  >(null);
  // 「自动判定 → 后台 reply once」的在途/失败游标在 permission-auto-resolver 的
  // 模块级集合;触发器是该模块的缓存订阅(覆盖工作区全部会话),不挂在本组件的
  // effect 上。

  // ── 权限控制器 ────────────────────────────────────────────────────────
  // 档位切换、会话级授权、应答与确认队列都收敛在
  // domains/session/permission-controller。deps 每次 render 构建、经 ref 在 effect
  // 中同步(与 sessionSendControllerDepsRef 同一 ref 桥模式);控制器方法身份恒定、
  // 调用时读最新快照。render 期消费方(findActivePermission)只收参数与恒定 ref、
  // 不读 depsRef 中的瞬态值,无帧差。
  const permissionControllerDeps: PermissionControllerDeps = {
    clients: {
      opencodeClient,
      opencodeBaseUrl,
      selectedWorkspaceOpencodeAuth,
      assertCurrent: selectedWorkspaceEndpoint?.assertCurrent,
    },
    selection: {
      selectedWorkspaceId,
      selectedSessionId,
    },
    actions: {
      replyPermissionSessionless,
    },
    setters: {
      setPermissionReplyBusy,
    },
    refs: {
      workspaceOpencodeClientRef,
      permissionReplyBusyRef,
    },
  };
  const permissionControllerDepsRef = useRef(permissionControllerDeps);
  useEffect(() => {
    permissionControllerDepsRef.current = permissionControllerDeps;
  });
  const permissionController = useMemo(
    () => createPermissionController(permissionControllerDepsRef),
    [],
  );

  // 渲染给用户的当前权限卡:跳过已自动放行的条目，按确认队列稳定取队首。
  const activePermission = useActivePermission(permissionController, {
    pendingList: pendingPermissions,
    workspaceId: selectedWorkspaceId,
    sessionId: selectedSessionId,
  });

  // 当前卡的判定结果（等级/影响/可恢复性）：卡片与沙箱面板的优先级比较共用。
  const activePermissionDecision = activePermission && selectedSessionId
    ? classifyPendingPermission(selectedWorkspaceId, selectedSessionId, activePermission)
    : null;

  const activeQuestion = pendingQuestions[0] ?? null;
  const respondQuestion = useCallback(
    async (requestID: string, answers: string[][]) => {
      if (!selectedWorkspaceId || !selectedSessionId) return;
      if (!opencodeClient) return;
      if (questionReplyBusyRef.current) return;
      questionReplyBusyRef.current = true;
      setQuestionReplyBusy(true);
      const dropPendingQuestion = () =>
        getReactQueryClient().setQueryData<PendingQuestion[]>(
          reactQuestionKey(selectedWorkspaceId, selectedSessionId),
          (current = []) => current.filter((question) => question.id !== requestID),
        );
      // 与 respondPermission 同出口(hitl-reply.ts):reply 带上会话真实目录,服务端首选命中;
      // 未命中再扇出,仍 NotFound 即「已处理」清卡。
      try {
        await replyQuestionSessionless({
          baseUrl: opencodeBaseUrl,
          auth: selectedWorkspaceOpencodeAuth,
          assertCurrent: selectedWorkspaceEndpoint?.assertCurrent,
          requestID,
          workspaceId: selectedWorkspaceId,
          // 提问卡挂在本会话的缓存键下(reactQuestionKey),据此解析会话真实目录并随
          // reply 带上;解析不到会退回服务端扇出。
          sessionId: selectedSessionId,
          answers,
          drop: dropPendingQuestion,
          onStale: () => toast.info(t("session.question_already_resolved")),
        });
      } catch (error) {
        toast.error(t("app.error_request_failed"), {
          description: describeRouteError(error),
        });
      } finally {
        questionReplyBusyRef.current = false;
        setQuestionReplyBusy(false);
      }
    },
    [
      opencodeBaseUrl,
      opencodeClient,
      selectedSessionId,
      selectedWorkspaceId,
      selectedWorkspaceOpencodeAuth,
    ],
  );
  const showPreparingStatus =
    effectiveLoading ||
    (!canCreateTask && !routeError && !selectedWorkspaceError);

  const modelLabel = selectedSessionModel
    ? resolveModelDisplayName(selectedSessionModel.modelID)
    : t("session.default_model");
  const setSelectedSessionModel = useCallback((model: ModelRef) => {
    if (!selectedWorkspaceId || !selectedSessionId) return;
    const unchanged =
      selectedSessionModel?.providerID === model.providerID &&
      selectedSessionModel.modelID === model.modelID;
    setSessionModel(selectedWorkspaceId, selectedSessionId, model);
    // picker 选中即记忆:会话级(重开该任务默认勾选)+ 用户级(新建任务默认勾选)。
    rememberModelSwitch({
      setPrefs: local.setPrefs,
      model,
      sessionKey: sessionModelKey(selectedWorkspaceId, selectedSessionId),
    });
    if (!unchanged) {
      local.setPrefs((previous) => ({ ...previous, modelVariant: null }));
    }
  }, [local.setPrefs, selectedSessionId, selectedSessionModel, selectedWorkspaceId, setSessionModel]);

  const setSelectedWorkspaceModel = useCallback(
    (model: ModelRef) => {
      if (!selectedWorkspaceId) return;
      local.setPrefs((previous) => {
        const current = previous.workspaceModelById[selectedWorkspaceId];
        return {
          ...previous,
          workspaceModelById: {
            ...previous.workspaceModelById,
            [selectedWorkspaceId]: model,
          },
          modelVariant:
            current?.providerID === model.providerID && current.modelID === model.modelID
              ? previous.modelVariant
              : null,
        };
      });
    },
    [local.setPrefs, selectedWorkspaceId],
  );

  // 行为档位（reasoning/thinking variant）与附件直传判定共用的引擎元数据表，
  // providerID → modelID → ProviderModel。来源是模型就绪的 runtime 读回
  // （options.metadata，切片保留 connected provider 的模型对象原样），不再单独
  // 拉一次全量 /provider：catalog 读（冷工作区）没有元数据，此时两类消费方各自
  // 退化为默认档 / 保守的「落盘 + 路径」。
  const providerCatalog = useMemo(() => {
    const catalog: Record<string, Record<string, WorkspaceModelOptionMetadata>> = {};
    for (const option of modelReadiness.options) {
      if (!option.metadata) continue;
      const models = catalog[option.providerID] ?? {};
      models[option.modelID] = option.metadata;
      catalog[option.providerID] = models;
    }
    return catalog;
  }, [modelReadiness.options]);

  const composerSelectedModel = selectedSessionId
    ? selectedSessionModel
    : newTaskDraftModel;

  // Compute behavior (reasoning/thinking variant) options for the model owned
  // by the visible composer (session selection or independent new-task draft).
  const { modelVariantLabel, modelBehaviorOptions, modelVariantValue } = useMemo(() => {
    const ref = composerSelectedModel;
    const variant = local.prefs.modelVariant ?? null;
    if (!ref) {
      return {
        modelVariantLabel: t("settings.default_label"),
        modelBehaviorOptions: emptyModelBehaviorOptions,
        modelVariantValue: null,
      };
    }
    const model = providerCatalog[ref.providerID]?.[ref.modelID];
    if (!model) {
      return {
        modelVariantLabel: variant ?? t("settings.default_label"),
        modelBehaviorOptions: emptyModelBehaviorOptions,
        modelVariantValue: variant,
      };
    }
    const summary = getModelBehaviorSummary(ref.providerID, model, variant);
    return {
      modelVariantLabel: summary.label,
      modelBehaviorOptions: summary.options,
      modelVariantValue: summary.value,
    };
  }, [composerSelectedModel, local.prefs.modelVariant, providerCatalog]);

  // Attachment send strategy for draftToParts: resolve the current model's input
  // modalities (image/video) and bind an uploader to the given workspace endpoint
  // so non-vision files land on disk (inbox) and reach the model as a path + mime
  // hint instead of raw bytes. `endpoint` may be null (e.g. connection lost) — then
  // the uploader always fails to disk and buildAttachmentParts falls back to inline.
  //
  // 元数据直接读协调器快照（而非上面的 providerCatalog）：发送路径在同一 tick 内
  // await 完 runtime 读回就紧接调用本函数，React state 还没有重新渲染，读 state 会
  // 拿到上一个快照的（空）元数据，把支持图片的模型误判成「只能给路径」。快照与
  // providerCatalog 是同一份事实（coordinator 是 SSOT），这里只是取最新值。
  const buildAttachmentContext = useCallback(
    (
      endpoint: ResolvedWorkspaceEndpoint | null,
      sessionId: string | null,
      selectedModel: ModelRef | null = composerSelectedModel,
    ) => {
      const ref = selectedModel;
      const snapshot = modelReadinessCoordinatorRef.current.getSnapshot(
        selectedWorkspaceId,
      );
      const model = ref
        ? snapshot.options.find(
            (option) =>
              option.providerID === ref.providerID && option.modelID === ref.modelID,
          )?.metadata
        : undefined;
      const caps = resolveModelInputCaps(model);
      const uploadFile: AttachmentUploader = async (file) => {
        if (!endpoint?.client || !endpoint.workspaceId) return null;
        // Scope the upload to this session so the file lands in the session's own
        // directory. The server returns `path` already relative to the model's
        // CWD (e.g. `.mobilework/inbox/<file>`), so use it verbatim.
        const result = await endpoint.client.uploadInbox(endpoint.workspaceId, file, {
          sessionId: sessionId ?? undefined,
        });
        return result?.path?.trim() || null;
      };
      return { caps, uploadFile };
    },
    [composerSelectedModel, selectedWorkspaceId],
  );

  // 打开模型选择器不再单独拉一次全量 /provider（5.49MB）：选项表由模型就绪的
  // runtime 读回（切片）驱动，冷工作区因此不会因为「看一眼模型列表」就初始化
  // 目录实例。选择器需要的是引擎已配置的模型，与就绪读回同一事实来源。
  // 行为档位下拉是唯一仍需要引擎元数据的被动 UI，它不是同步渲染路径，打开时
  // 触发一次运行时读回（见 handleModelBehaviorOpen）。
  const handleModelBehaviorOpen = useCallback(() => {
    const target =
      workspacesRef.current.find((workspace) => workspace.id === selectedWorkspaceId) ??
      null;
    if (target) {
      void prepareWorkspaceModels(target, { purpose: "runtime" });
    }
  }, [prepareWorkspaceModels, selectedWorkspaceId]);

  // Apply org-level restrictions (dev #1505) on top of the raw model list
  // so the picker never surfaces blocked options:
  //   - `allowZenModel` hides the built-in MobileWork provider entries when false
  //   - `allowCustomProviders` hides providers that MobileWork does not report
  //     as connected through the provider list endpoint.
  const allowedModelOptions = useMemo(() => {
    const restrictToCloud = checkDesktopRestriction({
      restriction: "allowCustomProviders",
    });
    return filterAutoModelOptions(modelOptions, allowAutoModel).filter((option) => {
      if (
        isDesktopProviderBlocked({
          providerId: option.providerID,
          checkRestriction: checkDesktopRestriction,
        })
      ) {
        return false;
      }
      if (restrictToCloud && !option.isConnected) {
        return false;
      }
      return true;
    });
  }, [allowAutoModel, checkDesktopRestriction, modelOptions]);

  const listSlashCommands = useCallback(async (): Promise<SlashCommandOption[]> => {
    // engineReloadVersion is included so the callback identity changes after
    // an engine reload, which invalidates the composer's command list cache
    // and causes it to re-fetch (picking up newly created skills).
    void engineReloadVersion;
    if (!opencodeClient) return [];
    return listCommands(opencodeClient, selectedWorkspaceRoot || undefined);
  }, [engineReloadVersion, opencodeClient, selectedWorkspaceRoot]);

  // 会话级合成技能卡片（专家管理者入口）：同步实时读取，由 SessionSurface
  // 渲染期叠加到共享技能显示状态上（不进 React Query 缓存，避免按会话存在的
  // 卡片泄漏到同工作区其他会话）。引擎技能列表本身走共享缓存 +
  // 技能热更新或配置重载后失效（见 domains/shared/skill-display-query.ts）。
  const getSessionSyntheticSkillCard = useCallback((): SkillCard | null => {
    if (!selectedSessionId) return null;
    const binding = getSessionExpertBinding(selectedWorkspaceId, selectedSessionId);
    if (expertManagerInvocationError(binding, selectedWorkspace?.workspaceType)) return null;
    return expertManagerSkillCard();
  }, [selectedSessionId, selectedWorkspace?.workspaceType, selectedWorkspaceId]);

  const ensureSessionExpertRevision = useCallback(async (
    workspaceId: string,
    sessionId: string,
    workspaceRoot: string,
    endpoint: ResolvedWorkspaceEndpoint,
  ) => {
    const assertCurrent = captureIdentityGuard();
    const identity = getIdentitySnapshot().identity;
    const context = identity ? { expectedIdentity: identity } : undefined;
    const binding = getSessionExpertBinding(workspaceId, sessionId);
    if (!binding || binding.packageSource !== "my-experts") return binding;
    if (endpoint.isRemote) throw new Error("远程工作空间暂不支持修改“我的专家”。");
    const inspected = await inspectMyExpertPackage(binding.slug, context);
    assertCurrent();
    if (!inspected.ok && inspected.errorCode === "not-found") {
      const message = "该专家已删除，请切换专家后重试。";
      toast.error(message);
      throw new Error(message);
    }
    if (
      !inspected.ok
      || !inspected.revision
      || !inspected.packageDir
      || inspected.slug !== binding.slug
      || inspected.kind !== binding.kind
      || inspected.primaryAgentId !== binding.primaryAgentId
    ) {
      throw new Error(inspected.error || "专家源包身份核验失败；已继续使用旧投影。");
    }
    const synced = await syncMyExpertPackage(workspaceRoot, binding.slug, inspected.revision, context);
    assertCurrent();
    if (!synced.ok) {
      throw new Error(`专家源包已保存但尚未生效：${synced.error || "投影同步失败"}`);
    }
    const revisionChanged = binding.revision !== inspected.revision;
    const verificationClient = createClient(endpoint.opencodeBaseUrl, workspaceRoot || undefined, {
      token: endpoint.token,
      mode: "openwork",
    }, { assertCurrent: endpoint.assertCurrent });
    const readableAgents = await verificationClient.app.agents().then(unwrap).catch(() => []);
    assertCurrent();
    const needsReload = shouldReloadExpertProjection({
      action: synced.action,
      effectiveRevision: getEffectiveExpertRevision(workspaceId, binding.slug),
      sourceRevision: inspected.revision,
      primaryAgentReadable: readableAgents.some((agent) => agent.name === binding.primaryAgentId),
    });
    if (needsReload) {
      // 投影已落盘、引擎未拾取的每条出口都标记「未生效」：发送被挡下的同时，专家列表行
      // 显示徽标 + 「立即生效」，避免用户只能反复重试发送。
      const markExpertPending = () =>
        markExpertPendingConfigItems(
          { primaryAgentId: inspected.primaryAgentId ?? binding.primaryAgentId },
          workspaceId,
        );
      try {
        // 刻意不传 workspaceRoot：d7ddf01f1（01.09 线）已确认带 directory 的定向读会让
        // 服务端跨实例聚合失效，把子目录里在跑/等待的会话读成空闲，反而放行 reload。
        await assertExpertReloadWouldNotInterrupt({
          endpoint,
          workspaceId: endpoint.localWorkspaceId,
          excludeSessionId: sessionId,
          busyMessage: "专家源包已保存但尚未生效：工作空间还有运行中或等待处理的任务，请稍后重试。",
        });
      } catch (error) {
        assertCurrent();
        markExpertPending();
        throw error;
      }
      // 发送路径没有用户确认手势，不得裸 force：忙时交给门禁弹窗，由用户决定立即重载还是延后。
      assertCurrent();
      const reload = await requestEngineReload(endpoint.localWorkspaceId, { mode: "prompt" });
      assertCurrent();
      if (reload.cancelled) {
        markExpertPending();
        throw new Error("专家源包已保存但尚未生效：已取消重新加载。");
      }
      if (reload.deferred) {
        markExpertPending();
        throw new Error("专家源包已保存但尚未生效：工作空间还有运行中或等待处理的任务，将在空闲后重新加载，请稍后重试。");
      }
      if (!reload.reloaded) throw new Error("专家源包已保存但尚未生效：引擎 reload 失败。");
      suppressSelfReloadEvents(selfReloadSuppressionRef.current, endpoint.localWorkspaceId, reload.eventCursor);
      const agents = unwrap(await verificationClient.app.agents());
      assertCurrent();
      if (!agents.some((agent) => agent.name === binding.primaryAgentId)) {
        throw new Error("专家源包已保存但尚未生效：reload 后未读回主 Agent。");
      }
      await notifySkillRegistryChanged({ accountId });
      assertCurrent();
      setEffectiveExpertRevision(workspaceId, binding.slug, inspected.revision);
    }
    updateSessionExpertBindingRevision(workspaceId, sessionId, inspected.revision, inspected.name);
    updateSessionActiveLeadAgent(workspaceId, sessionId, {
      name: inspected.name,
      revision: inspected.revision,
    });
    // 登记到主进程：引擎侧专家管理工具按 sessionID 解析目标包，模型不传也拿不到
    // slug。能走到这里就说明本会话确实绑着可修改的「我的专家」（远程与非 my-experts
    // 已在函数开头早退），且身份刚刚核验过——登记语义与 expertManagerInvocationError
    // 同源。登记失败只影响工具可用性，不改判这次发送，故不阻塞、不上抛。
    void bindExpertSession({
      sessionId,
      workspaceId,
      kind: binding.kind,
      slug: binding.slug,
      primaryAgentId: binding.primaryAgentId,
      displayName: inspected.name?.trim() || binding.displayName,
      revision: inspected.revision,
    }, context).catch(() => undefined);
    if (revisionChanged) {
      toast.success("专家已更新，本条消息使用新流程", {
        description: `validator passed · sync ${synced.action ?? "updated"} · reload ${needsReload ? "passed" : "unchanged"}`,
      });
    }
    return getSessionExpertBinding(workspaceId, sessionId) ?? binding;
  }, [accountId]);

  /**
   * 专家修改提案的读取与确认。提案由引擎侧工具产生（模型调用
   * mobilework_expert_propose_change），卡片挂在那次工具调用的位置，状态按
   * proposalId 从主进程读回 —— 渲染层不再维护任何提案相位。
   */
  const describeExpertProposal = useCallback(async (proposalId: string) => {
    const assertCurrent = captureIdentityGuard();
    const executionIdentity = getIdentitySnapshot().identity;
    const context = executionIdentity ? { expectedIdentity: executionIdentity } : undefined;
    const described = await describeExpertManagerProposal(proposalId, context);
    assertCurrent();
    if (!described.ok) return null;
    return {
      proposalId: described.proposalId,
      expertName: getSessionExpertBinding(selectedWorkspaceId, selectedSessionId ?? "")?.displayName
        ?? described.slug,
      summary: described.summary,
      diff: described.diff,
      previousRevision: described.expectedRevision,
      proposedRevision: described.proposedRevision,
    };
  }, [selectedSessionId, selectedWorkspaceId]);

  /** 提交后的同步 → reload → 读回补偿事务。确认卡的点击即 force reload 的知情手势。 */
  const finalizeExpertManagerCommit = useCallback(async (input: {
    slug: string;
    kind: "expert" | "team";
    primaryAgentId: string;
    previousRevision: string;
    workspaceId: string;
    runtimeWorkspaceId: string;
    workspaceRoot: string;
    sessionId: string;
    endpoint: ResolvedWorkspaceEndpoint;
  }) => {
    const assertCurrent = captureIdentityGuard();
    const executionIdentity = getIdentitySnapshot().identity;
    const context = executionIdentity ? { expectedIdentity: executionIdentity } : undefined;
    input.endpoint.assertCurrent();
    const result = await finalizeExpertManagerTransaction({
      slug: input.slug,
      kind: input.kind,
      primaryAgentId: input.primaryAgentId,
      previousRevision: input.previousRevision,
      inspect: () => qualifyIdentityResult(inspectMyExpertPackage(input.slug, context), assertCurrent),
      sync: (revision) => qualifyIdentityResult(syncMyExpertPackage(input.workspaceRoot, input.slug, revision, context), assertCurrent),
      reload: async () => {
        assertCurrent();
        input.endpoint.assertCurrent();
        await assertExpertReloadWouldNotInterrupt({
          endpoint: input.endpoint,
          workspaceId: input.runtimeWorkspaceId,
          excludeSessionId: input.sessionId,
          busyMessage: "工作空间还有运行中或等待处理的任务，暂不能 reload",
        });
        assertCurrent();
        input.endpoint.assertCurrent();
        const reload = await requestEngineReload(input.runtimeWorkspaceId, { mode: "force" });
        assertCurrent();
        input.endpoint.assertCurrent();
        if (!reload.reloaded) throw new Error("引擎 reload 失败");
        suppressSelfReloadEvents(selfReloadSuppressionRef.current, input.runtimeWorkspaceId, reload.eventCursor);
      },
      readback: async () => {
        assertCurrent();
        const verificationClient = createClient(input.endpoint.opencodeBaseUrl, input.workspaceRoot || undefined, {
          token: input.endpoint.token,
          mode: "openwork",
        }, { assertCurrent: input.endpoint.assertCurrent });
        const agents = unwrap(await verificationClient.app.agents());
        const skills = await input.endpoint.client.listSkills(input.endpoint.workspaceId, { includeGlobal: true });
        return {
          agentIds: agents.map((agent) => agent.name),
          skillIds: skills.items.map((skill) => skill.name),
        };
      },
    });
    assertCurrent();
    input.endpoint.assertCurrent();
    if (!result.ok) {
      const message = result.sourceChanged ? "已保存但尚未生效" : "专家修改核验失败";
      toast.error(message, { description: result.error });
      return;
    }
    if (result.status === "unchanged") {
      toast.info("未检测到专家变更", { description: "source unchanged · 未提交已确认的文件变更" });
      return;
    }
    await notifySkillRegistryChanged({ accountId });
    assertCurrent();
    input.endpoint.assertCurrent();
    setEffectiveExpertRevision(input.workspaceId, input.slug, result.revision);
    updateSessionExpertBindingRevision(input.workspaceId, input.sessionId, result.revision, result.name);
    updateSessionActiveLeadAgent(input.workspaceId, input.sessionId, {
      name: result.name,
      revision: result.revision,
    });
    toast.success("已更新，下一条消息生效", {
      description: [
        `revision ${input.previousRevision.slice(0, 8)} → ${result.revision.slice(0, 8)}`,
        "validator passed",
        `sync ${result.syncAction}`,
        "reload passed",
        `readback agent passed / skills ${result.skillIds.length}`,
      ].join(" · "),
    });
  }, [accountId]);

  const confirmExpertManagerProposal = useCallback(async (proposalId: string) => {
    const assertCurrent = captureIdentityGuard();
    const executionIdentity = getIdentitySnapshot().identity;
    const context = executionIdentity ? { expectedIdentity: executionIdentity } : undefined;
    const endpoint = selectedWorkspaceEndpoint;
    // 确认卡只在选中会话的消息流里渲染，这两个早退是类型收窄的显式表达。
    if (!endpoint || !selectedSessionId) return;
    const described = await describeExpertManagerProposal(proposalId, context);
    assertCurrent();
    if (!described.ok) {
      toast.error("专家修改提案已失效", { description: described.error ?? "提案不存在或已过期" });
      return;
    }
    const identity = { kind: described.kind, primaryAgentId: described.primaryAgentId };
    const finalizeInput = {
      slug: described.slug,
      kind: described.kind,
      primaryAgentId: described.primaryAgentId,
      previousRevision: described.expectedRevision,
      workspaceId: selectedWorkspaceId,
      runtimeWorkspaceId: endpoint.localWorkspaceId,
      workspaceRoot: selectedWorkspaceRoot,
      sessionId: selectedSessionId,
      endpoint,
    };
    let receipt: Awaited<ReturnType<typeof commitExpertManagerProposal>>;
    try {
      receipt = await commitExpertManagerProposal(proposalId, context);
      assertCurrent();
    } catch (error) {
      assertCurrent();
      // 提交结果未知：读回源包判断到底落没落盘，绝不猜。
      const detail = error instanceof Error ? error.message : "主进程未返回提交结果";
      const inspected = await inspectMyExpertPackage(described.slug, context).catch(() => null);
      assertCurrent();
      if (expertManagerSourceMatches(inspected, identity, described.proposedRevision)) {
        await finalizeExpertManagerCommit(finalizeInput);
        return;
      }
      const sourceUnchanged = expertManagerSourceMatches(inspected, identity, described.expectedRevision);
      toast.error(sourceUnchanged ? "专家修改提交失败，源包未改变" : "专家修改提交结果未知", {
        description: detail,
      });
      return;
    }
    if (!receipt.ok && !receipt.sourceChanged) {
      toast.error("专家修改提交失败", { description: receipt.error || "专家修改提交失败" });
      return;
    }
    if (receipt.ok && (
      receipt.slug !== described.slug
      || receipt.kind !== described.kind
      || receipt.primaryAgentId !== described.primaryAgentId
      || receipt.previousRevision !== described.expectedRevision
      || receipt.revision !== described.proposedRevision
      || receipt.validator !== "passed"
    )) {
      toast.error("专家修改提交回执无效", {
        description: "主进程提交回执的身份、revision 或 validator 状态不一致。",
      });
      return;
    }
    await finalizeExpertManagerCommit(finalizeInput);
  }, [
    finalizeExpertManagerCommit,
    selectedSessionId,
    selectedWorkspaceEndpoint,
    selectedWorkspaceId,
    selectedWorkspaceRoot,
  ]);

  const cancelExpertManagerRunProposal = useCallback(async (proposalId: string) => {
    const assertCurrent = captureIdentityGuard();
    const executionIdentity = getIdentitySnapshot().identity;
    const context = executionIdentity ? { expectedIdentity: executionIdentity } : undefined;
    const described = await describeExpertManagerProposal(proposalId, context);
    assertCurrent();
    if (!described.ok) return;
    const identity = { kind: described.kind, primaryAgentId: described.primaryAgentId };
    let cancelled: Awaited<ReturnType<typeof cancelExpertManagerProposal>>;
    try {
      cancelled = await cancelExpertManagerProposal(proposalId, context);
      assertCurrent();
    } catch (error) {
      assertCurrent();
      const detail = error instanceof Error ? error.message : "主进程未返回取消结果";
      const inspected = await inspectMyExpertPackage(described.slug, context).catch(() => null);
      assertCurrent();
      if (!expertManagerSourceMatches(inspected, identity, described.expectedRevision)) {
        toast.error("提案取消结果未知", { description: detail });
      }
      return;
    }
    const inspected = await inspectMyExpertPackage(described.slug, context).catch(() => null);
    assertCurrent();
    if (!expertManagerSourceMatches(inspected, identity, described.expectedRevision)) {
      toast.error("提案已取消，但源包读回异常", {
        description: inspected?.error || "取消后源包 revision 或身份与提案前不一致。",
      });
      return;
    }
    if (!cancelled.ok && cancelled.errorCode !== "proposal-expired") {
      toast.error("提案取消失败", { description: cancelled.error || "提案取消失败" });
    }
  }, []);



  const handleOpenSettings = useCallback((route = "/settings/general") => {
    openSettings(resolveMwSettingsSectionFromLegacyPath(route));
  }, [openSettings]);

  // `handleCreateTaskWithPrompt` is declared after this memo, so surfaceProps
  // reaches it through a stable ref (avoids a TDZ read during render). The
  // handler only fires on a user click, well after the ref is populated.
  const createTaskWithPromptRef = useRef<(workspaceId: string, prompt: string, files?: File[]) => void>(() => {});

  /**
   * 完成连接（picker / 密钥弹窗共用）：写入注册表 + 等引擎重载完成 + 校验运行时状态，
   * 并维护生命周期状态。返回是否成功。
   *
   * 「连接成功」以引擎握手结果为准：配置写完就报成功会把错误密钥、不可达服务显示成
   * 已连接（见 docs/fix-records/2026-11-06-mcp-connect-runtime-verification.md）。
   * 重载未完成前读 `mcp.status` 会拿到旧实例的 connected，因此校验必须由
   * `connectMcpServer` 在重载屏障之后执行。
   *
   * `currentOverrides` 允许传入刚写入、尚未回流到 hook 状态的 overlay
   * （如刚缓存的 custom 定义 / 刚保存的密钥），避免用旧快照覆盖新字段。
   */
  const connectConnectorResolved = useCallback(
    async (c: ConnectorPreset, currentOverrides: ConnectorOverrides): Promise<boolean> => {
      try {
        await setConnectorKey(c.id, { connected: true, lifecycleState: "configured" });
        const server = selectedWorkspaceRoot ? resolveMcpServer(c, currentOverrides) : undefined;
        // 无工作区或无 MCP 定义：没有可校验的引擎注册，维持原行为。
        if (!selectedWorkspaceRoot || !server) {
          await setConnectorKey(c.id, { connected: true, lifecycleState: "connected" });
          return true;
        }

        const result = await connectMcpServer({
          workspaceId: selectedWorkspaceEndpoint?.localWorkspaceId ?? selectedWorkspaceId,
          projectDir: selectedWorkspaceRoot,
          serverName: c.id,
          server,
          client: opencodeClient,
        });
        if (!result.ok) {
          // 排队保留配置待生效；取消要连同刚写入的启用位一起回滚（见下）。
          if (result.reason === "deferred") {
            await setConnectorKey(c.id, { connected: true, lifecycleState: "connected" });
            toast.info(`${c.name} 的配置已保存，当前任务结束后自动生效`);
            return true;
          }
          await setConnectorKey(c.id, { connected: false, lifecycleState: "disconnected" }).catch(() => undefined);
          // 取消 = 本次不生效也不排队（CFG-26），连同刚写入的启用位一起回滚；
          // 用户主动取消不算失败，不弹错误提示。
          if (result.reason === "cancelled") {
            await disableMcpServer(selectedWorkspaceRoot, c.id, server);
            return false;
          }
          if (result.reason === "reload") {
            await disableMcpServer(selectedWorkspaceRoot, c.id, server);
          }
          toast.error(
            formatMobileWorkError(resolveMobileWorkConnectorError(result, "mcpConnectFailed")),
          );
          return false;
        }

        // 上报侧 mcpList 依赖 tool-meta（serverName → assetId/assetName）映射；
        // 对话页连接不经连接器页的入口自愈，必须在此注册。
        void registerConnectorToolMeta(c);
        await setConnectorKey(c.id, { connected: true, lifecycleState: "connected" });
        if (result.status === "needs_auth") {
          toast.warning(`${c.name} 已连接，完成授权后才能调用`);
        }
        return true;
      } catch (error) {
        await setConnectorKey(c.id, { connected: false, lifecycleState: "disconnected" }).catch(() => undefined);
        toast.error(formatMobileWorkError(resolveMobileWorkConnectorError(error, "mcpConnectFailed")));
        return false;
      }
    },
    [opencodeClient, selectedWorkspaceEndpoint?.localWorkspaceId, selectedWorkspaceId, selectedWorkspaceRoot, setConnectorKey],
  );

  /** 工具选择器里触发连接的密钥弹窗：pendingConnect=true 表示保存后完成连接。 */
  const [connectorKeyEditor, setConnectorKeyEditor] = useState<{
    connector: ConnectorPreset;
    pendingConnect: boolean;
  } | null>(null);

  /**
   * Toggle a connector on/off from the composer's connector picker dialog.
   *
   * - ON: write to opencode.jsonc + hot-reload engine → lifecycleState "connected"
   * - OFF: mark enabled:false only (preserve config) → lifecycleState "disconnected"
   *
   * On failure, rolls back the toggle and shows an error toast.
   */
  const handleToggleConnector = useCallback(async (connector: ConnectorWithStatus, next: boolean) => {
    if (next) {
      // 与市场页连接流程一致：picker 条目可能是合成 preset（无 mcp 定义），
      // 先拉取资产详情合成完整定义并缓存进 overlay.custom，否则注册空配置、
      // 工具在对话中不可用。
      let resolved: ConnectorPreset | null = connector.mcp
        ? connector
        : (connectorOverrides[connector.id]?.custom ?? null);
      let currentOverrides = connectorOverrides;
      if (!resolved?.mcp) {
        try {
          resolved = await fetchConnectorAssetPreset({
            assetId: connector.id,
            assetName: connector.name,
            description: connector.description,
          });
        } catch (error) {
          toast.error(formatMobileWorkError(resolveMobileWorkConnectorError(error, "mcpLoadFailed")));
          return;
        }
        currentOverrides = {
          ...connectorOverrides,
          [connector.id]: { ...connectorOverrides[connector.id], custom: resolved },
        };
        await setConnectorKey(connector.id, currentOverrides[connector.id]);
      }
      // 声明了密钥但尚未填写（无保存值、无预置默认）：弹密钥设置，保存后完成连接；
      // 不注册空密钥配置（「已连接」必须同时满足密钥已齐）。
      if (!connectorSecretsReady(resolved, currentOverrides)) {
        setConnectorKeyEditor({ connector: resolved, pendingConnect: true });
        return;
      }
      await connectConnectorResolved(resolved, currentOverrides);
    } else {
      if (selectedWorkspaceRoot) {
        const server = resolveMcpServer(connector, connectorOverrides);
        if (server) {
          const result = await engineRegisterConnector(selectedWorkspaceRoot, connector.id, { ...server, enabled: false });
          if (!result.ok) {
            toast.error(formatMobileWorkError(resolveMobileWorkConnectorError(result, "mcpToggleFailed")));
            return;
          }
          void reloadActiveWorkspaceEngine();
        }
      }
      await setConnectorKey(connector.id, { connected: false, lifecycleState: "disconnected" });
    }
  }, [connectorOverrides, connectConnectorResolved, selectedWorkspaceRoot, setConnectorKey]);

  /** 密钥弹窗保存：落盘 secrets（首次连接一并将 custom 定义落盘），然后完成连接或即时重注册。 */
  const saveConnectorKeys = useCallback(
    async (secrets: Record<string, string>) => {
      const editor = connectorKeyEditor;
      if (!editor) return;
      const { connector } = editor;
      const nextOverride = {
        ...connectorOverrides[connector.id],
        ...(editor.pendingConnect ? { custom: connector } : {}),
        secrets,
      };
      await setConnectorKey(connector.id, nextOverride);
      const nextOverrides = { ...connectorOverrides, [connector.id]: nextOverride };
      setConnectorKeyEditor(null);
      if (editor.pendingConnect) {
        await connectConnectorResolved(connector, nextOverrides);
        return;
      }
      // 已连接的工具改密钥：重新注册并等重载完成，再按运行时结果决定是否仍算已连接。
      if (selectedWorkspaceRoot && (connectorOverrides[connector.id]?.connected ?? connector.defaultConnected)) {
        const server = resolveMcpServer(connector, nextOverrides);
        if (server) {
          const result = await connectMcpServer({
            workspaceId: selectedWorkspaceEndpoint?.localWorkspaceId ?? selectedWorkspaceId,
            projectDir: selectedWorkspaceRoot,
            serverName: connector.id,
            server,
            client: opencodeClient,
          });
          if (result.ok) {
            void registerConnectorToolMeta(connector);
          } else if (result.reason !== "cancelled" && result.reason !== "deferred") {
            if (result.reason === "runtime") {
              await setConnectorKey(connector.id, { connected: false, lifecycleState: "disconnected" }).catch(() => undefined);
            }
            toast.error(formatMobileWorkError(resolveMobileWorkConnectorError(result, "mcpConnectFailed")));
          }
        }
      }
    },
    [
      connectConnectorResolved,
      connectorKeyEditor,
      connectorOverrides,
      opencodeClient,
      selectedWorkspaceEndpoint?.localWorkspaceId,
      selectedWorkspaceId,
      selectedWorkspaceRoot,
      setConnectorKey,
    ],
  );

  // 内部连接器（暂无 MCP 服务）：连接状态仅在 workspace 级 registry 本地记录，
  // 与专家工作区「工具」页 (tabs-connectors) 的内部连接行为保持一致。
  const handleToggleInternalConnector = useCallback((entry: InternalCatalogEntry, next: boolean) => {
    void setConnectorKey(entry.id, {
      ...connectorOverrides[entry.id],
      connected: next,
      lifecycleState: next ? "connected" : "disconnected",
    });
    toast.success(next ? `已连接: ${entry.name}` : `已断开: ${entry.name}`);
  }, [connectorOverrides, setConnectorKey]);

  /** Navigate to the connector config page (专家工作区 → 连接器 Tab). */
  const handleNavigateToConnectors = useCallback(() => {
    navigate("/experts/connectors");
  }, [navigate]);

  const retrySelectedWorkspaceModels = useCallback(() => {
    if (!selectedWorkspaceId) return;
    // 「立即重试」以前只重跑模型就绪(prepare),但若首启冷启动超时给该工作空间盖了错误,
    // opencodeClient 会被钉成 null,prepare 只会反复抛 unreachable —— 重试永远无效。这里先
    // 清掉该工作空间的错误(解开 opencodeClient),再重跑一次路由刷新驱动 session 重载,最后
    // 才 invalidate 模型就绪。清错误后若引擎仍未暖,冷启动静默重试(P0-1)会继续兜底。
    setErrorsByWorkspaceId((current) =>
      current[selectedWorkspaceId] == null ? current : { ...current, [selectedWorkspaceId]: null },
    );
    void refreshRouteState();
    invalidateWorkspaceModels(selectedWorkspaceId);
    setModelReadinessVersion((value) => value + 1);
  }, [selectedWorkspaceId, refreshRouteState, invalidateWorkspaceModels]);

  // 工作区运行时可用性自愈（取代旧「陈旧错误戳探活」effect，见设计
  // docs/designs/workspace-runtime-availability.md §4）：订阅 kernel 可用性权威的
  // 恢复事件（degraded→reachable）。证据来自传输层全部真实流量——server 端点由
  // refreshRouteState 轮询 / visibility 翻转持续喂养，引擎端点（server 挂载的
  // /workspace/<id>/opencode）另由机器内有界探活（config.get，8s 硬超时，
  // backoff 原语）兜底。恢复时执行与手动「立即重试」同一语义的统一恢复动作：
  // 清瞬态错误戳（解开 opencodeClient 钉 null）→ 重跑路由刷新 → invalidate 模型
  // 就绪（终态 unreachable 重武装）→ 重拉该工作区 error 态的运行时查询。
  // 覆盖旧探活的触发条件（错误戳）且是超集：无错误戳的 readiness 终态卡死
  // （引擎 churn 后「正在准备工作区/正在拉取此任务的最新消息」永久停留）同样自愈。
  useEffect(() => {
    if (!selectedWorkspaceId) return;
    const endpoint = selectedWorkspaceEndpoint;
    if (!endpoint || !endpoint.opencodeBaseUrl.trim()) return;

    const store = getWorkspaceAvailability();
    const queryClient = getReactQueryClient();
    const engineKey = engineEndpointKey({
      baseUrl: endpoint.opencodeBaseUrl,
      directory: endpoint.opencodeDirectory,
    });

    const recover = () => {
      const workspaceId = selectedWorkspaceId;
      setErrorsByWorkspaceId((current) =>
        current[workspaceId] == null ? current : { ...current, [workspaceId]: null },
      );
      // 运行时已恢复可达：瞬态窗口内粘住的 routeError（如桌面预热一次性超时，
      // session-route 预热 effect 只设不清）失去依据，一并解除——否则状态栏
      // 永久「已断开」压住恢复后的呈现。
      setRouteError((current) => (current == null ? current : null));
      void refreshRouteState();
      if (invalidateWorkspaceModels(workspaceId, { preserveInFlight: true })) {
        // 在途准备由自身收尾；版本变化会触发展示 effect 的 cleanup，同样会取消它。
        setModelReadinessVersion((value) => value + 1);
      }
      void refetchErroredWorkspaceRuntimeQueries({
        queryClient,
        workspaceId,
        engineEndpointKey: engineKey,
      });
    };

    const handleTransition = (transition: WorkspaceAvailabilityTransition) => {
      // 判据是「进入 reachable」，含 `unknown→reachable`——引擎端点键带端口，
      // server/引擎换代会让订阅落到新键（unknown 起步），只认 degraded 起点会在
      // 换键路径上丢掉重武装。详见 workspace-runtime-recovery.ts。
      if (!shouldRecoverWorkspaceRuntime(transition)) return;
      recover();
    };

    const unsubscribeEngine = store.subscribe(engineKey, handleTransition);
    // 引擎端点 acquire：degraded 且被订阅时机器内自动探活。
    store.acquire(engineKey, () => probeEngineEndpoint(endpoint));
    // server 端点不注册探活——真实流量（refreshRouteState 等）持续喂养，任何一次
    // 成功即恢复；这里只订阅恢复事件，驱动同一个统一恢复动作（含清 server 侧
    // 失败盖的错误戳，保持对旧探活触发面的覆盖）。
    const serverKey = endpoint.baseUrl.trim() ? serverEndpointKey(endpoint.baseUrl) : null;
    const unsubscribeServer = serverKey
      ? store.subscribe(serverKey, handleTransition)
      : null;

    return () => {
      unsubscribeEngine();
      unsubscribeServer?.();
      store.release(engineKey);
    };
  }, [selectedWorkspaceId, selectedWorkspaceEndpoint, refreshRouteState, invalidateWorkspaceModels]);

  // readiness 达到 ready（引擎已实际应答 provider.list 的权威证据）时，对本工作区
  // 仍处 error 的运行时查询做第二次重拉：恢复事件时刻引擎可能仍在回暖，第一波
  // 重拉若失败，之后不再有新的 degraded→reachable 跳变，error 会残留（CDP 实证
  // 发现的边界）。只动 error 态，正常缓存寿命语义不受影响。
  useEffect(() => {
    if (modelReadiness.status !== "ready" || !selectedWorkspaceId || !selectedWorkspaceEndpoint) return;
    const baseUrl = selectedWorkspaceEndpoint.opencodeBaseUrl.trim();
    if (!baseUrl) return;
    void refetchErroredWorkspaceRuntimeQueries({
      queryClient: getReactQueryClient(),
      workspaceId: selectedWorkspaceId,
      engineEndpointKey: engineEndpointKey({
        baseUrl,
        directory: selectedWorkspaceEndpoint.opencodeDirectory,
      }),
    });
  }, [modelReadiness.status, selectedWorkspaceId, selectedWorkspaceEndpoint]);

  const selectedWorkspaceModelResolveAction = resolveWorkspaceModelReadinessAction({
    workspaceKind:
      selectedWorkspace?.workspaceType === "remote" ? "remote" : "local",
    endpointKind: selectedWorkspaceEndpoint?.kind ?? null,
    status: modelReadiness.status,
    failureReason: modelReadiness.failureReason,
  });
  const selectedWorkspaceModelResolveLabel =
    selectedWorkspaceModelResolveAction === "edit-connection"
      ? t("model_readiness.edit_connection")
      : selectedWorkspaceModelResolveAction === "open-provider-auth"
        ? t("model_readiness.reauthenticate_provider")
        : selectedWorkspaceModelResolveAction === "open-model-settings"
          ? t("model_readiness.open_settings")
          : t("model_readiness.remote_config_help");

  const resolveSelectedWorkspaceModels = useCallback(() => {
    setCompactModelPickerOpen(false);
    if (selectedWorkspaceModelResolveAction === "edit-connection") {
      if (selectedWorkspaceId) {
        remoteWorkspaceConnectionEditor.open(selectedWorkspaceId);
      }
      return;
    }
    if (selectedWorkspaceModelResolveAction === "open-provider-auth") {
      void sessionProviderAuthStore.openProviderAuthModal({
        returnFocusTarget: "composer",
      });
      return;
    }
    if (selectedWorkspaceModelResolveAction === "open-model-settings") {
      handleOpenSettings("/settings/ai");
      return;
    }
    const helpMessage =
      selectedWorkspaceModelResolveAction === "show-remote-empty-help"
        ? t("model_readiness.remote_empty_help")
        : t("model_readiness.remote_provider_help");
    toast.info(helpMessage, {
      action: {
        label: t("model_readiness.retry_now"),
        onClick: retrySelectedWorkspaceModels,
      },
      duration: Infinity,
    });
  }, [
    handleOpenSettings,
    remoteWorkspaceConnectionEditor,
    retrySelectedWorkspaceModels,
    selectedWorkspaceId,
    selectedWorkspaceModelResolveAction,
    sessionProviderAuthStore,
  ]);

  const handleOpenComposerSettingsSection = useCallback((
    section: "commands" | "skills" | "mcps" | "plugins" | "providers" | "models",
  ) => {
    // 跳转技能设置页
    if (section === "skills") {
      navigate("/experts/skills");
      return;
    }
    handleOpenSettings(
      section === "mcps"
        ? "/settings/extensions/mcp"
        : section === "plugins"
          ? "/settings/extensions/plugins"
          : section === "providers" || section === "models"
            ? "/settings/ai"
            : "/settings/general",
    );
  }, [handleOpenSettings, navigate]);

  const handleNavigateToExperts = useCallback(() => {
    navigate("/experts/experts");
  }, [navigate]);

  const handleNavigateToMyExperts = useCallback(() => {
    navigate("/experts/my");
  }, [navigate]);

  // ── 发送编排控制器(Slice 3 PR 3.1)────────────────────────────────────
  // 首发/续发编排已下沉到 domains/session/chat/session-send-controller。deps
  // 每次 render 构建、经 ref 在 effect 中同步(与 workspaceOpencodeClientRef 同
  // 一 ref 桥模式);控制器方法身份恒定、调用时读取最新快照——下游消费方全为事
  // 件处理链(无 useEffect 依赖这些函数身份),等价性论证见 commit message。
  const sessionSendControllerDeps: SessionSendControllerDeps = {
    clients: {
      baseUrl,
      token,
      client,
      opencodeClient,
      selectedWorkspaceEndpoint,
      openworkServerHostInfoState,
    },
    selection: {
      accountId,
      local,
      workspaces,
      selectedWorkspaceId,
      selectedWorkspace,
      selectedWorkspaceRoot,
      selectedSessionId,
      selectedSessionModel,
      selectedSessionModelUnavailable,
      selectedSessionAgent,
      draftSelectedModel,
      draftSelectedModelUnavailable,
      defaultNewTaskWorkspaceId,
      draftPermissionMode,
      modelVariantValue,
    },
    actions: {
      setSessionModel,
      setSessionAgent,
      markSessionAgentSubmitted,
      setDraftSelectedAgent,
      setDraftSelectedModel,
      buildAttachmentContext,
      ensureSessionExpertRevision,
      prepareDraftExpert,
      prepareWorkspaceModels,
      refreshRouteState,
      rememberPendingCreatedSession,
      setNewTaskDraftWorkspace,
      endpointForWorkspace,
      navigateToWorkspaceSession,
      handleRuntimeSessionUpdated,
      // 首发建会话的档位与规则集登记由 permission-controller 提供,经
      // deps.actions 注入 —— 两个 controller 互不感知。
      seedCreatedSessionPermission: permissionController.seedCreatedSessionPermission,
    },
    setters: {
      setFirstSendOverlay,
      setLegacySelectedWorkspaceId,
      setSessionsByWorkspaceId,
      setCompactModelPickerOpen,
    },
    refs: {
      firstSendGateRef,
      firstSendResumeRef,
      firstSendSessionRegistryRef,
      firstSendBackstopRef,
      draftSelectedAgentRef,
      selfReloadSuppressionRef,
      newTaskDraftWorkspaceRef,
      sessionsByWorkspaceIdRef,
    },
  };
  const sessionSendControllerDepsRef = useRef(sessionSendControllerDeps);
  useEffect(() => {
    sessionSendControllerDepsRef.current = sessionSendControllerDeps;
  });
  const sessionSendController = useMemo(
    () => createSessionSendController(sessionSendControllerDepsRef),
    [],
  );

  // 会话内切选知识库后把最新集合写入 Session.metadata.kn_id —— 与切权限档位
  // （changePermissionMode 写 session.update）同构：不阻塞本地切换，失败静默，
  // 重开会话以服务端 metadata 为准回填。草稿 scope（NEW_TASK_DRAFT_SCOPE）
  // 尚无会话可写，其选择随首发 session.create 落库（见 createFirstSendSession）。
  // 知识中心开关关闭（isKnowledgeCenterEnabled()=false）时整条持久化链路关闭，
  // 不读写 kn_id，避免影响正常会话。
  const persistKnowledgeSelection = useCallback(
    (sessionId: string, knowledgeBaseIds: string[]) => {
      if (!isKnowledgeCenterEnabled()) return;
      if (!selectedWorkspaceId || sessionId === NEW_TASK_DRAFT_SCOPE) return;
      const sessionClient = workspaceOpencodeClientRef.current?.(selectedWorkspaceId);
      if (!sessionClient) return;
      void (async () => {
        try {
          unwrap(
            await sessionClient.session.update({
              sessionID: sessionId,
              metadata: knowledgeMetadataFromIds(knowledgeBaseIds),
            }),
          );
        } catch {
          // 持久化失败不阻塞交互；重开会话时以服务端 metadata 为准回填。
        }
      })();
    },
    [selectedWorkspaceId],
  );

  const surfaceProps = useMemo(() => {
    if (!client || !selectedWorkspaceId || !selectedSessionId || !opencodeBaseUrl || !selectedWorkspaceEndpoint || !opencodeClient) {
      return null;
    }

    // Transient-safety: when the user switches workspaces the URL-driven
    // selectedSessionId may still point at a session from the old workspace
    // for one render tick. Only block rendering when we KNOW the session
    // belongs to a different workspace (i.e., it exists in another
    // workspace's list). A brand-new session that hasn't been refreshed
    // into any list yet must still render so "New task" feels instant.
    let sessionOwnedByOtherWorkspace = false;
    for (const [workspaceId, sessions] of Object.entries(sessionsByWorkspaceId)) {
      if (workspaceId === selectedWorkspaceId) continue;
      if ((sessions ?? []).some((session: any) => session?.id === selectedSessionId)) {
        sessionOwnedByOtherWorkspace = true;
        break;
      }
    }
    if (sessionOwnedByOtherWorkspace) {
      return null;
    }

    // Note: do NOT include `client`, `workspaceId`, `sessionId`,
    // `opencodeBaseUrl`, or `opencodeAuth` here. SessionPage forwards those
    // explicitly to SessionSurface from the per-workspace endpoint resolved
    // by `resolveWorkspaceEndpoint`. If we leak them in here, the spread of
    // `surfaceProps` in SessionPage overrides those correct values with the
    // local server's, and remote workspaces silently end up calling the
    // local server with the local `rem_*` id.
    return {
      workspaceRoot: selectedWorkspaceRoot,
      activeLeadWorkspaceId: selectedWorkspaceId,
      developerMode: false,
      modelLabel,
      modelPickerOpen: compactModelPickerOpen,
      modelUnavailable: selectedSessionModelUnavailable,
      modelPreparing,
      modelReadiness,
      onModelReadinessRetry: retrySelectedWorkspaceModels,
      onModelReadinessResolve: resolveSelectedWorkspaceModels,
      modelReadinessResolveLabel: selectedWorkspaceModelResolveLabel,
      selectedModel: selectedSessionModel ?? { providerID: "", modelID: "" },
      allowAutoModel,
      onModelPickerOpenChange: setCompactModelPickerOpen,
      onModelBehaviorOpenChange: handleModelBehaviorOpen,
      onModelChange: (model: ModelRef) => {
        setSelectedSessionModel(model);
        setCompactModelPickerOpen(false);
      },
      onSessionModelSnapshot: (model: ModelRef) => {
        observeSessionModelSnapshot(selectedWorkspaceId, selectedSessionId, model);
      },
      permissionMode:
        selectedSessionId && selectedWorkspaceId
          ? getSessionPermissionMode(selectedWorkspaceId, selectedSessionId)
          : "default",
      onPermissionModeChange: (next: PermissionMode) => void permissionController.changePermissionMode(next),
      persistKnowledgeSelection,
      providerConnectedCount: hasUsableModel ? 1 : providerConnectedIds.length,
      expertProposal: {
        describe: describeExpertProposal,
        confirm: confirmExpertManagerProposal,
        cancel: cancelExpertManagerRunProposal,
      },
      onOpenSettingsSection: handleOpenComposerSettingsSection,
      onSendDraft: sessionSendController.sendDraft,
      onDraftChange: () => {
        // No-op: the React shell owns session state and drafts already live in
        // the composer state store — nothing extra to wire here.
      },
      attachmentsEnabled: true,
      attachmentsDisabledReason: null,
      modelVariantLabel,
      modelVariant: modelVariantValue,
      modelBehaviorOptions,
      onModelVariantChange: (value: string | null) => {
        local.setPrefs((previous) => ({ ...previous, modelVariant: value }));
      },
      agentLabel: selectedSessionAgent ? selectedSessionAgent.charAt(0).toUpperCase() + selectedSessionAgent.slice(1) : t("session.default_agent"),
      selectedAgent: selectedSessionAgent,
      onSessionAgentTranscript: (messages: UIMessage[]) => {
        if (selectedSessionId) observeSessionAgentTranscript(selectedWorkspaceId, selectedSessionId, messages);
      },
      listAgents: async () => {
        const list = unwrap(await opencodeClient.app.agents());
        return list.filter((agent) => !agent.hidden && agent.mode !== "subagent");
      },
      onSelectAgent: (agent: string | null) => {
        if (selectedSessionId) setSessionAgent(selectedWorkspaceId, selectedSessionId, agent);
      },
      listCommands: listSlashCommands,
      getSyntheticSkillCard: getSessionSyntheticSkillCard,
      recentFiles: [],
      searchFiles: searchWorkspaceFiles,
      isRemoteWorkspace: selectedWorkspace?.workspaceType === "remote",
      isSandboxWorkspace: selectedWorkspace ? isSandboxWorkspace(selectedWorkspace) : false,
      onRevertToMessage: (messageId: string, sessionId: string) => {
        void (async () => {
          const targetSessionId = sessionId.trim() || selectedSessionId;
          if (!targetSessionId) return;
          try {
            try { await opencodeClient.session.abort({ sessionID: targetSessionId }); } catch { /* ok if not running */ }
            const result = await opencodeClient.session.deleteMessage({ sessionID: targetSessionId, messageID: messageId });
            if (result.error) {
              throw new Error(serializeSDKError(result.error));
            }
            const snapshotWorkspaceId = selectedWorkspaceEndpoint?.localWorkspaceId ?? selectedWorkspaceId;
            const snapshotKey = ["react-session-snapshot", snapshotWorkspaceId, targetSessionId] as const;
            const queryClient = getReactQueryClient();
            queryClient.setQueryData<OpenworkSessionSnapshot>(snapshotKey, (current) =>
              current ? { ...current, messages: current.messages.filter((message) => message.info.id !== messageId) } : current,
            );
            queryClient.setQueryData<UIMessage[]>(reactTranscriptKey(snapshotWorkspaceId, targetSessionId), (current = []) =>
              current.filter((message) => message.id !== messageId),
            );
            useSessionActivityStore.getState().clearError(snapshotWorkspaceId, targetSessionId);
            void queryClient.invalidateQueries({ queryKey: snapshotKey });
            navigateToWorkspaceSession(selectedWorkspaceId, targetSessionId);
            void refreshRouteState();
          } catch (error) {
            console.warn("[revert] failed", error);
          }
        })();
      },
      onForkAtMessage: (messageId: string, sessionId: string) => {
        void (async () => {
          const targetSessionId = sessionId.trim() || selectedSessionId;
          if (!targetSessionId) return;
          try {
            const forked = await forkSession(opencodeClient, targetSessionId, messageId);
            setSessionModel(
              selectedWorkspaceId,
              forked.id,
              modelRefFromSession(forked) ?? selectedSessionModel,
            );
            writeLastSessionFor(selectedWorkspaceId, forked.id);
            rememberPendingCreatedSession(selectedWorkspaceId, forked.id);
            setSessionsByWorkspaceId((current) => ({
              ...current,
              [selectedWorkspaceId]: [forked as any, ...(current[selectedWorkspaceId] ?? [])],
            }));
            navigateToWorkspaceSession(selectedWorkspaceId, forked.id);
            void refreshRouteState();
          } catch (error) {
            console.warn("[fork] failed", error);
          }
        })();
      },
      onChangeModel: (model: { providerID: string; modelID: string }) => {
        setSelectedSessionModel(model);
      },
      onToggleConnector: handleToggleConnector,
      onNavigateToConnectors: handleNavigateToConnectors,
      onNavigateToExperts: handleNavigateToExperts,
      onNavigateToMyExperts: handleNavigateToMyExperts,
    };
  }, [
    accountId,
    allowAutoModel,
    client,
    compactModelPickerOpen,
    confirmExpertManagerProposal,
    cancelExpertManagerRunProposal,
    handleNavigateToConnectors,
    handleNavigateToExperts,
    handleOpenComposerSettingsSection,
    handleModelBehaviorOpen,
    handleToggleConnector,
    hasUsableModel,
    ensureSessionExpertRevision,
    local,
    listSlashCommands,
    getSessionSyntheticSkillCard,
    modelBehaviorOptions,
    modelLabel,
    modelPreparing,
    modelReadiness,
    modelVariantLabel,
    modelVariantValue,
    navigate,
    opencodeBaseUrl,
    opencodeClient,
    observeSessionModelSnapshot,
    observeSessionAgentTranscript,
    permissionController,
    persistKnowledgeSelection,
    providerConnectedIds,
    resolveSelectedWorkspaceModels,
    retrySelectedWorkspaceModels,
    selectedSessionAgent,
    selectedSessionId,
    setSessionAgent,
    setSessionModel,
    selectedSessionModel,
    selectedSessionModelUnavailable,
    selectedWorkspace,
    selectedWorkspaceId,
    selectedWorkspaceEndpoint,
    selectedWorkspaceModelResolveLabel,
    selectedWorkspaceRoot,
    searchWorkspaceFiles,
    sessionSendController,
    setSelectedSessionModel,
    sessionsByWorkspaceId,
    token,
  ]);

  const handleOpenCreateWorkspace = useCallback(() => {
    setCreateWorkspaceRemoteError(null);
    setCreateWorkspaceOpen(true);
  }, []);

  // The projects page sends users here with ?newProject=1 to open the existing
  // create-workspace dialog (avoids duplicating the create flow). Hash routing,
  // so the param lives on window.location.hash.
  useEffect(() => {
    const hash = window.location.hash;
    if (!hash.includes("newProject=1")) return;
    window.location.hash = hash.replace(/[?&]newProject=1/, "");
    handleOpenCreateWorkspace();
  }, [handleOpenCreateWorkspace]);

  const handleOpenRenameWorkspace = useCallback((workspaceId: string) => {
    setRenamingWorkspaceId(workspaceId);
    const workspace = workspaces.find((item) => item.id === workspaceId);
    if (!workspace) return;
    setRenameWorkspaceTitle(
      workspace.displayName?.trim() ||
        workspace.name?.trim() ||
        workspace.path?.trim() ||
        "",
    );
  }, [workspaces]);

  const handleSaveRenameWorkspace = useCallback(async (workspaceId: string, newName: string) => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    setRenameWorkspaceBusy(true);
    try {
      if (!client) {
        toast.error("MobileWork server is unavailable. Reconnect the server before renaming workspaces.");
        return;
      }
      const list = await client.updateWorkspaceDisplayName(workspaceId, trimmed);
      setRenamingWorkspaceId(null);
      setRenameWorkspaceTitle("");
      const renamed = list.workspaces.find((workspace) => workspace.id === workspaceId)
        ?? list.workspaces.find((workspace) => (workspace.displayName?.trim() || workspace.name?.trim()) === trimmed);
      if (renamed && renamed.id !== workspaceId && (routeWorkspaceId === workspaceId || legacySelectedWorkspaceId === workspaceId)) {
        writeActiveWorkspaceId(renamed.id);
        setLegacySelectedWorkspaceId(renamed.id);
        navigateToWorkspaceSession(renamed.id, null, { replace: true });
      }
      await refreshRouteState();
    } catch (error) {
      toast.error("Workspace rename failed", {
        description: describeRouteError(error),
      });
    } finally {
      setRenameWorkspaceBusy(false);
    }
  }, [client, legacySelectedWorkspaceId, navigateToWorkspaceSession, refreshRouteState, routeWorkspaceId]);

  const handleCancelRenameWorkspace = useCallback(() => {
    setRenamingWorkspaceId(null);
    setRenameWorkspaceTitle("");
  }, []);

  const handleRevealWorkspace = useCallback(async (workspaceId: string) => {
    const workspace = workspaces.find((item) => item.id === workspaceId);
    const path = workspace?.path?.trim();
    if (!path || !isDesktopRuntime()) return;
    try {
      await revealDesktopItemInDir(path);
    } catch {
      // ignore
    }
  }, [workspaces]);

  const handleRevealSessionFolder = useCallback((sessionId: string) => {
    if (!isDesktopRuntime()) return;
    const hit = workspaceSessionGroups.find((group) =>
      group.sessions.some((session) => session.id === sessionId),
    );
    if (!hit) return;
    const sessionDir = hit.sessions.find((session) => session.id === sessionId)?.directory?.trim() || null;
    const workspaceRoot = hit.workspace.path?.trim() || null;
    // 有产物且时间戳目录仍在 → 打开该目录；无产物目录已收起/不存在 → 打开工作区根。
    void (async () => {
      if (sessionDir && (await desktopPathExists(sessionDir))) {
        await revealDesktopItemInDir(sessionDir);
        return;
      }
      if (workspaceRoot) {
        await revealDesktopItemInDir(workspaceRoot);
      }
    })();
  }, [workspaceSessionGroups]);

  const handleShareWorkspace = useCallback((workspaceId: string) => {
    shareWorkspaceState.openShareWorkspace(workspaceId);
  }, [shareWorkspaceState]);

  const handleSaveShareRemoteAccess = useCallback(
    async (enabled: boolean) => {
      if (!isDesktopRuntime()) return;
      await remoteAccessRestart.save(enabled);
    },
    [remoteAccessRestart],
  );

  const handleExportWorkspaceConfig = useCallback(
    async (workspaceId: string) => {
      const workspace = workspaces.find((item) => item.id === workspaceId) ?? null;
      if (!workspace) return;
      const endpoint = endpointForWorkspace(workspace);
      if (endpoint) {
        const payload = await endpoint.client.exportWorkspace(endpoint.workspaceId);
        downloadWorkspaceJson(workspaceExportFilename(workspace), payload);
        return;
      }
      throw new Error("MobileWork server is unavailable. Reconnect the server before exporting workspace config.");
    },
    [endpointForWorkspace, workspaces],
  );

  const handleForgetWorkspace = useCallback(
    async (workspaceId: string) => {
      // 删除只走 server(登记表已退役,不再有第二份列表来源)。
      if (client) {
        try {
          await client.deleteWorkspace(workspaceId);
          // 空间下的定时任务运行记录跟着清掉：记录挂在 workspaceId 上，空间没了就是孤儿。
          // 放在删除成功之后、并且 best-effort —— 清理失败不回滚空间，也不打断后续本地收尾。
          try {
            const runs = await listAutomationRuns(accountId);
            for (const run of automationRunsInWorkspace(runs, workspaceId)) {
              await deleteAutomationRun(accountId, run.jobId, run.ts);
            }
          } catch {
            /* best-effort：运行记录清理失败不影响空间删除结果 */
          }
        } catch {
          /* 沿用原有语义：空间删除失败不中断后续本地收尾 */
        }
      }
      if (selectedWorkspaceId === workspaceId) {
        setLegacySelectedWorkspaceId("");
        writeActiveWorkspaceId(null);
        navigate(legacySessionRoute());
      }
      forgetWorkspaceMemory(workspaceId);
      // 被删除的若是默认工作区:清掉 localStorage 首帧缓存即可(server 条目随
      // 删除已失 isDefault,派生值自动回落;P2 C1 后客户端不再编造新默认)。
      if (defaultWorkspaceId === workspaceId) {
        writeDefaultWorkspaceId(null);
      }
      sessionManagementStore.getState().forgetWorkspace(workspaceId);
      await refreshRouteState();
    },
    [accountId, client, navigate, refreshRouteState, selectedWorkspaceId],
  );

  const runRemoteWorkspaceConnectionCheck = useCallback(
    async (workspaceId: string, mode: "test" | "recover") => {
      const workspace = workspacesRef.current.find((item) => item.id === workspaceId);
      if (!workspace || workspace.workspaceType !== "remote") return false;
      const connectionKey = getRemoteWorkspaceConnectionKey(workspace);
      remoteWorkspaceCheckRunCounterRef.current += 1;
      const runId = String(remoteWorkspaceCheckRunCounterRef.current);
      remoteWorkspaceCheckRunRef.current[workspaceId] = runId;

      setWorkspaceConnectionOverrides((current) => ({
        ...current,
        [workspaceId]: {
          status: "connecting",
          message: t("config.testing_connection"),
          checkedAt: null,
        },
      }));

      const result = await testRemoteWorkspaceConnection(workspace);
      const currentWorkspace = workspacesRef.current.find((item) => item.id === workspaceId);
      if (
        remoteWorkspaceCheckRunRef.current[workspaceId] !== runId ||
        !currentWorkspace ||
        getRemoteWorkspaceConnectionKey(currentWorkspace) !== connectionKey
      ) {
        if (remoteWorkspaceCheckRunRef.current[workspaceId] === runId) {
          delete remoteWorkspaceCheckRunRef.current[workspaceId];
        }
        return false;
      }
      setWorkspaceConnectionOverrides((current) => ({
        ...current,
        [workspaceId]: result.state,
      }));

      if (!result.ok) {
        setErrorsByWorkspaceId((current) => ({
          ...current,
          [workspaceId]: result.state.message ?? "Remote worker connection failed.",
        }));
        if (remoteWorkspaceCheckRunRef.current[workspaceId] === runId) {
          delete remoteWorkspaceCheckRunRef.current[workspaceId];
        }
        return false;
      }

      setErrorsByWorkspaceId((current) => ({ ...current, [workspaceId]: null }));
      setRetryingWorkspaceIds((current) => current.filter((id) => id !== workspaceId));
      if (mode === "recover") {
        await refreshRouteState();
      }
      if (remoteWorkspaceCheckRunRef.current[workspaceId] === runId) {
        delete remoteWorkspaceCheckRunRef.current[workspaceId];
      }
      return true;
    },
    [refreshRouteState],
  );

  const handleCreateTaskInWorkspace = useCallback(async (workspaceId: string) => {
    const workspace = workspaces.find((item) => item.id === workspaceId);
    if (
      !workspace ||
      loading ||
      retryingWorkspaceIds.includes(workspaceId)
    ) {
      return;
    }
    const endpoint = resolveWorkspaceEndpoint(workspace, { baseUrl, token });
    if (!endpoint) {
      return;
    }
    const workspaceClient = createClient(
      endpoint.opencodeBaseUrl,
      endpoint.opencodeDirectory || undefined,
      workspaceOpencodeAuth(endpoint),
      { assertCurrent: endpoint.assertCurrent },
    );
    const precreatedModel = resolvePrecreatedSessionModel({
      isDesktop: isDesktopRuntime(),
      workspaceType: workspace.workspaceType,
    });
    try {
      setErrorsByWorkspaceId((current) => ({ ...current, [workspaceId]: null }));
      setRouteError(null);
      const session = unwrap(
        await workspaceClient.session.create({
          directory: workspace.path?.trim() || undefined,
          permission: sessionBasePermissionRuleset(),
          ...(precreatedModel ? { model: precreatedModel } : {}),
        }),
      );
      setSessionModel(
        workspaceId,
        session.id,
        modelRefFromSession(session) ?? (
          precreatedModel
            ? { providerID: precreatedModel.providerID, modelID: precreatedModel.id }
            : null
        ),
      );
      captureAnalyticsEvent("task_created", {
        source: "new_task",
        workspace_type: workspace.workspaceType ?? "unknown",
      });
      setLegacySelectedWorkspaceId(workspaceId);
      writeActiveWorkspaceId(workspaceId || null);
      writeLastSessionFor(workspaceId, session.id);
      rememberPendingCreatedSession(workspaceId, session.id);
      setSessionsByWorkspaceId((current) => {
        const next = {
          ...current,
          [workspaceId]: [session as any, ...(current[workspaceId] ?? [])],
        };
        sessionsByWorkspaceIdRef.current = next;
        return next;
      });
      navigateToWorkspaceSession(workspaceId, session.id);
      focusPromptSoon();
      void refreshRouteState();
    } catch (error) {
      const message = describeTaskCreateError(error);
      setRouteError(message);
      setErrorsByWorkspaceId((current) => ({ ...current, [workspaceId]: message }));
      toast.error("MobileWork unavailable", {
        description: message,
        action: {
          label: "Retry",
          onClick: () => void handleCreateTaskInWorkspace(workspaceId),
        },
        duration: Infinity,
      });
      // 用原始 error 判定(而非被 describeTaskCreateError 改写掉的 message),否则冷启动
      // 瞬时失败识别不了、自愈重试不会触发。
      if (isTransientTaskCreateError(error)) {
        setRetryingWorkspaceIds((current) => Array.from(new Set([...current, workspaceId])));
        if (startupRetryTimerRef.current === null) {
          startupRetryTimerRef.current = window.setTimeout(() => {
            startupRetryTimerRef.current = null;
                  void refreshRouteState();
          }, 1_000);
        }
      }
    }
  }, [baseUrl, loading, navigateToWorkspaceSession, refreshRouteState, rememberPendingCreatedSession, retryingWorkspaceIds, setSessionModel, token, workspaces]);

  // ---------------------------------------------------------------------------
  // New-task draft flow: the composer lands on a "draft" surface BEFORE any
  // session exists; the session is created lazily on the first send, falling
  // back to the implicit 快速对话 (scratch) workspace when none is selected.
  // ---------------------------------------------------------------------------

  // ── 任务权限档位 ───────────────────────────────────────────────────────
  // opencode 把权限规则集挂在 session 上（`Session.permission`，运行时可写），
  // 故档位天然是 per-session：草稿态先存本地、随 `session.create` 落库；已有
  // session 则读回服务端档位，切档即 `session.update`。
  /** 取某个 workspace 的 opencode SDK client（权限读写走引擎，不经 openwork-server）。 */
  const workspaceOpencodeClient = useCallback((workspaceId: string) => {
    const workspace = workspaces.find((item) => item.id === workspaceId);
    if (!workspace) return null;
    const endpoint = resolveWorkspaceEndpoint(workspace, { baseUrl, token });
    if (!endpoint) return null;
    return createClient(
      endpoint.opencodeBaseUrl,
      endpoint.opencodeDirectory || undefined,
      workspaceOpencodeAuth(endpoint),
      { assertCurrent: endpoint.assertCurrent },
    );
  }, [baseUrl, token, workspaces]);

  // 同步给 permission-controller(定义在上方)经 ref 使用 —— 见 workspaceOpencodeClientRef。
  useEffect(() => {
    workspaceOpencodeClientRef.current = workspaceOpencodeClient;
  }, [workspaceOpencodeClient]);
  /**
   * 打开某个 session 时补齐缺失的 ask 规则（幂等）。档位不再回读：SRS v1.1 4.1.7
   * 要求重启/从历史恢复回到默认，档位只活在客户端策略层（应用重启即清空）。
   */
  useEffect(() => {
    if (!selectedWorkspaceId || !selectedSessionId) return;
    const client = workspaceOpencodeClient(selectedWorkspaceId);
    if (!client) return;
    let cancelled = false;
    void permissionController.ensureSessionAskRuleset({
      client,
      workspaceId: selectedWorkspaceId,
      sessionId: selectedSessionId,
      isCancelled: () => cancelled,
    });
    return () => {
      cancelled = true;
    };
  }, [selectedSessionId, selectedWorkspaceId, workspaceOpencodeClient, permissionController]);

  /**
   * 打开某个 session 时把它的知识库绑定读回本地 composer 状态 —— 真相源是服务端
   * `Session.metadata.kn_id`，与权限档位读回同构：切选/首发落库，重开读回，
   * 避免 UI 上的选择与实际下发知识库不一致。读回为整体替换（非追加）。
   * 知识中心开关关闭时不读回（历史会话残留的 kn_id 不再注入选择），
   * 避免影响正常会话。
   *
   * 若回填含 lx:，再按 4.1.4 §6 跑开会话授权闸门：仅 `authorized` 放行；
   * `expiring`/`expired`/`unauthorized`/查询失败 → expired 弹窗 + 侧栏「待确认」。
   * 取消或失败：清 lx 引用并持久化；不强制 abort 引擎在途 turn（与 PRD「终止」的折中）。
   */
  useEffect(() => {
    if (!isKnowledgeCenterEnabled()) return;
    if (!selectedWorkspaceId || !selectedSessionId) return;
    if (selectedSessionId === NEW_TASK_DRAFT_SCOPE) return;
    const client = workspaceOpencodeClient(selectedWorkspaceId);
    if (!client) return;
    const sessionId = selectedSessionId;
    const workspaceId = selectedWorkspaceId;
    let cancelled = false;
    void (async () => {
      try {
        const session = unwrap(await client.session.get({ sessionID: sessionId }));
        if (cancelled) return;
        const hydrated = normalizeKnowledgeSelection(knowledgeIdsFromMetadata(session.metadata));
        useComposerStateStore.getState().setSelectedKnowledgeBaseIds(sessionId, hydrated);

        if (!isLingxiKbEnabled() || !hydrated.some(isLingxiKnowledgeId)) return;

        // 仅 authorized 放行；其余（含 status 查询失败）才标「待确认」并走过期弹窗。
        const status = await fetchLingxiAuthStatus();
        if (cancelled) return;
        if (status.ok && status.status === "authorized") return;

        useSessionActivityStore
          .getState()
          .setWaitingRequest(workspaceId, sessionId, "question", LINGXI_SESSION_WAITING_ID, true);

        const gate = await ensureLingxiAuthorizedForSessionOpen(hydrated);
        if (cancelled) return;
        useSessionActivityStore
          .getState()
          .clearWaitingRequest(workspaceId, "question", LINGXI_SESSION_WAITING_ID);
        if (gate.outcome === "authorized") return;

        const next = getComposerSelectedKnowledgeBaseIds(
          useComposerStateStore.getState(),
          sessionId,
        ).filter((id) => !isLingxiKnowledgeId(id));
        useComposerStateStore.getState().setSelectedKnowledgeBaseIds(sessionId, next);
        persistKnowledgeSelection(sessionId, next);
      } catch {
        // 读回失败不阻塞会话打开，保持当前本地选择。
      }
    })();
    return () => {
      cancelled = true;
      useSessionActivityStore
        .getState()
        .clearWaitingRequest(workspaceId, "question", LINGXI_SESSION_WAITING_ID);
    };
  }, [selectedSessionId, selectedWorkspaceId, workspaceOpencodeClient, persistKnowledgeSelection]);

  const activateAndSelectWorkspace = useCallback(async (workspaceId: string): Promise<boolean> => {
    if (workspaceId === selectedWorkspaceId) return true;
    setLegacySelectedWorkspaceId(workspaceId);
    writeActiveWorkspaceId(workspaceId || null);
    const workspace = workspaces.find((item) => item.id === workspaceId);
    if (client && workspace && !sessionsByWorkspaceId[workspaceId]?.length) {
      setRetryingWorkspaceIds((current) => Array.from(new Set([...current, workspaceId])));
      void loadWorkspaceSessionsInBackground([workspace]);
    }
    if (workspaceId) {
      const ws = workspaces.find((item) => item.id === workspaceId) ?? null;
      const endpoint = endpointForWorkspace(ws);
      if (endpoint) {
        void requestWorkspaceActivate(endpoint.localWorkspaceId, { persist: true, mode: "defer" });
      }
    }
    return true;
  }, [client, endpointForWorkspace, loadWorkspaceSessionsInBackground, selectedWorkspaceId, sessionsByWorkspaceId, workspaces]);

  const firstSendBusy = firstSendOverlay !== null;
  const returnToFirstSendDraft = useCallback(() => {
    if (firstSendOverlay?.target && firstSendOverlay.session) {
      const runtimeWorkspaceId = endpointForWorkspace(firstSendOverlay.target)?.localWorkspaceId ?? "";
      const latestSession = runtimeWorkspaceId
        ? firstSendSessionRegistryRef.current.release(runtimeWorkspaceId, firstSendOverlay.session.id)
        : null;
      firstSendResumeRef.current = {
        target: firstSendOverlay.target,
        session: latestSession ?? firstSendOverlay.session,
      };
    }
    setFirstSendOverlay(null);
    focusPromptSoon();
  }, [endpointForWorkspace, firstSendOverlay]);
  const enterCreatedFirstSendTask = useCallback((request: FirstSendOverlayRequest) => {
    if (!request.target || !request.session) return;
    firstSendResumeRef.current = null;
    const runtimeWorkspaceId = endpointForWorkspace(request.target)?.localWorkspaceId ?? "";
    const latestSession = runtimeWorkspaceId
      ? firstSendSessionRegistryRef.current.consume(runtimeWorkspaceId, request.session.id) ?? request.session
      : request.session;
    const agent = draftSelectedAgentRef.current ?? getDraftActiveLeadAgent()?.agentId ?? null;
    setSessionAgent(request.target.id, latestSession.id, agent);
    setSessionModel(
      request.target.id,
      latestSession.id,
      request.model ?? modelRefFromSession(latestSession),
    );
    transferDraftActiveLeadAgentToSession(request.target.id, latestSession.id, agent);
    setDraftSelectedAgent(null);
    sessionSendController.registerFirstSendSession(request.target, latestSession);
    navigateToWorkspaceSession(request.target.id, latestSession.id);
    setFirstSendOverlay(null);
  }, [endpointForWorkspace, navigateToWorkspaceSession, sessionSendController, setDraftSelectedAgent, setSessionAgent, setSessionModel]);
  const retryFirstSend = useCallback(async (request: FirstSendOverlayRequest) => {
    const releaseMyExpertSend = beginMyExpertSend(getDraftActiveLeadAgent());
    if (!firstSendGateRef.current.tryEnter()) {
      releaseMyExpertSend();
      return;
    }
    const attempt = useComposerStateStore.getState().beginSendAttempt({
      kind: "first-send",
      scope: NEW_TASK_DRAFT_SCOPE,
      draft: request.draft,
      model: request.model,
      sessionId: request.session?.id ?? null,
    });
    if (!attempt) {
      releaseMyExpertSend();
      firstSendGateRef.current.leave();
      return;
    }
    setFirstSendOverlay({ ...request, error: null });
    try {
      await sessionSendController.runFirstSendRequest(request, undefined, attempt.id);
      useComposerStateStore.getState().acceptSendAttempt(NEW_TASK_DRAFT_SCOPE, attempt.id);
    } catch (error) {
      // runFirstSendRequest has already restored an actionable error overlay.
      useComposerStateStore.getState().failSendAttempt(NEW_TASK_DRAFT_SCOPE, error, attempt.id);
    } finally {
      releaseMyExpertSend();
      firstSendGateRef.current.leave();
    }
  }, [sessionSendController]);
  const firstSendRecoveryActions = (request: FirstSendOverlayRequest): ProgressOverlayAction[] => {
    const retry: ProgressOverlayAction = {
      id: "retry",
      label: t("progress.action.retry"),
      variant: "primary",
      onSelect: () => retryFirstSend(request),
    };
    const back: ProgressOverlayAction = {
      id: "back-to-edit",
      label: t("progress.action.back_to_edit"),
      variant: "secondary",
      onSelect: returnToFirstSendDraft,
    };
    // 新建任务异常上报（需求 4.1.2）：首发失败浮层带一键上报，预填失败原因。
    const report: ProgressOverlayAction = {
      id: "issue-report",
      label: t("session.issue_report_label"),
      variant: "secondary",
      onSelect: () => {
        const endpoint = request.target
          ? resolveWorkspaceEndpoint(request.target, { baseUrl, token })
          : null;
        openIssueFeedbackReport({
          defaultContent: request.error ?? "",
          session:
            endpoint && request.session
              ? { workspaceId: endpoint.localWorkspaceId, sessionId: request.session.id }
              : null,
        });
      },
    };
    // 一键上报始终排在兜底动作之后（各分支按钮顺序一致：主重试 → 恢复 → 返回 → 上报）。
    if (request.expertSelectionCleared) return [back, report];
    const recovery: ProgressOverlayAction[] = [];
    if (
      request.phase === "preparing-workspace" &&
      request.target &&
      /engine|connect|network|引擎|连接|网络/i.test(request.error ?? "")
    ) {
      recovery.push({
        id: "restart-engine",
        label: t("progress.action.restart_engine"),
        variant: "secondary",
        onSelect: async () => {
          const endpoint = resolveWorkspaceEndpoint(request.target, { baseUrl, token });
          if (endpoint) await requestEngineReload(endpoint.localWorkspaceId, { mode: "force" });
          await retryFirstSend(request);
        },
      });
    }
    if (
      request.phase === "creating-session" &&
      /connect|network|连接|网络/i.test(request.error ?? "")
    ) {
      recovery.push({
        id: "reconnect",
        label: t("progress.action.reconnect"),
        variant: "secondary",
        onSelect: async () => {
          await refreshRouteState();
          await retryFirstSend(request);
        },
      });
    }
    if (!request.session) return [retry, ...recovery, back, report];
    return [
      retry,
      {
        id: "enter-task",
        label: t("progress.action.enter_task"),
        variant: "secondary",
        onSelect: () => enterCreatedFirstSendTask(request),
      },
      ...recovery,
      back,
      report,
    ];
  };
  const firstSendSteps: ProgressOverlayStep[] = [
    {
      id: "preparing-workspace",
      label: t("progress.send.preparing_workspace"),
      description: t("progress.send.preparing_workspace_detail"),
    },
    {
      id: "creating-session",
      label: t("progress.send.creating_task"),
      description: t("progress.send.creating_task_detail"),
    },
    {
      id: "initializing-session",
      label: t("progress.send.initializing_task"),
      description: t("progress.send.initializing_task_detail"),
    },
    {
      id: "sending-message",
      label: t("progress.send.sending_message"),
      description: t("progress.send.sending_message_detail"),
    },
    {
      id: "finalizing-session",
      label: t("progress.send.finalizing_task"),
      description: t("progress.send.finalizing_task_detail"),
    },
  ];
  const firstSendErrorTitle = (phase: FirstSendPhase): string => {
    if (phase === "preparing-workspace") return "工作区准备失败";
    if (phase === "creating-session") return "无法创建任务";
    if (phase === "initializing-session") return "任务初始化失败";
    if (phase === "finalizing-session") return "无法进入任务";
    return "消息未能发送";
  };

  // New-task entrypoints (sidebar button, Cmd/Ctrl+N) land on the draft surface
  // by clearing the selected session — no session is created until send.
  const handleStartNewTaskDraft = useCallback((workspaceId?: string) => {
    // Unified "new task" entrypoint shared by the sidebar 新建任务 button, the
    // per-workspace inline "+", and Cmd+N: land on the draft surface WITHOUT
    // creating a session (it's created lazily on the first send). Sidebar /
    // Cmd+N restore the last homepage workspace; an explicit workspaceId
    // (per-workspace "+" / command palette) overrides that memory.
    firstSendResumeRef.current = null;
    const target = resolveNewTaskHomepageWorkspaceId({
      explicitWorkspaceId: workspaceId,
      rememberedWorkspaceId: readNewTaskHomepageWorkspaceId(),
      currentWorkspaceId: selectedWorkspaceId,
      defaultWorkspaceId: defaultNewTaskWorkspaceId,
      availableWorkspaceIds: workspaces.map((workspace) => workspace.id),
    });
    // 标记 pending 意图：URL 过渡期内 restore effect 会早退，不会去读 remembered 覆盖
    // 目标工作区。等 URL 生效（routeWorkspaceId === target 且 sessionId === null）后由
    // selectedSessionId 变化 effect 清除。
    pendingNewTaskDraftRef.current = target || "__draft__";
    // Mark this as an explicit draft so the restore effect won't bounce us
    // back to the previously-open session in this workspace.
    setNewTaskDraftWorkspace(target || null);
    if (target) {
      setLegacySelectedWorkspaceId(target);
      writeActiveWorkspaceId(target || null);
    }
    navigateToWorkspaceSession(target, null);
    void (async () => {
      const result = await refreshWorkspaceModels(target || undefined);
      const workspace = workspacesRef.current.find((item) => item.id === target);
      if (result.ok && workspace) {
        await prepareWorkspaceModels(workspace, {
          purpose: "catalog",
          force: true,
          preserveReady: true,
        });
      }
    })().catch((error: unknown) => {
      console.warn("[model-catalog] 新建任务刷新模型目录失败", error);
    });
    focusPromptSoon();
  }, [defaultNewTaskWorkspaceId, navigateToWorkspaceSession, prepareWorkspaceModels, setNewTaskDraftWorkspace, selectedWorkspaceId, workspaces]);

  // 「新建任务」主入口（侧栏顶部按钮、折叠侧栏/模块页头部、⌘/Ctrl+N、命令面板）：
  // 恒走 MW 新建任务草稿；工作区行「+」与快捷胶囊直接走 handleStartNewTaskDraft。
  const handleStartNewTask = handleStartNewTaskDraft;

  // 做同款 / WelcomeHero 快捷胶囊：停在新建任务草稿并预填 prompt，不 eager 创建会话。
  // 会话在用户发送时才创建（与侧栏「新建任务」同一入口 handleStartNewTaskDraft）。
  // files（WelcomeHero 内置附件）写入草稿 scope 的附件区，随首发消息一起上传。
  const handleCreateTaskWithPrompt = useCallback((workspaceId: string, prompt: string, files?: File[]) => {
    const store = useComposerStateStore.getState();
    store.setDraft(NEW_TASK_DRAFT_SCOPE, prompt);
    if (files?.length) {
      store.setAttachments(
        NEW_TASK_DRAFT_SCOPE,
        [...getComposerAttachments(store, NEW_TASK_DRAFT_SCOPE), ...buildComposerAttachments(files)],
      );
    }
    handleStartNewTaskDraft(workspaceId);
  }, [handleStartNewTaskDraft]);

  // Keep the surfaceProps ref pointed at the latest handler (see its decl).
  useEffect(() => {
    createTaskWithPromptRef.current = handleCreateTaskWithPrompt;
  }, [handleCreateTaskWithPrompt]);

  const handleSelectWorkspaceForNewTaskDraft = useCallback((workspaceId: string) => {
    firstSendResumeRef.current = null;
    // 标记 pending 意图，避免 URL 过渡期 restore effect 读取 remembered 覆盖目标工作区。
    pendingNewTaskDraftRef.current = workspaceId;
    setNewTaskDraftWorkspace(workspaceId);
    // Fire-and-forget: activateAndSelectWorkspace performs synchronous state updates
    // (setLegacySelectedWorkspaceId, setRetryingWorkspaceIds) and async IPC calls
    // (writeActiveWorkspaceId, requestWorkspaceActivate). We don't await it so that
    // navigateToWorkspaceSession and focusPromptSoon execute in the same frame,
    // avoiding a blocked main thread during the workspace-switch reconciliation.
    void activateAndSelectWorkspace(workspaceId);
    navigateToWorkspaceSession(workspaceId, null);
    focusPromptSoon();
  }, [activateAndSelectWorkspace, navigateToWorkspaceSession, setNewTaskDraftWorkspace]);

  // Global shortcuts:
  //   新建任务    -> 可配置(设置 → 软件配置 → 快捷键;默认 ⌘/Ctrl+N)
  //   Cmd/Ctrl+K  -> toggle command palette
  const handleGlobalShortcut = useEffectEvent((event: KeyboardEvent) => {
    const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);

    const target = event.target as HTMLElement | null;
    const inEditable =
      !!target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable);

    // 新建任务:按用户配置的组合键匹配(不在输入区时)。
    if (!inEditable && matchesCombo(event, local.prefs.newTaskShortcut ?? "mod+n", isMac)) {
      event.preventDefault();
      handleStartNewTask();
      return;
    }

    const mod = isMac ? event.metaKey : event.ctrlKey;
    if (!mod) return;
    if (event.shiftKey || event.altKey) return;

    const key = event.key?.toLowerCase();
    if (key === "k") {
      event.preventDefault();
      setCommandPaletteOpen((value) => !value);
      return;
    }
  });

  useEffect(() => {
    const handler = (event: KeyboardEvent) => handleGlobalShortcut(event);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const navigateToSessionForControl = useCallback((sessionId: string) => {
    const owner = Object.entries(sessionsByWorkspaceId).find(([, sessions]) =>
      (sessions ?? []).some((session: any) => session?.id === sessionId),
    )?.[0];
    navigateToWorkspaceSession(owner || selectedWorkspaceId, sessionId);
  }, [navigateToWorkspaceSession, selectedWorkspaceId, sessionsByWorkspaceId]);

  const navigateToSessionRootForControl = useCallback(() => {
    navigateToWorkspaceSession(selectedWorkspaceId);
  }, [navigateToWorkspaceSession, selectedWorkspaceId]);

  const openModelPickerForControl = useCallback(() => {
    setModelPickerOpen(true);
  }, []);

  useSessionControlActions({
    workspaces,
    sessionsByWorkspaceId,
    selectedWorkspaceId,
    selectedWorkspaceRoot,
    selectedSessionId,
    canCreateTask,
    openworkClient: client,
    opencodeClient,
    navigateToSession: navigateToSessionForControl,
    navigateToSessionRoot: navigateToSessionRootForControl,
    // 命令面板 / 外部控制的「新建任务」同样落到三段式草稿首页(版本B),不再
    // eager 创建空会话——与侧栏「新建任务」按钮保持一致,会话首次发送时才创建。
    createTaskInWorkspace: handleStartNewTaskDraft,
    openModelPicker: openModelPickerForControl,
    refreshRouteState,
  });

  const commandPaletteControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "command_palette.open",
    label: "Open the command palette",
    description: "Open the in-app command palette so the next choice is visible.",
    sideEffect: "none",
    execute: () => setCommandPaletteOpen(true),
  }), []);
  useControlAction(commandPaletteControlAction);

  const addProviderControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "settings.provider.add",
    label: "Add a model provider",
    description: "Open the provider connection modal, optionally pre-filtered to a specific provider.",
    sideEffect: "mutation",
    requiresArgs: false,
    args: [
      { name: "providerId", type: "string" as const, required: false, description: "Provider id to pre-select, e.g. 'anthropic', 'openai', 'google'." },
    ],
    execute: async (rawArgs: unknown) => {
      const providerId = typeof rawArgs === "object" && rawArgs !== null
        ? (rawArgs as Record<string, unknown>).providerId
        : undefined;
      const preferred = typeof providerId === "string" ? providerId.trim() : undefined;
      await sessionProviderAuthStore.openProviderAuthModal(
        preferred ? { preferredProviderId: preferred } : undefined,
      );
      return { ok: true, opened: "provider_auth_modal", preferredProviderId: preferred ?? null };
    },
  }), [sessionProviderAuthStore]);
  useControlAction(addProviderControlAction);

  const paletteSessionOptions = useMemo<PaletteSessionOption[]>(() => {
    const out: PaletteSessionOption[] = [];
    for (const workspace of workspaces) {
      const workspaceTitle =
        workspace.displayName?.trim() ||
        workspace.name?.trim() ||
        workspace.path?.trim() ||
        t("session.workspace_fallback");
      const list = sessionsByWorkspaceId[workspace.id] ?? [];
      for (const session of list) {
        const sessionId = (session as { id?: string }).id?.trim() ?? "";
        if (!sessionId) continue;
        const title = getDisplaySessionTitle(
          (session as { title?: string }).title ?? "",
          pendingSessionTitles[sessionId],
        );
        const updatedAt =
          (session as { time?: { updated?: number; created?: number } }).time
            ?.updated ??
          (session as { time?: { updated?: number; created?: number } }).time
            ?.created ??
          0;
        out.push({
          workspaceId: workspace.id,
          sessionId,
          title,
          workspaceTitle,
          updatedAt,
          searchText: `${title} ${workspaceTitle}`.toLowerCase(),
          isActive: workspace.id === selectedWorkspaceId,
        });
      }
    }
    out.sort((a, b) => {
      if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
    return out;
  }, [pendingSessionTitles, sessionsByWorkspaceId, selectedWorkspaceId, workspaces]);

  const handleReorderWorkspaces = useCallback((workspaceIds: string[]) => {
    const activeWorkspaceIds = new Set(workspacesRef.current.map((workspace) => workspace.id));
    const nextOrderIds: string[] = [];
    const nextOrderIdSet = new Set<string>();

    for (const id of workspaceIds) {
      if (!activeWorkspaceIds.has(id) || nextOrderIdSet.has(id)) continue;
      nextOrderIds.push(id);
      nextOrderIdSet.add(id);
    }

    for (const workspace of workspacesRef.current) {
      if (nextOrderIdSet.has(workspace.id)) continue;
      nextOrderIds.push(workspace.id);
      nextOrderIdSet.add(workspace.id);
    }

    workspaceOrderIdsRef.current = nextOrderIds;
    setWorkspaceOrderIds(nextOrderIds);
    writeWorkspaceOrderIds(nextOrderIds);
    setWorkspaces((current) => orderRouteWorkspaces(current, nextOrderIds));
  }, []);

  const handleRenameSession = useCallback(
    async (sessionId: string, nextTitle: string) => {
      if (!opencodeClient) return;
      const trimmed = nextTitle.trim();
      if (!trimmed) return;
      await opencodeClient.session.update({
        sessionID: sessionId,
        title: trimmed,
        directory: selectedWorkspaceRoot || undefined,
      });
      // refreshRouteState 只重载「选中 / 从未加载过」的工作区(见 workspacesToLoad 过滤),
      // 对「已加载且非当前选中」工作区里的会话重命名时,旧标题会一直保留在
      // sessionsByWorkspaceIdRef 缓存,直到该工作区被激活重拉。这里改为按会话归属定位到
      // 所属工作区并定向 requireFresh 重拉(绕过 5s 在飞去重让侧栏立即反映新标题);
      // 若会话不归属任何已知工作区则回退整轮刷新。
      const ownerWorkspace = workspacesRef.current.find((workspace) =>
        (sessionsByWorkspaceIdRef.current[workspace.id] ?? []).some(
          (session: any) => session?.id === sessionId,
        ),
      );
      if (ownerWorkspace) {
        void loadWorkspaceSessionsInBackground([ownerWorkspace], { requireFresh: true });
      } else {
        void refreshRouteState();
      }
    },
    [loadWorkspaceSessionsInBackground, opencodeClient, refreshRouteState, selectedWorkspaceRoot],
  );

  /**
   * 侧栏按会话归属删除任务：侧栏列出所有工作区的任务，不能用「当前选中工作区」
   * 的 endpoint（否则删错工作区，且 invalidate/刷新都打错 flight）。
   */
  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      const ownerWorkspace = workspacesRef.current.find((workspace) =>
        (sessionsByWorkspaceIdRef.current[workspace.id] ?? []).some(
          (session: any) => session?.id === sessionId,
        ),
      ) ?? (selectedSessionId === sessionId ? selectedWorkspace : undefined);
      // 找不到归属时宁可不动，也不把删除打到当前选中工作区（可能删错工作区的
      // 同名会话）。侧栏行正常情况下都在已加载列表里，能找到归属。
      if (!ownerWorkspace) return;
      const endpoint = endpointForWorkspace(ownerWorkspace);
      if (!endpoint) return;
      await endpoint.client.deleteSession(endpoint.workspaceId, sessionId);
      // 这条对话对应的执行记录跟着清掉。任务配置保留，映射摘掉，避免下次还去找已删对话。
      try {
        const runs = await listAutomationRuns(accountId);
        const matched = automationRunsForSession(runs, sessionId);
        for (const run of matched) {
          await unlinkAutomationJobSession(accountId, run.jobId, sessionId).catch(() => undefined);
          await deleteAutomationRun(accountId, run.jobId, run.ts);
        }
        // 任务记录页靠这个事件重拉列表。停在该页删除时不会重新进入，不发事件列表就还是旧的。
        if (matched.length > 0) window.dispatchEvent(new Event("automation-run-done"));
      } catch {
        /* best-effort：运行记录清理失败不影响会话已删除的结果 */
      }
      // 会话删除后清掉客户端策略与派生缓存：会话 id 不复用，但表不清理会随使用持续增长。
      clearSessionPermissionPolicy(ownerWorkspace.id, sessionId);
      clearCachedSessionRuleset(ownerWorkspace.id, sessionId);
      clearPermissionDecisionsForSession(sessionId);
      clearPermissionObservationForSession(sessionId);
      backgroundSessionLoadInFlight.current.invalidate(ownerWorkspace.id);
      if (selectedSessionId === sessionId) {
        navigateToWorkspaceSession(ownerWorkspace.id);
      }
      void loadWorkspaceSessionsInBackground([ownerWorkspace], { requireFresh: true }).catch(() => undefined);
      // 交付物/重命名等派生状态仍走整轮刷新；定向列表重拉负责侧栏立即消行。
      void refreshRouteState();
    },
    [accountId, endpointForWorkspace, loadWorkspaceSessionsInBackground, navigateToWorkspaceSession, refreshRouteState, selectedSessionId, selectedWorkspace],
  );

  const handleArchiveSession = useCallback(
    async (sessionId: string, archived: boolean) => {
      if (!opencodeClient) return;
      try {
        await setSessionArchived(
          opencodeClient,
          sessionId,
          archived,
          selectedWorkspaceRoot || undefined,
        );
        await refreshRouteState();
      } catch (error) {
        console.error("[session-route] archive session failed", error);
        toast.error(
          archived
            ? t("session_management.archive_failed")
            : t("session_management.unarchive_failed"),
          { description: describeRouteError(error) },
        );
      }
    },
    [opencodeClient, refreshRouteState, selectedWorkspaceRoot],
  );

  // 创建成功后的共用收尾（旧弹窗与 sidebar 双入口共用）：标记草稿目标 → 刷新 →
  // 选中并落到三段式「新建任务」草稿首页。抢在任何 await 之前标记草稿目标，
  // 避免 refreshRouteState 的 await 窗口里 restore effect 把用户弹回历史会话。
  const adoptCreatedWorkspace = useCallback(async (createdId: string) => {
    if (createdId) setNewTaskDraftWorkspace(createdId);
    // P2(C1):只写首帧缓存;isDefault 唯一事实源在 server(createLocalWorkspace 原子落单默认)。
    if (!defaultWorkspaceId?.trim() && createdId) {
      writeDefaultWorkspaceId(createdId);
    }
    await refreshRouteState();
    if (createdId) {
      setLegacySelectedWorkspaceId(createdId);
      writeActiveWorkspaceId(createdId);
      captureAnalyticsEvent("workspace_created", { workspace_type: "local" });
      setNewTaskDraftWorkspace(createdId);
      navigateToWorkspaceSession(createdId, null, { replace: true });
      focusPromptSoon();
    }
  }, [defaultWorkspaceId, navigateToWorkspaceSession, refreshRouteState, setNewTaskDraftWorkspace]);

  const handleCreateWorkspace = useCallback(async (preset: WorkspacePreset, folder: string | null) => {
    creatingWorkspaceRef.current = true;
    if (!folder) return;
    setCreateWorkspaceBusy(true);
    setCreateWorkspaceError(null);
    try {
      const workspaceName = folderNameFromPath(folder);
      let list: WorkspaceList | null = null;
      let createError: unknown = null;
      if (client) {
        list = await client
          .createLocalWorkspace({ folderPath: folder, name: workspaceName, preset })
          .catch((error) => {
            createError = error;
            return null;
          });
      }
      if (!list) {
        if (createError) {
          console.error("[session-route] createLocalWorkspace failed", createError);
          throw createError instanceof Error ? createError : new Error(String(createError));
        }
        throw new Error("MobileWork server is unavailable. Start or reconnect the server before creating a workspace.");
      }
      const createdId = resolveWorkspaceListSelectedId(list) || list.workspaces[list.workspaces.length - 1]?.id || "";
      setCreateWorkspaceOpen(false);
      // 标记首启默认工作空间已就绪（scratch-bootstrap 等启动期任务在此之后才运行）。
      local.setPrefs((prev) => ({ ...prev, hasCompletedOnboarding: true }));
      await adoptCreatedWorkspace(createdId);
    } catch (error) {
      setCreateWorkspaceError(describeWorkspaceCreateError(error));
    } finally {
      creatingWorkspaceRef.current = false;
      setCreateWorkspaceBusy(false);
    }
  }, [adoptCreatedWorkspace, client, local]);

  // ── Sidebar「添加工作空间」下拉双入口 ──────────────────────────────────
  // A3:默认存储父目录 = 默认工作空间目录本身;server 列表解析优先,scratch 路径兜底。
  const resolveStorageDir = useCallback(() => {
    return resolveDefaultStorageDir({
      workspaces,
      resolveScratchFolderPathFallback: () =>
        resolveScratchFolderPath(local.prefs.scratchFolderPath ?? null),
    });
  }, [local.prefs.scratchFolderPath, workspaces]);

  const defaultStorageDir = useMemo(
    () => defaultWorkspaceDirFromList(workspaces),
    [workspaces],
  );
  const canCreateInDefaultStorage = Boolean(defaultStorageDir);

  const existingWorkspacePaths = useMemo(
    () => workspaces.map((workspace) => (workspace.path ?? "").trim()).filter(Boolean),
    [workspaces],
  );

  // 模式 A:选择本地文件夹创建 —— 直接唤起系统选择器,文件夹名即空间名。
  const handleAddWorkspaceByLocalFolder = useCallback(async () => {
    if (!client) {
      toast.error("MobileWork server is unavailable. Reconnect the server before creating workspaces.");
      return;
    }
    setAddWorkspaceError(null);
    const result = await createWorkspaceByLocalFolder(
      {
        // desktopBridge Proxy 返回 Promise<unknown>,与既有调用点一致在边界处收窄。
        pickDirectory: (options?: { title?: string }) =>
          pickDirectory(options) as Promise<string | null>,
        createLocalWorkspace: client.createLocalWorkspace,
        resolveDefaultStorageDir: resolveStorageDir,
      },
      { title: t("workspace_list.add_workspace_by_local_folder") },
    );
    if (!result.ok) {
      // cancelled(用户取消选择器)静默;跨账号占用与创建失败分别提示,不嵌套重试。
      if (result.reason === "owned_by_other_account") {
        toast.error(t("workspace_list.create_failed_owned_by_other"));
      } else if (result.reason === "shared_parent") {
        toast.error(t("workspace_list.create_failed_shared_parent"));
      } else if (result.reason === "create_failed") {
        toast.error(t("workspace_list.create_failed"), { description: result.error });
      }
      return;
    }
    local.setPrefs((prev) => ({ ...prev, hasCompletedOnboarding: true }));
    toast.success(t("workspace_list.create_success", { name: result.name }));
    await adoptCreatedWorkspace(result.workspaceId);
  }, [adoptCreatedWorkspace, client, local, resolveStorageDir]);

  // 模式 B:默认存储空间创建 —— 先弹名称输入框,确认后在默认存储位置下建同名文件夹。
  const handleOpenAddWorkspaceInDefaultStorage = useCallback(() => {
    setAddWorkspaceError(null);
    setAddWorkspaceDialogOpen(true);
  }, []);

  const handleSubmitCreateInDefaultStorage = useCallback(async (name: string) => {
    if (!client) {
      toast.error("MobileWork server is unavailable. Reconnect the server before creating workspaces.");
      return;
    }
    setAddWorkspaceBusy(true);
    setAddWorkspaceError(null);
    try {
      const result = await createWorkspaceInDefaultStorage(
        {
          createLocalWorkspace: client.createLocalWorkspace,
          resolveDefaultStorageDir: resolveStorageDir,
        },
        { name, existingWorkspacePaths },
      );
      if (!result.ok) {
        if (result.reason === "owned_by_other_account") {
          toast.error(t("workspace_list.create_failed_owned_by_other"));
        } else if (result.reason === "shared_parent") {
          toast.error(t("workspace_list.create_failed_shared_parent"));
        } else if (result.reason === "create_failed") {
          toast.error(t("workspace_list.create_failed"), { description: result.error });
        } else if (result.reason === "no_default_storage") {
          setAddWorkspaceError(t("workspace_list.no_default_storage"));
        } else {
          // invalid_name:弹窗内实时校验已拦截,这里仅为防御性兜底。
          setAddWorkspaceError(t("workspace_list.workspace_name_invalid_chars"));
        }
        return;
      }
      setAddWorkspaceDialogOpen(false);
      local.setPrefs((prev) => ({ ...prev, hasCompletedOnboarding: true }));
      toast.success(t("workspace_list.create_success", { name: result.name }));
      await adoptCreatedWorkspace(result.workspaceId);
    } finally {
      setAddWorkspaceBusy(false);
    }
  }, [adoptCreatedWorkspace, client, existingWorkspacePaths, local, resolveStorageDir]);

  // 与 restore effect 同口径：即将恢复上次会话时禁止指引改侧栏（冷启动闪过首页）。
  const newTaskGuideChromeAllowed = useMemo(() => {
    const pendingManagerHandoff = peekPendingManagerComposerHandoff();
    const preferNewTaskDraft = Boolean(
      getDraftActiveLeadAgent()
      || peekPendingExpertPreset({ kind: "draft" })
      || (
        pendingManagerHandoff
        && managerHandoffMatchesRoute(pendingManagerHandoff, {
          workspaceId: selectedWorkspaceId,
          sessionId: null,
          navigationState: location.state,
        })
      )
      || peekPendingSkillTryoutDraft() !== null
    );
    const sessions = sessionsByWorkspaceId[selectedWorkspaceId] ?? [];
    return resolveNewTaskGuideChromeGate({
      loading,
      selectedSessionId,
      selectedWorkspaceId,
      creatingWorkspace: creatingWorkspaceRef.current,
      pendingOpenSession: Boolean(pendingOpenSessionRef.current),
      pendingNewTaskDraft: Boolean(pendingNewTaskDraftRef.current),
      newTaskDraftWorkspaceId: newTaskDraftWorkspaceRef.current,
      sessionIds: sessions
        .map((session: { id?: string } | null | undefined) => session?.id)
        .filter((id: string | undefined): id is string => Boolean(id)),
      preferNewTaskDraft,
    }) === "allowed";
  }, [
    loading,
    location.state,
    selectedSessionId,
    selectedWorkspaceId,
    sessionsByWorkspaceId,
  ]);

  // newTaskDraftProps 依赖「添加工作空间」双入口 handler,整体放在 handler 集群之后
  // (原先位于 handleSelectWorkspaceForNewTaskDraft 之后,前移引用会触发 TDZ)。
  const newTaskDraftProps = useMemo<NewTaskDraftProps>(() => ({
    guideChromeAllowed: newTaskGuideChromeAllowed,
    selectedModel: newTaskDraftModel ?? { providerID: "", modelID: "" },
    allowAutoModel,
    modelUnavailable: draftSelectedModelUnavailable,
    modelPreparing,
    modelReadiness,
    onModelReadinessRetry: retrySelectedWorkspaceModels,
    onModelReadinessResolve: resolveSelectedWorkspaceModels,
    modelReadinessResolveLabel: selectedWorkspaceModelResolveLabel,
    modelPickerOpen: compactModelPickerOpen,
    onModelPickerOpenChange: setCompactModelPickerOpen,
    onModelBehaviorOpenChange: handleModelBehaviorOpen,
    onModelChange: (model: ModelRef) => {
      setDraftSelectedModel(model);
      // picker 选中即记忆(用户级:新建任务草稿默认勾选;无需发送)。
      rememberModelSwitch({ setPrefs: local.setPrefs, model });
      setCompactModelPickerOpen(false);
    },
    permissionMode: draftPermissionMode,
    onPermissionModeChange: setDraftPermissionMode,
    modelVariantLabel,
    modelVariant: modelVariantValue,
    modelBehaviorOptions,
    onModelVariantChange: (value: string | null) => {
      local.setPrefs((previous) => ({ ...previous, modelVariant: value }));
    },
    agentLabel: draftSelectedAgent ? draftSelectedAgent.charAt(0).toUpperCase() + draftSelectedAgent.slice(1) : t("session.default_agent"),
    selectedAgent: draftSelectedAgent,
    listAgents: async () => {
      if (!opencodeClient) return [];
      const list = unwrap(await opencodeClient.app.agents());
      return list.filter((agent) => !agent.hidden && agent.mode !== "subagent");
    },
    onSelectAgent: setDraftSelectedAgent,
    listCommands: listSlashCommands,
    // 与会话视图消费同一份 React Query 缓存（session-skill-display-state），
    // 强制拉新写回共享键——首页选完技能首发后，会话气泡能用同一份最新
    // 显示名反解析胶囊，不再退化为 `Load [skill x] ...` 原文。
    listSkills: async (): Promise<SkillCard[]> => {
      const endpoint = selectedWorkspaceEndpoint;
      if (!endpoint) return [];
      const state = await refreshSessionSkillDisplayState(getReactQueryClient(), {
        client: endpoint.client,
        workspaceId: endpoint.localWorkspaceId,
        serverWorkspaceId: endpoint.workspaceId,
        accountId,
      });
      // 只取收窄后的选择器列表（两档：用户技能 + 内置技能）；会话视图仍消费未收窄的 state.skills。
      return state.pickerSkills;
    },
    onToggleConnector: handleToggleConnector,
    onToggleInternalConnector: handleToggleInternalConnector,
    onNavigateToConnectors: handleNavigateToConnectors,
    onNavigateToExperts: handleNavigateToExperts,
    onNavigateToMyExperts: handleNavigateToMyExperts,
    searchFiles: searchWorkspaceFiles,
    onOpenSettingsSection: handleOpenComposerSettingsSection,
    attachmentsEnabled: true,
    isRemoteWorkspace: selectedWorkspace?.workspaceType === "remote",
    isSandboxWorkspace: selectedWorkspace ? isSandboxWorkspace(selectedWorkspace) : false,
    busy: firstSendBusy,
    onSend: sessionSendController.sendNewTaskDraft,
    workspaces: workspaces.map((w) => ({ id: w.id, name: w.displayNameResolved })),
    selectedWorkspaceId: (loading && workspaces.length > 0) ? newTaskDraftStableWorkspaceIdRef.current : selectedWorkspaceId,
    onSelectWorkspace: handleSelectWorkspaceForNewTaskDraft,
    onAddWorkspaceByLocalFolder: handleAddWorkspaceByLocalFolder,
    onAddWorkspaceInDefaultStorage: handleOpenAddWorkspaceInDefaultStorage,
    canCreateInDefaultStorage,
  }), [allowAutoModel, canCreateInDefaultStorage, compactModelPickerOpen, draftSelectedAgent, draftSelectedModelUnavailable, firstSendBusy, handleAddWorkspaceByLocalFolder, handleModelBehaviorOpen, handleNavigateToConnectors, handleNavigateToExperts, handleNavigateToMyExperts, handleOpenAddWorkspaceInDefaultStorage, handleOpenComposerSettingsSection, handleOpenSettings, handleSelectWorkspaceForNewTaskDraft, handleToggleConnector, handleToggleInternalConnector, listSlashCommands, loading, local, modelBehaviorOptions, modelPreparing, modelReadiness, modelVariantLabel, modelVariantValue, newTaskDraftModel, newTaskGuideChromeAllowed, opencodeClient, resolveSelectedWorkspaceModels, retrySelectedWorkspaceModels, searchWorkspaceFiles, selectedWorkspace, selectedWorkspaceEndpoint, selectedWorkspaceId, selectedWorkspaceModelResolveLabel, selectedWorkspaceRoot, sessionSendController, setDraftSelectedAgent, workspaces]);

  const handleCreateRemoteWorkspace = useCallback(async (input: {
    openworkHostUrl?: string | null;
    openworkToken?: string | null;
    directory?: string | null;
    displayName?: string | null;
  }) => {
    const baseUrlValue = input.openworkHostUrl?.trim() ?? "";
    if (!baseUrlValue) return false;
    setCreateWorkspaceRemoteBusy(true);
    setCreateWorkspaceRemoteError(null);
    try {
      const remoteType: "openwork" = "openwork";
      const payload = {
        baseUrl: baseUrlValue,
        openworkHostUrl: baseUrlValue,
        openworkToken: input.openworkToken?.trim() || null,
        displayName: input.displayName?.trim() || null,
        directory: input.directory?.trim() || null,
        remoteType,
      };
      let list: WorkspaceList | null = null;
      let createError: unknown = null;
      if (client) {
        list = await client.createRemoteWorkspace(payload).catch((error) => {
          createError = error;
          return null;
        });
      }
      if (!list) {
        if (createError) {
          console.error("[session-route] createRemoteWorkspace failed", createError);
          throw createError instanceof Error ? createError : new Error(String(createError));
        }
        throw new Error("MobileWork server is unavailable. Start or reconnect the server before connecting a remote workspace.");
      }
      const createdId = resolveWorkspaceListSelectedId(list) || list.workspaces[list.workspaces.length - 1]?.id || "";
      setCreateWorkspaceOpen(false);
      // 标记首启默认工作空间已就绪（scratch-bootstrap 等启动期任务在此之后才运行）。
      local.setPrefs((prev) => ({ ...prev, hasCompletedOnboarding: true }));
      // If no default workspace exists yet, pin this one.
      // P2(C1):只写首帧缓存;本地工作区由 C3 迁移路径在随后的 refresh 中断言到
      // server(server 拒绝 remote 默认,C3 的 local 守卫会跳过 remote pin)。
      if (!defaultWorkspaceId?.trim() && createdId) {
        writeDefaultWorkspaceId(createdId);
      }
      await refreshRouteState();
      return true;
    } catch (error) {
      setCreateWorkspaceRemoteError(error instanceof Error ? error.message : t("app.unknown_error"));
      return false;
    } finally {
      setCreateWorkspaceRemoteBusy(false);
    }
  }, [client, local, refreshRouteState]);

  // 勿对 SandboxProvider 使用 key={selectedWorkspaceId}：会连带重挂 AppShellLayout/侧栏，
  // 清空「空间」下工作区展开态（点「任务」切到另一工作区会话时，已展开的文件夹被收起）。
  // 沙箱 UI 状态已在 provider 内按 workspaceId/sessionId effect 复位；查询键也含 workspaceId。
  return (
    <SandboxProvider endpoint={opencodeBaseUrl} client={opencodeClient} workspaceId={selectedWorkspaceEndpoint?.localWorkspaceId ?? selectedWorkspaceId ?? ""} sessionId={selectedSessionId}
      getPermissionMode={(id) => getSessionPermissionMode(selectedWorkspaceId ?? "", id)}
      onEnableFullAccess={(id) => permissionController.enableFullAccess(id)}>
    <WorkspaceProvider
      client={opencodeClient}
      opencodeBaseUrl={opencodeBaseUrl}
      selectedWorkspaceId={selectedWorkspaceEndpoint?.localWorkspaceId ?? selectedWorkspaceId ?? ""}
      selectedWorkspaceRoot={selectedWorkspaceRoot}
    >
    {opencodeClient && selectedWorkspaceEndpoint && opencodeBaseUrl ? (
      <ReactSessionRuntime
        // 会话缓存、审批和恢复都用本机登记编号；远端编号只解释服务端事件。
        workspaceId={selectedWorkspaceEndpoint.localWorkspaceId}
        serverWorkspaceId={selectedWorkspaceEndpoint.workspaceId}
        assertCurrent={selectedWorkspaceEndpoint.assertCurrent}
        sessionId={selectedSessionId}
        activeSessionIds={activeSelectedWorkspaceSessionIds}
        opencodeBaseUrl={opencodeBaseUrl}
        opencodeAuth={selectedWorkspaceOpencodeAuth}
        onSessionUpdated={handleRuntimeSessionUpdated}
      />
    ) : null}
    {selectedSessionId && <GuardApprovalHost key={`${accountId}:${selectedSessionId}`} sessionId={selectedSessionId} resolveConnection={resolveOpenworkConnection} />}
    <AppShellLayout
      sidebar={
      <AppShellSidebar
        workspaceSessionGroups={workspaceSessionGroups}
        selectedWorkspaceId={sidebarActiveWorkspaceId}
        selectedSessionId={selectedSessionId}
        developerMode={false}
        sessionStatusById={sidebarSessionStatusById}
        deliverableBySessionId={sidebarDeliverableById}
        viewedAtById={sidebarViewedAtById}
        connectingWorkspaceId={null}
        workspaceConnectionStateById={workspaceConnectionStateById}
        newTaskDisabled={false}
        sidebarHydratedFromCache={Object.values(sessionsByWorkspaceId).some((list) => list.length > 0)}
        startupPhase={effectiveLoading ? "nativeInit" : "ready"}
        onStartNewTask={handleStartNewTask}
        onSelectWorkspace={async (workspaceId) => {
          await activateAndSelectWorkspace(workspaceId);
          const remembered = readLastSessionFor(workspaceId);
          if (remembered && remembered !== selectedSessionId) {
            const known = sessionsByWorkspaceId[workspaceId];
            if (known?.some((session: any) => session?.id === remembered)) {
              navigateToWorkspaceSession(workspaceId, remembered);
            } else {
              navigateToWorkspaceSession(workspaceId);
            }
          } else {
            navigateToWorkspaceSession(workspaceId);
          }
          return true;
        }}
        onOpenSession={handleOpenSession}
        onCreateTaskInWorkspace={(workspaceId) => {
          handleStartNewTaskDraft(workspaceId);
        }}
        onOpenRenameWorkspace={handleOpenRenameWorkspace}
        onSaveRenameWorkspace={handleSaveRenameWorkspace}
        onCancelRenameWorkspace={handleCancelRenameWorkspace}
        renamingWorkspaceId={renamingWorkspaceId}
        onShareWorkspace={handleShareWorkspace}
        onRevealWorkspace={(id) => void handleRevealWorkspace(id)}
        onRevealSessionFolder={handleRevealSessionFolder}
        onRecoverWorkspace={(workspaceId) => runRemoteWorkspaceConnectionCheck(workspaceId, "recover")}
        onTestWorkspaceConnection={(workspaceId) => runRemoteWorkspaceConnectionCheck(workspaceId, "test")}
        onEditWorkspaceConnection={remoteWorkspaceConnectionEditor.open}
        onForgetWorkspace={handleForgetWorkspace}
        onOpenCreateWorkspace={handleOpenCreateWorkspace}
        onAddWorkspaceByLocalFolder={() => void handleAddWorkspaceByLocalFolder()}
        onAddWorkspaceInDefaultStorage={handleOpenAddWorkspaceInDefaultStorage}
        canCreateInDefaultStorage={canCreateInDefaultStorage}
        onReorderWorkspaces={handleReorderWorkspaces}
        onRenameSession={opencodeClient ? handleRenameSession : undefined}
        onDeleteSession={client && selectedWorkspaceId ? handleDeleteSession : undefined}
        onArchiveSession={opencodeClient ? handleArchiveSession : undefined}
      />
      }
    >
        {showModuleOutlet ? (
          <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <Outlet
              context={{
                onStartNewTask: handleStartNewTask,
                newTaskDisabled: false,
                onCreateTaskWithPrompt: handleCreateTaskWithPrompt,
              } satisfies ModuleShellOutletContext}
            />
          </div>
        ) : (
    <SessionPage
      selectedSessionId={selectedSessionId}
      selectedWorkspaceId={selectedWorkspaceId}
      selectedWorkspaceDisplay={selectedWorkspace ? {
        id: selectedWorkspace.id,
        name: selectedWorkspace.name ?? undefined,
        displayName: selectedWorkspace.displayNameResolved,
        workspaceType: selectedWorkspace.workspaceType,
      } : { workspaceType: "local" }}
      selectedWorkspaceRoot={selectedWorkspaceRoot}
      selectedWorkspaceError={selectedWorkspaceError}
      runtimeWorkspaceId={selectedWorkspaceEndpoint?.localWorkspaceId || null}
      serverWorkspaceId={selectedWorkspaceEndpoint?.workspaceId || null}
      opencodeBaseUrl={opencodeBaseUrl}
      opencodeAuth={selectedWorkspaceOpencodeAuth}
      workspaces={workspaces}
      clientConnected={canCreateTask}
      openworkServerStatus={client ? "connected" : "disconnected"}
      openworkServerClient={selectedWorkspaceEndpoint?.client ?? client}
      developerMode={typeof window !== "undefined" && window.localStorage.getItem("openwork.developerMode") === "1"}
      headerStatus={canCreateTask ? t("status.connected") : t("session.loading_detail")}
      busyHint={effectiveLoading ? t("session.loading_detail") : null}
      startupPhase={effectiveLoading ? "nativeInit" : "ready"}
      providerConnectedIds={providerConnectedIds}
      hasUsableModel={hasUsableModel}
      providers={providers}
      mcpConnectedCount={mcpConnectedCount}
      onSendFeedback={() => {
        platform.openLink(
          buildFeedbackUrl({
            entrypoint: "status-bar",
          }),
        );
      }}
      onOpenSettings={() => handleOpenSettings("/settings/general")}
      onOpenProviderAuth={() => {
        sessionProviderAuthStore.openProviderAuthModal({ returnFocusTarget: "composer" });
      }}
      providerAuthModal={sessionProviderAuthSnapshot.providerAuthModalOpen ? {
        open: true,
        loading: false,
        submitting: sessionProviderAuthSnapshot.providerAuthBusy,
        error: sessionProviderAuthSnapshot.providerAuthError,
        preferredProviderId: sessionProviderAuthSnapshot.providerAuthPreferredProviderId,
        workerType: sessionProviderAuthSnapshot.providerAuthWorkerType,
        providers: sessionProviderAuthSnapshot.providerAuthProviders.filter(
          (provider) => !isDesktopProviderBlocked({ providerId: provider.id, checkRestriction: checkDesktopRestriction }),
        ),
        connectedProviderIds: providerConnectedIds,
        authMethods: Object.fromEntries(
          Object.entries(sessionProviderAuthSnapshot.providerAuthMethods).filter(
            ([providerId]) => !isDesktopProviderBlocked({ providerId, checkRestriction: checkDesktopRestriction }),
          ),
        ),
        onSelect: sessionProviderAuthStore.startProviderAuth,
        onSubmitApiKey: async (providerId, apiKey) => {
          const result = await sessionProviderAuthStore.submitProviderApiKey(providerId, apiKey);
          setRecentProviderIds(new Set([providerId]));
          setModelPickerQuery("");
          setModelPickerOpen(true);
          return result;
        },
        onSubmitOAuth: sessionProviderAuthStore.completeProviderAuthOAuth,
        onRefreshProviders: sessionProviderAuthStore.refreshProviders,
        onClose: () => sessionProviderAuthStore.closeProviderAuthModal(),
      } : null}
      sidebar={{
        workspaceSessionGroups,
        selectedWorkspaceId,
        selectedSessionId,
        developerMode: false,
        sessionStatusById: sidebarSessionStatusById,
        deliverableBySessionId: sidebarDeliverableById,
        viewedAtById: sidebarViewedAtById,
        connectingWorkspaceId: null,
        workspaceConnectionStateById,
        newTaskDisabled: false,
        onStartNewTask: handleStartNewTask,
        sidebarHydratedFromCache: Object.values(sessionsByWorkspaceId).some((list) => list.length > 0),
        startupPhase: effectiveLoading ? "nativeInit" : "ready",
        onSelectWorkspace: async (workspaceId) => {
          await activateAndSelectWorkspace(workspaceId);
          const remembered = readLastSessionFor(workspaceId);
          if (remembered && remembered !== selectedSessionId) {
            const known = sessionsByWorkspaceId[workspaceId];
            if (known?.some((session: any) => session?.id === remembered)) {
              navigateToWorkspaceSession(workspaceId, remembered);
            } else {
              navigateToWorkspaceSession(workspaceId);
            }
          } else {
            navigateToWorkspaceSession(workspaceId);
          }
          return true;
        },
        onOpenSession: handleOpenSession,
        onCreateTaskInWorkspace: (workspaceId) => {
          // Same draft surface as the 新建任务 button — no eager session create.
          handleStartNewTaskDraft(workspaceId);
        },
        onCreateTaskWithPrompt: handleCreateTaskWithPrompt,
        onOpenRenameWorkspace: handleOpenRenameWorkspace,
        onShareWorkspace: handleShareWorkspace,
        onRevealWorkspace: (id) => void handleRevealWorkspace(id),
        onRevealSessionFolder: handleRevealSessionFolder,
        onRecoverWorkspace: (workspaceId) => runRemoteWorkspaceConnectionCheck(workspaceId, "recover"),
        onTestWorkspaceConnection: (workspaceId) => runRemoteWorkspaceConnectionCheck(workspaceId, "test"),
        onEditWorkspaceConnection: remoteWorkspaceConnectionEditor.open,
        onForgetWorkspace: handleForgetWorkspace,
        onOpenCreateWorkspace: handleOpenCreateWorkspace,
        onReorderWorkspaces: handleReorderWorkspaces,
      }}
      surface={surfaceProps}
      newTaskDraft={newTaskDraftProps}
      history={{
        canUndo: false,
        canRedo: false,
        busyAction: null,
        onUndo: () => {},
        onRedo: () => {},
      }}
      todos={todos}
      sessionLoadingById={(sessionId) => Boolean(
        sessionId &&
        sessionId === selectedSessionId &&
        (effectiveLoading || sessionIndexResolution?.sessionId === sessionId),
      )}
      shareWorkspaceModal={
        shareWorkspaceState.shareWorkspaceOpen
          ? {
              open: true,
              onClose: shareWorkspaceState.closeShareWorkspace,
              workspaceName: shareWorkspaceState.shareWorkspaceName,
              workspaceDetail: shareWorkspaceState.shareWorkspaceDetail,
              fields: shareWorkspaceState.shareFields,
              remoteAccess:
                isDesktopRuntime() && shareWorkspaceState.shareWorkspace?.workspaceType === "local"
                  ? {
                      enabled: openworkServerSettings.remoteAccessEnabled === true,
                      busy: remoteAccessRestart.busy,
                      error: remoteAccessRestart.error,
                      status: remoteAccessRestart.status,
                      onSave: handleSaveShareRemoteAccess,
                    }
                  : undefined,
              note: shareWorkspaceState.shareNote,
              onExportConfig:
                shareWorkspaceState.exportDisabledReason === null
                  ? () => {
                      const id = shareWorkspaceState.shareWorkspaceId;
                      if (!id) return;
                      void handleExportWorkspaceConfig(id);
                    }
                  : undefined,
              exportDisabledReason: shareWorkspaceState.exportDisabledReason,
            }
          : null
      }
      activePermission={activePermission}
      activePermissionDecision={activePermissionDecision}
      permissionReplyBusy={permissionReplyBusy}
      respondPermission={permissionController.respondPermission}
      onEnableFullAccess={permissionController.enableFullAccess}
      activeQuestion={activeQuestion}
      questionReplyBusy={questionReplyBusy}
      respondQuestion={respondQuestion}
      safeStringify={safeStringify}
      onRenameSession={opencodeClient ? handleRenameSession : undefined}
      onDeleteSession={client && selectedWorkspaceId ? handleDeleteSession : undefined}
      onArchiveSession={opencodeClient ? handleArchiveSession : undefined}
      statusBar={{ loading: showPreparingStatus }}
      notFoundMessage={routeNotFoundMessage}
      onAccessibleTargetsChange={setPaletteAccessibleTargets}
    />
        )}
    </AppShellLayout>
    {firstSendOverlay ? (
      <BrandProgressOverlay
        state={{
          status: firstSendOverlay.error ? "error" : "running",
          title: t("progress.send.title"),
          steps: withPresetUpdateStep(firstSendSteps, {
            needed: (firstSendOverlay.presetUpdates?.length ?? 0) > 0,
            detail: firstSendOverlay.presetUpdateDetail ?? undefined,
          }),
          activeStepId: firstSendOverlay.phase,
          errorTitle: firstSendOverlay.error
            ? firstSendErrorTitle(firstSendOverlay.phase)
            : null,
          errorMessage: firstSendOverlay.error,
          actions: firstSendOverlay.error
            ? firstSendRecoveryActions(firstSendOverlay)
            // 运行态也给出口：技能应用可能要等到 busy 消失（甚至到超时）或用户先处理待确认，
            // 旧实现此时浮层没有任何按钮，用户只能 ⌘R 重载界面再重发。
            : [{
                id: "dismiss",
                label: t("progress.action.back_to_edit"),
                variant: "secondary",
                onSelect: () => {
                  setFirstSendOverlay(null);
                },
              }],
        }}
      />
    ) : null}
    <CreateWorkspaceModal
      open={createWorkspaceOpen}
      onClose={() => {
        setCreateWorkspaceOpen(false);
        setCreateWorkspaceError(null);
      }}
      onConfirm={handleCreateWorkspace}
      onConfirmRemote={handleCreateRemoteWorkspace}
      onPickFolder={() => pickDirectory({ title: t("onboarding.authorize_folder") }) as Promise<string | null>}
      submitting={createWorkspaceBusy}
      localError={createWorkspaceError}
      remoteSubmitting={createWorkspaceRemoteBusy}
      remoteError={createWorkspaceRemoteError}
    />
    <CreateInDefaultStorageDialog
      open={addWorkspaceDialogOpen}
      onClose={() => {
        setAddWorkspaceDialogOpen(false);
        setAddWorkspaceError(null);
      }}
      onSubmit={(name) => handleSubmitCreateInDefaultStorage(name)}
      submitting={addWorkspaceBusy}
      error={addWorkspaceError}
      storageDir={defaultStorageDir ?? ""}
      existingWorkspacePaths={existingWorkspacePaths}
    />
    {connectorKeyEditor ? (
      <McpKeyModal
        connector={connectorKeyEditor.connector}
        saved={connectorOverrides[connectorKeyEditor.connector.id]?.secrets ?? {}}
        onClose={() => setConnectorKeyEditor(null)}
        onSave={(secrets) => void saveConnectorKeys(secrets)}
      />
    ) : null}
    <CreateRemoteWorkspaceModal
      open={remoteWorkspaceConnectionEditor.workspace !== null}
      onClose={remoteWorkspaceConnectionEditor.close}
      onConfirm={(input) => void remoteWorkspaceConnectionEditor.save(input)}
      initialValues={remoteWorkspaceConnectionEditor.initialValues}
      submitting={remoteWorkspaceConnectionEditor.busy}
      error={remoteWorkspaceConnectionEditor.error}
      title={t("dashboard.edit_remote_workspace_title")}
      subtitle={t("dashboard.edit_remote_workspace_subtitle")}
      confirmLabel={t("dashboard.edit_remote_workspace_confirm")}
    />
    {/* <RenameWorkspaceModal
      open={renameWorkspaceId !== null}
      title={renameWorkspaceTitle}
      busy={renameWorkspaceBusy}
      canSave={!renameWorkspaceBusy && renameWorkspaceTitle.trim().length > 0}
      onClose={() => {
        if (renameWorkspaceBusy) return;
        setRenameWorkspaceId(null);
        setRenameWorkspaceTitle("");
      }}
      onSave={() => void handleSaveRenameWorkspace()}
      onTitleChange={setRenameWorkspaceTitle}
    /> */}
    <CommandPalette
      open={commandPaletteOpen}
      onClose={() => setCommandPaletteOpen(false)}
      onCreateNewSession={() => {
        handleStartNewTask(selectedWorkspaceId);
      }}
      onOpenSession={handleOpenSession}
      onOpenSettings={(route) => handleOpenSettings(route ?? "/settings/general")}
      accessibleTargets={paletteAccessibleTargets}
      onOpenAccessibleTarget={(target) => {
        try {
          window.dispatchEvent(new CustomEvent("openwork-open-accessible-target", { detail: target }));
        } catch {
          // ignore event dispatch failures
        }
      }}
      onHideAccessibleTarget={(target) => {
        try {
          window.dispatchEvent(new CustomEvent("openwork-hide-accessible-target", { detail: target }));
        } catch {
          // ignore event dispatch failures
        }
      }}
      sessions={paletteSessionOptions}
    />
    <ModelPickerModal
      open={modelPickerOpen}
      options={allowedModelOptions}

      query={modelPickerQuery}
      setQuery={setModelPickerQuery}
      target="default"
      current={selectedWorkspaceModel ?? ({ providerID: "", modelID: "" } satisfies ModelRef)}
      onSelect={(next: ModelRef) => {
        setSelectedWorkspaceModel(next);
        setModelPickerOpen(false);
        focusPromptSoon();
      }}
      disabledProviders={disabledProviderIds}
      onBehaviorChange={() => {}}
      onToggleProvider={(providerId, enable) => {
        // 与设置页共用服务端项目配置写入及重载标记，不经代理直写引擎配置。
        void sessionProviderAuthStore.ensureProjectProviderDisabledState(providerId, !enable).catch((error: unknown) => {
          console.warn("[model-picker] 切换服务商启用状态失败", error);
        });
      }}
      onOpenSettings={() => {
        setModelPickerOpen(false);
        resolveSelectedWorkspaceModels();
      }}
      onClose={() => { setModelPickerOpen(false); setRecentProviderIds(new Set()); }}
    />
    </WorkspaceProvider>
    </SandboxProvider>
  );
}
