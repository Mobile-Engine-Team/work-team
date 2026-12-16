/** @jsxImportSource react */
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { t } from "@/i18n";
import {
  SEARCH_HIGHLIGHT_ACTIVE_ATTR,
  SEARCH_HIGHLIGHT_MARK_ATTR,
} from "@/components/markdown/text-highlights";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

function getVisibleHighlights(searchRoot: HTMLElement): HTMLElement[] {
  return Array.from(searchRoot.querySelectorAll(
    `[data-session-messages="true"]:not([aria-hidden="true"]) mark[${SEARCH_HIGHLIGHT_MARK_ATTR}="true"]`,
  )).filter((mark): mark is HTMLElement => mark instanceof HTMLElement);
}

function countHighlights(searchRoot: HTMLElement): number {
  return getVisibleHighlights(searchRoot).length;
}

function clearActiveHighlight(searchRoot: HTMLElement) {
  searchRoot.querySelectorAll(`mark[${SEARCH_HIGHLIGHT_ACTIVE_ATTR}="true"]`).forEach((mark) => {
    mark.removeAttribute(SEARCH_HIGHLIGHT_ACTIVE_ATTR);
    mark.classList.remove("bg-amber-5", "ring-1", "ring-amber-5/40");
  });
}

function scrollToMatch(searchRoot: HTMLElement, index: number): number {
  const marks = getVisibleHighlights(searchRoot);
  const total = marks.length;
  if (total === 0) return 0;

  let wrapped = index;
  if (wrapped >= total) wrapped = 0;
  if (wrapped < 0) wrapped = total - 1;

  clearActiveHighlight(searchRoot);

  const mark = marks[wrapped];
  if (!mark) return 0;
  mark.setAttribute(SEARCH_HIGHLIGHT_ACTIVE_ATTR, "true");
  mark.classList.add("bg-amber-5", "ring-1", "ring-amber-5/40");
  mark.scrollIntoView({ behavior: "smooth", block: "center" });

  return wrapped;
}

export type SessionSearchBarProps = {
  searchRootRef: RefObject<HTMLDivElement | null>;
  searchQuery: string;
  onSearchChange: (query: string) => void;
  activeMatchIndex: number;
  onActiveMatchChange: (index: number) => void;
  onClose: () => void;
  autoFocus?: boolean;
};

export function SessionSearchBar({
  searchRootRef,
  searchQuery,
  onSearchChange,
  activeMatchIndex,
  onActiveMatchChange,
  onClose,
  autoFocus = true,
}: SessionSearchBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [totalMatches, setTotalMatches] = useState(0);

  // Auto-focus the input when the search bar appears
  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  // Keep counts current while history loads or a response streams.
  useEffect(() => {
    const searchRoot = searchRootRef.current;
    if (!searchQuery.trim() || !searchRoot) {
      setTotalMatches(0);
      return;
    }

    let frame = 0;
    const updateCount = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setTotalMatches(countHighlights(searchRoot)));
    };
    const observer = new MutationObserver(updateCount);
    observer.observe(searchRoot, { childList: true, subtree: true, characterData: true });
    updateCount();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [searchQuery, searchRootRef]);

  // Update active highlight when index changes
  useEffect(() => {
    if (totalMatches > 0) {
      // 安全兜底：确保 activeMatchIndex 始终在 [0, totalMatches-1] 范围内
      const wrapped = ((activeMatchIndex % totalMatches) + totalMatches) % totalMatches;
      if (wrapped !== activeMatchIndex) {
        onActiveMatchChange(wrapped);
        return;
      }
    }
    const searchRoot = searchRootRef.current;
    if (searchRoot) scrollToMatch(searchRoot, activeMatchIndex);
  }, [activeMatchIndex, totalMatches, onActiveMatchChange, searchRootRef]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Escape") {
        onClose();
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (totalMatches === 0) return;
        if (e.shiftKey) {
          const prev = (activeMatchIndex - 1 + totalMatches) % totalMatches;
          onActiveMatchChange(prev);
        } else {
          const next = (activeMatchIndex + 1) % totalMatches;
          onActiveMatchChange(next);
        }
      }
    },
    [activeMatchIndex, onActiveMatchChange, onClose, totalMatches],
  );

  const handlePrev = useCallback(() => {
    if (totalMatches === 0) return;
    const prev = (activeMatchIndex - 1 + totalMatches) % totalMatches;
    onActiveMatchChange(prev);
  }, [activeMatchIndex, onActiveMatchChange, totalMatches]);

  const handleNext = useCallback(() => {
    if (totalMatches === 0) return;
    const next = (activeMatchIndex + 1) % totalMatches;
    onActiveMatchChange(next);
  }, [activeMatchIndex, onActiveMatchChange, totalMatches]);

  return (
    <div className="pointer-events-auto flex items-center gap-1.5 rounded-lg border border-dls-border bg-white px-2.5 py-1.5 dark:border-[color:var(--mw-divider)] dark:bg-[var(--mw-dropdown-surface)] focus-within:border-[var(--mw-gray-7)] dark:focus-within:border-[color:var(--mw-divider)]">
      <Search className="size-3.5 shrink-0 text-muted-foreground" />
      <input
        ref={inputRef}
        type="text"
        value={searchQuery}
        onChange={(e) => {
          onSearchChange(e.target.value);
          onActiveMatchChange(0);
        }}
        onKeyDown={handleKeyDown}
        placeholder={t("search.in_conversation")}
        className="min-w-[120px] bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
      />
      {searchQuery.trim() ? (
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {totalMatches > 0
            ? t("search.match_count", {
                current: String(activeMatchIndex + 1),
                total: String(totalMatches),
              })
            : t("search.no_matches")}
        </span>
      ) : null}
      <div className="flex items-center gap-0.5">
        <SearchNavButton
          label={t("search.previous")}
          disabled={totalMatches === 0}
          onClick={handlePrev}
        >
          <ChevronUp className="size-3.5" />
        </SearchNavButton>
        <SearchNavButton
          label={t("search.next")}
          disabled={totalMatches === 0}
          onClick={handleNext}
        >
          <ChevronDown className="size-3.5" />
        </SearchNavButton>
      </div>
      <SearchNavButton label={t("search.close")} onClick={onClose}>
        <X className="size-3.5" />
      </SearchNavButton>
    </div>
  );
}

/** 上一个 / 下一个 / 关闭：tip 对齐历史提问（TooltipContent + showArrow）。 */
function SearchNavButton({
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
            onClick={onClick}
            disabled={disabled}
            aria-label={label}
            className={cn(
              "rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30",
              "dark:hover:bg-[var(--mw-dropdown-row-hover)]",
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
