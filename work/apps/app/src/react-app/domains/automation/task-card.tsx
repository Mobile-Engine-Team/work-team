/** @jsxImportSource react */
import { useState, type MouseEvent } from "react";
import { Check, Clock, Eye, MoreHorizontal, Pencil, Play, Trash2 } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/i18n";

import type { AutomationJob } from "../auth/mobilework-client";
import { Toggle } from "../shared/ui-atoms";
import { relFuture, scheduleSummary } from "./automation-format";
import { automationSelectedModelOffShelf } from "./automation-model-availability";
import { nextJobRun } from "./job-schedule";
import { automationJobExpired } from "./automation-expiry";

/** 卡片右上「···」菜单项：14px、行高 32、hover 浅蓝底品牌字；不换行。 */
const TASK_MENU_ITEM_CLASS =
  "h-8 gap-2 whitespace-nowrap rounded-[4px] px-2 py-[3px] text-[14px] leading-[22px] font-normal text-[var(--mw-gray-1)] " +
  "focus:!bg-[#E5F3FF] focus:!text-[#1890FF] data-highlighted:!bg-[#E5F3FF] data-highlighted:!text-[#1890FF] " +
  "dark:focus:!bg-[var(--mw-dropdown-row-hover)] dark:data-highlighted:!bg-[var(--mw-dropdown-row-hover)] " +
  "dark:focus:!text-[var(--mw-brand)] dark:data-highlighted:!text-[var(--mw-brand)] " +
  "[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-current";

/** 批量态勾选框：圆形，选中填品牌色。 */
function SelectionBox({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={`flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors ${
        checked
          ? "border-[var(--mw-brand)] bg-[var(--mw-brand)] text-white"
          : "border-[var(--mw-gray-4)] bg-transparent"
      }`}
    >
      {checked ? <Check className="size-3" strokeWidth={3} /> : null}
    </span>
  );
}

function EllipsisTooltip({
  text,
  content,
  side = "bottom",
  as: Tag = "span",
  className,
}: {
  text: string;
  content?: string;
  side?: "top" | "bottom" | "left" | "right";
  as?: "span" | "h3" | "p" | "div";
  className?: string;
}) {
  const [show, setShow] = useState(false);
  let node: HTMLElement | null = null;
  const onEnter = (_e: MouseEvent<HTMLElement>) => {
    if (!node) return;
    const overflow =
      node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight;
    setShow(overflow);
  };
  const onLeave = () => setShow(false);
  const TagComp = Tag as any;
  return (
    <Tooltip open={show}>
      <TooltipTrigger
        render={
          <TagComp
            ref={(n: HTMLElement | null) => { node = n; }}
            onMouseEnter={onEnter}
            onMouseLeave={onLeave}
            className={className}
          >
            {text}
          </TagComp>
        }
      />
      <TooltipContent
        side={side}
        sideOffset={6}
        className="max-w-[320px] break-all bg-[var(--mw-gray-1)] text-[var(--mw-gray-10)] dark:bg-white dark:text-[var(--mw-gray-10)]"
      >
        {content ?? text}
      </TooltipContent>
    </Tooltip>
  );
}

export type TaskCardProps = {
  job: AutomationJob;
  now: number;
  availableModels: readonly string[] | null;
  /** 整卡点击：打开编辑弹窗。 */
  onEdit: () => void;
  onToggle: () => void;
  onRunNow: () => void;
  onDelete: () => void;
  onViewRuns: () => void;
  /** 批量态：传入后整卡点击改为勾选。 */
  selection?: { checked: boolean; onToggle: () => void };
};

/**
 * 定时任务卡片（MasterGo 定时任务列表）：367×144、圆角 8、padding 16/16/10/16、gap 8。
 * 三行结构：名称（+下架标签 +「···」+开关）/ 两行描述 / 底部时间 + 状态。
 */
