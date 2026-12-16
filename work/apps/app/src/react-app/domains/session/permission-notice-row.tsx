/**
 * 会话流内的权限留痕（SRS v1.1 4.1.5）：
 * - L0：只显示一枚「自动放行」标记，不打断阅读；
 * - L1：一条提示条「已执行 · 影响 · 查看详情」；
 * - L2/L3 不在会话流重复展示（卡片已经是确认入口），只在用户展开详情时可见。
 *
 * 等级（L0/L1）只在判定与审计里使用：提示条不展示内部编号，用户要看的是
 * 「自动放行 + 影响 + 结果」。
 *
 * 数据来自 permission-decision-log（按 callID 关联到具体工具调用）。撤销按钮本期
 * 不提供：Windows/Linux 的 edit 不经过客户端（引擎委派沙箱），客户端拿不到写前
 * 快照；工作区文件写接口也只接受产物类文本扩展名，回写不了源码。按方案 D5/F1
 * 等引擎「按 backupID + 文件清单回滚」接口就位后再接。
 */
import { useState, useSyncExternalStore } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { t } from "@/i18n";
import { useOptionalMessageList } from "@/components/chat/message-list-provider";
import {
  findPermissionDecisionByCall,
  getPermissionDecisionVersion,
  subscribePermissionDecisions,
  type PermissionDecisionRecord,
} from "@/react-app/domains/session/permission-decision-log";

type PermissionNoticeRowProps = {
  callId: string | undefined;
  /** 工具已完成才显示「已执行」：权限决策在放行时就记了，执行结果要等完成帧。 */
  completed?: boolean;
  failed?: boolean;
};

function diffSummaryText(record: PermissionDecisionRecord): string | null {
  if (record.diffFiles === undefined) return null;
  return t("session.permission_diff_summary", {
    files: record.diffFiles,
    additions: record.diffAdditions ?? 0,
    deletions: record.diffDeletions ?? 0,
  });
}

function detailLines(record: PermissionDecisionRecord): string[] {
  const lines: string[] = [];
  if (record.command) lines.push(record.command);
  if (record.targetPaths.length > 0) lines.push(record.targetPaths.join("\n"));
  const diffSummary = diffSummaryText(record);
  if (diffSummary) lines.push(diffSummary);
  if (record.diffSnippet) lines.push(record.diffSnippet);
  if (record.outcome) {
    lines.push(
      record.outcome === "ok"
        ? t("session.permission_notice_success")
        : t("session.permission_notice_failed"),
    );
  }
  lines.push(new Date(record.ts).toLocaleTimeString());
  return lines;
}

export function PermissionNoticeRow({ callId, completed = true, failed = false }: PermissionNoticeRowProps) {
  const list = useOptionalMessageList();
  useSyncExternalStore(subscribePermissionDecisions, getPermissionDecisionVersion, () => 0);
  const [expanded, setExpanded] = useState(false);
  const workspaceId = list?.workspaceId ?? "";
  const record = findPermissionDecisionByCall(workspaceId, callId);
  if (!record) return null;
  if (record.level !== "L0" && record.level !== "L1") return null;
  // 读取类工具的 L0 已经在工具条目本身留痕（读了哪个文件一眼可见），不再叠一条
  // 「自动放行」；审计记录仍然保留。同会话外读第二次起、重复技能等也只审计不提示。
  if (record.permission === "read" && record.level === "L0") return null;
  if (record.noticeSuppressed) return null;
  // 还没执行完：权限决策已经有了，但「已执行」不能提前说。
  if (!completed) return null;

  const details = detailLines(record);
  const diffSummary = diffSummaryText(record);
  return (
    <div className="mt-1.5 w-full text-[12px] leading-5 text-[var(--mw-gray-3)] dark:text-[var(--mw-text-muted-dark)]">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-start hover:bg-[var(--mw-hover)]"
      >
        {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span className="shrink-0">{t("session.permission_notice_auto")}</span>
        {record.level === "L1" ? (
          <span className="shrink-0">
            ·{" "}
            {failed || record.outcome === "error"
              ? t("session.permission_notice_failed")
              : t("session.permission_notice_executed")}
          </span>
        ) : null}
        {record.impactText ? <span className="min-w-0 truncate">· {record.impactText}</span> : null}
        {diffSummary ? <span className="shrink-0">· {diffSummary}</span> : null}
        <span className="ml-auto shrink-0">{t("session.permission_notice_details")}</span>
      </button>
      {expanded ? (
        <div className="mt-1 space-y-0.5 rounded bg-[var(--mw-hover)] px-2 py-1 font-mono text-[11px] leading-relaxed">
          {details.map((line, index) => (
            <div key={`${index}:${line}`} className="whitespace-pre-wrap break-all">
              {line}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
