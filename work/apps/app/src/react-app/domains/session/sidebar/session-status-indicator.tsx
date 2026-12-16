/** @jsxImportSource react */
import { t } from "../../../../i18n";
import { cn } from "@/lib/utils";
import { resolveSidebarSessionState } from "./session-status-state";
import {
  SessionDoneIcon,
  SessionErrorIcon,
  SessionRunningIcon,
  SessionWaitingBadge,
} from "./session-status-icons";

interface SessionStatusIndicatorProps {
  className?: string;
  status?: string;
  deliverable?: { count: number; lastAt: number; errored?: boolean };
  viewedAt?: number;
  updatedAt?: number;
  /** MAF 连接暂停：筛「执行成功」时排除，按「执行失败」展示。 */
  mafPaused?: boolean;
  /**
   * 「已查看/无交付物结束」态(done_seen)的文案覆盖。
   * 「工作任务」与「工作空间」均传入 {@link formatRelativeTime} 相对时间；
   * 未传入时回退到结束时间 `HH:mm`。
   */
  doneSeenText?: string;
}

/**
 * 左边栏会话行运行状态(中移高保真)——状态图标 / 待确认徽章 / 结束时间。5 态判定
 * 见 {@link resolveSidebarSessionState};图标见 `session-status-icons.tsx`。
 */
export function SessionStatusIndicator({ className, status, deliverable, viewedAt, updatedAt, mafPaused, doneSeenText }: SessionStatusIndicatorProps) {
  const state = resolveSidebarSessionState({
    activityStatus: status,
    deliverable,
    viewedAt,
    updatedAt,
    mafPaused,
  });

  if (state.kind === "done_seen") {
    const text = doneSeenText || state.endTime;
    if (!text) return null;
    return (
      <span
        className={cn(
          "flex shrink-0 items-center text-[12px] leading-5 tabular-nums text-[var(--mw-sidebar-nav-hint)] [font-family:var(--mw-font-family-cn)]",
          className,
        )}
        aria-label={text}
      >
        {text}
      </span>
    );
  }

  const title = (() => {
    switch (state.kind) {
      case "error": return t("session_status.error");
      case "waiting": return t("session_status.pending_confirm");
      case "running": return t("session_status.running");
      case "done_unseen": return t("session_status.done_unseen_title");
    }
  })();

  return (
    <span
      className={cn("flex shrink-0 items-center", className)}
      title={title}
      aria-label={title}
      role="img"
    >
      {state.kind === "error" ? <SessionErrorIcon /> : null}
      {state.kind === "waiting" ? <SessionWaitingBadge text={t("session_status.pending_confirm")} /> : null}
      {state.kind === "running" ? <SessionRunningIcon /> : null}
      {state.kind === "done_unseen" ? <SessionDoneIcon /> : null}
    </span>
  );
}
