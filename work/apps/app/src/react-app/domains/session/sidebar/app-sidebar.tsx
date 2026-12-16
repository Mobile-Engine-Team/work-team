/** @jsxImportSource react */
import * as React from "react";
import { useCallback, useEffect, useState } from "react";
import {
  Archive,
  ChevronRight,
  Loader2,
  MoreHorizontal,
  PlusCircle,
  RefreshCw,
  Settings,
  Trash2,
} from "lucide-react";
import { LazyMotion, Reorder, domMax, useDragControls } from "motion/react";

import type { WorkspaceInfo } from "../../../../app/lib/desktop";
import { useSessionDisplayTitle } from "../status/pending-session-title-store";

import type {
  WorkspaceConnectionState,
  WorkspaceSessionGroup,
} from "../../../../app/types";
import {
  isRemoteConnectionErrorMessage,
  getWorkspaceTaskLoadErrorDisplay,
  isRemoteConnectionWorkspace,
  isMacPlatform,
} from "../../../../app/utils";
import { t } from "../../../../i18n";
import { ModuleFunctionNav } from "../../../shell/module-nav";
import { SidebarBrandBar } from "../../../shell/sidebar-brand-bar";
import { SearchTasksModal } from "../modals/search-tasks-modal";
import {
  isMafSidebarFailure,
  mafConnectionKey,
  useMafConnectionStore,
} from "../maf/maf-connection-store";
import { resolveSidebarSessionState } from "./session-status-state";
import { isDesktopRuntime } from "@/app/utils";

