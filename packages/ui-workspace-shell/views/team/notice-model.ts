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
  | "other";
export type NoticeFilter = "all" | "priority" | "task" | "mention" | "agent" | "chat";

export const NOTICE_FILTERS: { id: NoticeFilter; label: string }[] = [
  { id: "priority", label: "拍板" },
  { id: "all", label: "全部" },
  { id: "task", label: "仅看任务" },
  { id: "mention", label: "@我" },
  { id: "agent", label: "智能体异常" },
  { id: "chat", label: "普通消息" },
];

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
  item: InboxItem,
  room?: { actor: string; preview: string; source: string },
  actor?: string,
) {
  const d = item.details,
    type = String(item.type),
    invitation = !!d?.invitation_id;
  const mention =
    String(d?.mentioned) === "true" || ["mentioned", "mention"].includes(type);
  const assignment = [
    "issue_assigned",
    "assignment",
    "assigned",
    "project_handoff",
  ].includes(type);
  const comment = type === "new_comment";
  const agentAlert = AGENT_ALERT_TYPES.has(type);
  const kind: NoticeKind = invitation
    ? "invitation"
    : agentAlert
      ? "agent"
      : mention
        ? "mention"
        : assignment
          ? "assignment"
          : d?.room_id || comment
            ? "message"
            : item.issue_id || type === "agent_completed"
              ? "task"
              : "other";
  const Icon =
    kind === "invitation"
      ? Users
      : kind === "mention"
        ? AtSign
        : kind === "agent"
          ? AlertTriangle
          : kind === "assignment" || kind === "task"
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
    mention: "@我",
    assignment: "任务指派",
    message: "普通消息",
    task: "任务动态",
    agent: "智能体异常",
    other: "协作动态",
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
    (kind === "task" && TASK_NOTICE_TYPES.has(type));
  return { Icon, title, summary, label, source, kind, priority };
}

export function matchesNoticeFilter(
  kind: NoticeKind,
  filter: NoticeFilter,
  type: string,
) {
  if (filter === "all") return true;
  if (filter === "priority")
    return (
      kind === "invitation" ||
      kind === "mention" ||
      kind === "assignment" ||
      kind === "agent" ||
      (kind === "task" && TASK_NOTICE_TYPES.has(type))
    );
  if (filter === "task")
    return kind === "assignment" || kind === "task" || kind === "agent";
  if (filter === "mention") return kind === "mention";
  if (filter === "agent") return kind === "agent";
  if (filter === "chat") return kind === "message";
  return true;
}

export function noticeEmptyHint(filter: NoticeFilter, showAll: boolean) {
  if (filter === "agent") return "暂无智能体异常告警";
  if (filter === "task") return "暂无任务相关通知";
  if (filter === "mention") return "暂无 @ 你的消息";
  if (filter === "chat") return "暂无普通聊天消息";
  if (filter === "priority") return "暂无待拍板事项";
  return showAll ? "还没有协作动态" : "暂时没有未读通知";
}
