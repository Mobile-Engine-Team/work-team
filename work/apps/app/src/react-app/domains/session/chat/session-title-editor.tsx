/** @jsxImportSource react */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  PENDING_SESSION_TITLE_MAX_CHARS,
  PENDING_SESSION_TITLE_MAX_WIDTH,
} from "@/app/lib/session-title";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";

type SessionTitleEditIconProps = React.SVGProps<SVGSVGElement>;

/** MasterGo basic_edit-1（141:05432）— 标题栏 / 侧栏任务重命名。 */
export function SessionTitleEditIcon({ className, ...props }: SessionTitleEditIconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden
      focusable={false}
      className={className}
      {...props}
    >
      <path
        fill="currentColor"
        d="M14.132145,4.9504852L10.8887663,1.7071068299999999L11.5958738,1L14.839252,4.2433786L14.132145,4.9504852Z M2.35900185,13.833391L5.9719634,13.110799L13.269566,5.8131971L10.0261869,2.5698181L2.72858489,9.8674202L2.0059926677,13.480382C1.964009009,13.690299,2.14908578,13.875374,2.35900185,13.833391Z M10.0261869,3.9840314L11.8553524,5.8131971L5.4789512,12.189597L3.1924949,12.646889L3.6497862000000003,10.3604326L10.0261869,3.9840314Z M14.999999,11L11,11L11,12L14.999999,12L14.999999,11Z M14.999999,13L8.5,13L8.5,14L14.999999,14L14.999999,13Z"
      />
    </svg>
  );
}

