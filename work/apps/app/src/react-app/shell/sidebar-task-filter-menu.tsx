/** @jsxImportSource react */
import type { ReactNode } from "react";

import { t } from "@/i18n";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  DEFAULT_TASK_FILTER,
  isDefaultTaskFilter,
  type TaskFilter,
  type TaskFilterStatus,
  type TaskFilterTime,
} from "@/react-app/domains/session/sidebar/task-filter";
import {
  SidebarFilterAllIcon,
  SidebarFilterIcon,
} from "@/react-app/domains/shared/sidebar-brand-icons";

const STATUS_OPTIONS: {
  value: TaskFilterStatus;
  labelKey: string;
  showAllIcon?: boolean;
}[] = [
  { value: "all", labelKey: "sidebar.filter_status_all", showAllIcon: true },
  { value: "running", labelKey: "sidebar.filter_status_running" },
  { value: "success", labelKey: "sidebar.filter_status_success" },
  { value: "error", labelKey: "sidebar.filter_status_error" },
  { value: "waiting", labelKey: "sidebar.filter_status_waiting" },
];

const TIME_OPTIONS: {
  value: TaskFilterTime;
  labelKey: string;
  showAllIcon?: boolean;
}[] = [
  { value: "all", labelKey: "sidebar.filter_time_all", showAllIcon: true },
  { value: "today", labelKey: "sidebar.filter_time_today" },
  { value: "7d", labelKey: "sidebar.filter_time_7d" },
  { value: "30d", labelKey: "sidebar.filter_time_30d" },
];

/**
 * Brand-bar filter control: popover with status + time radios and a reset row.
 * Visuals match MasterGo Base/Dropdown下拉菜单 (486:21379):
 * 150px panel, brand-tint selected row, list icon on「全部」items, no checkmarks.
 */
export function SidebarTaskFilterMenu({
  filter,
  onChange,
}: {
  filter: TaskFilter;
  onChange: (next: TaskFilter) => void;
}) {
  const isDefault = isDefaultTaskFilter(filter);
  const active = !isDefault;

  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              aria-label={t("sidebar.filter")}
              className={cn(
                "flex size-4 shrink-0 items-center justify-center rounded-md transition-colors titlebar-no-drag",
                active
                  ? "text-[var(--mw-brand)] hover:bg-[var(--mw-hover)]"
                  : "text-[var(--mw-text-muted)] hover:bg-[var(--mw-hover)] hover:text-[var(--mw-brand)]",
                // 深色 hover 对齐工具面板：--mw-divider 底。
                "dark:hover:bg-[var(--mw-dropdown-row-hover)]",
                active ? "dark:text-dls-accent dark:hover:text-dls-accent" : "dark:text-dls-secondary dark:hover:text-dls-secondary",
              )}
            >
              <SidebarFilterIcon className="size-4" />
            </PopoverTrigger>
          }
        />
        <TooltipContent side="bottom" sideOffset={6} showArrow>
          {t("sidebar.filter")}
        </TooltipContent>
      </Tooltip>

      <PopoverContent
        // Anchor to the filter icon and grow toward the main pane (right),
        // not left over the sidebar. Not a z-index issue — sidebar is z-10,
        // this portal is z-50.
        align="start"
        side="bottom"
        sideOffset={4}
        className={cn(
          // MasterGo: 150×396, radius 4, Gray6 stroke, drop-shadow/0.15
          "z-[60] w-[150px] gap-0 overflow-hidden rounded-[4px] border border-[var(--mw-gray-6)] bg-white p-0 shadow-[0_2px_8px_rgba(0,0,0,0.15)] ring-0",
          // 深色对齐账户菜单 --mw-dropdown-surface（#444548）。
          "dark:border-[color:var(--mw-divider)] dark:bg-[var(--mw-dropdown-surface)] dark:shadow-[0_0_10px_rgba(0,0,0,0.1)]",
        )}
      >
        <FilterSection label={t("sidebar.filter_status")}>
          {STATUS_OPTIONS.map((option) => (
            <FilterOption
              key={option.value}
              label={t(option.labelKey)}
              selected={filter.status === option.value}
              icon={
                option.showAllIcon ? (
                  <SidebarFilterAllIcon className="size-4 shrink-0" />
                ) : undefined
              }
              onSelect={() => onChange({ ...filter, status: option.value })}
            />
          ))}
        </FilterSection>

        {/* MasterGo divider --mw-divider（浅 #F1F2F3 / 深 #444548） */}
        <div className="mx-3 h-px bg-[var(--mw-divider)]" />

        <FilterSection label={t("sidebar.filter_time")}>
          {TIME_OPTIONS.map((option) => (
            <FilterOption
              key={option.value}
              label={t(option.labelKey)}
              selected={filter.time === option.value}
              icon={
                option.showAllIcon ? (
                  <SidebarFilterAllIcon className="size-4 shrink-0" />
                ) : undefined
              }
              onSelect={() => onChange({ ...filter, time: option.value })}
            />
          ))}
        </FilterSection>

        <div className="mx-3 h-px bg-[var(--mw-divider)]" />

        <button
          type="button"
          disabled={isDefault}
          onClick={() => onChange(DEFAULT_TASK_FILTER)}
          className={cn(
            // MasterGo reset: 12/20, Gray1 text (#383C40)
            "flex w-full items-center justify-start px-3 py-2 text-[12px] leading-5 transition-colors",
            isDefault
              ? "cursor-not-allowed text-[var(--mw-gray-4)] dark:text-dls-secondary/50"
              : "text-[var(--mw-gray-2)] hover:bg-[var(--mw-hover)] dark:text-dls-text dark:hover:bg-[var(--mw-dropdown-row-hover)]",
          )}
        >
          {t("sidebar.filter_reset")}
        </button>
      </PopoverContent>
    </Popover>
  );
}

function FilterSection({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="px-2.5 py-1.5">
      {/* MasterGo section title: 12/20 Gray4 #AAAEB2 */}
      <div className="px-1.5 pb-1.5 text-[12px] leading-5 text-[var(--mw-gray-4)] dark:text-dls-secondary">
        {label}
      </div>
      <div className="flex flex-col gap-1.5">{children}</div>
    </div>
  );
}

function FilterOption({
  label,
  selected,
  onSelect,
  icon,
}: {
  label: string;
  selected: boolean;
  onSelect: () => void;
  icon?: ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        // MasterGo row: h-26, radius 3, 14/22; selected #E5F3FF + #1890FF
        "flex h-[26px] w-full items-center gap-1 rounded-[3px] text-start text-[14px] leading-[22px] transition-colors",
        icon ? "px-1" : "px-1.5",
        selected
          ? "bg-[var(--mw-brand-bg)] text-[var(--mw-brand)] dark:bg-[var(--mw-brand-bg)] dark:text-dls-accent"
          : "text-[var(--mw-gray-1)] hover:bg-[var(--mw-hover)] dark:text-dls-text dark:hover:bg-[var(--mw-dropdown-row-hover)]",
      )}
    >
      {icon}
      <span className="min-w-0 truncate">{label}</span>
    </button>
  );
}
