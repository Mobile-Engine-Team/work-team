/** @jsxImportSource react */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import fuzzysort from "fuzzysort";
import { X } from "lucide-react";

import { getDisplaySessionTitle } from "@/app/lib/session-title";
import { usePendingSessionTitleStore } from "@/react-app/domains/session/status/pending-session-title-store";
import type { WorkspaceSessionGroup } from "@/app/types";
import { t } from "@/i18n";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { WorkspaceFolderGlyph } from "@/react-app/design-system/mw-glyphs";
import { SidebarSearchIcon } from "@/react-app/domains/shared/sidebar-brand-icons";
import {
  getRootSessions,
  partitionArchivedSessions,
  sessionRecency,
  workspaceLabel,
} from "../sidebar/utils";

const RECENT_LIMIT = 15;

const LIST_SCROLLBAR_CLASS =
  "[scrollbar-width:thin] [scrollbar-color:var(--mw-gray-6)_transparent] " +
  "[&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent " +
  "[&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[var(--mw-gray-6)] " +
  "hover:[&::-webkit-scrollbar-thumb]:bg-[var(--mw-gray-4)]";

export type SearchTaskItem = {
  workspaceId: string;
  sessionId: string;
  title: string;
  workspaceTitle: string;
  updatedAt: number;
};

export type SearchTasksModalProps = {
  open: boolean;
  groups: WorkspaceSessionGroup[];
  onClose: () => void;
  onOpenSession: (workspaceId: string, sessionId: string) => void;
};

export function flattenSearchableTasks(
  groups: WorkspaceSessionGroup[],
  pendingById?: Record<string, string>,
): SearchTaskItem[] {
  const out: SearchTaskItem[] = [];
  for (const group of groups) {
    const workspaceId = group.workspace.id.trim();
    if (!workspaceId) continue;
    const workspaceTitle = workspaceLabel(group.workspace);
    const { active } = partitionArchivedSessions(group.sessions);
    for (const session of getRootSessions(active)) {
      const sessionId = session.id.trim();
      if (!sessionId) continue;
      out.push({
        workspaceId,
        sessionId,
        title: getDisplaySessionTitle(session.title, pendingById?.[sessionId]),
        workspaceTitle,
        updatedAt: sessionRecency(session),
      });
    }
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt);
  return out;
}

const ASSET_BASE = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");

/**
 * MasterGo「搜索」弹层：
 * 有结果（486:25294）— 534 白底面板，搜索框 30px +「搜索任务」占位，结果行 32px。
 * 无结果（486:25595）— 面板约 600 高，居中插画 240×190 +「无结果」12px/#C9C8C8。
 */
