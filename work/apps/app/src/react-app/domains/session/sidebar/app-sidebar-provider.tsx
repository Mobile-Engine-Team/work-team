/** @jsxImportSource react */
import * as React from "react";
import type { WorkspaceConnectionState } from "../../../../app/types";
import type { TaskFilter } from "./task-filter";
import { DEFAULT_TASK_FILTER } from "./task-filter";

export type SidebarContextValue = {
  selectedWorkspaceId: string;
  selectedSessionId: string | null;
  developerMode: boolean;
  showSessionActions?: boolean;
  sessionStatusById?: Record<string, string>;
  /** per-session 交付物(result_file)汇总,驱动「已完成未查看 / 已查看」。 */
  deliverableBySessionId?: Record<string, { count: number; lastAt: number; errored?: boolean }>;
  /** per-session 本地「已查看」时间戳(ms)。 */
  viewedAtById?: Record<string, number>;
  /** Brand-bar 筛选条件,作用于工作任务 + 工作空间任务列表。 */
  taskFilter: TaskFilter;
  newTaskDisabled: boolean;
  connectingWorkspaceId: string | null;
  workspaceConnectionStateById: Record<string, WorkspaceConnectionState>;
  onSelectWorkspace: (workspaceId: string) => Promise<boolean> | boolean | void;
  onOpenSession: (workspaceId: string, sessionId: string) => void;
  onCreateTaskInWorkspace: (workspaceId: string) => void;
  onOpenRenameSession?: (sessionId: string) => void;
  onRenameSession?: (sessionId: string, title: string) => Promise<void> | void;
  /** 菜单「重命名」触发的目标 session（行内编辑信号配对用）。 */
  renamingSessionId: string | null;
  /** 行内编辑触发信号，递增。与 renamingSessionId 配对传给 SessionTitleEditor.editSignal。 */
  renameSignal: number;
  /** 行内编辑结束（保存/取消）时清空 renamingSessionId。 */
  onClearRenameSignal?: () => void;
  onOpenDeleteSession?: (sessionId: string) => void;
  onArchiveSession?: (sessionId: string, archived: boolean) => void;
  onOpenCreateGroupModal?: (workspaceId: string) => void;
  onOpenRenameWorkspace: (workspaceId: string) => void;
  onSaveRenameWorkspace: (workspaceId: string, newName: string) => void;
  onCancelRenameWorkspace?: () => void;
  /** 当前正在重命名的工作空间 ID */
  renamingWorkspaceId: string | null;
  onShareWorkspace: (workspaceId: string) => void;
  onRevealWorkspace: (workspaceId: string) => void;
  onRevealSessionFolder?: (sessionId: string) => void;
  onRecoverWorkspace: (workspaceId: string) => Promise<boolean> | boolean | void;
  onTestWorkspaceConnection: (workspaceId: string) => Promise<boolean> | boolean | void;
  onEditWorkspaceConnection: (workspaceId: string) => void;
  onForgetWorkspace: (workspaceId: string) => void;
  expandWorkspace: (workspaceId: string) => void;
  toggleWorkspaceExpanded: (workspaceId: string) => void;
  toggleSessionExpanded: (sessionId: string) => void;
  expandedWorkspaceIds: Set<string>;
  expandedSessionIds: Set<string>;
  /** 工作空间列表是否展开（L2/L3 sticky 仅在展开时渲染）。 */
  spacesOpen: boolean;
  /** L3 工作空间行头冻结偏移 = TASK_HEADER_HEIGHT + WORKSPACE_HEADER_HEIGHT（常量 60），恒定。 */
  workspaceRowStickyTop: number;
};

export const SidebarContext = React.createContext<SidebarContextValue | null>(null);

export function useSidebarContext() {
  const context = React.use(SidebarContext);
  if (!context) throw new Error("useSidebarContext must be used within SidebarProvider");
  return context;
}

export { DEFAULT_TASK_FILTER };
