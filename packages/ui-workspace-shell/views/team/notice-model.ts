import { AlertTriangle, AtSign, Bell, ListTodo, MessageSquare, Users } from "lucide-react";
import type { InboxItem } from "@multica/core/types";
import { AGENT_ALERT_TYPES, TASK_NOTICE_TYPES } from "./task-roles";

export type NoticeKind =
  | "invitation"
  | "mention"
  | "assignment"
  | "message"
  | "task"
  | "agent"
  | "review"
  | "blueprint"
  | "deadline"
  | "other";

/** Important notices vs other info buckets (task / chat / team). */
export type NoticeFilter =
  | "important"
  | "other_task"
  | "other_chat"
  | "other_team"
  | "all";

export const NOTICE_FILTERS: { id: NoticeFilter; label: string }[] = [
  { id: "important", label: "重要通知" },
  { id: "other_task", label: "任务" },
  { id: "other_chat", label: "会话" },
  { id: "other_team", label: "团队" },
  { id: "all", label: "全部" },
];

const DEADLINE_TYPES = new Set([
  "due_date_changed",
  "due_soon",
  "due_reminder",
  "deadline_reminder",
  "overdue",
]);

const ASSIGNMENT_TYPES = new Set([
  "issue_assigned",
  "assignment",
  "assigned",
  "project_handoff",
  "assignee_changed",
  "unassigned",
]);

const STATUS_CHANGE_TYPES = new Set([
  "status_changed",
  "priority_changed",
  "task_completed",
  "children_done",
]);

/** Personal / agent runs that need human attention. */
const INPUT_NEEDED_TYPES = new Set([
  "input_required",
  "needs_input",
  "awaiting_input",
  "permission_required",
  "quick_create_unconfirmed",
]);

export const noticeBadge = (n: number) => (n > 99 ? "99+" : String(n));

export function noticeRelativeTime(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(+date)) return "较早";
  const mins = Math.max(0, Math.floor((Date.now() - +date) / 60_000));
  return mins < 1
    ? "刚刚"
    : mins < 60
      ? `${mins} 分钟前`
      : mins < 1440
        ? `${Math.floor(mins / 60)} 小时前`
        : date.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

export function presentNotice(
  item: Pick<InboxItem,"title"> & {
    details?: {invitation_id?:string; invitation_status?:string; mentioned?:string|boolean; room_id?:string; project_id?:string} | null;
    body?:string|null; issue_id?:string|null; type:string; severity:string;
  },
  room?: { actor: string; preview: string; source: string },
  actor?: string,
) {
  const d = item.details,
    type = String(item.type),
    invitation = !!d?.invitation_id;
  const mention =
    String(d?.mentioned) === "true" || ["mentioned", "mention"].includes(type);
  const assignment = ASSIGNMENT_TYPES.has(type);
  const comment = type === "new_comment";
  const agentAlert = AGENT_ALERT_TYPES.has(type);
  const deadline = DEADLINE_TYPES.has(type);
  const inputNeeded =
    INPUT_NEEDED_TYPES.has(type) ||
    item.severity === "action_required" ||
    /需要输入|等待输入|待确认/.test(`${item.title}${item.body || ""}`);
  const review = type === "review_requested" || type === "review_overdue" || type === "delivery_supplement";
  const blueprint = type === "blueprint_delivery_missing" || type === "blueprint_cancellation" || type === "blueprint_ready" || type === "blueprint_start_overdue";
  const kind: NoticeKind = type === "member_departure" && item.issue_id ? "assignment" : review ? "review" : blueprint ? "blueprint" : invitation
    ? "invitation"
    : agentAlert || inputNeeded
      ? "agent"
      : mention
        ? "mention"
        : assignment
          ? "assignment"
          : deadline
            ? "deadline"
            : d?.room_id || comment
              ? "message"
              : item.issue_id || type === "agent_completed" || STATUS_CHANGE_TYPES.has(type)
                ? "task"
                : "other";
  const Icon =
    kind === "invitation"
      ? Users
      : kind === "mention"
        ? AtSign
        : kind === "agent"
          ? AlertTriangle
          : ["assignment", "task", "deadline", "review", "blueprint"].includes(kind)
            ? ListTodo
            : kind === "other"
              ? Bell
              : MessageSquare;
  const title = room?.actor
    ? room.actor + (mention ? " 提到了你" : " 发来新消息")
    : comment && actor
      ? actor + " 评论了任务"
      : item.title;
  const summary = room?.preview || item.body;
  const label = {
    invitation: "邀请通知",
    mention: "@相关",
    assignment: "任务指派",
    message: "会话消息",
    task: "任务动态",
    agent: "执行异常",
    deadline: "截止提醒",
    review: type === "delivery_supplement" ? "补件确认" : "任务验收",
    blueprint: type === "blueprint_ready" ? "蓝图就绪待办" : "蓝图门禁",
    other: "团队动态",
  }[kind];
  const source =
    room?.source ||
    (invitation
      ? d?.invitation_status === "accepted"
        ? "邀请确认"
        : "协作邀请"
      : d?.room_id
        ? "会话"
        : comment && actor
          ? item.title
          : item.issue_id
            ? "任务"
            : d?.project_id
              ? "项目"
              : "");
  const priority =
    kind === "invitation" ||
    kind === "mention" ||
    kind === "assignment" ||
    kind === "agent" ||
    kind === "deadline" ||
    (kind === "task" &&
      (STATUS_CHANGE_TYPES.has(type) || TASK_NOTICE_TYPES.has(type))) ||
    item.severity === "action_required";
  return { Icon, title, summary, label, source, kind, priority };
}

export function matchesNoticeFilter(
  kind: NoticeKind,
  filter: NoticeFilter,
  type: string,
  priority?: boolean,
) {
  if (filter === "all") return true;
  if (filter === "important") {
    if (priority !== undefined) return priority;
    return (
      kind === "invitation" ||
      kind === "mention" ||
      kind === "assignment" ||
      kind === "agent" ||
      kind === "deadline" ||
      (kind === "task" &&
        (STATUS_CHANGE_TYPES.has(type) || TASK_NOTICE_TYPES.has(type)))
    );
  }
  // Other information buckets — exclude important items so they stay under 重要通知.
  const important =
    priority ??
    matchesNoticeFilter(kind, "important", type, undefined);
  if (important) return false;
  if (filter === "other_task")
    return kind === "task" || kind === "assignment" || kind === "deadline";
  if (filter === "other_chat") return kind === "message" || kind === "mention";
  if (filter === "other_team")
    return kind === "invitation" || kind === "other";
  return true;
}

export function noticeEmptyHint(filter: NoticeFilter, showAll: boolean) {
  if (filter === "important") return "暂无重要通知";
  if (filter === "other_task") return "暂无其他任务信息";
  if (filter === "other_chat") return "暂无其他会话信息";
  if (filter === "other_team") return "暂无其他团队变动";
  return showAll ? "还没有协作动态" : "暂时没有未读通知";
}
