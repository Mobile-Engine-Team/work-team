/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePanelRef } from "react-resizable-panels";
import { useNavigate } from "react-router-dom";
import { ChevronRight, Mic2 } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SessionRightRailGlyph, SessionSearchGlyph, WorkspaceFolderGlyph } from "../../../design-system/mw-glyphs";

import { t } from "../../../../i18n";
import { openIssueFeedbackReport } from "@/react-app/domains/settings/mobilework/components/issue-feedback-host";
import { MOBILEWORK_EXTENSION_CATALOG } from "../../../../app/constants";
import { type OpenworkServerClient, type OpenworkServerStatus } from "../../../../app/lib/openwork-server";
import { getDisplaySessionTitle } from "../../../../app/lib/session-title";
import { usePendingSessionTitleStore } from "../status/pending-session-title-store";
import type { BootPhase } from "../../../../app/lib/startup-boot";
import { openDesktopUrl, type WorkspaceInfo } from "../../../../app/lib/desktop";
import type { OpencodeAuth } from "../../../../app/lib/opencode";
import type {
  PendingPermission,
  PendingQuestion,
  ProviderListItem,
  TodoItem,
  WorkspaceConnectionState,
  WorkspaceSessionGroup,
} from "../../../../app/types";
import type { ShareWorkspaceModalProps } from "../../workspace/types";
import { Button } from "@/components/ui/button";
import ProviderAuthModal, { type ProviderAuthModalProps } from "../../connections/provider-auth/provider-auth-modal";
import { NewTaskDraft, type NewTaskDraftProps } from "./new-task-draft";
import { SessionSurface, type SessionSurfaceProps } from "../surface/session-surface";
import type { PermissionDecision } from "../permission-decision";
import { SessionSearchBar } from "../surface/session-search-bar";
import { HistoryQuestionsButton } from "../history-questions/history-questions-button";
import { useHistoryQuestionsMessages } from "../history-questions/history-questions-source";
import { promptWithSkillTokens } from "../surface/composer/skill-tokens";
import { WelcomeHero } from "../surface/welcome-hero";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { ShareWorkspaceModal } from "../../workspace/share-workspace-modal";
import { StatusBar, type StatusBarProps } from "./status-bar";
import { OwDotTicker } from "../../../shell/dot-ticker";
import { SessionCollapsedHeaderActions } from "../../../shell/sidebar-collapsed-chrome";
import { SessionTitleEditor } from "./session-title-editor";
import { useReactRenderWatchdog } from "../../../shell/react-render-watchdog";
import { useShellConfig } from "../../../shell/shell-config";
import { GLOBAL_VOICE_SIDE_PANEL_KEY, type SidePanelItem, useUiStateStore } from "../../../shell/ui-state-store";

import { isElectronRuntime } from "../../../../app/utils";
import { isCollectibleArtifactTarget, type OpenTarget } from "../artifacts/open-target";
import { isTrackableAccessibleTarget, useHiddenAccessibleTargets } from "../artifacts/hidden-accessible-targets";
import { VoicePanel } from "../voice/voice-panel";
import { WorkbenchPanel } from "../panel/workbench-panel";
import { OPEN_WORKBENCH_EVENT, openWorkbenchArtifact, useWorkbenchStore, type OpenWorkbenchDetail, type WorkbenchPrimaryMode } from "../panel/workbench-store";

import {
  browserScopeIsActive,
  sameBrowserPanelScope,
  type BrowserPanelScope,
  usePanelTabStore,
  useSessionPanelState,
} from "../panel/panel-tab-store";
import { readBrowserScopeState, useBrowserScopeActivation } from "../panel/use-side-panel-tabs";
import { useBrowserPanelCloseSync } from "../panel/use-browser-panel-close-sync";
import { SIDEBAR_MIN_WIDTH } from "../../../shell/sidebar-responsive";
import { SESSION_COLUMN_MIN_WIDTH, useWorkbenchResize, WORKBENCH_NARROW_MAX_WIDTH, WORKBENCH_NARROW_MIN_WIDTH, WORKBENCH_NARROW_WIDTH } from "../panel/use-workbench-resize";
import { useSessionPageControlActions } from "../control/session-page-control-actions";
import { useWorkspaceShellLayout } from "../../../shell/workspace-shell-layout";
import { getExtensionId, isOpenWorkExtensionEnabled, MOBILEWORK_EXTENSION_STATE_CHANGED } from "../../settings/extension-state";
import { cn } from "@/lib/utils";

const STARTUP_SKELETON_ROWS = [
  { id: "intro", titleWidth: "42%", bodyWidth: "88%" },
  { id: "middle", titleWidth: "56%", bodyWidth: "88%" },
  { id: "final", titleWidth: "36%", bodyWidth: "74%" },
];
const EMPTY_TRANSCRIPT_TARGETS: OpenTarget[] = [];

type StatusBarOverrides = Pick<
  StatusBarProps,
  | "loading"
  | "showSettingsButton"
  | "settingsOpen"
>;

export type SessionPageHistoryControls = {
  canUndo: boolean;
  canRedo: boolean;
  busyAction: "undo" | "redo" | null;
  onUndo: () => void | Promise<void>;
  onRedo: () => void | Promise<void>;
};

export type SessionPageSidebarProps = {
  workspaceSessionGroups: WorkspaceSessionGroup[];
  selectedWorkspaceId: string;
  selectedSessionId: string | null;
  developerMode: boolean;
  sessionStatusById: Record<string, string>;
  deliverableBySessionId?: Record<string, { count: number; lastAt: number; errored?: boolean }>;
  viewedAtById?: Record<string, number>;
  connectingWorkspaceId: string | null;
  workspaceConnectionStateById: Record<string, WorkspaceConnectionState>;
  newTaskDisabled: boolean;
  sidebarHydratedFromCache: boolean;
  startupPhase: BootPhase;
  onSelectWorkspace: (workspaceId: string) => Promise<boolean> | boolean | void;
  onOpenSession: (workspaceId: string, sessionId: string) => void;
  onCreateTaskInWorkspace: (workspaceId: string) => void;
  onCreateTaskWithPrompt?: (workspaceId: string, prompt: string, files?: File[]) => void;
  /** Open the draft "new task" surface without creating a session (lazy create on send). */
  onStartNewTask?: () => void;
  onOpenRenameWorkspace: (workspaceId: string) => void;
  onShareWorkspace: (workspaceId: string) => void;
  onRevealWorkspace: (workspaceId: string) => void;
  onRevealSessionFolder?: (sessionId: string) => void;
  onRecoverWorkspace: (workspaceId: string) => Promise<boolean> | boolean | void;
  onTestWorkspaceConnection: (workspaceId: string) => Promise<boolean> | boolean | void;
  onEditWorkspaceConnection: (workspaceId: string) => void;
  onForgetWorkspace: (workspaceId: string) => void;
  onOpenCreateWorkspace: () => void;
  onReorderWorkspaces?: (workspaceIds: string[]) => void;
};

