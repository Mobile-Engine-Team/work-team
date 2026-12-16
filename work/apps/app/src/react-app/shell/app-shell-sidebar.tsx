/** @jsxImportSource react */
import { useCallback, useMemo, useState } from "react";

import type { BootPhase } from "@/app/lib/startup-boot";
import { getDisplaySessionTitle } from "@/app/lib/session-title";
import { usePendingSessionTitleStore } from "@/react-app/domains/session/status/pending-session-title-store";
import type { WorkspaceConnectionState, WorkspaceSessionGroup } from "@/app/types";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AppSidebar } from "@/react-app/domains/session/sidebar/app-sidebar";
import { getRootSessions } from "@/react-app/domains/session/sidebar/utils";
import { useSessionManagementStore } from "@/react-app/domains/session/sidebar/session-management-store";
import { MwConfirmDialog } from "@/react-app/domains/settings/mobilework/components/mw-confirm-dialog";
import { useWorkspaceShellLayout } from "./workspace-shell-layout";

function getSidebarInitialLoading(input: {
  workspaceSessionGroups: WorkspaceSessionGroup[];
  sidebarHydratedFromCache: boolean;
  startupPhase: BootPhase;
}) {
  if (input.workspaceSessionGroups.some((group) => group.sessions.length > 0)) {
    return false;
  }
  if (input.sidebarHydratedFromCache) return false;
  if (
    input.startupPhase !== "sessionIndexReady" &&
    input.startupPhase !== "firstSessionReady" &&
    input.startupPhase !== "ready"
  ) {
    return true;
  }
  return input.workspaceSessionGroups.some(
    (group) => group.status === "loading" || group.status === "idle",
  );
}

function workspaceTaskCount(groups: WorkspaceSessionGroup[], workspaceId: string | null): number {
  if (!workspaceId) return 0;
  const group = groups.find((item) => item.workspace.id === workspaceId);
  if (!group) return 0;
  return getRootSessions(group.sessions).length;
}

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

export type AppShellSidebarProps = {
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
  onStartNewTask?: () => void;
  onSelectWorkspace: (workspaceId: string) => Promise<boolean> | boolean | void;
  onOpenSession: (workspaceId: string, sessionId: string) => void;
  onCreateTaskInWorkspace: (workspaceId: string) => void;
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
  onForgetWorkspace: (workspaceId: string) => Promise<void> | void;
  onOpenCreateWorkspace: () => void;
  onAddWorkspaceByLocalFolder: () => Promise<void> | void;
  onAddWorkspaceInDefaultStorage: () => void;
  /** 默认存储位置（A3：默认工作空间目录）可解析时才允许「默认存储空间创建」。 */
  canCreateInDefaultStorage: boolean;
  onReorderWorkspaces?: (workspaceIds: string[]) => void;
  onRenameSession?: (sessionId: string, title: string) => Promise<void> | void;
  onDeleteSession?: (sessionId: string) => Promise<void> | void;
  onArchiveSession?: (sessionId: string, archived: boolean) => Promise<void> | void;
};

/**
 * Persistent MobileWork left sidebar — must render inside AppShellLayout's
 * SidebarProvider (peer of SidebarInset).
 */
