import type { Issue } from "@multica/core/types";

/** Resolve human owner (负责人); prefers server field, then member assignee / creator. */
export function readTaskOwnerId(issue: Issue, fallbackUserId: string): string {
  if (issue.owner_member_id) return issue.owner_member_id;
  if (issue.assignee_type === "member" && issue.assignee_id) return issue.assignee_id;
  if (issue.creator_type === "member" && issue.creator_id) return issue.creator_id;
  return fallbackUserId;
}

export const AGENT_ALERT_TYPES = new Set([
  "task_failed",
  "agent_blocked",
  "autopilot_paused",
  "autopilot_quota_exceeded",
  "quick_create_failed",
]);

export const TASK_NOTICE_TYPES = new Set([
  "issue_assigned",
  "assignment",
  "assigned",
  "project_handoff",
  "assignee_changed",
  "unassigned",
  "status_changed",
  "priority_changed",
  "task_completed",
  "task_failed",
  "agent_blocked",
  "agent_completed",
  "review_requested",
  "delivery_supplement",
  "blueprint_delivery_missing",
  "children_done",
]);