export function SearchTasksModal(props: SearchTasksModalProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!props.open) return;
    setQuery("");
  }, [props.open]);

  const pendingById = usePendingSessionTitleStore((state) => state.byId);
  const allTasks = useMemo(
    () => flattenSearchableTasks(props.groups, pendingById),
    [pendingById, props.groups],
  );

  const results = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      return allTasks.slice(0, RECENT_LIMIT);
    }
    const matched = fuzzysort
      .go(trimmed, allTasks, { key: "title" })
      .map((entry) => entry.obj);
    matched.sort((a, b) => b.updatedAt - a.updatedAt);
    return matched;
  }, [allTasks, query]);

  const hasQuery = query.trim().length > 0;

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        initialFocus={inputRef}
        className={cn(
          "flex w-[min(580px,calc(100%-2rem))] max-w-none flex-col gap-3",
          "rounded-[8px] border border-[var(--mw-gray-6)] bg-white p-5",
          "shadow-[0_2px_8px_rgba(0,0,0,0.15)]",
          // 深色对齐账户菜单 --mw-dropdown-surface（#444548），勿吃近黑 dls-canvas。
          "dark:border-[color:var(--mw-divider)] dark:bg-[var(--mw-dropdown-surface)] dark:shadow-[0_0_10px_rgba(0,0,0,0.1)]",
          "sm:max-w-none",
        )}
      >
        <DialogTitle className="sr-only">{t("sidebar.search_tasks")}</DialogTitle>
        <DialogDescription className="sr-only">
          {t("sidebar.search_tasks_description")}
        </DialogDescription>

        <div className="flex shrink-0 items-center gap-3">
          <div className="relative min-w-0 flex-1">
            <span className="pointer-events-none absolute start-2 top-1/2 flex size-4 -translate-y-1/2 items-center justify-center text-[var(--mw-gray-3)] dark:text-dls-secondary">
              <SidebarSearchIcon className="size-4" />
            </span>
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder={t("sidebar.search_tasks")}
              autoComplete="off"
              spellCheck={false}
              className={cn(
                "h-[30px] w-full rounded-[4px] border border-[var(--mw-gray-7)] bg-white py-[5px] pe-2 ps-8",
                "text-[12px] leading-5 text-[var(--mw-gray-1)] outline-none",
                "placeholder:text-[var(--mw-gray-4)]",
                // 聚焦保持灰描边，不要品牌蓝。
                "focus:border-[var(--mw-gray-7)]",
                "dark:border-[color:var(--mw-dropdown-field-border)] dark:bg-transparent dark:text-[var(--mw-gray-1)] dark:placeholder:text-[var(--mw-gray-3)] dark:focus:border-[color:var(--mw-dropdown-field-border)]",
                "[&::-ms-clear]:hidden [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden",
              )}
            />
          </div>
          <button
            type="button"
            aria-label={t("common.close")}
            onClick={props.onClose}
            className="flex size-8 shrink-0 items-center justify-center text-[var(--mw-gray-3)] transition-colors hover:text-[var(--mw-gray-1)] dark:text-dls-secondary dark:hover:text-dls-text"
          >
            <X className="size-4" strokeWidth={2} />
          </button>
        </div>

        {results.length > 0 ? (
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            <p className="shrink-0 px-2 text-[14px] leading-[22px] text-[var(--mw-gray-3)] dark:text-dls-secondary">
              {hasQuery
                ? t("sidebar.search_tasks_count", { count: results.length })
                : t("sidebar.search_tasks_recent_label")}
            </p>
            <div
              className={cn(
                "min-h-0 max-h-[min(560px,70vh)] flex-1 overflow-y-auto",
                LIST_SCROLLBAR_CLASS,
              )}
            >
              <ul className="flex flex-col gap-0">
                {results.map((item) => (
                  <li key={`${item.workspaceId}:${item.sessionId}`}>
                    <button
                      type="button"
                      onClick={() => {
                        props.onOpenSession(item.workspaceId, item.sessionId);
                        props.onClose();
                      }}
                      className={cn(
                        "grid h-8 w-full grid-cols-[minmax(0,1fr)_minmax(0,35%)] items-center gap-3 rounded-[3px] px-2 text-start transition-colors",
                        "hover:bg-[var(--mw-hover)] dark:hover:bg-[var(--mw-dropdown-row-hover)]",
                      )}
                    >
                      <TruncatedHoverText
                        text={item.title}
                        className="min-w-0 text-[14px] leading-[22px] text-[var(--mw-gray-1)] dark:text-dls-text"
                      />
                      <span className="flex min-w-0 items-center justify-start gap-2 text-[14px] leading-[22px] text-[var(--mw-gray-4)] dark:text-dls-secondary">
                        <WorkspaceFolderGlyph className="size-4 shrink-0 text-[var(--mw-gray-4)]" />
                        <TruncatedHoverText text={item.workspaceTitle} className="min-w-0" />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : (
          <div className="flex min-h-[min(508px,55vh)] flex-1 flex-col items-center justify-center gap-6 px-4 pb-10 pt-6">
            <img
              src={`${ASSET_BASE}mobilework/search-tasks-empty.svg`}
              alt=""
              width={240}
              height={190}
              className="pointer-events-none h-[190px] w-[240px] shrink-0 select-none object-contain"
              draggable={false}
            />
            <p className="text-[12px] font-normal leading-5 text-[#C9C8C8] dark:text-dls-secondary">
              {hasQuery ? t("sidebar.search_tasks_empty") : t("sidebar.search_tasks_none")}
            </p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

const TRUNCATED_TEXT_TOOLTIP_CLASS =
  "max-w-[360px] rounded-[8px] border border-[var(--mw-gray-6)] bg-white px-3 py-1.5 text-xs leading-5 text-[var(--mw-gray-1)] shadow-[0_2px_8px_rgba(0,0,0,0.12)] dark:border-dls-border dark:bg-dls-canvas dark:text-dls-text";

function measureTruncated(el: HTMLElement): boolean {
  return el.scrollWidth > el.clientWidth + 1;
}

/** Left-aligned ellipsis text; tooltip only when truncated. */
function TruncatedHoverText({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      if (!ref.current) return;
      setOverflow(measureTruncated(ref.current));
    };
    measure();
    const ro = new ResizeObserver(() => requestAnimationFrame(measure));
    ro.observe(el);
    return () => ro.disconnect();
  }, [text]);

  const showHint = overflow && text.trim().length > 0;

  return (
    <Tooltip disabled={!showHint}>
      <TooltipTrigger
        render={
          <span
            ref={ref}
            className={cn(
              "block min-w-0 truncate text-start",
              className,
              showHint && "cursor-default",
            )}
          />
        }
      >
        {text}
      </TooltipTrigger>
      {showHint ? (
        <TooltipContent
          side="top"
          sideOffset={4}
          className={cn(
            "block w-max whitespace-normal text-left text-pretty",
            TRUNCATED_TEXT_TOOLTIP_CLASS,
          )}
        >
          {text}
        </TooltipContent>
      ) : null}
    </Tooltip>
  );
}
