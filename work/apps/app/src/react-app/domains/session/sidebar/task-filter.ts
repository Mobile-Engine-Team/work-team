/** Shared sidebar task-filter model (状态 + 时间). */

import type { SessionListItem } from "./utils";
import { sessionRecency } from "./utils";
import {
  resolveSidebarSessionState,
  type SidebarSessionDeliverable,
} from "./session-status-state";

export type TaskFilterStatus =
  | "all"
  | "running"
  | "success"
  | "error"
  | "waiting";

export type TaskFilterTime = "all" | "today" | "7d" | "30d";

export type TaskFilter = {
  status: TaskFilterStatus;
  time: TaskFilterTime;
};

export const DEFAULT_TASK_FILTER: TaskFilter = {
  status: "all",
  time: "all",
};

export function isDefaultTaskFilter(filter: TaskFilter): boolean {
  return filter.status === "all" && filter.time === "all";
}

/** Lower bound (ms) for the time window; `null` means no time constraint. */
export function taskFilterSinceMs(
  time: TaskFilterTime,
  now: number = Date.now(),
): number | null {
  if (time === "all") return null;
  if (time === "today") {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return start.getTime();
  }
  const days = time === "7d" ? 7 : 30;
  return now - days * 24 * 60 * 60 * 1000;
}

export type TaskFilterMatchContext = {
  activityStatus: string | undefined;
  deliverable: SidebarSessionDeliverable | undefined;
  viewedAt: number | undefined;
  /** MAF 连接暂停中的会话按执行失败计入(见 resolveSidebarSessionState.mafPaused)。 */
  mafPaused?: boolean;
};

/**
 * Whether a session passes the sidebar task filter.
 * Status uses the same 5-state resolver as the sidebar status indicators.
 */
export function matchesTaskFilter(
  session: SessionListItem,
  filter: TaskFilter,
  ctx: TaskFilterMatchContext,
): boolean {
  const since = taskFilterSinceMs(filter.time);
  if (since !== null && sessionRecency(session) < since) {
    return false;
  }

  if (filter.status === "all") return true;

  const kind = resolveSidebarSessionState({
    activityStatus: ctx.activityStatus,
    deliverable: ctx.deliverable,
    viewedAt: ctx.viewedAt,
    updatedAt: session.time?.updated ?? session.time?.created ?? undefined,
    mafPaused: ctx.mafPaused,
  }).kind;

  switch (filter.status) {
    case "running":
      return kind === "running";
    case "success":
      return kind === "done_unseen" || kind === "done_seen";
    case "error":
      return kind === "error";
    case "waiting":
      return kind === "waiting";
  }
}
