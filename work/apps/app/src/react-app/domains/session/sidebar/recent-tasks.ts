import type { WorkspaceSessionGroup } from "../../../../app/types";
import { isSessionArchived, sessionRecency, type SessionListItem } from "./session-list";

export type RecentTask = {
  workspaceId: string;
  session: SessionListItem;
};

export function findDefaultWorkspaceGroup(
  groups: WorkspaceSessionGroup[],
): WorkspaceSessionGroup | null {
  return groups.find(
    (group) => group.workspace.isDefault === true && group.workspace.workspaceType === "local",
  ) ?? null;
}

export function selectRecentTasks(
  group: WorkspaceSessionGroup | null,
  pinnedIds: ReadonlySet<string>,
  updatedSessionIds: ReadonlySet<string> = EMPTY_SET,
): RecentTask[] {
  if (!group) return [];

  const deduplicated = new Map<string, { session: SessionListItem; sourceIndex: number }>();
  group.sessions.forEach((session, sourceIndex) => {
    const current = deduplicated.get(session.id);
    if (!current || sessionRecency(session) > sessionRecency(current.session)) {
      deduplicated.set(session.id, { session, sourceIndex });
    }
  });
  const eligible = [...deduplicated.values()].filter(
    ({ session }) => !isSessionArchived(session) && !session.parentID?.trim(),
  );

  return eligible
    .sort((left, right) => {
      const pinOrder = Number(pinnedIds.has(right.session.id)) - Number(pinnedIds.has(left.session.id));
      if (pinOrder !== 0) return pinOrder;
      // 有更新的会话浮到置顶之后,按 updatedTime 倒序。
      const updatedLeft = updatedSessionIds.has(left.session.id);
      const updatedRight = updatedSessionIds.has(right.session.id);
      if (updatedLeft !== updatedRight) return updatedRight ? 1 : -1;
      if (updatedLeft && updatedRight) {
        const recencyOrder = sessionRecency(right.session) - sessionRecency(left.session);
        if (recencyOrder !== 0) return recencyOrder;
      }
      const recencyOrder = sessionRecency(right.session) - sessionRecency(left.session);
      return recencyOrder || left.session.id.localeCompare(right.session.id) || left.sourceIndex - right.sourceIndex;
    })
    .map(({ session }) => ({ workspaceId: group.workspace.id, session }));
}

const EMPTY_SET: ReadonlySet<string> = new Set();
