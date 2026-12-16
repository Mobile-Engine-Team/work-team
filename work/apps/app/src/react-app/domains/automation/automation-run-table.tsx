/** @jsxImportSource react */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import { useNavigate } from "react-router-dom";
import { Check, ChevronDown, Search, X } from "lucide-react";

import failedIcon from "../../../assets/automation/automation-failed.svg";
import deleteUnableIcon from "../../../assets/automation/automation-delete-unable.svg";
import runningIcon from "../../../assets/automation/automation-running.svg";
import rerunIcon from "../../../assets/automation/automation-running-success.svg";
import successIcon from "../../../assets/automation/automation-success.svg";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/sonner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/i18n";
import { formatDateTime } from "./automation-format";
import { resolveOpenworkConnection } from "@/react-app/shell/openwork-connection";
import { workspaceSessionRoute } from "../../shell/workspace-routes";
import type { AutomationJob, AutomationRun } from "../auth/mobilework-client";
import { automationSelectedModelOffShelf } from "./automation-model-availability";
import {
  type AutomationRunStatusFilter,
  isAutomationRunDeletable,
  recentJobsForRunFilter,
} from "./automation-run-listing";

const FILTER_TRIGGER_CLASS =
  "box-border flex h-[40px] shrink-0 items-center justify-between gap-1 rounded border border-[var(--mw-gray-6)] bg-white px-3 text-sm text-[var(--mw-gray-1)] dark:border-[var(--mw-divider)] dark:bg-[var(--mw-composer-inner)]";

/** 深色展开面板：底 #2F3034，描边 1px #3A3B3F。菜单根节点自带 dark，用 data-theme 区分。 */
const FILTER_MENU_DARK_SURFACE =
  "[[data-theme=dark]_&]:!box-border [[data-theme=dark]_&]:!border [[data-theme=dark]_&]:!border-solid [[data-theme=dark]_&]:!border-[var(--mw-composer-inner)] [[data-theme=dark]_&]:!bg-[var(--mw-home-page)]";

/** 全部状态面板：110×138、圆角 4、内边距 8、行距 6。四行各 26 高，加上 8×2 与 6×3 正好 138。 */
const STATUS_MENU_CLASS =
  `box-border flex !h-[138px] !w-[110px] !min-w-[110px] !max-w-[110px] flex-col gap-[6px] overflow-hidden !rounded-[4px] !bg-white !p-[8px] !shadow-[0px_2px_8px_0px_rgba(0,0,0,0.15)] !ring-0 ${FILTER_MENU_DARK_SURFACE}`;

const STATUS_MENU_ITEM_CLASS =
  "h-[26px] rounded-[2px] px-2 py-0 text-[14px] leading-[22px] font-normal text-[var(--mw-gray-1)] " +
  "focus:!bg-[var(--mw-brand-bg)] focus:!text-[var(--mw-brand)] data-highlighted:!bg-[var(--mw-brand-bg)] data-highlighted:!text-[var(--mw-brand)]";

/** 全部任务面板：190×270、圆角 8、padding 12px 8px、间距 8。列表超出剩余高度时只滚列表，搜索框留在上面。 */
const TASK_MENU_CLASS =
  `box-border flex !h-[270px] !w-[190px] !min-w-[190px] !max-w-[190px] flex-col gap-[8px] overflow-hidden !rounded-[8px] !bg-white !px-[8px] !py-[12px] !shadow-[0px_0px_10px_0px_rgba(0,0,0,0.1)] !ring-0 ${FILTER_MENU_DARK_SURFACE}`;

const TASK_MENU_LIST_CLASS =
  "flex min-h-0 flex-1 flex-col gap-[8px] overflow-x-hidden overflow-y-auto overscroll-contain";

/** 删除 / 补跑悬停：高 32、圆角 4、左右 12 上下 6。浅色底 Gray1、白字；深色底 #525256、字 #FFFFFF。
 *  宽度随「删除记录 / 补跑任务」撑开。箭头向下伸出约 4px，间距取 12，尖角和图标之间才留得住空隙。 */
