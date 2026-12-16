export type SessionSidebarActionId = "toggle-pin" | "rename" | "reveal" | "delete";

export type WorkspaceSidebarActionId =
  | "add-task"
  | "rename"
  | "reveal"
  | "recover"
  | "test-connection"
  | "edit-connection"
  | "delete";

export function getSidebarActionAssets(baseUrl: string) {
  return {
    workspaceAdd: `${baseUrl}mobilework/sidebar-actions/workspace-add.svg`,
    workspaceRename: `${baseUrl}mobilework/sidebar-actions/workspace-rename.svg`,
    workspaceReveal: `${baseUrl}mobilework/sidebar-actions/workspace-reveal.svg`,
    workspaceDelete: `${baseUrl}mobilework/sidebar-actions/workspace-delete.svg`,
    sessionPin: `${baseUrl}mobilework/sidebar-actions/session-pin.svg`,
    sessionUnpin: `${baseUrl}mobilework/sidebar-actions/session-unpin.svg`,
    sessionRename: `${baseUrl}mobilework/sidebar-actions/session-rename.svg`,
    sessionDelete: `${baseUrl}mobilework/sidebar-actions/session-delete.svg`,
    pinnedSessionIcon: `${baseUrl}mobilework/sidebar-actions/pinned-session-icon.svg`,
    pinnedSessionBackground: `${baseUrl}mobilework/sidebar-actions/pinned-session-background.svg`,
  };
}

export const SIDEBAR_ACTION_ASSETS = getSidebarActionAssets(import.meta.env.BASE_URL ?? "/");

export const SIDEBAR_ACTION_MENU_STYLES = {
  item: "h-[var(--mw-sidebar-action-item-height)] min-h-[var(--mw-sidebar-action-item-height)] rounded-[var(--mw-sidebar-action-item-radius)] px-[var(--mw-sidebar-action-menu-padding-inline)] py-0 gap-[var(--mw-sidebar-action-item-gap)] whitespace-nowrap text-[length:var(--mw-sidebar-action-font-size)] leading-[var(--mw-sidebar-action-line-height)] font-normal font-(family-name:--mw-sidebar-action-font-family) text-[var(--mw-sidebar-action-text)] *:text-[inherit]! focus:bg-[var(--mw-sidebar-action-active-bg)]! focus:text-[var(--mw-sidebar-action-active-text)]! data-highlighted:bg-[var(--mw-sidebar-action-active-bg)]! data-highlighted:text-[var(--mw-sidebar-action-active-text)]!",
  workspaceContent: "w-[var(--mw-sidebar-action-workspace-width)] min-w-[var(--mw-sidebar-action-workspace-width)] h-[var(--mw-sidebar-action-workspace-height)] rounded-[var(--mw-sidebar-action-menu-radius)] border border-[var(--mw-sidebar-action-border)] bg-[var(--mw-sidebar-action-surface)] px-[var(--mw-sidebar-action-menu-padding-inline)] py-[var(--mw-sidebar-action-menu-padding-block)] text-[var(--mw-sidebar-action-text)] flex flex-col gap-[var(--mw-sidebar-action-menu-gap)] shadow-[var(--mw-sidebar-action-shadow)] ring-0 before:hidden",
  sessionContent: "w-fit min-w-[var(--mw-sidebar-action-session-width)] max-w-[calc(100vw_-_16px)] h-[var(--mw-sidebar-action-session-height)] rounded-[var(--mw-sidebar-action-menu-radius)] border border-[var(--mw-sidebar-action-border)] bg-[var(--mw-sidebar-action-surface)] px-[var(--mw-sidebar-action-menu-padding-inline)] py-[var(--mw-sidebar-action-menu-padding-block)] text-[var(--mw-sidebar-action-text)] flex flex-col gap-[var(--mw-sidebar-action-menu-gap)] shadow-[var(--mw-sidebar-action-shadow)] ring-0 before:hidden",
};

export const SIDEBAR_DESTRUCTIVE_ITEM_CLASS =
  "text-[var(--mw-sidebar-action-danger)]! focus:text-[var(--mw-sidebar-action-danger)]! data-highlighted:text-[var(--mw-sidebar-action-danger)]!";

export function getSessionRowPresentation(isPinned: boolean): {
  className: string;
  iconSrc: string | null;
} {
  return isPinned
    ? {
        className: "h-9 min-h-9 rounded-none bg-[url('/mobilework/sidebar-actions/pinned-session-background.svg')] bg-[length:100%_36px] bg-repeat-x dark:bg-[url('/mobilework/sidebar-actions/pinned-session-background-dark.svg')]",
        iconSrc: SIDEBAR_ACTION_ASSETS.pinnedSessionIcon,
      }
    : { className: "", iconSrc: null };
}

export function getWorkspaceActionMenuHeight(actionCount: number): number {
  return actionCount * 38 + 12;
}

export function getSessionSidebarActionIds(input: {
  canRename: boolean;
  canDelete: boolean;
  canReveal: boolean;
}): SessionSidebarActionId[] {
  const actions: SessionSidebarActionId[] = ["toggle-pin"];
  if (input.canRename) actions.push("rename");
  if (input.canReveal) actions.push("reveal");
  if (input.canDelete) actions.push("delete");
  return actions;
}

export function getWorkspaceSidebarActionIds(input: {
  workspaceType: "local" | "remote";
  canRecover: boolean;
}): WorkspaceSidebarActionId[] {
  if (input.workspaceType === "local") {
    return ["add-task", "rename", "reveal", "delete"];
  }
  const actions: WorkspaceSidebarActionId[] = ["add-task", "rename"];
  if (input.canRecover) actions.push("recover");
  actions.push("test-connection", "edit-connection", "delete");
  return actions;
}