export function TaskCard({
  job,
  now,
  availableModels,
  onEdit,
  onToggle,
  onRunNow,
  onDelete,
  onViewRuns,
  selection,
}: TaskCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const expired = automationJobExpired(job, now);
  const modelOffShelf = automationSelectedModelOffShelf({
    model: job.model ?? "",
    modelsReady: availableModels !== null,
    availableValues: availableModels ?? [],
  });
  // 下架时开关强制显示为关（与落库的 enabled=false 同口径）。
  const activelyEnabled = job.enabled && !expired && !modelOffShelf;
  const next = activelyEnabled ? nextJobRun(job, now) : undefined;
  const dimmed = !activelyEnabled;

  // 「待处理 · 更换模型」属于启用态下的待修复状态，按设计稿用品牌蓝，不用错误红。
  const status = modelOffShelf
    ? { text: t("automation.card_pending_model"), tone: "text-[var(--mw-brand)]" }
    : expired
      ? { text: t("automation.card_expired"), tone: "text-[var(--mw-gray-4)]" }
      : !job.enabled
        ? { text: t("automation.card_paused"), tone: "text-[var(--mw-gray-4)]" }
        : next !== undefined
          ? { text: relFuture(next, now), tone: "text-[var(--mw-gray-4)]" }
          : { text: t("automation.no_future_runs"), tone: "text-[var(--mw-gray-4)]" };

  return (
    <article
      onClick={selection ? selection.onToggle : onEdit}
      className={`relative flex h-[144px] cursor-pointer flex-col gap-2 rounded-lg border bg-white p-4 pb-[10px] transition-colors dark:border-transparent dark:bg-[var(--mw-home-page)] ${
        menuOpen
          ? "border-[var(--mw-brand)]"
          : "border-[var(--mw-gray-7)] hover:border-[var(--mw-brand)] dark:hover:border-transparent dark:hover:bg-[var(--mw-settings-card-surface)]"
      }`}
    >
      <div className="flex h-6 shrink-0 items-center gap-2">
        {selection ? <SelectionBox checked={selection.checked} /> : null}
        <EllipsisTooltip
          as="h3"
          text={job.name}
          className={`min-w-0 flex-1 truncate cursor-pointer text-[16px] leading-6 font-medium ${
            dimmed ? "text-[var(--mw-gray-4)]" : "text-[var(--mw-gray-1)]"
          }`}
        />
        {job.sessionMode === "reuse" ? (
          <span className="inline-flex h-[22px] shrink-0 items-center rounded-[4px] bg-[var(--mw-brand-bg)] px-2 text-xs leading-5 font-normal text-[var(--mw-brand)]">
            {t("automation.card_reuse_session")}
          </span>
        ) : null}
        {modelOffShelf ? (
          <span className="inline-flex h-[22px] shrink-0 items-center rounded-[4px] bg-[var(--mw-error-surface)] px-2 text-xs leading-5 font-normal text-[var(--mw-error)]">
            {t("automation.model_off_shelf")}
          </span>
        ) : null}
        <span
          className="flex shrink-0 items-center gap-3"
          onClick={(event) => event.stopPropagation()}
        >
          <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger
              aria-label={t("automation.more_actions")}
              className="flex size-6 items-center justify-center rounded-[4px] text-[var(--mw-gray-3)] transition-colors hover:bg-[var(--mw-gray-9)] hover:text-[var(--mw-gray-1)] dark:hover:bg-[var(--mw-settings-card-surface)]"
            >
              <MoreHorizontal className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              sideOffset={6}
              className="flex w-[141px] min-w-[141px] max-w-[141px] flex-col gap-3 overflow-hidden rounded-[4px] border border-[var(--mw-gray-6)] bg-white px-2 py-3 shadow-[0px_2px_8px_0px_rgba(0,0,0,0.15)] dark:border-0 dark:bg-[var(--mw-dropdown-surface)]"
            >
              <DropdownMenuItem className={TASK_MENU_ITEM_CLASS} onClick={onViewRuns}>
                <Eye />
                {t("automation.menu_view_runs")}
              </DropdownMenuItem>
              <DropdownMenuItem className={TASK_MENU_ITEM_CLASS} onClick={onEdit}>
                <Pencil />
                {t("automation.menu_edit_task")}
              </DropdownMenuItem>
              <DropdownMenuItem className={TASK_MENU_ITEM_CLASS} onClick={onRunNow}>
                <Play />
                {t("automation.menu_run_now")}
              </DropdownMenuItem>
              <DropdownMenuSeparator className="my-0 h-px bg-[var(--mw-divider)]" />
              <DropdownMenuItem
                className={`${TASK_MENU_ITEM_CLASS} !text-[var(--mw-error)] focus:!bg-[var(--mw-error-surface)] focus:!text-[var(--mw-error)] data-highlighted:!bg-[var(--mw-error-surface)] data-highlighted:!text-[var(--mw-error)]`}
                onClick={onDelete}
              >
                <Trash2 />
                {t("automation.menu_delete_task")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {/* 已过执行期也不 disabled：点击要给出「已过期，请改执行时间」的提示并进编辑，
              否则点了没反应，看起来像开关坏了。 */}
          <Toggle checked={activelyEnabled} onChange={onToggle} />
        </span>
      </div>

      <EllipsisTooltip
        as="p"
        text={job.prompt}
        className={`line-clamp-2 min-h-0 cursor-pointer text-xs leading-5 ${
          dimmed ? "text-[var(--mw-gray-4)]" : "text-[var(--mw-gray-3)]"
        }`}
      />

      {/* 底部时间 + 状态按设计稿统一用 Gray4；未启用只把标题与描述压灰，底栏不再变浅。 */}
      <div className="mt-auto flex items-center justify-between gap-3 text-xs leading-5 text-[var(--mw-gray-4)]">
        <span className="flex min-w-0 items-center gap-1">
          <Clock className="size-3.5 shrink-0" />
          <span className="truncate">{scheduleSummary(job)}</span>
        </span>
        <span className={`shrink-0 ${status.tone}`}>{status.text}</span>
      </div>
    </article>
  );
}