const RUN_ACTION_TIP_OFFSET = 12;
const RUN_ACTION_TIP_CLASS =
  "!box-border !flex !h-[32px] !w-max !items-center !justify-center !gap-[10px] !whitespace-nowrap !rounded-[4px] !bg-[var(--mw-gray-1)] !px-[12px] !py-[6px] !text-[12px] !leading-5 !font-normal !text-white !shadow-none dark:!bg-[var(--mw-tooltip-surface)] dark:!text-[#FFFFFF] **:data-[slot=tooltip-arrow]:!bg-[var(--mw-gray-1)] dark:**:data-[slot=tooltip-arrow]:!bg-[var(--mw-tooltip-surface)]";

const TASK_MENU_ITEM_CLASS =
  "h-[28px] min-w-0 shrink-0 cursor-pointer rounded-[4px] px-2 py-0 text-[14px] leading-[22px] font-normal text-[var(--mw-gray-1)] " +
  "focus:!bg-[var(--mw-brand-bg)] focus:!text-[var(--mw-brand)] focus:**:!text-[var(--mw-brand)] " +
  "data-highlighted:!bg-[var(--mw-brand-bg)] data-highlighted:!text-[var(--mw-brand)] data-highlighted:**:!text-[var(--mw-brand)]";

/** 与左侧菜单「定时任务」同一套悬浮：默认 TooltipContent 黑底白字、深色 #525256，箭头朝上、间距 6。
 *  浮层挂到页面外，不吃下拉菜单自带的 dark，深浅色跟当前主题走。宽度跟侧栏提示一样，最多约 320。 */
const NAME_OVERFLOW_TIP = {
  contentSide: "bottom",
  contentSideOffset: 6,
  contentMaxWidth: 320,
} as const;

/** 运行记录里的名称、补跑、删除悬浮共用。滚动停下后仍短暂禁止再打开，避免滚动中补发的指针事件把悬浮立刻弹回来。 */
const RUN_NAME_TIP_SCROLL_HOLD_MS = 250;
let runNameTipScrollDismissUntil = 0;
let runNameTipScrollListening = false;
const runNameTipScrollClosers = new Set<() => void>();

function ensureRunNameTipScrollListener(): void {
  if (runNameTipScrollListening || typeof window === "undefined") return;
  runNameTipScrollListening = true;
  // scroll 不冒泡。捕获才能听到运行记录列表和全部任务面板内部的滚动。
  window.addEventListener(
    "scroll",
    () => {
      runNameTipScrollDismissUntil = performance.now() + RUN_NAME_TIP_SCROLL_HOLD_MS;
      for (const close of [...runNameTipScrollClosers]) close();
    },
    true,
  );
}

function subscribeRunNameTipScrollClose(close: () => void): () => void {
  ensureRunNameTipScrollListener();
  runNameTipScrollClosers.add(close);
  return () => {
    runNameTipScrollClosers.delete(close);
  };
}

function runNameTipClosedByRecentScroll(now = performance.now()): boolean {
  return now < runNameTipScrollDismissUntil;
}

function useDismissRunTipWhenScrolling(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    return subscribeRunNameTipScrollClose(close);
  }, [open, close]);
}

