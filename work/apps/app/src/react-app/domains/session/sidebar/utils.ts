import type { WorkspaceInfo } from "../../../../app/lib/desktop";
import type { WorkspaceSessionGroup } from "../../../../app/types";
import { isSandboxWorkspace } from "../../../../app/utils";
import { t } from "../../../../i18n";
import { isSessionArchived, sessionRecency, type SessionListItem } from "./session-list";

export { isSessionArchived, sessionRecency, type SessionListItem } from "./session-list";

export const MAX_SESSIONS_PREVIEW = 6;

export type FlattenedSessionRow = { session: SessionListItem; depth: number };
export type SessionTreeState = {
  childrenByParent: Map<string, SessionListItem[]>;
  ancestorIdsBySessionId: Map<string, string[]>;
  descendantCountBySessionId: Map<string, number>;
};

/**
 * 中移信息设计规范 relative-time label:
 * <60s N秒前 → 分钟 → 小时 → 天(<7) → 周(7–30天) → 月 → 年。
 * Returns an empty string when no timestamp is available.
 */
export const formatRelativeTime = (ms: number | null | undefined): string => {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "";
  const diff = Date.now() - ms;
  const second = 1_000;
  const minute = 60 * second;
  const hour = 60 * minute;
  const day = 24 * hour;
  const week = 7 * day;
  if (diff < minute) return t("time.seconds_ago", { count: Math.max(1, Math.floor(diff / second)) });
  if (diff < hour) return t("time.minutes_ago", { count: Math.floor(diff / minute) });
  if (diff < day) return t("time.hours_ago", { count: Math.floor(diff / hour) });
  if (diff < week) return t("time.days_ago", { count: Math.floor(diff / day) });
  if (diff < 30 * day) return t("time.weeks_ago", { count: Math.floor(diff / week) });
  if (diff < 365 * day) return t("time.months_ago", { count: Math.floor(diff / (30 * day)) });
  return t("time.years_ago", { count: Math.floor(diff / (365 * day)) });
};

const normalizeSessionParentID = (session: SessionListItem) => {
  const parentID = session.parentID?.trim();
  return parentID || "";
};

export const getRootSessions = (sessions: WorkspaceSessionGroup["sessions"]) => {
  const byID = new Set(sessions.map((session) => session.id));
  return sessions.filter((session) => {
    const parentID = normalizeSessionParentID(session);
    return !parentID || !byID.has(parentID);
  });
};

/** Split sessions into active vs. archived. Archived sessions live in their own section. */
export const partitionArchivedSessions = (sessions: WorkspaceSessionGroup["sessions"]) => {
  const active: SessionListItem[] = [];
  const archived: SessionListItem[] = [];
  for (const session of sessions) {
    (isSessionArchived(session) ? archived : active).push(session);
  }
  return { active, archived };
};

/**
 * Order root sessions: pinned first, then「有更新」的会话按 updatedTime 倒序,
 * 最后剩余按手动顺序排列。
 */
export const orderRootSessions = (
  roots: SessionListItem[],
  pinnedIds: Set<string>,
  orderIds: string[],
  updatedSessionIds: Set<string> = EMPTY_SET,
): SessionListItem[] => {
  const byId = new Map(roots.map((root) => [root.id, root]));
  const ordered: SessionListItem[] = [];
  const used = new Set<string>();

  for (const id of orderIds) {
    const root = byId.get(id);
    if (!root || used.has(id)) continue;
    ordered.push(root);
    used.add(id);
  }
  for (const root of roots) {
    if (used.has(root.id)) continue;
    ordered.push(root);
    used.add(root.id);
  }

  // 三段分区:置顶 → 有更新(按 updatedTime 倒序)→ 其余(保留手动顺序)。
  const pinned = ordered.filter((root) => pinnedIds.has(root.id));
  const updated = ordered
    .filter((root) => !pinnedIds.has(root.id) && updatedSessionIds.has(root.id))
    .sort((left, right) => sessionRecency(right) - sessionRecency(left));
  const rest = ordered.filter(
    (root) => !pinnedIds.has(root.id) && !updatedSessionIds.has(root.id),
  );
  return [...pinned, ...updated, ...rest];
};

export const buildSessionTreeState = (
  sessions: WorkspaceSessionGroup["sessions"],
): SessionTreeState => {
  const childrenByParent = new Map<string, SessionListItem[]>();
  const ancestorIdsBySessionId = new Map<string, string[]>();
  const descendantCountBySessionId = new Map<string, number>();
  // Archived sessions render in their own flat section, so they never join the
  // active tree (neither as roots nor as children of active sessions).
  const visibleSessions = sessions.filter((session) => !isSessionArchived(session));
  const sessionIds = new Set(visibleSessions.map((session) => session.id));

  visibleSessions.forEach((session) => {
    const parentID = normalizeSessionParentID(session);
    if (!parentID || !sessionIds.has(parentID)) return;
    const siblings = childrenByParent.get(parentID) ?? [];
    siblings.push(session);
    childrenByParent.set(parentID, siblings);
  });

  const walk = (session: SessionListItem, ancestors: string[]) => {
    ancestorIdsBySessionId.set(session.id, ancestors);
    const children = childrenByParent.get(session.id) ?? [];
    let descendantCount = 0;

    children.forEach((child) => {
      const childState = walk(child, [...ancestors, session.id]);
      descendantCount += 1 + childState.descendantCount;
    });

    descendantCountBySessionId.set(session.id, descendantCount);
    return { descendantCount };
  };

  getRootSessions(visibleSessions).forEach((session) => {
    walk(session, []);
  });

  return {
    childrenByParent,
    ancestorIdsBySessionId,
    descendantCountBySessionId,
  };
};

export const flattenSessionRows = (
  sessions: WorkspaceSessionGroup["sessions"],
  rootLimit: number,
  tree: SessionTreeState,
  expandedSessionIds: Set<string>,
  forcedExpandedSessionIds: Set<string>,
  pinnedIds: Set<string> = EMPTY_SET,
  orderIds: string[] = EMPTY_ARRAY,
  updatedSessionIds: Set<string> = EMPTY_SET,
) => {
  const { active } = partitionArchivedSessions(sessions);
  const orderedRoots = orderRootSessions(
    getRootSessions(active),
    pinnedIds,
    orderIds,
    updatedSessionIds,
  ).slice(0, rootLimit);
  const rows: FlattenedSessionRow[] = [];
  const visited = new Set<string>();

  const walk = (session: SessionListItem, depth: number) => {
    if (visited.has(session.id)) return;
    visited.add(session.id);
    rows.push({ session, depth });
    const children = tree.childrenByParent.get(session.id) ?? [];
    if (!children.length) return;
    const expanded = expandedSessionIds.has(session.id) || forcedExpandedSessionIds.has(session.id);
    if (!expanded) return;
    children.forEach((child) => walk(child, depth + 1));
  };

  orderedRoots.forEach((root) => walk(root, 0));
  return rows;
};

const EMPTY_SET: Set<string> = new Set();
const EMPTY_ARRAY: string[] = [];

export const workspaceLabel = (workspace: WorkspaceInfo) =>
  workspace.displayName?.trim() ||
  workspace.openworkWorkspaceName?.trim() ||
  workspace.name?.trim() ||
  workspace.path?.trim() ||
  t("workspace_list.workspace_fallback");

export const workspaceKindLabel = (workspace: WorkspaceInfo) =>
  workspace.workspaceType === "remote"
    ? isSandboxWorkspace(workspace)
      ? t("workspace.sandbox_badge")
      : t("workspace.remote_badge")
    : t("workspace.local_badge");
