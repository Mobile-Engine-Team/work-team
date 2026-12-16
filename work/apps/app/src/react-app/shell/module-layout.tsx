/** @jsxImportSource react */
import type { ReactNode } from "react";
import { ChevronLeft } from "lucide-react";

import { SessionCollapsedHeaderActions } from "./sidebar-collapsed-chrome";
import { useModuleShellOutlet } from "./module-shell-context";

/**
 * Standard full-height container for top-level module pages. The primary nav /
 * sidebar is now provided by the app shell (`AppShellLayout`), so this just
 * lays the page content out as a flex column filling the available area.
 */
export function ModuleLayout({ children }: { children: ReactNode }) {
  return <div className="flex h-full w-full flex-col overflow-hidden">{children}</div>;
}

/** Standard page header used across module pages (title + optional actions). */
export function ModulePageHeader({
  title,
  subtitle,
  leading,
  actions,
}: {
  title: string;
  subtitle?: string;
  /** Extra leading content before the title (in addition to collapsed chrome). */
  leading?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex shrink-0 items-center justify-between border-b border-dls-border pe-6 ps-4 py-4">
      <div className="flex min-w-0 items-center gap-10">
        <ModuleCollapsedHeaderActions />
        {leading}
        <div className="min-w-0">
          <h1 className="text-lg font-semibold text-dls-text-primary">{title}</h1>
          {subtitle ? <p className="mt-0.5 text-sm text-dls-text-secondary">{subtitle}</p> : null}
        </div>
      </div>
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </header>
  );
}

/**
 * Expand + new-task twin for module pages when the left sidebar is collapsed
 * 用于收起侧栏时的模块页面。
 */
export function ModuleCollapsedHeaderActions() {
  const { onStartNewTask, newTaskDisabled } = useModuleShellOutlet();
  return (
    <SessionCollapsedHeaderActions
      onStartNewTask={onStartNewTask}
      newTaskDisabled={newTaskDisabled}
    />
  );
}

/** 模块页面：收起侧 chrome + 72×32 返回钮 +「父级 / 当前页」面包屑。 */
export function ModuleSubpageHeader({
  parentLabel,
  currentLabel,
  onBack,
}: {
  parentLabel: string;
  currentLabel: string;
  onBack: () => void;
}) {
  return (
    <div className="flex min-w-0 items-center gap-10">
      <ModuleCollapsedHeaderActions />
      <div className="flex items-center gap-4">
        <button
          type="button"
          onClick={onBack}
          className="flex h-8 w-[72px] shrink-0 items-center justify-center gap-0.5 rounded-[4px] border border-solid border-[1px] border-[var(--mw-gray-6)] bg-white text-[16px] leading-6 font-normal text-[var(--mw-gray-2)] whitespace-nowrap transition-colors hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)] dark:bg-transparent"
        >
          <ChevronLeft className="size-[18px] text-current" strokeWidth={2} />
          返回
        </button>
        <p className="m-0 flex items-center text-[18px] leading-[26px]">
          <button
            type="button"
            onClick={onBack}
            className="font-normal text-[var(--mw-gray-3)] transition-colors hover:text-[var(--mw-brand)]"
          >
            {parentLabel}
          </button>
          <span className="px-2 font-normal text-[var(--mw-gray-3)]">/</span>
          <span className="font-medium text-[var(--mw-gray-1)]">{currentLabel}</span>
        </p>
      </div>
    </div>
  );
}

/** Empty-state placeholder shown by module pages that have no data yet. */
export function ModuleEmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
      {icon ? <div className="text-4xl opacity-80">{icon}</div> : null}
      <h2 className="text-base font-medium text-dls-text-primary">{title}</h2>
      {description ? (
        <p className="max-w-md text-sm text-dls-text-secondary">{description}</p>
      ) : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