/** 运行记录里被截断的任务名。样式对齐左侧「定时任务」；列表或全部任务面板滚动时关掉。 */
function RunNameTip({ text, className }: { text: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  useDismissRunTipWhenScrolling(open, close);

  return (
    <Tooltip
      open={open}
      onOpenChange={(nextOpen, eventDetails) => {
        if (nextOpen) {
          if (runNameTipClosedByRecentScroll()) {
            eventDetails.cancel();
            return;
          }
          const el = ref.current;
          if (!el || el.scrollWidth <= el.clientWidth + 1) {
            eventDetails.cancel();
            return;
          }
        }
        setOpen(nextOpen);
      }}
    >
      <TooltipTrigger render={<span ref={ref} className={`block min-w-0 truncate ${className ?? ""}`} />}>
        {text}
      </TooltipTrigger>
      <TooltipContent
        side={NAME_OVERFLOW_TIP.contentSide}
        sideOffset={NAME_OVERFLOW_TIP.contentSideOffset}
        align="start"
        showArrow
        className="wrap-anywhere"
        style={{ maxWidth: NAME_OVERFLOW_TIP.contentMaxWidth }}
      >
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

/** 补跑 / 删除的胶囊提示。列表滚动时关掉，样式仍用 RUN_ACTION_TIP_CLASS。 */
function RunActionTip({ label, trigger }: { label: string; trigger: ReactElement }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  useDismissRunTipWhenScrolling(open, close);
  return (
    <Tooltip
      open={open}
      onOpenChange={(nextOpen, eventDetails) => {
        if (nextOpen && runNameTipClosedByRecentScroll()) {
          eventDetails.cancel();
          return;
        }
        setOpen(nextOpen);
      }}
    >
      <TooltipTrigger render={trigger} />
      <TooltipContent side="top" sideOffset={RUN_ACTION_TIP_OFFSET} showArrow className={RUN_ACTION_TIP_CLASS}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

export function RunRecordsToolbar({
  status,
  onStatus,
  jobId,
  onJobId,
  jobs,
  batchMode,
  onToggleBatchMode,
}: {
  status: AutomationRunStatusFilter;
  onStatus: (value: AutomationRunStatusFilter) => void;
  jobId?: string;
  onJobId: (jobId?: string) => void;
  jobs: readonly AutomationJob[];
  /** 批量态：按钮文案换成「取消批量管理」并带 ✕，与设计稿一致。 */
  batchMode?: boolean;
  onToggleBatchMode?: () => void;
}) {
  const [taskQuery, setTaskQuery] = useState("");
  const recent = recentJobsForRunFilter(jobs, taskQuery);
  const selected = jobId ? jobs.find((job) => job.id === jobId) : undefined;
  // 从卡片进来的任务可能不在最近 10 条里。选择框要显示它，展开后也要能看到选中项。
  const keyword = taskQuery.trim().toLowerCase();
  const selectedMatchesQuery = !keyword || (selected?.name.toLowerCase().includes(keyword) ?? false);
  const listedJobs =
    selected && selectedMatchesQuery && !recent.some((job) => job.id === selected.id)
      ? [selected, ...recent]
      : recent;
  const statusLabel =
    status === "running"
      ? t("automation.status_running")
      : status === "completed"
        ? t("automation.status_success")
        : status === "failed"
          ? t("automation.status_failed")
          : t("automation.run_filter_all_status");
  return (
    <div className="flex min-w-0 items-center gap-4">
      <DropdownMenu>
        <DropdownMenuTrigger className={`${FILTER_TRIGGER_CLASS} group/status w-[110px]`}>
          <span className="truncate">{statusLabel}</span>
          <ChevronDown className="size-3.5 shrink-0 text-[var(--mw-gray-4)] transition-transform group-data-[popup-open]/status:rotate-180" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" sideOffset={0} className={STATUS_MENU_CLASS}>
          <StatusFilterItem active={status === "all"} onSelect={() => onStatus("all")} label={t("automation.run_filter_all_status")} />
          <StatusFilterItem active={status === "running"} onSelect={() => onStatus("running")} label={t("automation.status_running")} />
          <StatusFilterItem active={status === "completed"} onSelect={() => onStatus("completed")} label={t("automation.status_success")} />
          <StatusFilterItem active={status === "failed"} onSelect={() => onStatus("failed")} label={t("automation.status_failed")} />
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger className={`${FILTER_TRIGGER_CLASS} group/tasks w-[130px]`}>
          <span className="truncate">{selected?.name ?? t("automation.run_filter_all_tasks")}</span>
          <ChevronDown className="size-3.5 shrink-0 text-[var(--mw-gray-4)] transition-transform group-data-[popup-open]/tasks:rotate-180" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={0} className={TASK_MENU_CLASS}>
          {/* 菜单根节点自带 dark，这里用 data-theme，避免浅色也被涂成深色底。深色 174×30：底 #3A3B3F，描边 #444548。 */}
          <label className="box-border flex h-[30px] w-full shrink-0 items-center gap-2 self-stretch rounded-[4px] border border-[var(--mw-gray-7)] px-2 [[data-theme=dark]_&]:border-[var(--mw-dialog-field-border)] [[data-theme=dark]_&]:bg-[var(--mw-composer-inner)]">
            <Search className="size-3.5 shrink-0 text-[var(--mw-gray-4)]" />
            <input
              value={taskQuery}
              onChange={(event) => setTaskQuery(event.target.value)}
              onKeyDown={(event) => event.stopPropagation()}
              placeholder={t("automation.run_task_search")}
              className="min-w-0 flex-1 bg-transparent text-[12px] leading-[18px] text-[var(--mw-gray-1)] outline-none placeholder:text-[12px] placeholder:text-[var(--mw-gray-4)]"
            />
          </label>
          <div className={TASK_MENU_LIST_CLASS} onWheel={(event) => event.stopPropagation()}>
            <TaskFilterItem active={!jobId} onSelect={() => onJobId(undefined)} label={t("automation.run_filter_all_tasks")} />
            {listedJobs.map((job) => (
              <TaskFilterItem key={job.id} active={job.id === jobId} onSelect={() => onJobId(job.id)} label={job.name} />
            ))}
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
      {onToggleBatchMode ? (
        <button
          type="button"
          onClick={onToggleBatchMode}
          className={
            batchMode
              /* 设计稿 119023：148×40、品牌色描边 + 品牌字、✕ 10、左内边距 18。 */
              ? "flex h-[40px] w-[148px] shrink-0 items-center gap-[9px] rounded-[4px] border border-[var(--mw-brand)] pl-[18px] text-[14px] text-[var(--mw-brand)] transition-colors hover:bg-[var(--mw-brand-bg)]"
              : "flex h-[40px] shrink-0 items-center px-2 text-sm text-[var(--mw-gray-1)] transition-colors hover:text-[var(--mw-brand)]"
          }
        >
          {batchMode ? <X className="size-2.5" /> : null}
          {batchMode ? t("automation.run_batch_cancel") : t("automation.run_batch_manage")}
        </button>
      ) : null}
    </div>
  );
}

function StatusFilterItem({ active, onSelect, label }: { active: boolean; onSelect: () => void; label: string }) {
  return (
    <DropdownMenuItem
      onClick={onSelect}
      className={`${STATUS_MENU_ITEM_CLASS} ${active ? "bg-[var(--mw-brand-bg)] text-[var(--mw-brand)]" : ""}`}
    >
      {label}
    </DropdownMenuItem>
  );
}

function TaskFilterItem({ active, onSelect, label }: { active: boolean; onSelect: () => void; label: string }) {
  return (
    <DropdownMenuItem
      onClick={onSelect}
      className={`${TASK_MENU_ITEM_CLASS} ${active ? "bg-[var(--mw-brand-bg)] text-[var(--mw-brand)]" : ""}`}
    >
      <RunNameTip text={label} className="w-full" />
    </DropdownMenuItem>
  );
}

export function RunRecordRow({
  run,
  job,
  availableModels,
  onDelete,
  onRerun,
  onViewDetail,
  selection,
}: {
  run: AutomationRun;
  job?: AutomationJob;
  availableModels: readonly string[] | null;
  onDelete: () => void;
  onRerun?: () => void;
  onViewDetail?: () => void;
  /** 批量态：行首出现勾选框，整行点击改为勾选；单条的补跑/删除入口隐藏。 */
  selection?: { checked: boolean; onToggle: () => void };
}) {
  const navigate = useNavigate();
  const deletable = isAutomationRunDeletable(run);
  const showFailure = run.status === "failed" && Boolean(onViewDetail);
  const showRerun = !selection && run.status === "failed" && Boolean(onRerun);
  const showDelete = !selection && deletable;

  const openTask = async () => {
    if (!run.workspaceId || !run.sessionId) {
      toast.warning(t("automation.task_deleted"));
      return;
    }
    try {
      const { normalizedBaseUrl, resolvedToken } = await resolveOpenworkConnection();
      if (!normalizedBaseUrl) {
        navigate(workspaceSessionRoute(run.workspaceId, run.sessionId));
        return;
      }
      const url = `${normalizedBaseUrl}/workspace/${encodeURIComponent(run.workspaceId)}/sessions/${encodeURIComponent(run.sessionId)}/snapshot?limit=1`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${resolvedToken}` } });
      if (res.ok) navigate(workspaceSessionRoute(run.workspaceId, run.sessionId));
      else toast.warning(t("automation.task_deleted"));
    } catch {
      navigate(workspaceSessionRoute(run.workspaceId, run.sessionId));
    }
  };

  const rerun = () => {
    if (!job || !onRerun) return;
    const offShelf = automationSelectedModelOffShelf({
      model: job.model ?? "",
      modelsReady: availableModels !== null,
      availableValues: availableModels ?? [],
    });
    if (offShelf) {
      toast.warning(t("automation.rerun_model_off_shelf"));
      return;
    }
    onRerun();
  };

  return (
    <div
      role="row"
      onClick={selection ? selection.onToggle : () => void openTask()}
      className="grid cursor-pointer grid-cols-4 items-center gap-3 border-b border-[var(--mw-table-row-divider)] px-1 py-[15px] text-[14px] font-normal leading-5 text-[var(--mw-gray-2)] last:border-b-0 hover:bg-[var(--mw-gray-9)] active:bg-[var(--mw-gray-9)] dark:border-[var(--mw-home-page)] dark:text-[#F5F7FA] dark:hover:bg-[var(--mw-home-page)] dark:active:bg-[var(--mw-home-page)]"
    >
      <span className="flex min-w-0 items-center gap-2">
        {selection ? (
          <RunCheckbox checked={selection.checked} disabled={!deletable} onToggle={selection.onToggle} />
        ) : null}
        <RunNameTip text={run.jobName} />
      </span>
      <span className="min-w-0">
        {showFailure ? (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onViewDetail?.();
            }}
            className="rounded hover:opacity-80"
          >
            <RunStatusMark status={run.status} />
          </button>
        ) : (
          <RunStatusMark status={run.status} />
        )}
      </span>
      <span>{formatDateTime(run.ts, { seconds: false })}</span>
      <span className="flex items-center justify-start gap-5" onClick={(event) => event.stopPropagation()}>
        {showRerun ? (
          <RunActionTip
            label={t("automation.rerun")}
            trigger={
              <button
                type="button"
                aria-label={t("automation.rerun_action")}
                onClick={rerun}
                className="hover:opacity-80"
              >
                <img src={rerunIcon} alt="" width={12} height={12} className="size-3 object-contain" />
              </button>
            }
          />
        ) : null}
        {showDelete ? (
          <RunActionTip
            label={t("automation.delete_record")}
            trigger={
              <button
                type="button"
                aria-label={t("automation.delete_record")}
                onClick={onDelete}
                className="hover:opacity-80"
              >
                <img
                  src={deleteUnableIcon}
                  alt=""
                  width={12}
                  height={12}
                  className="size-3"
                />
              </button>
            }
          />
        ) : null}
      </span>
    </div>
  );
}

/** 批量态勾选框：16×16、圆角 2；选中填品牌色。运行中/排队中的记录由调用方传 disabled 置灰。 */
export function RunCheckbox({
  checked,
  disabled,
  onToggle,
  ariaLabel,
}: {
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className={`flex size-4 shrink-0 items-center justify-center rounded-[2px] border transition-colors ${
        checked
          ? "border-[var(--mw-brand)] bg-[var(--mw-brand)] text-white"
          : disabled
            ? "border-[var(--mw-gray-5)] bg-[var(--mw-gray-9)]"
            : "border-[var(--mw-gray-5)] bg-white hover:border-[var(--mw-brand)]"
      } ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}
    >
      {checked ? <Check className="size-3" strokeWidth={3} /> : null}
    </button>
  );
}

function RunStatusMark({ status }: { status: AutomationRun["status"] }) {
  if (status === "running") {
    return (
      <span className="inline-flex items-center gap-1.5">
        <img src={runningIcon} alt="" width={16} height={16} className="size-4 shrink-0" />
        {t("automation.status_running")}
      </span>
    );
  }
  if (status === "waiting") {
    return <span className="text-[var(--mw-notice)]">{t("automation.status_waiting")}</span>;
  }
  if (status === "completed") {
    return (
      <span className="inline-flex items-center gap-1.5">
        <img src={successIcon} alt="" width={14} height={14} className="size-3.5 shrink-0" />
        {t("automation.status_success")}
      </span>
    );
  }
  if (status === "failed") {
    return (
      <span className="inline-flex items-center gap-1.5">
        <img src={failedIcon} alt="" width={14} height={14} className="size-3.5 shrink-0" />
        {t("automation.status_failed")}
      </span>
    );
  }
  const label = status === "missed" ? t("automation.status_missed") : t("automation.status_skipped");
  return <span>{label}</span>;
}
