/** @jsxImportSource react */
import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { t } from "@/i18n";
import { useSidebar } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { TaskFilter } from "@/react-app/domains/session/sidebar/task-filter";
import { PRODUCT_NAME, SIDEBAR_BRAND_MARK_SRC } from "./brand";
import { useClientProductVersion } from "./client-product-version";
import { useUiStateStore } from "./ui-state-store";
import {
  SidebarCollapseIcon,
  SidebarSearchIcon,
} from "@/react-app/domains/shared/sidebar-brand-icons";
import { SidebarTaskFilterMenu } from "./sidebar-task-filter-menu";

/** 顶部 base 浅色底。与 --mw-home-page (#F8FAFF) 同色，稿面为 80% 透明度。 */
const TOP_BASE_BG = "bg-[var(--mw-home-page)]";

/**
 * Expanded-sidebar chrome: the 32px top base holds the client version and
 * search / filter / collapse. The logo row below is only the mark.
 * Windows keeps the version on the left of that strip (window buttons own the
 * right). Mac has no right-hand window buttons, so the version is drawn at the
 * far right of the window top base instead.
 */
export function SidebarBrandBar({
  onSearchClick,
  taskFilter,
  onTaskFilterChange,
}: {
  onSearchClick?: () => void;
  taskFilter: TaskFilter;
  onTaskFilterChange: (next: TaskFilter) => void;
}) {
  const { toggleSidebar, open, overlayMode } = useSidebar();
  const windows = window.__MOBILEWORK_ELECTRON__?.meta?.platform === "windows";
  const docked = open && !overlayMode;
  const workbenchFullscreen = useUiStateStore((state) => state.workbenchFullscreen);

  useEffect(() => {
    if (!docked) return;
    document.documentElement.dataset.mwSidebarDocked = "";
    return () => {
      delete document.documentElement.dataset.mwSidebarDocked;
    };
  }, [docked]);

  const windowsDocked = windows && docked;
  // 全屏收起左栏后，版本、搜索、筛选、收起仍留在窗口顶部 base（稿面 x=16）。
  const pinTopBase = windowsDocked || workbenchFullscreen;
  const topBase = (
    <div
      className={cn(
        "flex h-8 shrink-0 items-center gap-3 px-4 titlebar-drag",
        // 红绿灯约占左侧 70px，图标从其后开始。
        "mac:ps-20",
        TOP_BASE_BG,
        pinTopBase && "fixed top-0 left-0 z-[26] w-[var(--mw-sidebar-width)] max-w-[calc(100%-138px)]",
      )}
    >
      <ClientVersionMark className="mac:hidden" />
      <div className="titlebar-no-drag ml-auto flex shrink-0 items-center gap-3 mac:ml-0">
        <HeaderIconButton
          label={t("sidebar.search")}
          onClick={() => {
            onSearchClick?.();
          }}
        >
          <SidebarSearchIcon className="size-4" />
        </HeaderIconButton>
        <SidebarTaskFilterMenu
          filter={taskFilter}
          onChange={onTaskFilterChange}
        />
        <HeaderIconButton
          label={open ? t("sidebar.collapse_sidebar") : t("sidebar.expand_sidebar")}
          onClick={toggleSidebar}
        >
          <SidebarCollapseIcon className={cn("size-4", open ? undefined : "-scale-x-100")} />
        </HeaderIconButton>
      </div>
    </div>
  );

  return (
    <>
      {pinTopBase && typeof document !== "undefined"
        ? createPortal(topBase, document.body)
        : topBase}
      {windowsDocked ? <div className="h-8 shrink-0" aria-hidden /> : null}
      {/* 顶部 base 32px 之下留 8px，再放 logo。 */}
      <div className="flex shrink-0 items-center gap-4 px-4 pb-5 pt-2">
        <img
          src={SIDEBAR_BRAND_MARK_SRC}
          alt={PRODUCT_NAME}
          className="h-[14px] w-auto min-w-0 shrink object-contain"
          decoding="async"
          draggable={false}
        />
      </div>
    </>
  );
}

export function ClientVersionMark({ className }: { className?: string }) {
  const version = useClientProductVersion();
  return (
    <span
      className={cn(
        "flex min-w-0 items-center gap-1 text-[12px] font-normal leading-5 text-[var(--mw-gray-1)] dark:text-dls-text",
        className,
      )}
    >
      <span aria-hidden className="size-1 shrink-0 rounded-full bg-[var(--mw-brand)]" />
      <span className="truncate">{version}</span>
    </span>
  );
}

function HeaderIconButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            aria-disabled={disabled || undefined}
            disabled={disabled}
            onClick={onClick}
            className={cn(
              "flex size-4 shrink-0 items-center justify-center rounded-md titlebar-no-drag",
              "text-[var(--mw-text-muted)] transition-colors",
              disabled
                ? "cursor-not-allowed opacity-50"
                // 深色 hover 对齐工具面板：--mw-divider 底，不跳品牌色字。
                : "hover:bg-[var(--mw-hover)] hover:text-[var(--mw-brand)] dark:hover:bg-[color:var(--mw-divider)] dark:hover:text-dls-secondary",
              "dark:text-dls-secondary",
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