export function AppShellSidebar(props: AppShellSidebarProps) {
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [sessionActionId, setSessionActionId] = useState<string | null>(null);
  const [forgetWorkspaceId, setForgetWorkspaceId] = useState<string | null>(null);
  const [forgetBusy, setForgetBusy] = useState(false);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [createGroupLabel, setCreateGroupLabel] = useState("");
  const [createGroupWorkspaceId, setCreateGroupWorkspaceId] = useState<string | null>(null);

  const sidebarInitialLoading = useMemo(
    () =>
      getSidebarInitialLoading({
        workspaceSessionGroups: props.workspaceSessionGroups,
        sidebarHydratedFromCache: props.sidebarHydratedFromCache,
        startupPhase: props.startupPhase,
      }),
    [props.sidebarHydratedFromCache, props.startupPhase, props.workspaceSessionGroups],
  );

  const pendingActionTitle = usePendingSessionTitleStore((state) => (
    sessionActionId ? state.byId[sessionActionId] : undefined
  ));
  const sessionActionTitle = useMemo(
    () => sessionTitleForId(props.workspaceSessionGroups, sessionActionId, pendingActionTitle),
    [pendingActionTitle, props.workspaceSessionGroups, sessionActionId],
  );

  const confirmDelete = useCallback(async () => {
    const sessionId = sessionActionId;
    if (!sessionId || !props.onDeleteSession) return;
    setDeleteBusy(true);
    try {
      await props.onDeleteSession(sessionId);
      setDeleteOpen(false);
    } finally {
      setDeleteBusy(false);
    }
  }, [props.onDeleteSession, sessionActionId]);

  const confirmForgetWorkspace = useCallback(async () => {
    const workspaceId = forgetWorkspaceId;
    if (!workspaceId) return;
    setForgetBusy(true);
    try {
      await props.onForgetWorkspace(workspaceId);
      setForgetWorkspaceId(null);
    } finally {
      setForgetBusy(false);
    }
  }, [forgetWorkspaceId, props.onForgetWorkspace]);

  const forgetTaskCount = workspaceTaskCount(props.workspaceSessionGroups, forgetWorkspaceId);

  return (
    <>
      <AppSidebar
        workspaceSessionGroups={props.workspaceSessionGroups}
        selectedWorkspaceId={props.selectedWorkspaceId}
        developerMode={props.developerMode}
        selectedSessionId={props.selectedSessionId}
        showInitialLoading={sidebarInitialLoading}
        showSessionActions={Boolean(props.onRenameSession || props.onDeleteSession || props.onArchiveSession)}
        sessionStatusById={props.sessionStatusById}
        deliverableBySessionId={props.deliverableBySessionId}
        viewedAtById={props.viewedAtById}
        connectingWorkspaceId={props.connectingWorkspaceId}
        workspaceConnectionStateById={props.workspaceConnectionStateById}
        newTaskDisabled={props.newTaskDisabled}
        onStartNewTask={props.onStartNewTask}
        onSelectWorkspace={props.onSelectWorkspace}
        onOpenSession={props.onOpenSession}
        onCreateTaskInWorkspace={props.onCreateTaskInWorkspace}
        onRenameSession={props.onRenameSession}
        onOpenDeleteSession={
          props.onDeleteSession
            ? (sessionId) => {
                setSessionActionId(sessionId);
                setDeleteOpen(true);
              }
            : undefined
        }
        onArchiveSession={
          props.onArchiveSession
            ? (sessionId, archived) => {
                void props.onArchiveSession?.(sessionId, archived);
              }
            : undefined
        }
        onOpenCreateGroupModal={(workspaceId) => {
          setCreateGroupWorkspaceId(workspaceId);
          setCreateGroupLabel("");
          setCreateGroupOpen(true);
        }}
        onOpenRenameWorkspace={props.onOpenRenameWorkspace}
        onSaveRenameWorkspace={props.onSaveRenameWorkspace}
        onCancelRenameWorkspace={props.onCancelRenameWorkspace}
        renamingWorkspaceId={props.renamingWorkspaceId}
        onShareWorkspace={props.onShareWorkspace}
        onRevealWorkspace={props.onRevealWorkspace}
        onRevealSessionFolder={props.onRevealSessionFolder}
        onRecoverWorkspace={props.onRecoverWorkspace}
        onTestWorkspaceConnection={props.onTestWorkspaceConnection}
        onEditWorkspaceConnection={props.onEditWorkspaceConnection}
        onForgetWorkspace={(workspaceId) => setForgetWorkspaceId(workspaceId)}
        onOpenCreateWorkspace={props.onOpenCreateWorkspace}
        onAddWorkspaceByLocalFolder={props.onAddWorkspaceByLocalFolder}
        onAddWorkspaceInDefaultStorage={props.onAddWorkspaceInDefaultStorage}
        canCreateInDefaultStorage={props.canCreateInDefaultStorage}
        onReorderWorkspaces={props.onReorderWorkspaces}
      />

      {props.onDeleteSession ? (
        <MwConfirmDialog
          nested={false}
          open={deleteOpen}
          onOpenChange={(open) => {
            if (!open && !deleteBusy) setDeleteOpen(false);
          }}
          title={t("session.confirm_delete_title")}
          description={
            sessionActionTitle.trim()
              ? t("session.delete_named_session_message", { title: sessionActionTitle.trim() })
              : t("session.delete_session_generic")
          }
          confirmLabel={t("session.delete")}
          tone="danger"
          showClose
          busy={deleteBusy}
          onConfirm={() => void confirmDelete()}
        />
      ) : null}

      <MwConfirmDialog
        nested={false}
        open={forgetWorkspaceId !== null}
        onOpenChange={(open) => {
          if (!open && !forgetBusy) setForgetWorkspaceId(null);
        }}
        title={t("workspace_list.remove_workspace")}
        description={t("workspace_list.delete_confirm", { count: forgetTaskCount })}
        confirmLabel={t("session.delete")}
        tone="danger"
        showClose
        busy={forgetBusy}
        onConfirm={() => void confirmForgetWorkspace()}
      />

      <Dialog open={createGroupOpen} onOpenChange={(open) => { if (!open) setCreateGroupOpen(false); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("session_management.new_group")}</DialogTitle>
          </DialogHeader>
          <Input
            type="text"
            value={createGroupLabel}
            onChange={(e) => setCreateGroupLabel(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && createGroupLabel.trim()) {
                if (createGroupWorkspaceId) {
                  useSessionManagementStore.getState().createGroup(createGroupWorkspaceId, createGroupLabel.trim());
                }
                setCreateGroupOpen(false);
              }
            }}
            placeholder={t("session_management.new_group_prompt")}
          />
          <DialogFooter>
            <DialogClose render={<Button variant="outline" type="button" />}>{t("common.cancel")}</DialogClose>
            <Button
              type="button"
              disabled={!createGroupLabel.trim()}
              onClick={() => {
                if (createGroupWorkspaceId) {
                  useSessionManagementStore.getState().createGroup(createGroupWorkspaceId, createGroupLabel.trim());
                }
                setCreateGroupOpen(false);
              }}
            >
              {t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
