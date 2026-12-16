/** @jsxImportSource react */
import type { ReactNode } from "react";

import { t } from "@/i18n";
import { useSidebar } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  SidebarCollapseIcon,
  SidebarNewTaskIcon,
} from "@/react-app/domains/shared/sidebar-brand-icons";
import { useShellConfig } from "./shell-config";

/** Expand and new-task controls rendered inside real page headers. */
export function SessionCollapsedHeaderActions({
  onStartNewTask,
  newTaskDisabled,
}: {
  onStartNewTask?: () => void;
  newTaskDisabled?: boolean;
}) {
  const { config: shellConfig } = useShellConfig();
  const { open, overlayMode, overlayOpen, toggleSidebar } = useSidebar();

  if (!shellConfig.sidebar || open || (overlayMode && overlayOpen)) return null;

  return (
    <div className="flex shrink-0 items-center gap-2.5 mac:titlebar-no-drag">
      <CollapsedHeaderActions
        onExpand={toggleSidebar}
        onStartNewTask={onStartNewTask}
        newTaskDisabled={newTaskDisabled}
      />
    </div>
  );
}

function CollapsedHeaderActions({
  onExpand,
  onStartNewTask,
  newTaskDisabled,
}: {
  onExpand: () => void;
  onStartNewTask?: () => void;
  newTaskDisabled?: boolean;
}) {
  return (
    <>
      <CollapsedIconButton
        label={t("sidebar.expand_sidebar")}
        onClick={onExpand}
        flushStart
      >
        <SidebarCollapseIcon className="size-4 -scale-x-100" />
      </CollapsedIconButton>
      <span
        aria-hidden
        className="pointer-events-none h-3.5 w-px shrink-0 bg-[#CAD0D6] dark:bg-dls-border"
      />
      <CollapsedIconButton
        label={t("session.new_task")}
        disabled={newTaskDisabled}
        flushStart
        onClick={() => {
          onStartNewTask?.();
        }}
      >
        <SidebarNewTaskIcon className="size-[18px]" />
      </CollapsedIconButton>
    </>
  );
}

function CollapsedIconButton({
  label,
  onClick,
  disabled,
  children,
  flushStart,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
  /** Align the glyph to the start edge without an extra left inset. */
  flushStart?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
            className={cn(
              "pointer-events-auto flex h-7 shrink-0 items-center rounded-md",
              flushStart ? "w-fit justify-start" : "size-7 justify-center",
              "text-[var(--mw-text-muted)] transition-colors",
              "hover:bg-[var(--mw-hover)] hover:text-[var(--mw-brand)]",
              "disabled:pointer-events-none disabled:opacity-50",
              "dark:text-dls-secondary dark:hover:bg-dls-hover dark:hover:text-dls-accent",
              "mac:titlebar-no-drag",
            )}
          >
            {children}
          </button>
        }
      />
      <TooltipContent side="bottom" sideOffset={6} showArrow>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}