/** 侧栏任务名：仅截断时 hover 显示完整标题。 */
function SidebarTruncatedTitle({ text, className }: { text: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      setTruncated(el.scrollWidth > el.clientWidth + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text]);

  const label = (
    <span ref={ref} className={className}>
      {text}
    </span>
  );

  if (!truncated) return label;

  return (
    <Tooltip>
      <TooltipTrigger render={label} />
      <TooltipContent side="top" sideOffset={4} className="max-w-[360px]">
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

export type SessionTitleEditorProps = {
  sessionId: string | null;
  title: string;
  fallbackTitle: string;
  canRename: boolean;
  onRename?: (sessionId: string, title: string) => Promise<void> | void;
  variant?: "header" | "sidebar";
  className?: string;
  /** 侧栏行 hover 组名，如 `group-hover/recent-task`。 */
  hoverGroupClass?: string;
  onEditingChange?: (editing: boolean) => void;
  /** 外部触发行内编辑（递增信号）。供侧边栏菜单「重命名」复用同一条行内编辑路径，取代弹窗。 */
  editSignal?: number;
};

export function SessionTitleEditor({
  sessionId,
  title,
  fallbackTitle,
  canRename,
  onRename,
  variant = "header",
  className,
  hoverGroupClass,
  onEditingChange,
  editSignal,
}: SessionTitleEditorProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [inputValue, setInputValue] = useState(title);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const displayTitle = title.trim() || fallbackTitle;
  const isSidebar = variant === "sidebar";
  // Tailwind 需要完整静态类名才能生成 CSS，不能用 `${var}:opacity-100` 动态拼接。
  const editIconHoverClass =
    hoverGroupClass === "group-hover/recent-task"
      ? "group-hover/recent-task:opacity-100"
      : hoverGroupClass === "group-hover/menu-sub-item"
        ? "group-hover/menu-sub-item:opacity-100"
        : "group-hover/session-title:opacity-100";

  useEffect(() => {
    setIsEditing(false);
  }, [sessionId]);

  useEffect(() => {
    onEditingChange?.(isEditing);
  }, [isEditing, onEditingChange]);

  useEffect(() => {
    if (!isEditing) {
      setInputValue(title);
    }
  }, [isEditing, title]);

  useEffect(() => {
    if (!isEditing) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [isEditing]);

  const enterEditing = () => {
    if (!canRename || !sessionId || !onRename) return;
    setInputValue(title);
    setIsEditing(true);
  };

  const startEditing = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    enterEditing();
  };

  // 外部信号触发（侧边栏菜单「重命名」→ 行内编辑，取代弹窗）。
  useEffect(() => {
    if (editSignal && editSignal > 0) enterEditing();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editSignal]);

  const cancelEditing = () => {
    setInputValue(title);
    setIsEditing(false);
  };

  const saveEditing = async () => {
    if (!sessionId || !onRename || busy) return;
    const trimmed = inputValue.trim();
    if (!trimmed) {
      cancelEditing();
      return;
    }
    if (trimmed === title.trim()) {
      setIsEditing(false);
      return;
    }
    setBusy(true);
    try {
      await onRename(sessionId, trimmed);
      setIsEditing(false);
    } finally {
      setBusy(false);
    }
  };

  const headerInputWidthCh = (() => {
    const chars = [...inputValue];
    const fullWidth = chars.filter((char) => /[^\x00-\xff]/.test(char)).length;
    const halfWidth = chars.length - fullWidth;
    // `ch` 偏窄，中文等全角字符按 ~1.75ch/字估算。
    const estimated = Math.ceil(fullWidth * 1.75 + halfWidth * 0.55) + 4;
    return Math.min(Math.max(estimated, 16), PENDING_SESSION_TITLE_MAX_CHARS * 2);
  })();

  const inputClassName = isSidebar
    ? "h-[22px] w-full min-w-0 max-w-full rounded-[4px] border border-[var(--mw-brand)] bg-white px-1.5 text-[14px] leading-[22px] font-normal text-[var(--mw-gray-1)] outline-none focus:ring-1 focus:ring-[var(--mw-brand)] dark:bg-dls-canvas dark:text-dls-text"
    : "h-[26px] w-auto min-w-[140px] rounded-[4px] border border-[var(--mw-brand)] bg-white px-2 text-[14px] font-semibold text-[#1D2129] outline-none focus:ring-1 focus:ring-[var(--mw-brand)] dark:bg-dls-canvas dark:text-dls-text mac:titlebar-no-drag";

  if (isEditing) {
    return (
      <input
        ref={inputRef}
        type="text"
        value={inputValue}
        disabled={busy}
        onChange={(event) => setInputValue(event.currentTarget.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.nativeEvent.isComposing || event.key === "Process") return;
          if (event.key === "Enter") {
            event.preventDefault();
            void saveEditing();
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            cancelEditing();
          }
        }}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
        onBlur={() => {
          void saveEditing();
        }}
        style={
          !isSidebar
            ? { width: `${headerInputWidthCh}ch`, maxWidth: PENDING_SESSION_TITLE_MAX_WIDTH }
            : undefined
        }
        className={cn(inputClassName, className)}
        aria-label={t("session.rename_label")}
      />
    );
  }

  const titleClassName = isSidebar
    ? "block min-w-0 flex-1 truncate text-[14px] leading-[22px] text-[var(--mw-gray-1)] dark:text-dls-text"
    : "min-w-0 truncate text-[14px] font-semibold text-[#1D2129] dark:text-dls-text";

  return (
    <div
      className={cn(
        "group/session-title flex min-w-0 items-center gap-1",
        !isSidebar && "cursor-pointer mac:titlebar-no-drag",
        isSidebar && "flex-1",
        className,
      )}
    >
      {isSidebar ? (
        <SidebarTruncatedTitle text={displayTitle} className={titleClassName} />
      ) : (
        <h1 className={titleClassName} style={{ maxWidth: PENDING_SESSION_TITLE_MAX_WIDTH }}>
          {displayTitle}
        </h1>
      )}
      {canRename && sessionId && onRename && !isSidebar ? (
        <button
          type="button"
          onClick={startEditing}
          onMouseDown={(event) => event.stopPropagation()}
          className={cn(
            "flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--mw-gray-4)] opacity-0 transition-opacity hover:text-[var(--mw-brand)]",
            editIconHoverClass,
          )}
          aria-label={t("sidebar_actions.rename_session")}
        >
          <SessionTitleEditIcon className="size-[15px]" />
        </button>
      ) : null}
    </div>
  );
}