export type SessionPageSurfaceProps = Omit<
  SessionSurfaceProps,
  "client" | "workspaceId" | "serverWorkspaceId" | "sessionId" | "opencodeBaseUrl" | "opencodeAuth"
>;

export type SessionPageProps = {
  selectedSessionId: string | null;
  selectedWorkspaceId: string;
  selectedWorkspaceDisplay: {
    id?: string;
    name?: string;
    displayName?: string;
    workspaceType?: WorkspaceInfo["workspaceType"];
  };
  selectedWorkspaceRoot: string;
  selectedWorkspaceError?: string | null;
  runtimeWorkspaceId: string | null;
  serverWorkspaceId: string | null;
  /**
   * Pre-built MobileWork SDK base URL for the selected workspace's owning
   * server. The parent route resolves this through `resolveWorkspaceEndpoint`
   * so we never compose `<baseUrl>/workspace/<id>/opencode` here.
   */
  opencodeBaseUrl?: string | null;
  opencodeAuth?: OpencodeAuth;
  workspaces: WorkspaceInfo[];
  clientConnected: boolean;
  openworkServerStatus: OpenworkServerStatus;
  openworkServerClient: OpenworkServerClient | null;
  developerMode: boolean;
  headerStatus: string;
  busyHint: string | null;
  startupPhase: BootPhase;
  providerConnectedIds: string[];
  hasUsableModel?: boolean;
  providers?: ProviderListItem[];
  mcpConnectedCount: number;
  onSendFeedback: () => void;
  onOpenSettings: () => void;
  sidebar: SessionPageSidebarProps;
  surface?: SessionPageSurfaceProps | null;
  /** Composer props for the pre-session draft "new task" landing surface. */
  newTaskDraft?: NewTaskDraftProps | null;
  history?: SessionPageHistoryControls | null;
  todos: TodoItem[];
  sessionLoadingById: (sessionId: string | null) => boolean;
  shareWorkspaceModal?: ShareWorkspaceModalProps | null;
  providerAuthModal?: ProviderAuthModalProps | null;
  activePermission?: PendingPermission | null;
  /** 当前权限卡的判定结果（等级/影响/可恢复性），透传给 SessionSurface。 */
  activePermissionDecision?: PermissionDecision | null;
  permissionReplyBusy?: boolean;
  respondPermission?: (requestID: string, reply: "once" | "reject" | "type") => void;
  /**
   * 权限弹窗「开启完全访问权限」按钮:切到 full 档 + 清当前所有 pending。
   * 与新增任务页面的「完全访问权限」逻辑等价(见 session-route enableFullAccess)。
   */
  onEnableFullAccess?: (sessionId?: string) => void;
  safeStringify?: (value: unknown) => string;
  activeQuestion?: PendingQuestion | null;
  questionReplyBusy?: boolean;
  respondQuestion?: (requestID: string, answers: string[][]) => void;
  statusBar?: Partial<StatusBarOverrides>;
  notFoundMessage?: string | null;
  onOpenProviderAuth?: () => void;
  onDeleteSession?: (sessionId: string) => Promise<void> | void;
  onRenameSession?: (sessionId: string, title: string) => Promise<void> | void;
  onArchiveSession?: (sessionId: string, archived: boolean) => Promise<void> | void;
  onAccessibleTargetsChange?: (targets: OpenTarget[]) => void;
};

function sessionTitleForId(
  groups: WorkspaceSessionGroup[],
  id: string | null | undefined,
  pendingTitle?: string,
) {
  if (!id) return "";
  const sessionsById = new Map(groups.flatMap((group) => group.sessions.map((session) => [session.id, session] as const)));
  const match = sessionsById.get(id);
  return match ? getDisplaySessionTitle(match.title, pendingTitle) : "";
}

