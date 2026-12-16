/** @jsxImportSource react */
import { ChevronDown, ChevronUp, Check } from "lucide-react";
import { forwardRef, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { CircleAlertIcon } from "@/components/design-icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/i18n";
import type { PendingPermission } from "@/app/types";
import {
  classifyPermissionRequest,
  describePermissionRecoverability,
  type PermissionDecision,
} from "@/react-app/domains/session/permission-decision";
import { isSessionGrantableLevel } from "@openwork/types/permission-levels";
import { FullAccessConfirmDialog } from "@/react-app/domains/session/full-access-dialog";
import { useSandboxControls } from "@/react-app/domains/session/sandbox-provider";

type PermissionPresentation = {
  title: string;
  message: string;
  permissionLabel: string;
  scopeLabel: string;
  scopeValue: string;
  isDoomLoop: boolean;
  note: string | null;
};

type PermissionDetail = {
  label: string;
  value: string;
  multiline?: boolean;
};

type PermissionApprovalPanelProps = {
  permission: PendingPermission;
  busy?: boolean;
  respondPermission?: (requestID: string, reply: "once" | "reject" | "type") => void;
  /** 切到 full 档 + 清当前 pending（「开启完全访问权限」按钮）。 */
  onEnableFullAccess?: (sessionId?: string) => void;
  safeStringify?: (value: unknown) => string;
  /**
   * 该请求来自哪个子智能体。子会话的审批请求会被上浮到根会话展示（否则永远看不见、
   * 任务静默死锁），所以卡片必须说清是谁在请求，用户才知道自己批的是什么。
   * 请求本就属于当前会话时传 null / 不传。
   */
  originLabel?: string | null;
  /** 会话工作区根：判定「改动在不在当前空间内」用（拿不到按空间外保守处理）。 */
  workspaceRoot?: string | null;
  /** 判定层结果（route 计算后下发，卡片不再自行分级）。 */
  decision?: PermissionDecision | null;
};

const metadataDetailKeys: Array<{ key: string; labelKey: string; multiline?: boolean }> = [
  { key: "command", labelKey: "session.permission_detail_command", multiline: true },
  { key: "description", labelKey: "session.permission_detail_description" },
  { key: "cwd", labelKey: "session.permission_detail_cwd" },
  { key: "filepath", labelKey: "session.permission_detail_file" },
  { key: "filePath", labelKey: "session.permission_detail_file" },
  { key: "path", labelKey: "session.permission_detail_path" },
  { key: "target", labelKey: "session.permission_detail_target" },
  { key: "parentDir", labelKey: "session.permission_detail_parent_directory" },
  { key: "url", labelKey: "session.permission_detail_url" },
  { key: "query", labelKey: "session.permission_detail_query", multiline: true },
  { key: "subagent_type", labelKey: "session.permission_detail_agent" },
  { key: "tool", labelKey: "session.permission_detail_tool" },
  { key: "files", labelKey: "session.permission_detail_files", multiline: true },
  { key: "diff", labelKey: "session.permission_detail_diff", multiline: true },
];

function readablePermissionLabel(permission: string): string {
  if (permission === "bash") return "Bash";
  if (permission === "edit") return t("session.permission_kind_edit");
  if (permission === "write") return t("session.permission_kind_write");
  if (permission === "read") return t("session.permission_kind_read");
  if (permission === "external_directory") return t("session.permission_kind_external_directory");
  // 子智能体调度权限双名：MobileCoder 引擎叫 `subagent`，OpenCode 叫 `task`，
  // 语义相同，共用同一组文案。
  if (permission === "task" || permission === "subagent") return t("session.permission_kind_task");
  if (permission === "todowrite") return t("session.permission_kind_todowrite");
  if (permission === "question") return t("session.permission_kind_question");
  if (permission === "skill") return t("session.permission_kind_skill");
  return permission;
}

function permissionCopy(permission: string): Pick<PermissionPresentation, "title" | "message"> {
  if (permission === "bash") {
    return {
      title: t("session.permission_title_bash"),
      message: t("session.permission_message_bash"),
    };
  }
  if (permission === "edit") {
    return {
      title: t("session.permission_title_edit"),
      message: t("session.permission_message_edit"),
    };
  }
  if (permission === "write") {
    return {
      title: t("session.permission_title_write"),
      message: t("session.permission_message_write"),
    };
  }
  if (permission === "read") {
    return {
      title: t("session.permission_title_read"),
      message: t("session.permission_message_read"),
    };
  }
  if (permission === "external_directory") {
    return {
      title: t("session.permission_title_external_directory"),
      message: t("session.permission_message_external_directory"),
    };
  }
  if (permission === "task" || permission === "subagent") {
    return {
      title: t("session.permission_title_task"),
      message: t("session.permission_message_task"),
    };
  }
  return {
    title: t("session.permission_title_generic", undefined, { permission: readablePermissionLabel(permission) }),
    message: t("session.permission_message"),
  };
}

function fileChangeLine(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const path =
    (typeof record.relativePath === "string" && record.relativePath.trim()) ||
    (typeof record.filePath === "string" && record.filePath.trim()) ||
    (typeof record.path === "string" && record.path.trim()) ||
    null;
  if (!path) return null;
  const type = typeof record.type === "string" && record.type.trim() ? record.type.trim() : "change";
  return `${type}: ${path}`;
}

function metadataValue(key: string, value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (key === "files" && Array.isArray(value)) {
    const lines = value.flatMap((item) => {
      const line = fileChangeLine(item);
      return line ? [line] : [];
    });
    return lines.length ? lines.join("\n") : null;
  }
  return null;
}

export function permissionDetailRows(metadata: Record<string, unknown>): PermissionDetail[] {
  const seen = new Set<string>();
  const rows: PermissionDetail[] = [];
  for (const item of metadataDetailKeys) {
    if (seen.has(item.labelKey)) continue;
    const value = metadataValue(item.key, metadata[item.key]);
    if (!value) continue;
    seen.add(item.labelKey);
    rows.push({
      label: t(item.labelKey),
      value,
      multiline: item.multiline,
    });
  }
  return rows;
}

function stringifyMetadata(metadata: Record<string, unknown>, safeStringify?: (value: unknown) => string) {
  try {
    return safeStringify ? safeStringify(metadata) : JSON.stringify(metadata, null, 2);
  } catch {
    return t("session.permission_metadata_unavailable");
  }
}

function describePermissionRequest(permission: PendingPermission): PermissionPresentation {
  const patterns = permission.patterns.filter((pattern) => pattern.trim().length > 0);
  if (permission.permission === "doom_loop") {
    const tool =
      permission.metadata && typeof permission.metadata === "object" && typeof permission.metadata.tool === "string"
        ? permission.metadata.tool
        : null;

    return {
      title: t("session.doom_loop_title"),
      message: t("session.doom_loop_message"),
      permissionLabel: t("session.doom_loop_label"),
      scopeLabel: tool ? t("session.doom_loop_tool_label") : t("session.doom_loop_repeated_call_label"),
      scopeValue: tool ?? (patterns.length ? patterns.join(", ") : t("session.doom_loop_repeated_tool_call")),
      isDoomLoop: true,
      note: t("session.doom_loop_note"),
    };
  }

  const copy = permissionCopy(permission.permission);
  return {
    title: copy.title,
    message: copy.message,
    permissionLabel: readablePermissionLabel(permission.permission),
    scopeLabel: t("session.scope_label"),
    scopeValue: patterns.join(", ") || t("session.permission_scope_empty"),
    isDoomLoop: false,
    note: null,
  };
}

/** 权限面板操作按钮的公共样式（hi-fi：高 30 / 圆角 4 / 14px 常规 / px-16）。 */
const panelButtonBase =
  "inline-flex h-[30px] items-center justify-center rounded-[4px] px-4 text-[14px] font-normal leading-[22px] transition-colors disabled:pointer-events-none disabled:opacity-50";

export const PermissionApprovalPanel = forwardRef<HTMLDivElement, PermissionApprovalPanelProps>(
  function PermissionApprovalPanel(props: PermissionApprovalPanelProps, ref) {
    const sandboxActive = useSandboxControls()?.protectionActive ?? false;
  const [confirmingFullAccess, setConfirmingFullAccess] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [detailExpanded, setDetailExpanded] = useState(false);
  const permissionId = props.permission.id;
  const [trackedPermissionId, setTrackedPermissionId] = useState(permissionId);
  if (trackedPermissionId !== permissionId) {
    setTrackedPermissionId(permissionId);
    setDetailExpanded(false);
  }
  const presentation = useMemo(() => describePermissionRequest(props.permission), [props.permission]);
  const metadata =
    props.permission.metadata && typeof props.permission.metadata === "object"
      ? props.permission.metadata
      : {};
  const hasMetadata = Object.keys(metadata).length > 0;
  const actionsDisabled = props.busy || !props.respondPermission;
  // 判定层结果由 route 下发；直接渲染单测没有 route 时回退到同一判定入口。
  const decision = useMemo(
    () =>
      props.decision ??
      classifyPermissionRequest(props.permission, { workspaceRoot: props.workspaceRoot }),
    [props.decision, props.permission, props.workspaceRoot],
  );
  const isHighRisk = decision.level === "L3";
  const impactText = decision.impactText ? decision.impactText : null;
  const recoverableText =
    decision.level === "L2" || decision.level === "L3"
      ? describePermissionRecoverability(decision)
      : null;
  // SRS 4.1.10：文件类改动必须给出变更文件数、增删行数与关键片段，不留差异就等于盲签。
  const diffSummaryText = decision.diff
    ? t("session.permission_diff_summary", {
        files: decision.diff.files,
        additions: decision.diff.additions,
        deletions: decision.diff.deletions,
      })
    : null;
  const allowSessionGrantable = isSessionGrantableLevel(decision.level);
  const detailText = useMemo(() => {
    if (!hasMetadata) return null;
    const rows = permissionDetailRows(metadata);
    // 优先可读明细（命令/说明/文件…）；全是未知键时回退原始 JSON
    return rows.length
      ? rows.map((row) => row.value).join("\n")
      : stringifyMetadata(metadata, props.safeStringify);
  }, [hasMetadata, metadata, props.safeStringify]);

  return (
    <div
      ref={ref}
      className="w-full rounded-2xl shadow-[0px_12px_20px_0px_rgba(159,179,216,0.4)] dark:shadow-[0_-29px_24px_-2px_rgba(0,0,0,0.9)]"
    >
    <div className="overflow-hidden rounded-2xl border border-[#BBE5FF] bg-white dark:border-[color:var(--mw-divider)] dark:bg-[var(--mw-composer-shell)]">
      {/* 标题栏：浅蓝背景 --mw-panel-header-bg；深色对齐面板底 #2F3034。
          内边距 16/12 对齐高保（会话弹窗-高风险标签 888:51262：标题栏高 48、内容左右 16）。 */}
      <div className="flex flex-wrap items-center gap-2 bg-[var(--mw-panel-header-bg)] px-4 py-3 dark:bg-[var(--mw-composer-shell)]">
        {isHighRisk ? (
          // 高风险标签：浅红底 + 红描边 + 描边圆环叹号 + 红字，高 22（Tag/Status Error small）。
          // 图标用描边版（basic/error-circle）而不是实心版：高保是圆环 + 实心叹号。
          <span className="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-[4px] border border-[var(--mw-error)] bg-[var(--mw-error-surface)] px-1 text-[12px] leading-5 text-[var(--mw-error)]">
            <CircleAlertIcon size={12} className="shrink-0" />
            {t("session.permission_risk_high")}
          </span>
        ) : null}
        <div className="text-[16px] font-normal leading-6 text-[var(--mw-gray-1)] dark:text-white">
          {presentation.title}
        </div>
        <div className="text-[12px] leading-5 text-[var(--mw-gray-3)]">
          {presentation.message}
        </div>
        <Tooltip>
          <TooltipTrigger render={(
            <button
              type="button"
              onClick={() => setCollapsed((prev) => !prev)}
              className="ml-auto inline-flex size-6 items-center justify-center rounded text-[var(--mw-gray-3)] hover:bg-black/5"
              aria-label={collapsed ? t("session.permission_expand") : t("session.permission_collapse")}
            />
          )}>
            <ChevronDown
              size={16}
              className={`transition-transform ${collapsed ? "rotate-180" : ""}`}
            />
          </TooltipTrigger>
          <TooltipContent>
            {collapsed ? t("session.permission_expand") : t("session.permission_collapse")}
          </TooltipContent>
        </Tooltip>
      </div>

      {/* 内容区 */}
      {!collapsed ? (
      <div className="space-y-6 px-4 py-4 dark:bg-[var(--mw-composer-shell)]">
        {props.originLabel ? (
          <div className="text-[12px] leading-5 text-[var(--mw-gray-3)]">
            {t("session.permission_from_subagent", { name: props.originLabel })}
          </div>
        ) : null}
        {presentation.note ? (
          <div className="text-[12px] leading-5 text-[var(--mw-gray-3)]">{presentation.note}</div>
        ) : null}

        {/* 权限信息：权限 / 范围 / 影响 / 详情（未展开为单行摘要，点击展开全量）。
            影响行只对 shell 命令出现（风险分级给不出非 shell 请求的影响范围），
            高风险请求另在标题栏带「高风险」徽章。 */}
        <div className="space-y-2">
          <div className="flex items-center gap-4">
            <span className="shrink-0 text-[14px] leading-[22px] text-[var(--mw-gray-1)] dark:text-white">
              {t("session.permission_label")}
            </span>
            <span className="min-w-0 break-all text-[12px] leading-[20px] text-[var(--mw-gray-3)] dark:text-white/80">
              {presentation.permissionLabel}
            </span>
          </div>
          <div className="flex items-start gap-4">
            <span className="shrink-0 text-[14px] leading-[22px] text-[var(--mw-gray-1)] dark:text-white">
              {presentation.scopeLabel}
            </span>
            <span className="min-w-0 break-all text-[12px] leading-[20px] text-[var(--mw-gray-3)] max-h-[100px] overflow-y-auto dark:text-white/80">
              {presentation.scopeValue}
            </span>
          </div>
          {impactText ? (
            <div className="flex items-start gap-4">
              <span className="shrink-0 text-[14px] leading-[22px] text-[var(--mw-gray-1)] dark:text-white">
                {t("session.permission_impact_label")}
              </span>
              <span className="min-w-0 text-[12px] leading-[20px] text-[var(--mw-gray-3)] dark:text-white/80">
                {impactText}
              </span>
            </div>
          ) : null}
          {recoverableText ? (
            <div className="flex items-start gap-4">
              <span className="shrink-0 text-[14px] leading-[22px] text-[var(--mw-gray-1)] dark:text-white">
                {t("session.permission_recoverable_label")}
              </span>
              <span className="min-w-0 text-[12px] leading-[20px] text-[var(--mw-gray-3)] dark:text-white/80">
                {recoverableText}
              </span>
            </div>
          ) : null}
          {diffSummaryText ? (
            <div className="flex items-start gap-4">
              <span className="shrink-0 text-[14px] leading-[22px] text-[var(--mw-gray-1)] dark:text-white">
                {t("session.permission_diff_label")}
              </span>
              <div className="min-w-0 space-y-1">
                <div className="text-[12px] leading-[20px] text-[var(--mw-gray-3)] dark:text-white/80">
                  {diffSummaryText}
                </div>
                {decision.diff?.snippet ? (
                  <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-all rounded bg-[var(--mw-gray-10)] px-2 py-1 font-mono text-[11px] leading-relaxed text-[var(--mw-gray-3)] dark:bg-[var(--mw-composer-inner)] dark:text-white/70">
                    {decision.diff.snippet}
                  </pre>
                ) : null}
              </div>
            </div>
          ) : null}
          {detailText ? (
            <div className={`flex gap-4 ${detailExpanded ? "items-start" : "items-center"}`}>
              <span className={`shrink-0 text-[14px] leading-[22px] text-[var(--mw-gray-1)] dark:text-white ${detailExpanded ? "pt-[5px]" : ""}`}>
                {t("session.details_label")}
              </span>
              {/* 非 <button> 元素：permission-approval-modal.test.ts 以 <button> 正则断言按钮顺序，此处不能再用 button。
                  展开态用 ChevronUp，收起态用 ChevronDown。 */}
              <div
                role="button"
                tabIndex={0}
                aria-expanded={detailExpanded}
                aria-label={detailExpanded ? t("session.permission_collapse") : t("session.permission_expand")}
                onClick={() => setDetailExpanded((prev) => !prev)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setDetailExpanded((prev) => !prev);
                  }
                }}
                className={`flex min-w-0 flex-1 cursor-pointer gap-2 rounded-lg border border-[var(--mw-gray-8)] bg-[var(--mw-gray-10)] px-2 dark:border-[color:var(--mw-divider)] dark:bg-[var(--mw-composer-inner)] ${detailExpanded ? "items-start py-1.5" : "h-8 items-center"}`}
              >
                <span
                  className={`min-w-0 flex-1 text-[12px] leading-[20px] text-[var(--mw-gray-3)] dark:text-white/80 ${
                    detailExpanded ? "max-h-40 overflow-auto whitespace-pre-wrap break-words" : "truncate"
                  }`}
                >
                  {detailText}
                </span>
                {detailExpanded ? (
                  <ChevronUp size={14} className="mt-[2px] shrink-0 text-[var(--mw-gray-3)]" />
                ) : (
                  <ChevronDown size={14} className="shrink-0 text-[var(--mw-gray-3)]" />
                )}
              </div>
            </div>
          ) : null}
        </div>

        {/* 按钮组：右对齐 */}
        <div className="flex flex-wrap items-center justify-end gap-4">
          <button
            type="button"
            className={`${panelButtonBase} border border-[var(--mw-error)] text-[var(--mw-error)] hover:bg-[var(--mw-error-surface)]`}
            onClick={() => props.respondPermission?.(props.permission.id, "reject")}
            disabled={actionsDisabled}
          >
            {t("session.deny")}
          </button>
          <button
            type="button"
            className={`${panelButtonBase} border border-[var(--mw-gray-6)] bg-white text-[var(--mw-gray-2)] hover:bg-[var(--mw-hover)] dark:border-[var(--mw-dialog-cancel-border)] dark:bg-[var(--mw-dialog-cancel-bg)] dark:text-[var(--mw-dialog-cancel-fg)] dark:hover:border-[var(--mw-brand)] dark:hover:text-[var(--mw-brand)]`}
            onClick={() => props.respondPermission?.(props.permission.id, "once")}
            disabled={actionsDisabled}
          >
            {t("session.allow_once")}
          </button>
          {allowSessionGrantable ? (
            <button
              type="button"
              className={`${panelButtonBase} gap-2 border border-[var(--mw-gray-6)] bg-white text-[var(--mw-gray-2)] hover:bg-[var(--mw-hover)] dark:border-[var(--mw-dialog-cancel-border)] dark:bg-[var(--mw-dialog-cancel-bg)] dark:text-[var(--mw-dialog-cancel-fg)] dark:hover:border-[var(--mw-brand)] dark:hover:text-[var(--mw-brand)]`}
              onClick={() => props.respondPermission?.(props.permission.id, "type")}
              disabled={actionsDisabled}
            >
              <span
                aria-hidden
                className="inline-flex size-3 shrink-0 items-center justify-center rounded-[2px] bg-[var(--mw-brand)]"
              >
                <Check size={8} className="text-white" strokeWidth={3} />
              </span>
              {t("session.allow_for_session")}
            </button>
          ) : null}
          {/* 产品 20261027 确认：L2/L3 都保留「开启完全访问权限」入口。 */}
          <button
            type="button"
            className={`${panelButtonBase} bg-[var(--mw-notice)] text-white hover:opacity-90`}
            onClick={() => setConfirmingFullAccess(true)}
            disabled={props.busy || !props.onEnableFullAccess}
          >
            {t("session.permission_enable_full_access")}
          </button>
        </div>
      </div>
      ) : null}

      <FullAccessConfirmDialog
        open={confirmingFullAccess}
        onOpenChange={setConfirmingFullAccess}
        sandboxActive={sandboxActive}
        onConfirm={() => {
          setConfirmingFullAccess(false);
          // 档位属于请求自己的会话：子智能体卡上开启的完全访问只作用于该子会话。
          props.onEnableFullAccess?.(props.permission.sessionID);
        }}
      />
    </div>
    </div>
  );
  }
);