import {
  Sidebar,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";

import { SidebarContext, useSidebarContext } from "./app-sidebar-provider";
import type { SidebarContextValue } from "./app-sidebar-provider";
import {
  DEFAULT_TASK_FILTER,
  isDefaultTaskFilter,
  matchesTaskFilter,
  type TaskFilter,
} from "./task-filter";
import {
  MAX_SESSIONS_PREVIEW,
  buildSessionTreeState,
  flattenSessionRows,
  formatRelativeTime,
  getRootSessions,
  isSessionArchived,
  partitionArchivedSessions,
  sessionRecency,
  workspaceKindLabel,
  workspaceLabel,
} from "./utils";
import type { FlattenedSessionRow, SessionListItem, SessionTreeState } from "./utils";
import {
  useSessionManagementStore,
  usePinnedSessionIds,
  useSessionOrder,
  useWorkspaceGroups,
  type SessionGroupDefinition,
} from "./session-management-store";
import { cn } from "@/lib/utils";
import {
  OrderDescendingGlyph,
  SidebarChevronGlyph,
  WorkspaceAddGlyph,
  WorkspaceFolderGlyph,
} from "../../../design-system/mw-glyphs";
import {
  SIDEBAR_ACTION_ASSETS,
  SIDEBAR_ACTION_MENU_STYLES,
  SIDEBAR_DESTRUCTIVE_ITEM_CLASS,
  getSessionRowPresentation,
  getSessionSidebarActionIds,
  getWorkspaceActionMenuHeight,
  getWorkspaceSidebarActionIds,
} from "./sidebar-action-contract";
import { AccountFooterItem } from "./account-footer-item";
import { PinnedIndicator } from "./pinned-indicator";
import { RemoteConnectionIssueCard } from "./remote-connection-issue-card";
import { SessionStatusIndicator } from "./session-status-indicator";
import { SidebarActionIcon } from "./sidebar-action-icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { findDefaultWorkspaceGroup, selectRecentTasks, type RecentTask } from "./recent-tasks";
import {
  TASK_HEADER_HEIGHT,
  WORKSPACE_HEADER_HEIGHT,
  TASKS_MIN_COUNT,
  TASK_ACTION_HEIGHT,
  SIDEBAR_SECTION_DIVIDER_CLASS,
} from "./sidebar-layout";
import { SessionTitleEditor } from "../chat/session-title-editor";

function useCanManageSession() {
  // Pin is always available from the Zustand store. Rename and delete are
  // included when their callbacks are wired, so the menu always stays useful.
  return true;
}

type SessionActionsProps = {
  className: string;
  sessionId: string;
  isPinned: boolean;
};

type SessionActionItemsProps = {
  menuType: "dropdown" | "context";
  sessionId: string;
  isPinned: boolean;
};

function SessionActionItems({ menuType, sessionId, isPinned }: SessionActionItemsProps) {
  const ctx = useSidebarContext();
  const store = useSessionManagementStore;
  const actionIds = getSessionSidebarActionIds({
    canRename: Boolean(ctx.onOpenRenameSession),
    canDelete: Boolean(ctx.onOpenDeleteSession),
    canReveal: Boolean(ctx.onRevealSessionFolder) && isDesktopRuntime(),
  });

  return (
    <>
      {actionIds.map((actionId) => {
        const icon = actionId === "toggle-pin"
          ? isPinned
            ? <SidebarActionIcon src={SIDEBAR_ACTION_ASSETS.sessionUnpin} />
            : <SidebarActionIcon src={SIDEBAR_ACTION_ASSETS.sessionPin} />
          : actionId === "reveal"
            ? <SidebarActionIcon src={SIDEBAR_ACTION_ASSETS.workspaceReveal} />
            : <SidebarActionIcon
                src={actionId === "rename"
                  ? SIDEBAR_ACTION_ASSETS.sessionRename
                  : SIDEBAR_ACTION_ASSETS.sessionDelete}
              />;
        const label = actionId === "toggle-pin"
          ? isPinned
            ? t("sidebar_actions.unpin_session")
            : t("sidebar_actions.pin_session")
          : actionId === "reveal"
            ? isMacPlatform()
              ? t("sidebar_actions.reveal_session_folder_finder")
              : t("sidebar_actions.reveal_session_folder")
            : actionId === "rename"
              ? t("sidebar_actions.rename_session")
              : t("sidebar_actions.delete_session");
        const onClick = actionId === "toggle-pin"
          ? () => store.getState().togglePin(sessionId)
          : actionId === "reveal"
            ? () => ctx.onRevealSessionFolder?.(sessionId)
            : actionId === "rename"
              ? () => ctx.onOpenRenameSession?.(sessionId)
              : () => ctx.onOpenDeleteSession?.(sessionId);
        const className = cn(
          SIDEBAR_ACTION_MENU_STYLES.item,
          actionId === "delete" && SIDEBAR_DESTRUCTIVE_ITEM_CLASS,
        );

        return menuType === "dropdown" ? (
          <DropdownMenuItem key={actionId} className={className} onClick={onClick}>
            {icon}
            {label}
          </DropdownMenuItem>
        ) : (
          <ContextMenuItem key={actionId} className={className} onClick={onClick}>
            {icon}
            {label}
          </ContextMenuItem>
        );
      })}
    </>
  );
}

function SessionActions({ className, sessionId, isPinned }: SessionActionsProps) {
  if (!useCanManageSession()) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="size-6 text-muted-foreground"
        render={
          <Button variant="ghost" size="icon-sm" className={cn("size-6", className)}>
            <MoreHorizontal className="size-4" />
          </Button>
        }
      />
      <DropdownMenuContent align="end" side="bottom" sideOffset={4} alignOffset={-4} className={cn(SIDEBAR_ACTION_MENU_STYLES.sessionContent, 'overflow-hidden')}>
        <SessionActionItems menuType="dropdown" sessionId={sessionId} isPinned={isPinned} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type SessionContextMenuProps = {
  children: React.ReactElement;
  sessionId: string;
  isPinned: boolean;
};

function SessionContextMenu({ children, sessionId, isPinned }: SessionContextMenuProps) {
  if (!useCanManageSession()) return children;

  return (
    <ContextMenu>
      <ContextMenuTrigger render={children} />
      <ContextMenuContent className={SIDEBAR_ACTION_MENU_STYLES.sessionContent}>
        <SessionActionItems menuType="context" sessionId={sessionId} isPinned={isPinned} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

type WorkspaceActionsMenuProps = {
  workspace: WorkspaceInfo;
  isConnectionActionBusy: boolean;
  canRecover: boolean;
  className: string;
};

function WorkspaceActionsMenu({ workspace, isConnectionActionBusy, canRecover, className }: WorkspaceActionsMenuProps) {
  const ctx = useSidebarContext();
  const actionIds = getWorkspaceSidebarActionIds({ workspaceType: workspace.workspaceType, canRecover });
  // P2(C1):默认徽标以 server 的 isDefault 标记为准,不再读 localStorage 缓存。
  const isDefaultWorkspace = workspace.isDefault === true && workspace.workspaceType === "local";

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger render={(
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn("size-6", className)}
                  onClick={(e) => {
                    e.stopPropagation();
                  }}
                >
                  <MoreHorizontal className="size-4" />
                </Button>
              }
            />
        )}/>
        <TooltipContent side="bottom" sideOffset={6} showArrow>
            {t("workspace_list.workspace_options")}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="end"
        side="bottom"
        sideOffset={4}
        className={cn(SIDEBAR_ACTION_MENU_STYLES.workspaceContent, 'overflow-hidden')}
        style={{ height: getWorkspaceActionMenuHeight(actionIds.length) }}
      >
        {actionIds.map((actionId) => {
          if (actionId === "add-task") {
            return (
              <DropdownMenuItem
                key={actionId}
                className={SIDEBAR_ACTION_MENU_STYLES.item}
                onClick={() => ctx.onCreateTaskInWorkspace(workspace.id)}
                disabled={ctx.newTaskDisabled}
              >
                <SidebarActionIcon src={SIDEBAR_ACTION_ASSETS.workspaceAdd} />
                {t("sidebar_actions.add_task")}
              </DropdownMenuItem>
            );
          }
          if (actionId === "rename") {
            return (
              <DropdownMenuItem key={actionId} className={SIDEBAR_ACTION_MENU_STYLES.item} onClick={() => ctx.onOpenRenameWorkspace(workspace.id)}>
                <SidebarActionIcon src={SIDEBAR_ACTION_ASSETS.workspaceRename} />
                {t("sidebar_actions.rename_workspace")}
              </DropdownMenuItem>
            );
          }
          if (actionId === "reveal") {
            return (
              <DropdownMenuItem key={actionId} className={SIDEBAR_ACTION_MENU_STYLES.item} onClick={() => ctx.onRevealWorkspace(workspace.id)}>
                <SidebarActionIcon src={SIDEBAR_ACTION_ASSETS.workspaceReveal} />
                {isMacPlatform() ? t("workspace_list.reveal_finder") : t("workspace_list.reveal_explorer")}
              </DropdownMenuItem>
            );
          }
          if (actionId === "recover") {
            return (
              <DropdownMenuItem key={actionId} className={SIDEBAR_ACTION_MENU_STYLES.item} onClick={() => void Promise.resolve(ctx.onRecoverWorkspace(workspace.id))} disabled={isConnectionActionBusy}>
                <RefreshCw className="size-4" />
                {t("workspace_list.recover")}
              </DropdownMenuItem>
            );
          }
          if (actionId === "test-connection") {
            return (
              <DropdownMenuItem key={actionId} className={SIDEBAR_ACTION_MENU_STYLES.item} onClick={() => void Promise.resolve(ctx.onTestWorkspaceConnection(workspace.id))} disabled={isConnectionActionBusy}>
                <RefreshCw className="size-4" />
                {t("workspace_list.test_connection")}
              </DropdownMenuItem>
            );
          }
          if (actionId === "edit-connection") {
            return (
              <DropdownMenuItem key={actionId} className={SIDEBAR_ACTION_MENU_STYLES.item} onClick={() => ctx.onEditWorkspaceConnection(workspace.id)} disabled={isConnectionActionBusy}>
                <Settings className="size-4" />
                {t("workspace_list.edit_connection")}
              </DropdownMenuItem>
            );
          }
          return (
            <DropdownMenuItem key={actionId} className={cn(SIDEBAR_ACTION_MENU_STYLES.item, SIDEBAR_DESTRUCTIVE_ITEM_CLASS)} disabled={isDefaultWorkspace} onClick={isDefaultWorkspace ? undefined : () => ctx.onForgetWorkspace(workspace.id)}>
              <SidebarActionIcon src={SIDEBAR_ACTION_ASSETS.workspaceDelete} />
              {isDefaultWorkspace ? t("sidebar_actions.default_workspace_cannot_delete") : t("sidebar_actions.delete_workspace")}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export type AppSidebarProps = {
  workspaceSessionGroups: WorkspaceSessionGroup[];
  showInitialLoading?: boolean;
  selectedWorkspaceId: string;
  developerMode: boolean;
  selectedSessionId: string | null;
  showSessionActions?: boolean;
  sessionStatusById?: Record<string, string>;
  deliverableBySessionId?: Record<string, { count: number; lastAt: number; errored?: boolean }>;
  viewedAtById?: Record<string, number>;
  connectingWorkspaceId: string | null;
  workspaceConnectionStateById: Record<string, WorkspaceConnectionState>;
  newTaskDisabled: boolean;
  /** Open the draft "new task" surface without creating a session (lazy create on send). */
  onStartNewTask?: () => void;
  onSelectWorkspace: (workspaceId: string) => Promise<boolean> | boolean | void;
  onOpenSession: (workspaceId: string, sessionId: string) => void;
  onCreateTaskInWorkspace: (workspaceId: string) => void;
  onRenameSession?: (sessionId: string, title: string) => Promise<void> | void;
  onOpenDeleteSession?: (sessionId: string) => void;
  onArchiveSession?: (sessionId: string, archived: boolean) => void;
  onOpenCreateGroupModal?: (workspaceId: string) => void;
  onOpenRenameWorkspace: (workspaceId: string) => void;
  onSaveRenameWorkspace: (workspaceId: string, newName: string) => void;
  onCancelRenameWorkspace?: () => void;
  renamingWorkspaceId: string | null;
  onShareWorkspace: (workspaceId: string) => void;
  onRevealWorkspace: (workspaceId: string) => void;
  onRevealSessionFolder?: (sessionId: string) => void;
  onRecoverWorkspace: (workspaceId: string) => Promise<boolean> | boolean | void;
  onTestWorkspaceConnection: (workspaceId: string) => Promise<boolean> | boolean | void;
  onEditWorkspaceConnection: (workspaceId: string) => void;
  onForgetWorkspace: (workspaceId: string) => void;
  onOpenCreateWorkspace?: () => void;
  onAddWorkspaceByLocalFolder: () => Promise<void> | void;
  onAddWorkspaceInDefaultStorage: () => void;
  /** 默认存储位置（A3：默认工作空间目录）可解析时才允许「默认存储空间创建」。 */
  canCreateInDefaultStorage: boolean;
  onReorderWorkspaces?: (workspaceIds: string[]) => void;
};

function useSessionTree(
  sessions: WorkspaceSessionGroup["sessions"],
) {
  return React.useMemo(
    () => buildSessionTreeState(sessions),
    [sessions],
  );
}

/** 工作任务平铺行 — 与顶部标题栏一致的内联重命名交互。 */
function RecentTaskRow({
  workspaceId,
  session,
  selectedSessionId,
  onOpenSession,
}: {
  workspaceId: string;
  session: SessionListItem;
  selectedSessionId: string | null;
  onOpenSession: (workspaceId: string, sessionId: string) => void;
}) {
  const ctx = useSidebarContext();
  const pinnedIds = usePinnedSessionIds();
  const [titleEditing, setTitleEditing] = React.useState(false);
  const active = session.id === selectedSessionId;
  const time = formatRelativeTime(sessionRecency(session));
  const status = ctx.sessionStatusById?.[session.id];
  const deliverable = ctx.deliverableBySessionId?.[session.id];
  const viewedAt = ctx.viewedAtById?.[session.id];
  const updatedAt = session.time?.updated ?? session.time?.created ?? undefined;
  // Subscribe so the row re-renders when MAF pause starts/clears (filter + badge).
  useMafConnectionStore(
    (state) => state.phases[mafConnectionKey(workspaceId, session.id)] != null,
  );
  const mafPaused = isMafSidebarFailure(workspaceId, session.id);
  const isPinned = pinnedIds.has(session.id);
  const rowPresentation = getSessionRowPresentation(isPinned);
  const displayTitle = useSessionDisplayTitle(session);

  return (
    <div className="group/recent-task relative">
      <SessionContextMenu sessionId={session.id} isPinned={isPinned}>
        <button
          type="button"
          onClick={() => {
            if (titleEditing) return;
            onOpenSession(workspaceId, session.id);
          }}
          data-pinned-session={isPinned || undefined}
          className={cn(
            // 选中底比新建任务宽（与菜单同：-mx-2 + calc）；标题左/时间右仍对齐新建任务框。
            "flex w-[calc(100%+16px)] items-center gap-2 rounded-[6px] -mx-2 px-2 py-2 text-left transition-colors",
            active
              ? "bg-[var(--mw-row-active-bg)] dark:bg-[var(--mw-row-active-bg)]"
              : "hover:bg-[var(--mw-hover)] dark:hover:bg-transparent",
            rowPresentation.className,
          )}
        >
          <SessionTitleEditor
            variant="sidebar"
            sessionId={session.id}
            title={displayTitle}
            fallbackTitle={t("session.default_title")}
            canRename={Boolean(ctx.onRenameSession)}
            onRename={ctx.onRenameSession}
            editSignal={ctx.renamingSessionId === session.id ? ctx.renameSignal : 0}
            onEditingChange={(editing) => {
              setTitleEditing(editing);
              if (!editing) ctx.onClearRenameSignal?.();
            }}
            hoverGroupClass="group-hover/recent-task"
          />
          {rowPresentation.iconSrc ? (
            <img src={rowPresentation.iconSrc} alt="" aria-hidden className="size-4 shrink-0" />
          ) : null}
          <SessionStatusIndicator
            status={status}
            deliverable={deliverable}
            viewedAt={viewedAt}
            updatedAt={updatedAt}
            mafPaused={mafPaused}
            doneSeenText={time}
            className="ms-auto shrink-0 transition-opacity group-hover/recent-task:opacity-0 group-has-data-popup-open/recent-task:opacity-0"
          />
        </button>
      </SessionContextMenu>
      <SessionActions
        sessionId={session.id}
        isPinned={isPinned}
        className="absolute right-1.5 top-1/2 -translate-y-1/2 opacity-0 group-hover/recent-task:opacity-100 data-popup-open:opacity-100"
      />
    </div>
  );
}

function SidebarSectionChevron({
  expanded,
  onToggle,
}: {
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={(
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={expanded ? t("sidebar.collapse") : t("sidebar.expand")}
            onClick={onToggle}
            className="flex size-5 shrink-0 items-center justify-end text-[var(--mw-gray-3)] transition-colors hover:text-[var(--mw-gray-2)] dark:text-dls-secondary dark:hover:text-dls-text"
          >
            <SidebarChevronGlyph
              className={cn("size-5 transition-transform duration-200", expanded && "rotate-90")}
            />
          </button>
        )}
      />
      <TooltipContent side="bottom" sideOffset={6} showArrow>
        {expanded ? t("sidebar.collapse") : t("sidebar.expand")}
      </TooltipContent>
    </Tooltip>
  );
}

/** Persistent function-entry nav inside AppSidebar (see shell/module-nav). */

/**
 * 「空间」下各工作区文件夹的展开集合。放在模块级：侧栏若因上层 key 重挂
 * （历史上 SandboxProvider key={selectedWorkspaceId}）仍能恢复，避免点「任务」
 * 切会话后已展开的工作区被收起。
 */
let persistedExpandedWorkspaceIds = new Set<string>();

function commitExpandedWorkspaceIds(
  update: Set<string> | ((previous: Set<string>) => Set<string>),
): void {
  const previous = persistedExpandedWorkspaceIds;
  const next = typeof update === "function" ? update(previous) : update;
  if (next === previous) return;
  persistedExpandedWorkspaceIds = next;
}

export function AppSidebar(props: AppSidebarProps) {
  const { overlayMode, setOverlayOpen } = useSidebar();
  const [expandedWorkspaceIds, setExpandedWorkspaceIds] = React.useState<Set<string>>(
    () => new Set(persistedExpandedWorkspaceIds),
  );
  const setExpandedWorkspaceIdsPersisted = React.useCallback((
    update: Set<string> | ((previous: Set<string>) => Set<string>),
  ) => {
    setExpandedWorkspaceIds((previous) => {
      const next = typeof update === "function" ? update(previous) : update;
      if (next !== previous) commitExpandedWorkspaceIds(next);
      return next;
    });
  }, []);
  const [previewCountByWorkspaceId, setPreviewCountByWorkspaceId] = React.useState<Record<string, number>>({});
  const [expandedSessionIds, setExpandedSessionIds] = React.useState<Set<string>>(
    () => new Set(),
  );
  // 单滚动三级 sticky：L1 任务标题永驻顶，L2 空间标题冻结于其下，L3 行头冻结于 L2 下并逐条替换。
  // 需求 3：空间标题滚入粘附区且任务展开中 → 自动折叠任务体（一次性，可手动再展开）。
  const [tasksCollapsed, setTasksCollapsed] = React.useState(false);
  // 任务列表显示档位：false=默认前 TASKS_MIN_COUNT 条 + 查看更多；true=全部 + 收起。
  const [taskListExpanded, setTaskListExpanded] = React.useState(false);
  // Drive task-filter recompute when MAF pause phases change (degraded input gate).
  const mafPhases = useMafConnectionStore((state) => state.phases);
  const closeOverlay = React.useCallback(() => {
    if (overlayMode) setOverlayOpen(false);
  }, [overlayMode, setOverlayOpen]);
  const openSession = React.useCallback((workspaceId: string, sessionId: string) => {
    props.onOpenSession(workspaceId, sessionId);
    closeOverlay();
  }, [closeOverlay, props.onOpenSession]);
  // Collapsible workspace section header above the workspace list.
  const [spacesOpen, setSpacesOpen] = React.useState(true);
  const [searchTasksOpen, setSearchTasksOpen] = React.useState(false);
  const [taskFilter, setTaskFilter] = React.useState<TaskFilter>(DEFAULT_TASK_FILTER);
  // 侧边栏菜单「重命名」→ 行内编辑（取代弹窗）。renamingSessionId + renameSignal 配对触发对应行。
  const [renamingSessionId, setRenamingSessionId] = React.useState<string | null>(null);
  const [renameSignal, setRenameSignal] = React.useState(0);
  const triggerRename = React.useCallback((sessionId: string) => {
    setRenamingSessionId(sessionId);
    setRenameSignal((n) => n + 1);
  }, []);
  const clearRenameSignal = React.useCallback(() => {
    setRenamingSessionId(null);
  }, []);

  const expandWorkspace = React.useCallback((workspaceId: string) => {
    const id = workspaceId.trim();
    if (!id) return;
    setExpandedWorkspaceIdsPersisted((previous) => {
      if (previous.has(id)) return previous;
      const next = new Set(previous);
      next.add(id);
      return next;
    });
  }, [setExpandedWorkspaceIdsPersisted]);

  const toggleWorkspaceExpanded = React.useCallback((workspaceId: string) => {
    const id = workspaceId.trim();
    if (!id) return;
    setExpandedWorkspaceIdsPersisted((previous) => {
      const next = new Set(previous);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, [setExpandedWorkspaceIdsPersisted]);

  const toggleSessionExpanded = React.useCallback((sessionId: string) => {
    const id = sessionId.trim();
    if (!id) return;
    setExpandedSessionIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  React.useEffect(() => {
    const id = props.selectedWorkspaceId.trim();
    if (!id) return;
    expandWorkspace(id);
  }, [props.selectedWorkspaceId, expandWorkspace]);

  const previewCount = (workspaceId: string) =>
    previewCountByWorkspaceId[workspaceId] ?? MAX_SESSIONS_PREVIEW;

  const showMoreSessions = (workspaceId: string, totalRoots: number) => {
    expandWorkspace(workspaceId);
    setPreviewCountByWorkspaceId((current) => ({
      ...current,
      [workspaceId]: Math.min((current[workspaceId] ?? MAX_SESSIONS_PREVIEW) + MAX_SESSIONS_PREVIEW, totalRoots),
    }));
  };

  const contextValue: SidebarContextValue = {
    selectedWorkspaceId: props.selectedWorkspaceId,
    selectedSessionId: props.selectedSessionId,
    developerMode: props.developerMode,
    showSessionActions: props.showSessionActions,
    sessionStatusById: props.sessionStatusById,
    deliverableBySessionId: props.deliverableBySessionId,
    viewedAtById: props.viewedAtById,
    taskFilter,
    newTaskDisabled: props.newTaskDisabled,
    connectingWorkspaceId: props.connectingWorkspaceId,
    workspaceConnectionStateById: props.workspaceConnectionStateById,
    onSelectWorkspace: props.onSelectWorkspace,
    onOpenSession: openSession,
    onCreateTaskInWorkspace: props.onCreateTaskInWorkspace,
    onOpenRenameSession: triggerRename,
    renamingSessionId,
    renameSignal,
    onClearRenameSignal: clearRenameSignal,
    onRenameSession: props.onRenameSession,
    onOpenDeleteSession: props.onOpenDeleteSession,
    onArchiveSession: props.onArchiveSession,
    onOpenCreateGroupModal: props.onOpenCreateGroupModal,
    onOpenRenameWorkspace: props.onOpenRenameWorkspace,
    onSaveRenameWorkspace: props.onSaveRenameWorkspace,
    onCancelRenameWorkspace: props.onCancelRenameWorkspace,
    renamingWorkspaceId: props.renamingWorkspaceId,
    onShareWorkspace: props.onShareWorkspace,
    onRevealWorkspace: props.onRevealWorkspace,
    onRevealSessionFolder: props.onRevealSessionFolder,
    onRecoverWorkspace: props.onRecoverWorkspace,
    onTestWorkspaceConnection: props.onTestWorkspaceConnection,
    onEditWorkspaceConnection: props.onEditWorkspaceConnection,
    onForgetWorkspace: props.onForgetWorkspace,
    expandWorkspace,
    toggleWorkspaceExpanded,
    toggleSessionExpanded,
    expandedWorkspaceIds,
    expandedSessionIds,
    spacesOpen,
    workspaceRowStickyTop: TASK_HEADER_HEIGHT + WORKSPACE_HEADER_HEIGHT,
  };

  const defaultGroup = findDefaultWorkspaceGroup(props.workspaceSessionGroups);
  const defaultWorkspaceId = defaultGroup?.workspace.id ?? "";
  // Default workspace sessions surface in 工作任务 above; hide it from the tree below.
  const visibleWorkspaceGroups = props.workspaceSessionGroups.filter(
    (group) => group.workspace.id !== defaultWorkspaceId,
  );
  const workspaceCount = visibleWorkspaceGroups.length;
  const pinnedIds = usePinnedSessionIds();
  const defaultUpdatedSessionIds = React.useMemo(() => {
    const ids = new Set<string>();
    if (!defaultGroup) return ids;
    const workspaceId = defaultGroup.workspace.id;
    for (const session of defaultGroup.sessions) {
      const activityStatus = props.sessionStatusById?.[session.id];
      const kind = resolveSidebarSessionState({
        activityStatus,
        deliverable: props.deliverableBySessionId?.[session.id],
        viewedAt: props.viewedAtById?.[session.id],
        updatedAt: session.time?.updated ?? session.time?.created ?? undefined,
        mafPaused: isMafSidebarFailure(workspaceId, session.id),
      }).kind;
      if (kind !== "done_seen" || activityStatus != null) ids.add(session.id);
    }
    return ids;
  }, [defaultGroup, props.sessionStatusById, props.deliverableBySessionId, props.viewedAtById, mafPhases]);
  const recentTasks = React.useMemo(() => {
    const selected = selectRecentTasks(defaultGroup, pinnedIds, defaultUpdatedSessionIds);
    if (isDefaultTaskFilter(taskFilter)) return selected;
    const workspaceId = defaultGroup?.workspace.id ?? "";
    return selected.filter(({ session }) =>
      matchesTaskFilter(session, taskFilter, {
        activityStatus: props.sessionStatusById?.[session.id],
        deliverable: props.deliverableBySessionId?.[session.id],
        viewedAt: props.viewedAtById?.[session.id],
        mafPaused: isMafSidebarFailure(workspaceId, session.id),
      }),
    );
  }, [
    defaultGroup,
    pinnedIds,
    defaultUpdatedSessionIds,
    taskFilter,
    props.sessionStatusById,
    props.deliverableBySessionId,
    props.viewedAtById,
    mafPhases,
  ]);

  // 工作任务 = 全部工作任务（不区分来源）：默认工作区的 opencode 会话。

  // 非默认筛选：自动展开「有命中任务」的工作空间，否则折叠态下看不到筛选结果。
  React.useEffect(() => {
    if (isDefaultTaskFilter(taskFilter)) return;
    const matchingIds: string[] = [];
    for (const group of props.workspaceSessionGroups) {
      if (group.workspace.id === defaultWorkspaceId) continue;
      const hasMatch = getRootSessions(group.sessions).some((session) =>
        matchesTaskFilter(session, taskFilter, {
          activityStatus: props.sessionStatusById?.[session.id],
          deliverable: props.deliverableBySessionId?.[session.id],
          viewedAt: props.viewedAtById?.[session.id],
          mafPaused: isMafSidebarFailure(group.workspace.id, session.id),
        }),
      );
      if (hasMatch) matchingIds.push(group.workspace.id);
    }
    if (matchingIds.length === 0) return;
    setExpandedWorkspaceIdsPersisted((previous) => {
      let changed = false;
      const next = new Set(previous);
      for (const id of matchingIds) {
        if (!next.has(id)) {
          next.add(id);
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }, [
    taskFilter,
    defaultWorkspaceId,
    props.workspaceSessionGroups,
    props.sessionStatusById,
    props.deliverableBySessionId,
    props.viewedAtById,
    setExpandedWorkspaceIdsPersisted,
    mafPhases,
  ]);

  // 单滚动三级 sticky 偏移：L1=0 / L2=TASK_HEADER_HEIGHT / L3=TASK_HEADER_HEIGHT+WORKSPACE_HEADER_HEIGHT。
  const regionsScrollRef = React.useRef<HTMLDivElement>(null);
  const workspaceTitleRef = React.useRef<HTMLDivElement>(null);
  // 需求 3 自动折叠防抖：用户手动展开后置位，scroll 处理器不再在仍粘附时折叠；离开粘附区复位。
  const autoCollapseOverriddenRef = React.useRef(false);
  const toggleTasksCollapsed = React.useCallback(() => {
    setTasksCollapsed((prev) => {
      const next = !prev;
      // 手动展开时置位覆盖，防止 scroll 处理器在仍粘附时再次折叠。
      if (!next) autoCollapseOverriddenRef.current = true;
      return next;
    });
  }, []);
  React.useEffect(() => {
    const scrollEl = regionsScrollRef.current;
    const titleEl = workspaceTitleRef.current;
    if (!scrollEl || !titleEl) return;
    const onScroll = () => {
      // L2 进入粘附区：标题顶边 <= L1 底边（TASK_HEADER_HEIGHT）。
      const stuck =
        titleEl.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top <=
        TASK_HEADER_HEIGHT + 1;
      if (stuck && !tasksCollapsed && !autoCollapseOverriddenRef.current) {
        setTasksCollapsed(true);
      }
      // 离开粘附区（上滚回去）复位，允许下次再自动折叠。
      if (!stuck) autoCollapseOverriddenRef.current = false;
    };
    scrollEl.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => scrollEl.removeEventListener("scroll", onScroll);
  }, [tasksCollapsed]);

  // 需求 6：任务展开且任务体高度 > 剩余最大高度（滚动容器高 − L1 − 工作空间紧凑条）时，
  // 将工作空间 section 冻结到底部（sidebar-account-footer 上方）为紧凑标题条；
  // 点击 → 收起任务 + 展开工作空间，腾出空间后回到正常流。
  const taskBodyRef = React.useRef<HTMLDivElement>(null);
  const [taskOverflows, setTaskOverflows] = React.useState(false);
  React.useEffect(() => {
    const scrollEl = regionsScrollRef.current;
    const bodyEl = taskBodyRef.current;
    if (!scrollEl || !bodyEl) return;
    const update = () => {
      if (tasksCollapsed) {
        setTaskOverflows(false);
        return;
      }
      const remaining = scrollEl.clientHeight - TASK_HEADER_HEIGHT - WORKSPACE_HEADER_HEIGHT;
      setTaskOverflows(bodyEl.scrollHeight > remaining);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(scrollEl);
    ro.observe(bodyEl);
    return () => ro.disconnect();
  }, [tasksCollapsed]);
  const onWorkspaceBarActivate = React.useCallback(() => {
    // 需求 7：点击工作空间标题，若任务处于查看更多展开态 → 收为前 5 条 + 查看更多，并展开工作空间。
    if (taskListExpanded) {
      setTaskListExpanded(false);
      setSpacesOpen(true);
      return;
    }
    // 非展开态：溢出冻底则收起任务体腾空间，否则切换工作空间开合。
    if (taskOverflows) {
      setTasksCollapsed(true);
      setSpacesOpen(true);
      return;
    }
    setSpacesOpen((v) => !v);
  }, [taskListExpanded, taskOverflows]);

  // 需求 8：工作任务显示任务体（tasksCollapsed: true → false）时，滚动条回到顶部，从顶部查看任务列表。
  // 仅在"显示任务体"方向触发；隐藏任务体、查看更多展开/收起不触发。
  React.useEffect(() => {
    if (!tasksCollapsed) regionsScrollRef.current?.scrollTo({ top: 0 });
  }, [tasksCollapsed]);

  const reorderVisibleWorkspaces = (visibleIds: string[]) => {
    const orderedIds = defaultWorkspaceId
      ? [defaultWorkspaceId, ...visibleIds.filter((id) => id !== defaultWorkspaceId)]
      : visibleIds;
    props.onReorderWorkspaces?.(orderedIds);
  };

  return (
    <SidebarContext.Provider value={contextValue}>
      <Sidebar
        collapsible="offcanvas"
        className="mw-app-sidebar overflow-hidden"
      >
        <SidebarBrandBar
          onSearchClick={() => setSearchTasksOpen(true)}
          taskFilter={taskFilter}
          onTaskFilterChange={setTaskFilter}
        />
        <SearchTasksModal
          open={searchTasksOpen}
          groups={props.workspaceSessionGroups}
          onClose={() => setSearchTasksOpen(false)}
          onOpenSession={props.onOpenSession}
        />
        {/* Persistent ghost-primary "新建任务" button + divider (.new-task-btn) */}
        <div className="flex h-[45px] flex-none flex-col px-4">
          <button
            type="button"
            data-home-guide="new-task"
            onClick={() => {
              // Land on the draft surface without creating a session — the
              // session is created lazily on the first send (falling back to
              // the implicit 快速对话 workspace when none is selected).
              if (props.onStartNewTask) {
                props.onStartNewTask();
                closeOverlay();
                return;
              }
              const targetId =
                defaultWorkspaceId ||
                props.selectedWorkspaceId.trim() ||
                "";
              if (targetId) {
                props.onCreateTaskInWorkspace(targetId);
                closeOverlay();
              } else {
                // 0 工作区兜底：直接走「选择本地文件夹创建」，不再打开旧创建弹窗。
                void Promise.resolve(props.onAddWorkspaceByLocalFolder());
              }
            }}
            className="flex h-[39px] w-full flex-none items-center justify-center gap-2 rounded-[4px] border border-[var(--mw-new-task-border)] bg-[var(--mw-new-task-bg)] px-3 text-[15px] font-medium text-[var(--mw-new-task-fg)] transition-colors hover:bg-[var(--mw-brand-100)] disabled:opacity-50 mac:titlebar-no-drag"
          >
            <PlusCircle className="size-[18px] shrink-0" />
            {t("session.new_task")}
          </button>
          <div className="h-[6px] flex-none" />
        </div>
        {/* Persistent module navigation (multi-page switch) */}
        <ModuleFunctionNav />
        {/* 分区线在滚动区外；pb 与滚动顶留缝，避免贴 overflow 外缘叠成双线显粗。 */}
        <div className="flex-none px-3 pb-1">
          <div className={SIDEBAR_SECTION_DIVIDER_CLASS} />
        </div>

        <div
          ref={regionsScrollRef}
          data-testid="sidebar-regions"
          className="min-h-0 flex-1 overflow-y-auto"
        >
          {/* L1 工作任务标题 — 直接子节点，含块=整个滚动容器 → 永驻顶。 */}
          <div
            id="recent-tasks-heading"
            data-home-guide="tasks"
            className="sticky top-0 z-40 flex w-full flex-none items-center justify-between gap-2 px-4 text-[12px] leading-5 bg-sidebar"
            style={{ height: TASK_HEADER_HEIGHT }}
          >
            <button
              type="button"
              onClick={toggleTasksCollapsed}
              className="min-w-0 flex-1 truncate text-left text-[12px] leading-5 text-[var(--mw-gray-3)] transition-colors hover:text-[var(--mw-gray-2)] dark:text-[var(--mw-gray-3)] dark:hover:text-[var(--mw-gray-2)]"
            >
              {t("sidebar.work_tasks_title_with_count", { count: recentTasks.length })}
            </button>
            <div className="flex shrink-0 items-center gap-2">
              <SidebarSectionChevron expanded={!tasksCollapsed} onToggle={toggleTasksCollapsed} />
            </div>
          </div>
          {/* 任务体 — 单滚动流式；折叠用 grid + overflow-hidden（任务体内无 sticky，安全） */}
          <div
            data-home-guide="tasks"
            className="grid flex-none"
            style={{
              gridTemplateRows: tasksCollapsed ? "0fr" : "1fr",
              transition: "grid-template-rows 0.2s ease-out",
            }}
          >
            <div className="overflow-hidden" style={{ minHeight: 0 }}>
              <div
                ref={taskBodyRef}
                data-testid="recent-tasks-scroll"
                role="region"
                aria-labelledby="recent-tasks-heading"
                tabIndex={0}
                className="flex flex-col px-4"
                style={{ paddingTop: 3, paddingBottom: 4 }}
              >
                {recentTasks.length === 0 ? (
                  <div className="flex h-[34px] flex-none items-center text-xs text-[var(--mw-gray-4)] dark:text-dls-secondary">
                    {t("workspace.no_tasks")}
                  </div>
                ) : null}
                {(taskListExpanded ? recentTasks : recentTasks.slice(0, TASKS_MIN_COUNT)).map(
                  (task) => (
                    <RecentTaskRow
                      key={task.session.id}
                      workspaceId={task.workspaceId}
                      session={task.session}
                      selectedSessionId={props.selectedSessionId}
                      onOpenSession={openSession}
                    />
                  ),
                )}
                {recentTasks.length > TASKS_MIN_COUNT ? (
                  taskListExpanded ? (
                    <button
                      type="button"
                      onClick={() => setTaskListExpanded(false)}
                      className="w-full flex-none rounded-[6px] text-center text-[13px] font-medium text-[var(--mw-brand)] transition-colors hover:bg-[var(--mw-brand-bg)]"
                      style={{ height: TASK_ACTION_HEIGHT }}
                    >
                      {t("sidebar.collapse")}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setTaskListExpanded(true)}
                      className="w-full flex-none rounded-[6px] text-center text-[13px] font-medium text-[var(--mw-brand)] transition-colors hover:bg-[var(--mw-brand-bg)]"
                      style={{ height: TASK_ACTION_HEIGHT }}
                    >
                      {t("sidebar.view_more_count", { count: recentTasks.length - TASKS_MIN_COUNT })}
                    </button>
                  )
                ) : null}
              </div>
            </div>
          </div>
          {/* L2 工作空间标题 — sticky top=TASK_HEADER_HEIGHT，含块=本 section；
              溢出态（taskOverflows）转为 sticky bottom-0 冻结到 sidebar-account-footer 上方为紧凑条。 */}
          <section
            className={cn(
              "flex flex-none flex-col",
              taskOverflows && "sticky bottom-0 z-30",
            )}
            data-testid="workspace-section"
            data-home-guide="workspace"
          >
            <div className="h-[10px] flex-none px-3 py-[4px]">
              <div className={SIDEBAR_SECTION_DIVIDER_CLASS} />
            </div>
            <div
              ref={workspaceTitleRef}
              data-testid="workspace-section-header"
              className="group/workspace-header-title sticky z-30 flex h-8 flex-none items-center gap-2 px-4 bg-sidebar"
              style={{ top: TASK_HEADER_HEIGHT }}
            >
              <button
                type="button"
                onClick={onWorkspaceBarActivate}
                id="workspace-heading"
                className="flex min-w-0 flex-1 items-center gap-1 text-left text-[12px] leading-5 text-[var(--mw-gray-3)] dark:text-[var(--mw-gray-3)]"
              >
                <span className="truncate">{t("sidebar.workspaces_title_with_count", { count: workspaceCount })}</span>
              </button>
              <DropdownMenu>
                <Tooltip>
                  <TooltipTrigger render={(
                    <DropdownMenuTrigger
                      render={
                        <button
                          type="button"
                          aria-label={t("workspace_list.add_workspace")}
                          className="opacity-0 group-hover/workspace-header-title:opacity-100 data-popup-open:opacity-100 flex size-5 shrink-0 items-center justify-end rounded text-[var(--mw-gray-2)] transition-colors hover:bg-[var(--mw-hover)] hover:text-[var(--mw-brand)] dark:text-dls-secondary dark:hover:bg-transparent"
                        >
                          <WorkspaceAddGlyph className="size-5" />
                        </button>
                      }
                    />
                  )}/>
                  <TooltipContent side="bottom" sideOffset={6} showArrow>
                    {t("workspace_list.add_workspace")}
                  </TooltipContent>
                </Tooltip>
                <DropdownMenuContent
                  align="end"
                  side="bottom"
                  sideOffset={4}
                  className={cn(SIDEBAR_ACTION_MENU_STYLES.workspaceContent, "h-auto overflow-hidden")}
                >
                  <DropdownMenuItem
                    className={SIDEBAR_ACTION_MENU_STYLES.item}
                    onClick={() => void Promise.resolve(props.onAddWorkspaceByLocalFolder())}
                  >
                    {t("workspace_list.add_workspace_by_local_folder")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className={SIDEBAR_ACTION_MENU_STYLES.item}
                    disabled={!props.canCreateInDefaultStorage}
                    onClick={() => props.onAddWorkspaceInDefaultStorage()}
                  >
                    {t("workspace_list.add_workspace_in_default_storage")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Tooltip>
                <TooltipTrigger render={(
                  <button
                    type="button"
                    onClick={() => {
                      const sorted = [...visibleWorkspaceGroups]
                        .filter((group) => group.workspace.id !== defaultWorkspaceId)
                        .sort((a, b) =>
                          workspaceLabel(a.workspace).localeCompare(workspaceLabel(b.workspace), "zh-Hans-CN"),
                        )
                        .map((group) => group.workspace.id);
                      reorderVisibleWorkspaces(sorted);
                    }}
                    aria-label={t("workspace_list.sort_workspace")}
                    className="opacity-0 group-hover/workspace-header-title:opacity-100 flex size-5 shrink-0 items-center justify-end rounded text-[var(--mw-gray-2)] transition-colors hover:bg-[var(--mw-hover)] hover:text-[var(--mw-brand)] dark:text-dls-secondary dark:hover:bg-transparent"
                  >
                    <OrderDescendingGlyph className="size-5" />
                  </button>
                )}/>
                <TooltipContent side="bottom" sideOffset={6} showArrow>
                  {t("workspace_list.sort_workspace")}
                </TooltipContent>
              </Tooltip>
              <div className="flex shrink-0 items-center gap-2">
                <SidebarSectionChevron
                  expanded={!taskOverflows && spacesOpen}
                  onToggle={onWorkspaceBarActivate}
                />
              </div>
            </div>
            {!taskOverflows && spacesOpen ? (
              <LazyMotion features={domMax}>
                <div
                  data-testid="workspace-scroll"
                  data-slot="sidebar-content"
                  data-sidebar="content"
                  role="region"
                  aria-labelledby="workspace-heading"
                  tabIndex={0}
                  className="flex flex-col gap-px [--radius:var(--radius-xl)]"
                >
                  <div className="flex flex-none flex-col">
                    <Reorder.Group
                      as="div"
                      axis="y"
                      values={visibleWorkspaceGroups.map((group) => group.workspace.id)}
                      onReorder={reorderVisibleWorkspaces}
                      className="flex flex-col gap-px"
                    >
                      {visibleWorkspaceGroups.map((group, index) => (
                        <WorkspaceReorderItem
                          key={group.workspace.id}
                          group={group}
                          className={cn(index === 0 && "mac:pt-0")}
                          showInitialLoading={props.showInitialLoading}
                          previewCount={previewCount(group.workspace.id)}
                          showMoreSessions={showMoreSessions}
                        />
                      ))}
                    </Reorder.Group>
                    {workspaceCount === 0 ? (
                      <div className="flex h-[34px] flex-none items-center px-3 text-xs text-[var(--mw-gray-4)] dark:text-dls-secondary">
                        {t("sidebar.no_workspaces_hint")}
                      </div>
                    ) : null}
                  </div>
                </div>
              </LazyMotion>
            ) : null}
          </section>
        </div>

        <div className="flex-none" data-testid="sidebar-account-footer">
          {/* 分区线浅 #F1F2F3 / 深 #444548（--mw-divider）；与账户行间距 16；账户行高 36；
              侧栏底距约 16（稿 footer 底到侧栏底），避免头像/名字贴边被裁。 */}
          <div className="flex flex-col gap-4 px-3 pb-4">
            <div className={SIDEBAR_SECTION_DIVIDER_CLASS} />
            <div className="flex h-9 shrink-0 items-center overflow-visible">
              <SidebarMenu className="w-full">
                <AccountFooterItem />
              </SidebarMenu>
            </div>
          </div>
        </div>
      </Sidebar>
    </SidebarContext.Provider>
  );
}

type WorkspaceReorderItemProps = {
  className: string;
  group: WorkspaceSessionGroup;
  showInitialLoading?: boolean;
  previewCount: number;
  showMoreSessions: (workspaceId: string, totalRoots: number) => void;
};

function WorkspaceReorderItem({
  className,
  group,
  showInitialLoading,
  previewCount,
  showMoreSessions,
}: WorkspaceReorderItemProps) {
  const dragControls = useDragControls();
  const isDefaultWorkspace =
    group.workspace.isDefault === true && group.workspace.workspaceType === "local";

  return (
    <Reorder.Item
      as="div"
      value={group.workspace.id}
      id={group.workspace.id}
      layout="position"
      dragElastic={0}
      dragListener={false}
      dragControls={dragControls}
      transformTemplate={(_latest: unknown, generated: string) =>
        // Keep Motion's translate-based reorder movement, but drop projection scale
        // so expanded workspace contents don't stretch during collapse/expand.
        generated.replace(/ ?scale[XY]?\([^)]*\)/g, "")
      }
      className="relative"
    >
      <WorkspaceSidebarGroup
        className={className}
        group={group}
        showInitialLoading={showInitialLoading}
        previewCount={previewCount}
        showMoreSessions={showMoreSessions}
        onWorkspaceTitlePointerDown={
          isDefaultWorkspace ? undefined : (event) => dragControls.start(event)
        }
      />
    </Reorder.Item>
  );
}

type WorkspaceHeaderProps = React.ComponentProps<typeof SidebarMenuButton> & {
  workspace: WorkspaceInfo;
  statusLabel: string;
  isError: boolean;
  isLoading: boolean;
  onTitlePointerDown?: React.PointerEventHandler<HTMLDivElement>;
  titleDraggable?: boolean;
  /** 是否处于内联重命名模式 */
  isRenaming?: boolean;
  /** 开始内联重命名 */
  onStartRename?: () => void;
  /** 保存内联重命名 */
  onSaveRename?: (newName: string) => void;
  /** 取消内联重命名 */
  onCancelRename?: () => void;
};

function WorkspaceHeader({
  workspace,
  statusLabel,
  isError,
  isLoading,
  onTitlePointerDown,
  titleDraggable = true,
  onClick,
  isRenaming,
  onStartRename,
  onSaveRename,
  onCancelRename,
  ...props
}: WorkspaceHeaderProps) {
  const [inputValue, setInputValue] = useState(workspaceLabel(workspace));

  useEffect(() => {
    if (isRenaming) {
      setInputValue(workspaceLabel(workspace));
    }
  }, [isRenaming, workspace]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const trimmed = inputValue.trim();
      if (trimmed) {
        onSaveRename?.(trimmed);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      onCancelRename?.();
    }
  };

  const handleBlur = () => {
    const trimmed = inputValue.trim();
    if (trimmed && trimmed !== workspaceLabel(workspace)) {
      onSaveRename?.(trimmed);
    } else {
      onCancelRename?.();
    }
  };

  return (
    <SidebarMenuButton
      {...props}
      className={cn(
        // 文件夹行不铺 hover 底。组 px-4 已是 16px 列；按钮左内边距清零，文件夹图标落在 16px。
        "ps-0! bg-sidebar hover:!bg-transparent mac:hover:!bg-transparent dark:hover:!bg-transparent dark:mac:hover:!bg-transparent group-hover/workspace-header:!bg-transparent mac:group-hover/workspace-header:!bg-transparent dark:group-hover/workspace-header:!bg-transparent dark:mac:group-hover/workspace-header:!bg-transparent",
        statusLabel && "h-10",
      )}
      onClick={(event) => {
        onClick?.(event);
      }}
    >
      <WorkspaceFolderGlyph className="size-4 shrink-0 text-[var(--mw-gray-3)] dark:text-dls-secondary" />
      <div
        className={cn(
          "min-w-0 flex-1 touch-none transition-[padding] duration-75 group-hover/workspace-header:pr-16 group-has-[[data-workspace-actions]:focus-within]/workspace-header:pr-16 group-has-data-popup-open/workspace-header:pr-11 group-hover/workspace-header:group-has-data-popup-open/workspace-header:pr-16 pr-2",
          titleDraggable && "cursor-grab active:cursor-grabbing",
          isLoading && "pr-6",
        )}
        onPointerDown={onTitlePointerDown}
      >
        {isRenaming ? (
          <input
            type="text"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={handleKeyDown}
            onBlur={handleBlur}
            autoFocus
            className="w-full rounded border border-[var(--mw-brand)] bg-transparent px-1 py-0.5 text-[12px] leading-5 text-[var(--mw-gray-3)] outline-none focus:ring-1 focus:ring-[var(--mw-brand)]"
            onClick={(e) => e.stopPropagation()}
          />
        ) : (
          // MasterGo 文件夹行：说明3 12/20 Gray3（1220:48160 组 118346）。
          <span className="block truncate text-[12px] leading-5 text-[var(--mw-gray-3)] dark:text-[var(--mw-gray-3)]">
            {workspaceLabel(workspace)}
          </span>
        )}
        {statusLabel ? (
          <span className={cn("block text-xs", isError ? "text-destructive" : "text-muted-foreground")}>
            {statusLabel}
          </span>
        ) : null}
      </div>
      <span className="ml-auto flex items-center gap-1 pl-0">
        {isLoading ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground transition-opacity group-hover/workspace-header:opacity-0" />
        ) : null}
      </span>
    </SidebarMenuButton>
  );
}

type WorkspaceSidebarGroupProps = {
  className: string;
  group: WorkspaceSessionGroup;
  showInitialLoading?: boolean;
  previewCount: number;
  showMoreSessions: (workspaceId: string, totalRoots: number) => void;
  onWorkspaceTitlePointerDown?: React.PointerEventHandler<HTMLDivElement>;
};

function WorkspaceSidebarGroup({
  className,
  group,
  showInitialLoading,
  previewCount,
  showMoreSessions,
  onWorkspaceTitlePointerDown,
}: WorkspaceSidebarGroupProps) {
  const ctx = useSidebarContext();
  const workspace = group.workspace;
  const tree = useSessionTree(group.sessions);

  const forcedExpandedSessionIds = React.useMemo(
    () => new Set(
      ctx.selectedSessionId
        ? tree.ancestorIdsBySessionId.get(ctx.selectedSessionId) ?? []
        : [],
    ),
    [ctx.selectedSessionId, tree.ancestorIdsBySessionId],
  );

  const isConnecting = ctx.connectingWorkspaceId === workspace.id;
  const connectionState: WorkspaceConnectionState = ctx.workspaceConnectionStateById[workspace.id] ?? {
    status: "idle",
    message: null,
  };
  const isConnectionActionBusy = isConnecting || connectionState.status === "connecting";
  const isRemoteWorkspace = isRemoteConnectionWorkspace(workspace);
  const canRecover = isRemoteWorkspace && connectionState.status === "error";
  const taskLoadError = getWorkspaceTaskLoadErrorDisplay(workspace, group.error);
  const connectionIssueMessage = connectionState.status === "error"
    ? connectionState.message?.trim() || taskLoadError.message
    : group.error?.trim() || taskLoadError.message;
  const showRemoteConnectionIssue =
    (isRemoteWorkspace || isRemoteConnectionErrorMessage(connectionIssueMessage)) &&
    Boolean(connectionIssueMessage) &&
    (connectionState.status === "error" || group.status === "error");
  const isExpanded = ctx.expandedWorkspaceIds.has(workspace.id);
  const isSelected = ctx.selectedWorkspaceId === workspace.id;

  const statusLabel = (() => {
    if (showRemoteConnectionIssue) return t("workspace_list.unavailable");
    if (connectionState.status === "error") return connectionState.message?.trim() || taskLoadError.message;
    if (group.status === "error") return taskLoadError.label;
    if (isConnectionActionBusy) return t("workspace_list.connecting");
    if (isRemoteWorkspace && connectionState.status === "connected") return connectionState.message?.trim() || t("workspace_list.connected");
    if (!ctx.developerMode) return "";
    if (isSelected) return t("workspace.selected");
    return workspaceKindLabel(workspace);
  })();

  const pinnedIds = usePinnedSessionIds();
  const orderIds = useSessionOrder(workspace.id);
  const { groups: wsGroups, assignments: wsAssignments } = useWorkspaceGroups(workspace.id);
  const store = useSessionManagementStore;
  const mafPhases = useMafConnectionStore((state) => state.phases);

  const filteredSessions = React.useMemo(() => {
    if (isDefaultTaskFilter(ctx.taskFilter)) return group.sessions;
    const rootIds = new Set(getRootSessions(group.sessions).map((session) => session.id));
    const matchingRootIds = new Set<string>();
    for (const session of group.sessions) {
      if (!rootIds.has(session.id)) continue;
      if (
        matchesTaskFilter(session, ctx.taskFilter, {
          activityStatus: ctx.sessionStatusById?.[session.id],
          deliverable: ctx.deliverableBySessionId?.[session.id],
          viewedAt: ctx.viewedAtById?.[session.id],
          mafPaused: isMafSidebarFailure(workspace.id, session.id),
        })
      ) {
        matchingRootIds.add(session.id);
      }
    }
    // Keep matching roots and any non-root rows (children stay available under matching parents).
    return group.sessions.filter(
      (session) => !rootIds.has(session.id) || matchingRootIds.has(session.id),
    );
  }, [
    group.sessions,
    workspace.id,
    ctx.taskFilter,
    ctx.sessionStatusById,
    ctx.deliverableBySessionId,
    ctx.viewedAtById,
    mafPhases,
  ]);

  const { active: activeSessions, archived: archivedSessions } = React.useMemo(
    () => partitionArchivedSessions(filteredSessions),
    [filteredSessions],
  );

  // 「有更新」会话集合:非 done_seen 或有 activityStatus(含 idle)视为有更新,
  // 完成/停止后立即浮到置顶之后,等待 deliverable 轮询更新也不回落。
  const updatedSessionIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const session of filteredSessions) {
      const activityStatus = ctx.sessionStatusById?.[session.id];
      const kind = resolveSidebarSessionState({
        activityStatus,
        deliverable: ctx.deliverableBySessionId?.[session.id],
        viewedAt: ctx.viewedAtById?.[session.id],
        updatedAt: session.time?.updated ?? session.time?.created ?? undefined,
        mafPaused: isMafSidebarFailure(workspace.id, session.id),
      }).kind;
      if (kind !== "done_seen" || activityStatus != null) ids.add(session.id);
    }
    return ids;
  }, [
    filteredSessions,
    ctx.sessionStatusById,
    ctx.deliverableBySessionId,
    ctx.viewedAtById,
    workspace.id,
    mafPhases,
  ]);

  const sessionRows = flattenSessionRows(
    filteredSessions,
    wsGroups.length > 0 ? Number.MAX_SAFE_INTEGER : previewCount,
    tree,
    ctx.expandedSessionIds,
    forcedExpandedSessionIds,
    pinnedIds,
    orderIds,
    updatedSessionIds,
  );
  const visibleRootIds = React.useMemo(
    () => sessionRows.flatMap((row) => (row.depth === 0 ? [row.session.id] : [])),
    [sessionRows],
  );
  const activeRootCount = React.useMemo(
    () => getRootSessions(activeSessions).length,
    [activeSessions],
  );
  const [archivedExpanded, setArchivedExpanded] = React.useState(false);
  const remainingRootSessions = Math.max(0, activeRootCount - previewCount);
  const showMoreLabel = remainingRootSessions > 0
    ? t("workspace_list.show_more", {
      count: Math.min(MAX_SESSIONS_PREVIEW, remainingRootSessions),
    })
    : t("workspace_list.show_more_fallback");

  return (
    <SidebarGroup className={cn("px-4", className)}>
      <SidebarGroupContent>
        <SidebarMenu>
          <Collapsible
            render={<SidebarMenuItem />}
            open={isExpanded}
            onOpenChange={() => ctx.toggleWorkspaceExpanded(workspace.id)}
            className="group/collapsible"
          >
            <div
              className={cn(
                "group/workspace-header relative",
                "sticky z-20",
              )}
              style={{ top: ctx.workspaceRowStickyTop }}
              data-workspace-row-header=""
            >
              <WorkspaceHeader
                workspace={workspace}
                statusLabel={statusLabel}
                isError={group.status === "error"}
                isLoading={group.status === "loading" || isConnecting}
                onTitlePointerDown={onWorkspaceTitlePointerDown}
                titleDraggable={Boolean(onWorkspaceTitlePointerDown)}
                onClick={() => ctx.toggleWorkspaceExpanded(workspace.id)}
                isRenaming={ctx.renamingWorkspaceId === workspace.id}
                onStartRename={() => ctx.onOpenRenameWorkspace(workspace.id)}
                onSaveRename={(newName) => ctx.onSaveRenameWorkspace(workspace.id, newName)}
                onCancelRename={() => ctx.onCancelRenameWorkspace?.()}
              />
              <div data-workspace-actions className="group/workspace-actions absolute right-6 top-1/2 flex -translate-y-1/2 items-center gap-1">
                <Tooltip>
                  <TooltipTrigger render={(
                      <button
                        type="button"
                        className="flex size-5 shrink-0 items-center justify-center rounded text-[var(--mw-gray-2)] opacity-0 transition-colors hover:bg-[var(--mw-hover)] hover:text-[var(--mw-brand)] group-hover/workspace-header:opacity-100 group-focus-within/workspace-actions:opacity-100 disabled:pointer-events-none disabled:opacity-50 dark:text-dls-secondary dark:hover:bg-transparent"
                        onClick={(e) => {
                          e.stopPropagation();
                          ctx.onCreateTaskInWorkspace(workspace.id);
                        }}
                        disabled={ctx.newTaskDisabled}
                      >
                        <WorkspaceAddGlyph className="size-5" />
                      </button>
                  )}/>
                  <TooltipContent side="bottom" sideOffset={6} showArrow>
                      {t("session.new_task")}
                  </TooltipContent>
                </Tooltip>
                
                <WorkspaceActionsMenu
                  workspace={workspace}
                  isConnectionActionBusy={isConnectionActionBusy}
                  canRecover={canRecover}
                  className="size-6 text-muted-foreground opacity-0 group-hover/workspace-header:opacity-100 group-focus-within/workspace-actions:opacity-100 data-popup-open:opacity-100"
                />
              </div>
               <Tooltip>
                <TooltipTrigger render={(
                    <button
                      type="button"
                      className="absolute right-0 top-1/2 flex size-5 -translate-y-1/2 shrink-0 items-center justify-end text-[var(--mw-gray-3)] transition-colors hover:text-[var(--mw-gray-2)] dark:text-dls-secondary dark:hover:text-dls-text"
                      aria-expanded={isExpanded}
                      onClick={(e) => {
                        e.stopPropagation();
                        ctx.toggleWorkspaceExpanded(workspace.id);
                      }}
                    >
                      <SidebarChevronGlyph className={cn("size-5 transition-transform duration-200", isExpanded && "rotate-90")} />
                    </button>
                )}/>
                <TooltipContent side="bottom" sideOffset={6} showArrow>
                    {isExpanded ? t("sidebar.collapse") : t("sidebar.expand")}
                </TooltipContent>
              </Tooltip>
            </div>

            <CollapsibleContent className="pt-px">
              <SidebarMenuSub>
                {showRemoteConnectionIssue ? (
                  <RemoteConnectionIssueCard
                    message={connectionIssueMessage}
                    tone={taskLoadError.tone}
                    canRecover={canRecover}
                    busy={isConnectionActionBusy}
                    onRecover={() => {
                      void Promise.resolve(ctx.onRecoverWorkspace(workspace.id));
                    }}
                    onTest={() => {
                      void Promise.resolve(ctx.onTestWorkspaceConnection(workspace.id));
                    }}
                    onEdit={() => {
                      ctx.onEditWorkspaceConnection(workspace.id);
                    }}
                  />
                ) : showInitialLoading || (group.status === "loading" && group.sessions.length === 0) ? (
                  <SidebarMenuSubItem>
                    <SidebarMenuSubButton aria-disabled className="text-muted-foreground text-xs truncate">
                      <span className="truncate">{t("workspace.loading_tasks")}</span>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                ) : activeSessions.length > 0 || archivedSessions.length > 0 ? (
                  <>
                    {wsGroups.length > 0 ? (
                      <GroupedSessionList
                        sessionRows={sessionRows}
                        groups={wsGroups}
                        assignments={wsAssignments}
                        pinnedIds={pinnedIds}
                        tree={tree}
                        workspaceId={workspace.id}
                        forcedExpandedSessionIds={forcedExpandedSessionIds}
                        store={store}
                      />
                    ) : (
                      <Reorder.Group
                        as="div"
                        axis="y"
                        values={visibleRootIds}
                        onReorder={(ids: string[]) => {
                          const visible = new Set(ids);
                          const allRootIds = getRootSessions(activeSessions).map((s) => s.id);
                          const full = [...ids, ...allRootIds.filter((id) => !visible.has(id))];
                          store.getState().reorderSessions(workspace.id, full);
                        }}
                        className="flex flex-col"
                      >
                        {sessionRows.map((row) => (
                          <SessionMenuItem
                            key={row.session.id}
                            session={row.session}
                            depth={row.depth}
                            tree={tree}
                            workspaceId={workspace.id}
                            forcedExpandedSessionIds={forcedExpandedSessionIds}
                            isPinned={pinnedIds.has(row.session.id)}
                            draggable={row.depth === 0}
                          />
                        ))}
                      </Reorder.Group>
                    )}
                    {wsGroups.length === 0 && activeRootCount > previewCount ? (
                      <SidebarMenuSubItem>
                        <SidebarMenuSubButton
                          className="text-muted-foreground text-xs"
                          onClick={() => showMoreSessions(workspace.id, activeRootCount)}
                        >
                          <span className="truncate">{showMoreLabel}</span>
                        </SidebarMenuSubButton>
                      </SidebarMenuSubItem>
                    ) : null}
                    {archivedSessions.length > 0 ? (
                      <ArchivedSessionsSection
                        sessions={archivedSessions}
                        tree={tree}
                        workspaceId={workspace.id}
                        forcedExpandedSessionIds={forcedExpandedSessionIds}
                        expanded={archivedExpanded}
                        onToggle={() => setArchivedExpanded((value) => !value)}
                      />
                    ) : null}
                  </>
                ) : group.status === "error" ? (
                  <SidebarMenuSubItem>
                    <SidebarMenuSubButton
                      aria-disabled
                      className={cn("text-xs", taskLoadError.tone === "offline" ? "text-amber-600" : "text-destructive")}
                    >
                      <span className="truncate">{taskLoadError.message}</span>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                ) : (
                  <SidebarMenuSubItem>
                    <SidebarMenuSubButton
                      className="text-muted-foreground text-xs"
                      onClick={() => ctx.onCreateTaskInWorkspace(workspace.id)}
                      aria-disabled={ctx.newTaskDisabled}
                    >
                      <span className="truncate">
                        {isRemoteWorkspace && connectionState.status === "connected"
                          ? connectionState.message?.trim() || t("workspace.connected_no_tasks")
                          : t("workspace.no_tasks")}
                      </span>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                )}
              </SidebarMenuSub>
            </CollapsibleContent>
          </Collapsible>
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

const SESSION_DRAG_TYPE = "application/x-openwork-session-id";
const UNGROUPED_GROUP_ID = "__openwork_ungrouped";

function SessionGroupSeparator({ label, count, expanded, onToggle, onRemove, onTitlePointerDown }: {
  label: string;
  count: number;
  expanded: boolean;
  onToggle: () => void;
  onRemove?: () => void;
  onTitlePointerDown?: React.PointerEventHandler<HTMLSpanElement>;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="group/separator flex w-full items-center gap-1.5 rounded pe-2 pb-1 pt-2.5 text-left transition-colors first:pt-1 hover:bg-sidebar-accent/50 dark:hover:bg-transparent"
      aria-expanded={expanded}
    >
      <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform duration-200", expanded && "rotate-90")} />
      <span
        className="min-w-0 flex-1 cursor-grab touch-none truncate text-[11px] font-medium uppercase tracking-wide text-muted-foreground active:cursor-grabbing"
        onPointerDown={onTitlePointerDown}
      >
        {label}
      </span>
      <span className="text-[10px] tabular-nums text-muted-foreground/70">{count}</span>
      {onRemove ? (
        <span
          role="button"
          tabIndex={0}
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            event.stopPropagation();
            onRemove();
          }}
          className="ml-auto size-4 shrink-0 text-muted-foreground/50 opacity-0 transition-opacity hover:text-destructive group-hover/separator:opacity-100"
          aria-label={t("session_management.remove_group")}
        >
          <Trash2 className="size-3" />
        </span>
      ) : null}
    </button>
  );
}

/** Drop zone wrapping a group's header + sessions. Dropping a session anywhere in the zone assigns it to this group. */
function GroupDropZone({ groupId, workspaceId, children }: {
  groupId: string | null;
  workspaceId: string;
  children: React.ReactNode;
}) {
  const [dragOver, setDragOver] = React.useState(false);
  const store = useSessionManagementStore;

  return (
    <div
      className={cn(
        "rounded transition-colors",
        dragOver && "bg-accent/40 ring-1 ring-accent/60",
      )}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(SESSION_DRAG_TYPE)) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        // Only clear when leaving this container, not when entering a child.
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setDragOver(false);
        }
      }}
      onDrop={(e) => {
        setDragOver(false);
        const sessionId = e.dataTransfer.getData(SESSION_DRAG_TYPE);
        if (sessionId) {
          store.getState().assignGroup(workspaceId, sessionId, groupId);
        }
      }}
    >
      {children}
    </div>
  );
}

/** Renders sessions partitioned by group. Empty groups always show. Ungrouped sessions render at the end. */
function GroupedSessionList({ sessionRows, groups, assignments, pinnedIds, tree, workspaceId, forcedExpandedSessionIds, store }: {
  sessionRows: FlattenedSessionRow[];
  groups: SessionGroupDefinition[];
  assignments: Record<string, string>;
  pinnedIds: Set<string>;
  tree: SessionTreeState;
  workspaceId: string;
  forcedExpandedSessionIds: Set<string>;
  store: typeof useSessionManagementStore;
}) {
  const [previewCountByGroup, setPreviewCountByGroup] = React.useState<Record<string, number>>({});

  const groupPreviewCount = (groupId: string) =>
    previewCountByGroup[groupId] ?? MAX_SESSIONS_PREVIEW;

  const showMoreInGroup = React.useCallback((groupId: string, totalCount: number) => {
    setPreviewCountByGroup((current) => ({
      ...current,
      [groupId]: Math.min(
        (current[groupId] ?? MAX_SESSIONS_PREVIEW) + MAX_SESSIONS_PREVIEW,
        totalCount,
      ),
    }));
  }, []);

  // Partition root rows into per-group buckets + ungrouped.
  const rootRowsByGroup = new Map<string, FlattenedSessionRow[]>();
  const ungroupedRows: FlattenedSessionRow[] = [];
  // Child rows follow their parent regardless of group.
  const childrenByParent = new Map<string, FlattenedSessionRow[]>();
  const rowIndexById = new Map(sessionRows.map((row, index) => [row.session.id, index]));

  for (const row of sessionRows) {
    if (row.depth > 0) {
      const rowIndex = rowIndexById.get(row.session.id);
      if (rowIndex === undefined) continue;
      let parentId: string | null = null;
      for (let j = rowIndex - 1; j >= 0; j--) {
        if (sessionRows[j].depth < row.depth) { parentId = sessionRows[j].session.id; break; }
      }
      if (parentId) {
        const kids = childrenByParent.get(parentId) ?? [];
        kids.push(row);
        childrenByParent.set(parentId, kids);
      }
      continue;
    }
    const groupId = assignments[row.session.id];
    if (groupId && groups.some((g) => g.id === groupId)) {
      const bucket = rootRowsByGroup.get(groupId) ?? [];
      bucket.push(row);
      rootRowsByGroup.set(groupId, bucket);
    } else {
      ungroupedRows.push(row);
    }
  }

  const renderRow = (row: FlattenedSessionRow) => (
    <React.Fragment key={row.session.id}>
      <SessionMenuItem
        session={row.session}
        depth={row.depth}
        tree={tree}
        workspaceId={workspaceId}
        forcedExpandedSessionIds={forcedExpandedSessionIds}
        isPinned={pinnedIds.has(row.session.id)}
      />
      {(childrenByParent.get(row.session.id) ?? []).map(renderRow)}
    </React.Fragment>
  );

  const renderGroup = (group: SessionGroupDefinition) => {
    const rows = rootRowsByGroup.get(group.id) ?? [];
    const expanded = !(store.getState().groupsByWorkspace[workspaceId]?.collapsedGroupIds ?? []).includes(group.id);
    const limit = groupPreviewCount(group.id);

    return (
      <SessionGroupSection
        key={group.id}
        group={group}
        rows={rows}
        expanded={expanded}
        workspaceId={workspaceId}
        store={store}
        renderRow={renderRow}
        previewCount={limit}
        onShowMore={() => showMoreInGroup(group.id, rows.length)}
      />
    );
  };

  const ungroupedExpanded = !(store.getState().groupsByWorkspace[workspaceId]?.collapsedGroupIds ?? []).includes(UNGROUPED_GROUP_ID);
  const ungroupedLimit = groupPreviewCount(UNGROUPED_GROUP_ID);
  const visibleUngroupedRows = ungroupedRows.slice(0, ungroupedLimit);
  const ungroupedRemaining = Math.max(0, ungroupedRows.length - ungroupedLimit);
  const visibleUngroupedRootIds = visibleUngroupedRows.map((r) => r.session.id);

  return (
    <>
      <Reorder.Group
        as="div"
        axis="y"
        values={groups.map((group) => group.id)}
        onReorder={(ids: string[]) => store.getState().reorderGroups(workspaceId, ids)}
        className="flex flex-col"
      >
        {groups.map(renderGroup)}
      </Reorder.Group>
      {ungroupedRows.length > 0 ? (
        <GroupDropZone groupId={null} workspaceId={workspaceId}>
          <Collapsible
            open={ungroupedExpanded}
            onOpenChange={() => store.getState().toggleGroupExpanded(workspaceId, UNGROUPED_GROUP_ID)}
          >
            <SessionGroupSeparator
              label={t("session_management.ungrouped")}
              count={ungroupedRows.length}
              expanded={ungroupedExpanded}
              onToggle={() => store.getState().toggleGroupExpanded(workspaceId, UNGROUPED_GROUP_ID)}
            />
            <CollapsibleContent>
              <Reorder.Group
                as="div"
                axis="y"
                values={visibleUngroupedRootIds}
                onReorder={(ids: string[]) => {
                  const allRootIds = sessionRows.filter((r) => r.depth === 0).map((r) => r.session.id);
                  const ungroupedSet = new Set(ungroupedRows.map((r) => r.session.id));
                  const visibleSet = new Set(ids);
                  const fullUngrouped = [...ids, ...ungroupedRows.map((r) => r.session.id).filter((id) => !visibleSet.has(id))];
                  let ui = 0;
                  const full = allRootIds.map((id) => ungroupedSet.has(id) ? fullUngrouped[ui++] : id);
                  store.getState().reorderSessions(workspaceId, full);
                }}
                className="flex flex-col"
              >
                {visibleUngroupedRows.map((row) => (
                  <React.Fragment key={row.session.id}>
                    <SessionMenuItem
                      session={row.session}
                      depth={row.depth}
                      tree={tree}
                      workspaceId={workspaceId}
                      forcedExpandedSessionIds={forcedExpandedSessionIds}
                      isPinned={pinnedIds.has(row.session.id)}
                      draggable={row.depth === 0}
                    />
                    {(childrenByParent.get(row.session.id) ?? []).map(renderRow)}
                  </React.Fragment>
                ))}
              </Reorder.Group>
              {ungroupedRemaining > 0 ? (
                <SidebarMenuSubItem>
                  <SidebarMenuSubButton
                    className="text-muted-foreground text-xs"
                    onClick={() => showMoreInGroup(UNGROUPED_GROUP_ID, ungroupedRows.length)}
                  >
                    <span className="truncate">
                      {t("workspace_list.show_more", { count: Math.min(MAX_SESSIONS_PREVIEW, ungroupedRemaining) })}
                    </span>
                  </SidebarMenuSubButton>
                </SidebarMenuSubItem>
              ) : null}
            </CollapsibleContent>
          </Collapsible>
        </GroupDropZone>
      ) : null}
    </>
  );
}

function SessionGroupSection({ group, rows, expanded, workspaceId, store, renderRow, previewCount, onShowMore }: {
  group: SessionGroupDefinition;
  rows: FlattenedSessionRow[];
  expanded: boolean;
  workspaceId: string;
  store: typeof useSessionManagementStore;
  renderRow: (row: FlattenedSessionRow) => React.ReactNode;
  previewCount: number;
  onShowMore: () => void;
}) {
  const dragControls = useDragControls();
  const visibleRows = rows.slice(0, previewCount);
  const remaining = Math.max(0, rows.length - previewCount);

  return (
    <Reorder.Item
      as="div"
      value={group.id}
      id={group.id}
      layout="position"
      dragElastic={0}
      dragListener={false}
      dragControls={dragControls}
      transformTemplate={(_latest: unknown, generated: string) => generated.replace(/ ?scale[XY]?\([^)]*\)/g, "")}
    >
      <GroupDropZone groupId={group.id} workspaceId={workspaceId}>
        <Collapsible
          open={expanded}
          onOpenChange={() => store.getState().toggleGroupExpanded(workspaceId, group.id)}
          className="group/session-group"
        >
          <SessionGroupSeparator
            label={group.label}
            count={rows.length}
            expanded={expanded}
            onToggle={() => store.getState().toggleGroupExpanded(workspaceId, group.id)}
            onRemove={() => store.getState().removeGroup(workspaceId, group.id)}
            onTitlePointerDown={(event) => dragControls.start(event)}
          />
          <CollapsibleContent>
            {visibleRows.length > 0
              ? (
                <>
                  {visibleRows.map(renderRow)}
                  {remaining > 0 ? (
                    <SidebarMenuSubItem>
                      <SidebarMenuSubButton
                        className="text-muted-foreground text-xs"
                        onClick={onShowMore}
                      >
                        <span className="truncate">
                          {t("workspace_list.show_more", { count: Math.min(MAX_SESSIONS_PREVIEW, remaining) })}
                        </span>
                      </SidebarMenuSubButton>
                    </SidebarMenuSubItem>
                  ) : null}
                </>
              )
              : (
                <SidebarMenuSubItem>
                  <SidebarMenuSubButton aria-disabled className="text-muted-foreground text-xs italic">
                    <span className="truncate">{t("session_management.empty_group")}</span>
                  </SidebarMenuSubButton>
                </SidebarMenuSubItem>
              )}
          </CollapsibleContent>
        </Collapsible>
      </GroupDropZone>
    </Reorder.Item>
  );
}

type SessionMenuItemProps = {
  session: SessionListItem;
  depth: number;
  tree: SessionTreeState;
  workspaceId: string;
  forcedExpandedSessionIds: Set<string>;
  isPinned?: boolean;
  draggable?: boolean;
};

/**
 * 空间下会话行选中态 — 与上方功能菜单 /「任务」列表同口径（MasterGo 918:64615）：
 * 实色 `--mw-row-active-bg`（浅 #EFF4FE / 深 #444549），无左侧竖条。
 *
 * 先清掉 SidebarMenuSubButton 基类 data-active / mac / dark+mac 灰底，再铺 token，
 * 避免暗色底叠在残留灰底上串色。任务行不铺 hover 底。
 */
const SESSION_ROW_ACTIVE_CLASS = cn(
  "data-active:bg-transparent mac:data-active:bg-transparent dark:mac:data-active:bg-transparent",
  "data-active:bg-[var(--mw-row-active-bg)]",
  "hover:!bg-transparent group-hover/menu-sub-item:!bg-transparent",
  "mac:hover:!bg-transparent mac:group-hover/menu-sub-item:!bg-transparent",
  "dark:hover:!bg-transparent dark:mac:hover:!bg-transparent dark:mac:group-hover/menu-sub-item:!bg-transparent",
);

function SessionMenuItem({
  session,
  tree,
  workspaceId,
  forcedExpandedSessionIds,
  depth,
  isPinned = false,
  draggable = false,
}: SessionMenuItemProps) {
  const ctx = useSidebarContext();
  const [titleEditing, setTitleEditing] = React.useState(false);
  const isSelected = ctx.selectedSessionId === session.id;
  const displayTitle = useSessionDisplayTitle(session);
  const hasChildren = (tree.descendantCountBySessionId.get(session.id) ?? 0) > 0;
  const isExpanded = ctx.expandedSessionIds.has(session.id) || forcedExpandedSessionIds.has(session.id);
  const sessionActivityStatus = ctx.sessionStatusById?.[session.id];
  const sessionDeliverable = ctx.deliverableBySessionId?.[session.id];
  const sessionViewedAt = ctx.viewedAtById?.[session.id];
  const sessionUpdatedAt = session.time?.updated ?? session.time?.created ?? undefined;
  const relativeTime = formatRelativeTime(sessionRecency(session));
  useMafConnectionStore(
    (state) => state.phases[mafConnectionKey(workspaceId, session.id)] != null,
  );
  const mafPaused = isMafSidebarFailure(workspaceId, session.id);
  const rowPresentation = getSessionRowPresentation(isPinned);

  const openSession = () => {
    if (titleEditing) return;
    ctx.onOpenSession(workspaceId, session.id);
  };

  const dragProps = depth === 0 ? {
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData(SESSION_DRAG_TYPE, session.id);
      e.dataTransfer.effectAllowed = "move";
    },
  } : {};

  const item = hasChildren ? (
    <Collapsible
      open={isExpanded}
      onOpenChange={() => ctx.toggleSessionExpanded(session.id)}
      className="group/session-collapsible"
    >
      <SidebarMenuSubItem {...dragProps}>
        <SessionContextMenu sessionId={session.id} isPinned={isPinned}>
          <CollapsibleTrigger
            render={
              <SidebarMenuSubButton
                className={cn("relative", SESSION_ROW_ACTIVE_CLASS, rowPresentation.className)}
                data-pinned-session={isPinned || undefined}
                isActive={isSelected}
                onClick={openSession}
              >
                <PinnedIndicator isPinned={isPinned} />
                <SessionTitleEditor
                  variant="sidebar"
                  sessionId={session.id}
                  title={displayTitle}
                  fallbackTitle={t("session.default_title")}
                  canRename={Boolean(ctx.onRenameSession)}
                  onRename={ctx.onRenameSession}
                  editSignal={ctx.renamingSessionId === session.id ? ctx.renameSignal : 0}
                  onEditingChange={(editing) => {
                    setTitleEditing(editing);
                    if (!editing) ctx.onClearRenameSignal?.();
                  }}
                  hoverGroupClass="group-hover/menu-sub-item"
                  className="min-w-0 flex-1 pe-20 group-hover/menu-sub-item:pe-20 group-has-data-popup-open/menu-sub-item:pe-20"
                />
                <span className="absolute right-1 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center text-[var(--mw-gray-3)]">
                  <SidebarChevronGlyph className="size-5 transition-transform duration-200 group-data-open/session-collapsible:rotate-90" />
                </span>
              </SidebarMenuSubButton>
            }
          />
        </SessionContextMenu>
        <SessionActions
          sessionId={session.id}
          isPinned={isPinned}
          className="absolute right-7 top-1/2 -translate-y-1/2 opacity-0 group-hover/menu-sub-item:opacity-100 data-popup-open:opacity-100"
        />
        {/* right-2：与 SubButton px-2 / 菜单描述同右缘（距侧栏 16）。right-7 给展开箭头让位。 */}
        <SessionStatusIndicator className="absolute right-7 top-1/2 -translate-y-1/2 opacity-100 group-hover/menu-sub-item:opacity-0 group-has-data-popup-open/menu-sub-item:opacity-0 pointer-events-none select-none" status={sessionActivityStatus} deliverable={sessionDeliverable} viewedAt={sessionViewedAt} updatedAt={sessionUpdatedAt} mafPaused={mafPaused} doneSeenText={relativeTime} />
      </SidebarMenuSubItem>
    </Collapsible>
  ) : (
    <SidebarMenuSubItem {...dragProps}>
      <SessionContextMenu sessionId={session.id} isPinned={isPinned}>
        <SidebarMenuSubButton
          isActive={isSelected}
          onClick={openSession}
          className={cn(
            // Stable pe-16 so the text status label ↔ time never shifts the title.
            "pe-16 group-hover/menu-sub-item:pe-16 group-has-data-popup-open/menu-sub-item:pe-16 my-0.5",
            SESSION_ROW_ACTIVE_CLASS,
            rowPresentation.className,
          )}
          data-pinned-session={isPinned || undefined}
        >
          <PinnedIndicator isPinned={isPinned} />
          <SessionTitleEditor
            variant="sidebar"
            sessionId={session.id}
            title={displayTitle}
            fallbackTitle={t("session.default_title")}
            canRename={Boolean(ctx.onRenameSession)}
            onRename={ctx.onRenameSession}
            editSignal={ctx.renamingSessionId === session.id ? ctx.renameSignal : 0}
            onEditingChange={(editing) => {
              setTitleEditing(editing);
              if (!editing) ctx.onClearRenameSignal?.();
            }}
            hoverGroupClass="group-hover/menu-sub-item"
            className="min-w-0 flex-1"
          />
        </SidebarMenuSubButton>
      </SessionContextMenu>
      <SessionActions
        sessionId={session.id}
        isPinned={isPinned}
        className="absolute right-0 top-1/2 -translate-y-1/2 opacity-0 group-hover/menu-sub-item:opacity-100 data-popup-open:opacity-100"
      />
      {/*
        SubItem 在 px-4 列内；SubButton 以 -mx-2 外扩选中底。时间右缘应对齐新建任务右框
        → 相对 SubItem 为 right-0（不要 right-2，否则比新建任务更靠里）。
      */}
      <SessionStatusIndicator className="absolute right-0 top-1/2 -translate-y-1/2 opacity-100 group-hover/menu-sub-item:opacity-0 group-has-data-popup-open/menu-sub-item:opacity-0 pointer-events-none select-none" status={sessionActivityStatus} deliverable={sessionDeliverable} viewedAt={sessionViewedAt} updatedAt={sessionUpdatedAt} mafPaused={mafPaused} doneSeenText={relativeTime} />
    </SidebarMenuSubItem>
  );

  if (!draggable) return item;

  return (
    <Reorder.Item
      as="div"
      value={session.id}
      id={session.id}
      layout="position"
      dragElastic={0}
      transformTemplate={(_latest: unknown, generated: string) => generated.replace(/ ?scale[XY]?\([^)]*\)/g, "")}
    >
      {item}
    </Reorder.Item>
  );
}

type ArchivedSessionsSectionProps = {
  sessions: SessionListItem[];
  tree: SessionTreeState;
  workspaceId: string;
  forcedExpandedSessionIds: Set<string>;
  expanded: boolean;
  onToggle: () => void;
};

function ArchivedSessionsSection({
  sessions,
  tree,
  workspaceId,
  forcedExpandedSessionIds,
  expanded,
  onToggle,
}: ArchivedSessionsSectionProps) {
  const pinned = usePinnedSessionIds();
  return (
    <Collapsible open={expanded} onOpenChange={onToggle} className="group/archived">
      <CollapsibleTrigger
        render={
          <button
            type="button"
            className="group/separator flex w-full cursor-pointer items-center gap-1.5 pe-2 pb-1 pt-2.5 rounded transition-colors hover:bg-sidebar-accent/50 dark:hover:bg-transparent"
          >
            <Archive className="size-3 shrink-0 text-muted-foreground" />
            <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              {t("session_management.archived_label")}
            </span>
            <span className="text-[10px] tabular-nums text-muted-foreground/70">{sessions.length}</span>
            <ChevronRight className="ml-auto size-3.5 text-muted-foreground transition-transform duration-200 group-data-open/archived:rotate-90" />
          </button>
        }
      />
      <CollapsibleContent>
        {sessions.map((session) => (
          <SessionMenuItem
            key={session.id}
            session={session}
            depth={0}
            tree={tree}
            workspaceId={workspaceId}
            forcedExpandedSessionIds={forcedExpandedSessionIds}
            isPinned={pinned.has(session.id)}
          />
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}