export function SessionPage(props: SessionPageProps) {
  const navigate = useNavigate();
  const { config: shellConfig } = useShellConfig();
  const browserPanelScope = useMemo<BrowserPanelScope | null>(() => {
    const projectId = props.runtimeWorkspaceId?.trim() ?? "";
    const displayRootSessionId = props.selectedSessionId?.trim() ?? "";
    return projectId && displayRootSessionId
      ? { projectId, displayRootSessionId }
      : null;
  }, [props.runtimeWorkspaceId, props.selectedSessionId]);
  useBrowserScopeActivation(browserPanelScope);
  const sessionSidePanel = useUiStateStore((state) => (
    props.selectedSessionId ? state.sidePanelState[props.selectedSessionId] ?? null : null
  ));
  const voiceSidePanelOpen = useUiStateStore((state) => state.sidePanelState[GLOBAL_VOICE_SIDE_PANEL_KEY] === "voice");
  const setSidePanelState = useUiStateStore((state) => state.setSidePanelState);
  const toggleSidePanelState = useUiStateStore((state) => state.toggleSidePanelState);
  const closeTab = usePanelTabStore((state) => state.closeTab);
  const transcriptTargets = usePanelTabStore((state) => (
    props.selectedSessionId ? state.transcriptArtifactTargets[props.selectedSessionId] ?? EMPTY_TRANSCRIPT_TARGETS : EMPTY_TRANSCRIPT_TARGETS
  ));
  const sessionPanelState = useSessionPanelState(browserPanelScope);
  const { hiddenAccessibleTargetIds, removeAccessibleTarget } = useHiddenAccessibleTargets({
    workspaceId: props.selectedWorkspaceId,
    sessionId: props.selectedSessionId,
    browserPanelScope,
    closeTab,
  });
  const [, setExtensionStateVersion] = useState(0);
  const accessibleTargets = useMemo(
    () => transcriptTargets.filter((target) => isTrackableAccessibleTarget(target) && !hiddenAccessibleTargetIds.has(target.id)),
    [hiddenAccessibleTargetIds, transcriptTargets],
  );
  const artifactFileTargets = useMemo(() => accessibleTargets.filter(isCollectibleArtifactTarget), [accessibleTargets]);
  const workbenchSession = useWorkbenchStore((state) => (
    props.selectedSessionId ? state.sessions[props.selectedSessionId] : undefined
  ));
  // 右栏 580：有待办步骤（待办/运行中/已完成任一非空）或有产物/预览；全空才钉 340。
  const hasWorkbenchOutput = props.todos.length > 0
    || artifactFileTargets.length > 0
    || workbenchSession?.artifactTarget != null
    || workbenchSession?.filePreview != null;
  const activeSidePanel = voiceSidePanelOpen ? "voice" : sessionSidePanel;
  const sidePanelOpen = activeSidePanel !== null;
  const browserResizeEnabled = activeSidePanel === "workbench" && workbenchSession?.mode === "inner-browser";
  // 工作台展开后关闭按钮进右栏顶栏，中间顶栏不再留一份。
  const railCloseInSidebar = sidePanelOpen && activeSidePanel === "workbench";
  const rightPanelOpen = railCloseInSidebar;
  const leftSidebarOpen = useUiStateStore((state) => state.sidebarOpen);
  useEffect(() => {
    // 右栏展开时内容区下限 930，收起后 860。左栏宽度不计入下限，否则卡死 1118 收起阈值。
    void window.__MOBILEWORK_ELECTRON__?.windowControl?.setRightPanelOpenMinimum?.({
      rightPanelOpen,
      sidebarOpen: leftSidebarOpen,
    });
    return () => {
      void window.__MOBILEWORK_ELECTRON__?.windowControl?.setRightPanelOpenMinimum?.(false);
    };
  }, [leftSidebarOpen, rightPanelOpen]);
  const voiceRailActive = activeSidePanel === "voice";
  const voiceExtension = useMemo(
    () => MOBILEWORK_EXTENSION_CATALOG.find((entry) => getExtensionId(entry) === "openwork-voice") ?? null,
    [],
  );
  const voiceExtensionEnabled = voiceExtension ? isOpenWorkExtensionEnabled(voiceExtension) : false;

  useReactRenderWatchdog("SessionPage", {
    selectedSessionId: props.selectedSessionId,
    selectedWorkspaceId: props.selectedWorkspaceId,
    clientConnected: props.clientConnected,
    startupPhase: props.startupPhase,
    hasSurface: Boolean(props.surface),
    workspaceCount: props.workspaces.length,
  });

  const browserPanelRef = usePanelRef();
  const searchRootRef = useRef<HTMLDivElement>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMatchIndex, setSearchMatchIndex] = useState(0);
  const historyQuestions = useHistoryQuestionsMessages(
    props.runtimeWorkspaceId,
    props.selectedSessionId,
  );
  const [searchBarVisible, setSearchBarVisible] = useState(false);

  const setCurrentSidePanel = useCallback((panel: SidePanelItem | null) => {
    setSidePanelState(GLOBAL_VOICE_SIDE_PANEL_KEY, panel === "voice" ? "voice" : null);
    if (panel === "voice") return;
    setSidePanelState(props.selectedSessionId, panel);
  }, [props.selectedSessionId, setSidePanelState]);

  const toggleCurrentSidePanel = useCallback((panel: SidePanelItem) => {
    if (panel === "voice") {
      toggleSidePanelState(GLOBAL_VOICE_SIDE_PANEL_KEY, "voice");
      return;
    }
    setSidePanelState(GLOBAL_VOICE_SIDE_PANEL_KEY, null);
    toggleSidePanelState(props.selectedSessionId, panel);
  }, [props.selectedSessionId, setSidePanelState, toggleSidePanelState]);

  const closeNativeBrowserWorkbench = useCallback(() => {
    const workbenchMode = props.selectedSessionId
      ? useWorkbenchStore.getState().sessions[props.selectedSessionId]?.mode
      : null;
    if (activeSidePanel === "workbench" && workbenchMode === "browser") {
      setCurrentSidePanel(null);
    }
  }, [activeSidePanel, props.selectedSessionId, setCurrentSidePanel]);
  // Closing the last native tab closes only the legacy browser workbench,
  // never the session-scoped BrowserPlaceholder panel.
  useBrowserPanelCloseSync(browserPanelScope, closeNativeBrowserWorkbench);
  const {
    setRightSidebarExpandedWidth: setBrowserPanelWidth,
  } = useWorkspaceShellLayout({
    // 有文档时右栏参考 580；无文档打开走 340。
    expandedRightWidth: WORKBENCH_NARROW_WIDTH,
    minRightWidth: WORKBENCH_NARROW_MIN_WIDTH,
  });
  const {
    workbenchExpanded,
    workbenchLayoutExpanded,
    setWorkbenchExpanded,
    workbenchWidthModeRef,
    setWorkbenchWidthNonce,
    commitBrowserPanelWidth,
  } = useWorkbenchResize({
    panelRef: browserPanelRef,
    sidePanelOpen,
    activeSidePanel,
    browserResizeEnabled,
    hasOutput: hasWorkbenchOutput,
    widthPinKey: props.selectedSessionId ?? "",
    leftSidebarOpen: useUiStateStore((state) => state.sidebarOpen),
    setBrowserPanelWidth,
  });
  // 非全屏右栏从关到开：仅左栏已展开时按档位加宽窗口，避免把收起的左栏撑开。
  // 从开到关时回缩同样的加宽量，保证反复开关不会让窗口越来越宽。
  // 全屏仍走原逻辑（铺满 + 收起左栏），不在这里加宽。
  const wasRightPanelOpenRef = useRef(false);
  useEffect(() => {
    const opened = rightPanelOpen && !wasRightPanelOpenRef.current;
    const closed = !rightPanelOpen && wasRightPanelOpenRef.current;
    wasRightPanelOpenRef.current = rightPanelOpen;
    const invokeDesktop = window.__MOBILEWORK_ELECTRON__?.invokeDesktop;
    if (closed) {
      void invokeDesktop?.("__restoreRightPanelClosedContentWidth").catch(() => undefined);
      return;
    }
    if (!opened) return;
    if (workbenchExpanded) return;
    // 低于阈值时左栏 constrained 收起；加宽会解除 constrained 误展开左栏。
    if (window.innerWidth < SIDEBAR_MIN_WIDTH) return;
    const panelWidth = hasWorkbenchOutput ? WORKBENCH_NARROW_WIDTH : WORKBENCH_NARROW_MIN_WIDTH;
    void invokeDesktop?.("__ensureRightPanelOpenContentWidth", panelWidth).catch(() => undefined);
  }, [hasWorkbenchOutput, rightPanelOpen, workbenchExpanded]);

  useEffect(() => {
    props.onAccessibleTargetsChange?.(accessibleTargets);
  }, [accessibleTargets, props.onAccessibleTargetsChange]);
  const browserUrlForTarget = useCallback((target: OpenTarget) => {
    if (/^wss?:\/\//i.test(target.value)) return target.value.replace(/^ws:/i, "http:").replace(/^wss:/i, "https:");
    return target.value;
  }, []);
  const ensureBrowserTab = useCallback(() => {
    if (!isElectronRuntime() || !browserPanelScope) return;
    if (!browserScopeIsActive(usePanelTabStore.getState(), browserPanelScope)) return;
    const hasBrowserTab = sessionPanelState.tabs.some((tab) => tab.type === "browser");
    if (!hasBrowserTab) {
      void window.__MOBILEWORK_ELECTRON__?.browser?.createTab?.();
    }
  }, [browserPanelScope, sessionPanelState.tabs]);

  const openWorkbenchPane = useCallback((mode: WorkbenchPrimaryMode = "files") => {
    const sessionId = props.selectedSessionId;
    if (!sessionId) return;
    if (mode === "browser") {
      ensureBrowserTab();
    }
    useWorkbenchStore.getState().setMode(sessionId, mode);
    setCurrentSidePanel("workbench");
  }, [ensureBrowserTab, props.selectedSessionId, setCurrentSidePanel]);

  useEffect(() => {
    if (!isElectronRuntime()) return;
    const browser = window.__MOBILEWORK_ELECTRON__?.browser;
    if (!browser) return;
    return browser.onPanelOpened?.((state) => {
      if (!props.selectedSessionId || !browserPanelScope || !state) return;
      const eventScope = state.scopeProjectId && state.scopeSessionId
        ? {
            projectId: state.scopeProjectId,
            displayRootSessionId: state.scopeSessionId,
          }
        : null;
      const currentStore = usePanelTabStore.getState();
      if (
        !eventScope ||
        !sameBrowserPanelScope(eventScope, browserPanelScope) ||
        !sameBrowserPanelScope(currentStore.desiredBrowserScope, browserPanelScope)
      ) return;
      useWorkbenchStore.getState().setMode(props.selectedSessionId, "browser");
      setCurrentSidePanel("workbench");
      void readBrowserScopeState(browserPanelScope, { followElectronActive: true });
    });
  }, [browserPanelScope, props.selectedSessionId, setCurrentSidePanel]);

  const openTarget = useCallback((target: OpenTarget, options?: { auto?: boolean }, sourceSessionId?: string) => {
    if (target.kind === "url" || target.preview === "browser") {
      const url = browserUrlForTarget(target);
      // SPIKE(移除浏览器) 第 1 步：URL 类目标不再开内置浏览器标签页，一律交给系统浏览器。
      //
      // 原实现在 Electron 下走 createTab + 切工作台到 browser 模式，是内置浏览器最主要的
      // 消费方之一。改走系统浏览器的代价：用户会跳出 App，且 agent 之后无法再自动化这个页面。
      // 不改用 iframe —— 大量站点的 CSP frame-ancestors 会直接拒绝。
      if (isElectronRuntime()) {
        void openDesktopUrl(url);
      } else {
        window.open(url, "_blank", "noopener,noreferrer");
      }
      return;
    }
    const sessionId = sourceSessionId ?? props.selectedSessionId;
    if (!sessionId || !isCollectibleArtifactTarget(target)) return;
    // Phase 3e:工作区交付物就地落工作台(读取/编辑),不再外跳 Panel B 的 artifact tab。
    const current = useWorkbenchStore.getState().sessions[sessionId];
    if (options?.auto && current?.mode === "file-preview" && current.artifactTarget?.id === target.id) return;
    openWorkbenchArtifact(sessionId, target);
  }, [browserUrlForTarget, openWorkbenchPane, props.selectedSessionId]);
  const closeRightPane = useCallback(() => {
    workbenchWidthModeRef.current = "default";
    setWorkbenchExpanded(false);
    setCurrentSidePanel(null);
  }, [setCurrentSidePanel]);
  /** 会话顶栏左侧按钮：唯一控制右栏开合。打开时展示产物下拉的第一个文件。 */
  const toggleRightRail = useCallback(() => {
    if (sidePanelOpen) {
      closeRightPane();
      return;
    }
    if (!props.selectedSessionId) return;
    const firstFile = artifactFileTargets[0];
    if (firstFile) {
      openTarget(firstFile);
      return;
    }
    openWorkbenchPane("files");
  }, [artifactFileTargets, closeRightPane, openTarget, openWorkbenchPane, props.selectedSessionId, sidePanelOpen]);
  const handleSelectHistoryQuestion = useCallback((messageId: string) => {
    document.querySelector(`[data-message-id="${messageId}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, []);

  // 监听 Ctrl+F 快捷键切换搜索框
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "f") {
        e.preventDefault();
        setSearchBarVisible((prev) => !prev);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  useSessionPageControlActions({
    browserPanelScope,
    runtimeWorkspaceId: props.runtimeWorkspaceId,
    selectedSessionId: props.selectedSessionId,
    voiceExtensionEnabled,
    activeSidePanel,
    setCurrentSidePanel,
  });
  const openVoiceRailPane = useCallback(() => {
    toggleCurrentSidePanel("voice");
  }, [toggleCurrentSidePanel]);
  useEffect(() => {
    const open = (event: Event) => {
      const requested = (event as CustomEvent<OpenTarget>).detail;
      const target = accessibleTargets.find((item) => item.id === requested?.id || item.value === requested?.value) ?? (
        requested?.kind && requested?.value ? requested : null
      );
      if (target) openTarget(target);
    };
    const hide = (event: Event) => {
      const requested = (event as CustomEvent<OpenTarget>).detail;
      const target = accessibleTargets.find((item) => item.id === requested?.id || item.value === requested?.value);
      if (target) removeAccessibleTarget(target);
    };
    window.addEventListener("openwork-open-accessible-target", open);
    window.addEventListener("openwork-hide-accessible-target", hide);
    return () => {
      window.removeEventListener("openwork-open-accessible-target", open);
      window.removeEventListener("openwork-hide-accessible-target", hide);
    };
  }, [accessibleTargets, openTarget, removeAccessibleTarget]);
  useEffect(() => {
    const handler = () => setCurrentSidePanel(null);
    window.addEventListener("openwork-close-right-pane", handler);
    return () => window.removeEventListener("openwork-close-right-pane", handler);
  }, [setCurrentSidePanel]);
  // 对话流卡片点击「在工作台查看」时 dispatch 此事件，把右栏切到工作台。
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<OpenWorkbenchDetail>).detail;
      if (detail?.sessionId && detail.sessionId !== props.selectedSessionId) return;
      // toggle 模式（步骤条入口）：已开则关，已关则开。
      if (detail?.toggle) {
        const store = useUiStateStore.getState();
        const currentlyOpen = props.selectedSessionId != null
          && store.sidePanelState[props.selectedSessionId] === "workbench";
        // 直接操作 store，避免依赖 toggleCurrentSidePanel 的函数引用。
        if (currentlyOpen) {
          store.setSidePanelState(props.selectedSessionId, null);
        } else {
          store.setSidePanelState(GLOBAL_VOICE_SIDE_PANEL_KEY, null);
          store.setSidePanelState(props.selectedSessionId, "workbench");
        }
        if (!currentlyOpen && !detail.keepWidth) {
          workbenchWidthModeRef.current = detail.expand ? "expand" : "default";
          setWorkbenchWidthNonce((nonce) => nonce + 1);
        }
        return;
      }
      setCurrentSidePanel("workbench");
      if (detail?.keepWidth) return;
      if (detail?.toggleExpand) {
        workbenchWidthModeRef.current = workbenchWidthModeRef.current === "expand" ? "default" : "expand";
      } else {
        workbenchWidthModeRef.current = detail?.expand ? "expand" : "default";
      }
      setWorkbenchWidthNonce((nonce) => nonce + 1);
    };
    window.addEventListener(OPEN_WORKBENCH_EVENT, handler);
    return () => window.removeEventListener(OPEN_WORKBENCH_EVENT, handler);
  }, [props.selectedSessionId, setCurrentSidePanel]);
  useEffect(() => {
    const refresh = () => setExtensionStateVersion((value) => value + 1);
    window.addEventListener(MOBILEWORK_EXTENSION_STATE_CHANGED, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(MOBILEWORK_EXTENSION_STATE_CHANGED, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  useEffect(() => {
    if (activeSidePanel === "voice" && !voiceExtensionEnabled) {
      setCurrentSidePanel(null);
    }
  }, [activeSidePanel, setCurrentSidePanel, voiceExtensionEnabled]);
  const setWorkbenchFullscreen = useUiStateStore((state) => state.setWorkbenchFullscreen);
  useEffect(() => {
    setWorkbenchFullscreen(workbenchExpanded);
    return () => setWorkbenchFullscreen(false);
  }, [setWorkbenchFullscreen, workbenchExpanded]);
  // 进入全屏时左栏收起；退出全屏时默认再展开。全屏期间只由顶部图标开关左栏。
  const wasWorkbenchExpandedRef = useRef(false);
  useEffect(() => {
    if (workbenchExpanded) {
      useUiStateStore.getState().setSidebarOpen(false);
    } else if (wasWorkbenchExpandedRef.current) {
      useUiStateStore.getState().setSidebarOpen(true);
    }
    wasWorkbenchExpandedRef.current = workbenchExpanded;
  }, [workbenchExpanded]);

  const [showDelayedSessionLoadingState, setShowDelayedSessionLoadingState] = useState(false);

  const pendingSelectedTitle = usePendingSessionTitleStore((state) => (
    props.selectedSessionId ? state.byId[props.selectedSessionId] : undefined
  ));
  const selectedSessionTitle = useMemo(
    () => sessionTitleForId(
      props.sidebar.workspaceSessionGroups,
      props.selectedSessionId,
      pendingSelectedTitle,
    ),
    [pendingSelectedTitle, props.selectedSessionId, props.sidebar.workspaceSessionGroups],
  );
  const workspaceName =
    props.selectedWorkspaceDisplay.displayName?.trim() ||
    props.selectedWorkspaceDisplay.name?.trim() ||
    t("session.workspace_fallback");
  const providerCount = props.hasUsableModel ? 1 : props.providerConnectedIds.length;
  const showWorkspaceSetupEmptyState = props.workspaces.length === 0 && !props.selectedSessionId;
  // 恢复上次任务期间（startupPhase=nativeInit 且暂不传 newTaskDraft）即使
  // client 已连上也要显示骨架，避免主区空白或闪完整新任务首页（SES-14）。
  const showStartupSkeleton =
    !props.selectedSessionId &&
    props.startupPhase !== "sessionIndexReady" &&
    props.startupPhase !== "firstSessionReady" &&
    props.startupPhase !== "ready" &&
    (!props.clientConnected || !props.newTaskDraft);
  const showSessionLoadingState =
    Boolean(props.selectedSessionId) && props.sessionLoadingById(props.selectedSessionId) && !showWorkspaceSetupEmptyState;
  const showNewTaskDraft = Boolean(
    !props.selectedSessionId &&
      props.newTaskDraft &&
      (!showStartupSkeleton || props.workspaces.length > 0) &&
      !showWorkspaceSetupEmptyState,
  );
  // 首页与进行中会话共用主面板画布：shell 铺 --mw-home-page，圆角弧外与侧栏连片。
  // 全屏工作台退出该画布。卸载 / 离开会话路由时清掉。
  const sessionCanvasActive = !workbenchExpanded;
  const setHomeSurfaceActive = useUiStateStore((state) => state.setHomeSurfaceActive);
  useEffect(() => {
    setHomeSurfaceActive(sessionCanvasActive);
    return () => setHomeSurfaceActive(false);
  }, [sessionCanvasActive, setHomeSurfaceActive]);
  // Derive the main-pane error from the same data the sidebar uses so the two
  // panes can never disagree. We check (in priority order):
  // 1. selectedWorkspaceError (errorsByWorkspaceId[selectedWorkspaceId])
  // 2. workspaceConnectionStateById[selectedWorkspaceId].message (covers test/recover paths)
  // 3. group.error from workspaceSessionGroups (the same source the sidebar reads)
  const selectedWorkspaceConnectionMessage = (() => {
    const state = props.sidebar.workspaceConnectionStateById[props.selectedWorkspaceId];
    if (state?.status === "error") return state.message?.trim() ?? "";
    return "";
  })();
  const selectedWorkspaceGroupError = (() => {
    const group = props.sidebar.workspaceSessionGroups.find(
      (item) => item.workspace.id === props.selectedWorkspaceId,
    );
    return group?.error?.trim() ?? "";
  })();
  const selectedWorkspaceErrorMessage =
    props.selectedWorkspaceError?.trim() ||
    selectedWorkspaceConnectionMessage ||
    selectedWorkspaceGroupError ||
    "";
  const showSelectedWorkspaceError = Boolean(selectedWorkspaceErrorMessage);
  const selectedWorkspaceErrorTitle =
    props.selectedWorkspaceDisplay.workspaceType === "remote"
      ? "Remote workspace unavailable"
      : "MobileWork unavailable";

  const reactSessionBaseUrl = props.opencodeBaseUrl?.trim() ?? "";
  const canRenderReactSurface = Boolean(
    props.selectedSessionId &&
      props.runtimeWorkspaceId &&
      props.openworkServerClient &&
      reactSessionBaseUrl &&
      props.surface,
  );

  useEffect(() => {
    if (!showSessionLoadingState) {
      setShowDelayedSessionLoadingState(false);
      return;
    }
    const id = window.setTimeout(() => {
      setShowDelayedSessionLoadingState(true);
    }, 1000);
    return () => window.clearTimeout(id);
  }, [showSessionLoadingState]);

  return (
    <div className="flex h-full min-h-0 w-full">
      <div className={cn(
        "flex h-full min-h-0 min-w-0 flex-1 flex-col text-dls-text",
        // 首页与进行中会话同一画布：主面板圆角弧外露 --mw-home-page（与侧栏同色连片）。
        "bg-[var(--mw-home-page)]",
      )}>
          <div
            className={cn(
              "flex min-h-0 flex-1",
              // 全屏外框白底（下部分预览区才是 Gray10）；深色最底层与工作台栏体同色 #191B1F。
              workbenchExpanded && "bg-[var(--mw-home-pane)] dark:bg-[var(--mw-home-pane)]",
            )}
          >
          <ResizablePanelGroup
            orientation="horizontal"
            onLayoutChanged={sidePanelOpen && !workbenchLayoutExpanded ? commitBrowserPanelWidth : undefined}
            className="min-h-0 flex-1"
          >
            {/* 全屏时中间栏压到 0 宽并隐藏，同时收起左侧菜单；平时右栏 340–680 */}
            <ResizablePanel
              minSize={workbenchLayoutExpanded ? "0px" : `${SESSION_COLUMN_MIN_WIDTH}px`}
              className={cn(
                "min-w-0 overflow-hidden",
                workbenchExpanded && "pointer-events-none min-w-0 border-0 opacity-0",
              )}
            >
              <main
                className={cn(
                  "flex h-full min-w-0 flex-col overflow-hidden",
                  // 新建任务页顶栏 absolute 叠在内容上，不占垂直空间，便于中间区居中。
                  showNewTaskDraft && "relative",
                  // The 首页 new-task surface hides the right rail, so drop the
                  // divider border; every other state keeps it against the rail.
                  showNewTaskDraft || workbenchExpanded || sidePanelOpen ? "border-transparent" : "border-r border-border",
                  // 容器 119023：主面板浮在 --mw-home-page 上，左上圆角 20。
                  // 浅色白底、深色 #191B1F（--mw-home-pane）；避免会话区落到 --mw-workspace-bg。
                  !workbenchExpanded && "rounded-tl-[20px] bg-[var(--mw-home-pane)]",
                )}
              >
          {showNewTaskDraft ? (
            // 拖拽条与折叠侧栏按钮叠在内容上方，不挤占中间欢迎区高度。
            <header className="absolute inset-x-0 top-0 z-10 flex h-14 items-center gap-3 bg-transparent px-4 md:px-5 mac:titlebar-drag">
              {shellConfig.sidebar ? (
                <SessionCollapsedHeaderActions
                  onStartNewTask={props.sidebar.onStartNewTask}
                  newTaskDisabled={props.sidebar.newTaskDisabled}
                />
              ) : null}
            </header>
          ) : (
          <header className="z-10 flex h-14 shrink-0 items-center justify-between bg-transparent px-4 md:px-5 mac:titlebar-drag @container/titlebar dark:border-dls-border">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              {shellConfig.sidebar ? (
                <SessionCollapsedHeaderActions
                  onStartNewTask={props.sidebar.onStartNewTask}
                  newTaskDisabled={props.sidebar.newTaskDisabled}
                />
              ) : null}
              {showWorkspaceSetupEmptyState ? (
                <h1 className="truncate text-[15px] font-semibold text-[#1D2129] dark:text-dls-text">
                  {t("session.create_or_connect_workspace")}
                </h1>
              ) : (
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex min-w-0 max-w-[166px] items-center gap-1 text-[12px] text-[var(--mw-gray-3)] bg-[var(--mw-gray-8)] rounded-[4px] px-[10px] py-[2px] dark:text-dls-secondary dark:bg-[#EFF3F8]/10">
                    <WorkspaceFolderGlyph className="size-4 shrink-0 text-[var(--mw-gray-3)] dark:text-dls-secondary" />
                  <span className="truncate">{workspaceName}</span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-[#86909C] dark:text-dls-secondary" />
                  <SessionTitleEditor
                    sessionId={props.selectedSessionId}
                    title={selectedSessionTitle}
                    fallbackTitle={t("session.default_title")}
                    canRename={Boolean(props.selectedSessionId && props.onRenameSession)}
                    onRename={props.onRenameSession}
                  />
                </div>
              )}
              {props.developerMode ? (
                <span className="hidden shrink-0 text-[12px] text-dls-secondary lg:inline">
                  {props.headerStatus}
                </span>
              ) : null}
              {props.busyHint ? (
                <span className="hidden shrink-0 text-[12px] text-dls-secondary lg:inline">
                  {props.busyHint}
                </span>
              ) : null}
            </div>

            <div className="flex items-center gap-4 text-[var(--mw-gray-3)] mac:titlebar-no-drag">
              {!showWorkspaceSetupEmptyState ? (
                <>
                  {searchBarVisible ? (
                    <SessionSearchBar
                      searchRootRef={searchRootRef}
                      searchQuery={searchQuery}
                      onSearchChange={(query) => {
                        setSearchQuery(query);
                        setSearchMatchIndex(0);
                      }}
                      activeMatchIndex={searchMatchIndex}
                      onActiveMatchChange={setSearchMatchIndex}
                      onClose={() => {
                        setSearchQuery("");
                        setSearchMatchIndex(0);
                        setSearchBarVisible(false);
                      }}
                      autoFocus={true}
                    />
                  ) : (
                    <Tooltip>
                      <TooltipTrigger
                        render={(
                          <button
                            type="button"
                            aria-label="搜索对话（Ctrl+F）"
                            onClick={() => setSearchBarVisible(true)}
                            className="flex size-4 shrink-0 items-center justify-center text-[var(--mw-gray-3)] transition-colors hover:text-[var(--mw-brand)] dark:text-dls-secondary dark:hover:text-dls-accent"
                          >
                            <SessionSearchGlyph className="size-4" />
                          </button>
                        )}
                      />
                      <TooltipContent side="bottom" sideOffset={6} showArrow>
                        搜索对话（Ctrl+F）
                      </TooltipContent>
                    </Tooltip>
                  )}
                  <span className="h-[14px] w-px shrink-0 rounded-full bg-[var(--mw-gray-5)]" />
                  <HistoryQuestionsButton messages={historyQuestions.messages} onSelectQuestion={handleSelectHistoryQuestion} />
                  {railCloseInSidebar ? null : (
                    <span className="h-[14px] w-px shrink-0 rounded-full bg-[var(--mw-gray-5)]" />
                  )}
                </>
              ) : null}
              {railCloseInSidebar ? null : (
              <Tooltip>
                <TooltipTrigger
                  render={(
                    <button
                      type="button"
                      onClick={toggleRightRail}
                      aria-label={sidePanelOpen ? t("session.hide_right_rail") : t("session.show_right_rail")}
                      disabled={!props.selectedSessionId && !sidePanelOpen}
                      className="flex size-4 shrink-0 items-center justify-center text-[var(--mw-gray-3)] transition-colors hover:text-[var(--mw-brand)] dark:text-dls-secondary dark:hover:text-dls-accent disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <SessionRightRailGlyph className={cn("size-4", sidePanelOpen ? undefined : "-scale-x-100")} />
                    </button>
                  )}
                />
                <TooltipContent side="bottom" sideOffset={6} showArrow>
                  {sidePanelOpen ? t("session.hide_right_rail") : t("session.show_right_rail")}
                </TooltipContent>
              </Tooltip>
              )}
              {/* Revert/redo moved to per-message actions */}
              {props.developerMode ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    try {
                      window.localStorage.removeItem("openwork.acknowledgedProviders");
                      window.localStorage.removeItem("openwork.orgOnboardingSeen");
                    } catch {}
                  }}
                  title="Clears acknowledged providers + org onboarding so they trigger again"
                >
                  Reset notifications
                </Button>
              ) : null}
            </div>
          </header>
          )}

          <ResizablePanelGroup orientation="vertical" className="min-h-0 flex-1 overflow-hidden">
            <ResizablePanel minSize="180px" className="min-h-0">
            <div className={cn(
              "relative h-full min-w-0 overflow-hidden",
              // 白面板透出；全屏工作台仍铺工作区底色。
              workbenchExpanded
                ? "bg-[var(--mw-workspace-bg)] mac:bg-[var(--mw-workspace-bg)]/85 dark:bg-dls-surface dark:mac:bg-dls-surface/85 mac:backdrop-blur-2xl mac:backdrop-saturate-150"
                : "bg-transparent",
            )}>
              {showStartupSkeleton && !showNewTaskDraft ? (
                <div className="px-6 py-14" role="status" aria-live="polite">
                  <div className="mx-auto max-w-2xl space-y-6">
                    <div className="space-y-2">
                      <div className="h-4 w-32 animate-pulse rounded-full bg-dls-hover/80" />
                      <div className="h-3 w-64 animate-pulse rounded-full bg-dls-hover/60" />
                    </div>
                    <div className="space-y-3">
                      {STARTUP_SKELETON_ROWS.map((row) => (
                        <div key={row.id} className="rounded-2xl border border-dls-border bg-dls-hover/40 p-4">
                          <div
                            className="mb-3 h-3 animate-pulse rounded-full bg-dls-hover/80"
                            style={{ width: row.titleWidth }}
                          />
                          <div className="space-y-2">
                            <div className="h-2.5 animate-pulse rounded-full bg-dls-hover/70" />
                            <div
                              className="h-2.5 animate-pulse rounded-full bg-dls-hover/60"
                              style={{ width: row.bodyWidth }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : null}

              {showDelayedSessionLoadingState ? (
                <div className="px-6 py-16">
                  <div
                    className="mx-auto flex max-w-[320px] flex-col items-center gap-3 text-center"
                    role="status"
                    aria-live="polite"
                  >
                    <OwDotTicker size="md" />
                    <div className="text-[12px] leading-5 text-dls-secondary">
                      {t("session.loading_detail")}
                    </div>
                  </div>
                </div>
              ) : null}

              {showNewTaskDraft && props.newTaskDraft ? (
                <NewTaskDraft {...props.newTaskDraft} />
              ) : null}

              {!showDelayedSessionLoadingState && canRenderReactSurface ? (
                <div ref={searchRootRef} className="flex h-full min-h-0 flex-col">
                  <div className="flex min-h-0 flex-1 flex-col">
                    <div className="min-h-0 min-w-0 flex-1">
                      <SessionSurface
                        // key=workspaceId+sessionId 复合：切会话或切工作区都强制卸载
                        // 重挂，与慢速切换（showDelayedSessionLoadingState 加载超 1s
                        // 整块卸载）统一为同一语义——快速切换（缓存命中）不再复用旧实例。
                        // 语义契约：实例存活期间 workspaceId 与 sessionId 均恒定；跨切换
                        // 必须存活的状态一律外置 store（先例：composer-state-store /
                        // session-queue-store / scroll-store / step-disclosure-store /
                        // React Query 缓存）；组件内的会话派生态随挂载归零，不允许靠
                        // 实例复用隐式延续。
                        // 用 runtimeWorkspaceId（endpoint 派生 id）而非
                        // selectedWorkspaceId：与下方 workspaceId prop 同源，保证
                        // key 翻转 ⇔ prop 翻转。
                        key={`${props.runtimeWorkspaceId}\0${props.selectedSessionId}`}
                        // Spread `surface` first so the explicit per-workspace
                        // routing props below CAN'T be silently overridden by
                        // anything that leaks into `surface`. SessionSurface's
                        // server target (client/workspaceId/sessionId)
                        // must come from the resolved workspace endpoint passed by
                        // SessionRoute, not from anything in `surface`.
                        {...props.surface!}
                        client={props.openworkServerClient!}
                        workspaceId={props.runtimeWorkspaceId!}
                        serverWorkspaceId={props.serverWorkspaceId!}
                        sessionId={props.selectedSessionId!}
                        todos={props.todos}
                        activePermission={props.activePermission}
                        activePermissionDecision={props.activePermissionDecision ?? null}
                        permissionReplyBusy={props.permissionReplyBusy}
                        respondPermission={props.respondPermission}
                        onEnableFullAccess={props.onEnableFullAccess}
                        activeQuestion={props.activeQuestion}
                        questionReplyBusy={props.questionReplyBusy}
                        respondQuestion={props.respondQuestion}
                        safeStringify={props.safeStringify}
                        onOpenTarget={openTarget}
                        searchQuery={searchQuery}
                        onRenderedMessagesChange={historyQuestions.report}
                        sidePanelOpen={sidePanelOpen}
                      />
                    </div>
                  </div>
                </div>
              ) : null}

              {!showDelayedSessionLoadingState && !canRenderReactSurface && !showStartupSkeleton ? (
                <div className={`mx-auto max-w-[800px] px-6 ${showWorkspaceSetupEmptyState ? "pt-20" : "pt-10"}`}>
                  {props.notFoundMessage ? (
                    <div className="px-6 py-16 text-center">
                      <div className="mx-auto max-w-md rounded-2xl border border-dls-border bg-dls-card px-5 py-6 shadow-[var(--dls-card-shadow)]">
                        <h3 className="text-base font-medium text-dls-text">未找到工作空间或会话</h3>
                        <p className="mt-2 text-sm leading-6 text-dls-secondary">{props.notFoundMessage}</p>
                        <div className="mt-4 flex justify-center gap-2">
                          <Button onClick={props.sidebar.onOpenCreateWorkspace}>
                            {t("workspace.create_workspace")}
                          </Button>
                          <Button variant="outline" onClick={() => navigate("/session")}>
                            返回工作台
                          </Button>
                        </div>
                      </div>
                    </div>
                  ) : showWorkspaceSetupEmptyState ? (
                    <WelcomeHero
                      className="py-6"
                      onPickPrompt={() => props.sidebar.onOpenCreateWorkspace()}
                      footer={
                        <Button onClick={props.sidebar.onOpenCreateWorkspace}>
                          {t("workspace.create_workspace")}
                        </Button>
                      }
                    />
                  ) : showSelectedWorkspaceError ? (
                    <div className="px-6 py-16">
                      <div className="mx-auto max-w-lg rounded-2xl border border-red-7/35 bg-red-1/40 p-5 text-left shadow-[var(--dls-card-shadow)]">
                        <div className="text-sm font-medium text-red-11">{selectedWorkspaceErrorTitle}</div>
                        <p className="mt-2 whitespace-pre-wrap wrap-anywhere text-sm leading-6 text-red-11/90">
                          {selectedWorkspaceErrorMessage}
                        </p>
                        <div className="mt-4 flex flex-wrap gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => props.sidebar.onCreateTaskInWorkspace(props.selectedWorkspaceId)}
                          >
                            Retry
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void Promise.resolve(props.sidebar.onTestWorkspaceConnection(props.selectedWorkspaceId))}
                          >
                            {t("workspace_list.test_connection")}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => props.sidebar.onEditWorkspaceConnection(props.selectedWorkspaceId)}
                          >
                            {t("workspace_list.edit_connection")}
                          </Button>
                          {props.sidebar.workspaceConnectionStateById[props.selectedWorkspaceId]?.status === "error" ? (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => void Promise.resolve(props.sidebar.onRecoverWorkspace(props.selectedWorkspaceId))}
                            >
                              {t("workspace_list.recover")}
                            </Button>
                          ) : null}
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              openIssueFeedbackReport({
                                defaultContent: selectedWorkspaceErrorMessage,
                                session: null,
                              })
                            }
                          >
                            {t("session.issue_report_label")}
                          </Button>
                        </div>
                      </div>
                    </div>
                  ) : props.selectedSessionId ? (
                    <div className="px-6 py-16 text-center text-sm text-dls-secondary">
                      {t("session.loading_detail")}
                    </div>
                  ) : (
                    <WelcomeHero
                      className="py-6"
                      onPickPrompt={(prompt, skills, files) => {
                        if (providerCount === 0) {
                          props.onOpenProviderAuth?.();
                          return;
                        }
                        props.sidebar.onCreateTaskWithPrompt?.(
                          props.selectedWorkspaceId,
                          promptWithSkillTokens(prompt, skills),
                          files,
                        );
                      }}
                      footer={
                        providerCount === 0 ? (
                          <button
                            type="button"
                            onClick={() => props.onOpenProviderAuth?.()}
                            className="rounded-lg border border-[#CFE0FF] bg-[#EEF5FF] px-4 py-2 text-sm font-medium text-[#0052D9] transition-colors hover:bg-[#E0ECFF]"
                          >
                            ⚡ 配置模型后开始使用
                          </button>
                        ) : null
                      }
                    />
                  )}
                </div>
              ) : null}
            </div>
            </ResizablePanel>
          </ResizablePanelGroup>

          {/* 首页 hi-fi has no bottom status row (可接受新任务) — the composer
              status strip carries that context there. Show the bar elsewhere. */}
          {shellConfig.statusBar && !showNewTaskDraft ? (
            <StatusBar
              clientConnected={props.clientConnected}
              openworkServerStatus={props.openworkServerStatus}
              developerMode={props.developerMode}
              settingsOpen={props.statusBar?.settingsOpen ?? false}
              onSendFeedback={props.onSendFeedback}
              onOpenSettings={props.onOpenSettings}
              providerConnectedIds={props.providerConnectedIds}
              mcpConnectedCount={props.mcpConnectedCount}
              loading={props.statusBar?.loading ?? false}
              showSettingsButton={props.statusBar?.showSettingsButton}
            />
          ) : null}
              </main>
            </ResizablePanel>
              {sidePanelOpen ? (
              <>
                <ResizableHandle
                  className={cn(
                    "hidden w-px bg-[var(--mw-gray-7)] lg:flex",
                    workbenchExpanded && "pointer-events-none w-0 opacity-0",
                  )}
                />
                <ResizablePanel
                  id="session-workbench-panel"
                  panelRef={browserPanelRef}
                  // 非全屏：有文档 580 / 无文档 340。向左最多拖到 680，全屏时铺满。
                  defaultSize={`${hasWorkbenchOutput ? WORKBENCH_NARROW_WIDTH : WORKBENCH_NARROW_MIN_WIDTH}px`}
                  minSize={`${WORKBENCH_NARROW_MIN_WIDTH}px`}
                  maxSize={workbenchLayoutExpanded ? "100%" : `${WORKBENCH_NARROW_MAX_WIDTH}px`}
                  groupResizeBehavior={workbenchExpanded ? "preserve-relative-size" : "preserve-pixel-size"}
                  className="min-h-0 overflow-hidden lg:flex lg:flex-col"
                >
                  {activeSidePanel === "voice" ? (
                    <VoicePanel
                      client={props.openworkServerClient}
                      sessionId={props.selectedSessionId}
                      onClose={closeRightPane}
                    />
                  ) : activeSidePanel === "workbench" && props.selectedSessionId && props.runtimeWorkspaceId ? (
                    <WorkbenchPanel
                      sessionId={props.selectedSessionId}
                      workspaceId={props.runtimeWorkspaceId}
                      serverWorkspaceId={props.serverWorkspaceId!}
                      workspaceRoot={props.selectedWorkspaceRoot}
                      todos={props.todos}
                      fileTargets={artifactFileTargets}
                      onOpenTarget={openTarget}
                      onClose={closeRightPane}
                      client={props.openworkServerClient}
                      isRemoteWorkspace={props.surface?.isRemoteWorkspace ?? false}
                      searchFiles={props.surface?.searchFiles}
                      expanded={workbenchExpanded}
                    />
                  ) : null}
                </ResizablePanel>
              </>
            ) : null}
          </ResizablePanelGroup>
          {!showNewTaskDraft && voiceExtensionEnabled ? (
          <aside className="flex w-11 shrink-0 flex-col items-center gap-2 border-l border-border bg-background/95 px-1 py-2 text-muted-foreground mac:titlebar-no-drag">
            <Button
              variant="ghost"
              size="icon-sm"
              className={cn(
                "rounded-xl transition-colors hover:bg-muted hover:text-foreground",
                voiceRailActive && "bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary",
              )}
              onClick={openVoiceRailPane}
              title="Voice Mode"
              aria-label="Voice Mode"
              aria-pressed={voiceRailActive}
            >
              <Mic2 size={17} />
            </Button>
          </aside>
          ) : null}
          </div>

      {props.providerAuthModal ? <ProviderAuthModal {...props.providerAuthModal} /> : null}

      {props.shareWorkspaceModal ? <ShareWorkspaceModal {...props.shareWorkspaceModal} /> : null}

      {/* Cloud provider notifications are now handled globally by CloudProvidersToast in app-root.tsx */}
      </div>
    </div>
  );
}
