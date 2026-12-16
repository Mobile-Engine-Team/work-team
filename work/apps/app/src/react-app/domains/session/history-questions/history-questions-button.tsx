/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { SessionHistoryGlyph } from "@/react-app/design-system/mw-glyphs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/i18n";
import type { UIMessage } from "ai";

/**
 * Format a timestamp for the history list.
 * - Today: "今天 HH:mm"
 * - Older: "YYYY年M月D日 HH:mm"
 */
function formatHistoryTime(ts: Date): string {
  const now = new Date();
  const sameDay =
    ts.getFullYear() === now.getFullYear() &&
    ts.getMonth() === now.getMonth() &&
    ts.getDate() === now.getDate();

  const hours = String(ts.getHours()).padStart(2, "0");
  const minutes = String(ts.getMinutes()).padStart(2, "0");
  const time = `${hours}:${minutes}`;

  if (sameDay) {
    return t("session.history_questions_time_today", { time });
  }

  return t("session.history_questions_time_full", {
    year: ts.getFullYear(),
    month: ts.getMonth() + 1,
    day: ts.getDate(),
    time,
  });
}

type OpenworkUIMessageMetadata = { opencode?: { created?: number } };

/**
 * 系统注入的前置提示词模式，这些不是用户真正输入的内容，需要过滤掉。
 * 包括：语言策略标签、skill 加载指令、以及其他 XML 标签包裹的系统指令。
 */
const SYSTEM_PROMPT_PATTERNS: RegExp[] = [
  // <mobilework-language-policy>...</mobilework-language-policy>
  /<mobilework-language-policy>[\s\S]*?<\/mobilework-language-policy>/g,
  // Load [skill xxx] and follow its instructions.
  /Load\s+\[skill\s+[^\]]+\]\s+and\s+follow\s+its\s+instructions\.?/gi,
  // 独立的 XML 标签（非移动端策略标签的兜底）
  /<[\w-]+>[\s\S]*?<\/[\w-]+>/g,
];

/** 去掉系统注入的前置提示词，只保留用户真正输入的内容。 */
function stripSystemPrompts(text: string): string {
  let cleaned = text;
  for (const pattern of SYSTEM_PROMPT_PATTERNS) {
    cleaned = cleaned.replace(pattern, "");
  }
  // 去掉首尾多余的空白和换行
  return cleaned.replace(/^\s+|\s+$/g, "");
}

/**
 * Extract the plain text from a user message's parts,
 * with system prompts stripped.
 */
function extractUserText(message: UIMessage): string {
  const raw = message.parts
    .filter((part) => part.type === "text")
    .map((part) => (part as { text: string }).text)
    .join(" ")
    .trim();

  return stripSystemPrompts(raw);
}

function getMessageTimestamp(message: UIMessage): Date {
  const meta = message.metadata as OpenworkUIMessageMetadata | undefined;
  const created = meta?.opencode?.created;
  if (typeof created === "number" && created > 0) {
    return new Date(created);
  }
  return new Date();
}

export interface HistoryQuestion {
  messageId: string;
  text: string;
  timestamp: Date;
}

export function HistoryQuestionsButton({
  messages,
  onSelectQuestion,
}: {
  messages: UIMessage[];
  /** 点击某条历史提问时触发，传入消息 ID 供父组件跳转。 */
  onSelectQuestion?: (messageId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);

  // Extract user questions, newest first
  const questions = useMemo<HistoryQuestion[]>(() => {
    return messages
      .filter((msg) => msg.role === "user")
      .map((msg) => ({
        messageId: msg.id,
        text: extractUserText(msg),
        timestamp: getMessageTimestamp(msg),
      }))
      .filter((q) => q.text.length > 0)
      .reverse(); // newest first
  }, [messages]);

  const toggle = useCallback(() => setOpen((prev) => !prev), []);
  const close = useCallback(() => setOpen(false), []);

  const handleSelect = useCallback(
    (messageId: string) => {
      close();
      onSelectQuestion?.(messageId);
    },
    [close, onSelectQuestion],
  );

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (event: MouseEvent) => {
      if (
        popupRef.current &&
        !popupRef.current.contains(event.target as Node) &&
        anchorRef.current &&
        !anchorRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    const id = window.setTimeout(
      () => document.addEventListener("click", handler),
      0,
    );
    return () => {
      window.clearTimeout(id);
      document.removeEventListener("click", handler);
    };
  }, [open]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [open]);

  return (
    <>
      
        <Tooltip>
          <TooltipTrigger
            render={(
              <button
                type="button"
                ref={anchorRef}
                onClick={toggle}
                className="inline-flex h-4 shrink-0 items-center justify-center gap-1 text-[var(--mw-gray-3)] transition-colors hover:text-[var(--mw-brand)] dark:text-dls-secondary dark:hover:text-dls-accent"
              >
                <SessionHistoryGlyph className="size-4" />
                <span className="hidden whitespace-nowrap text-xs lg:inline">{t("session.history_questions_title")}</span>
              </button>
            )}
          />
          <TooltipContent side="bottom" sideOffset={6} showArrow>
            {t("session.history_questions_title")}
          </TooltipContent>
        </Tooltip>

      {open && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={popupRef}
              className="fixed z-[60] flex w-80 flex-col overflow-hidden rounded-xl border border-dls-border bg-white shadow-xl dark:border-[color:var(--mw-divider)] dark:bg-[var(--mw-dropdown-surface)] dark:shadow-[0_0_10px_rgba(0,0,0,0.1)]"
              style={{
                top: anchorRef.current
                  ? anchorRef.current.getBoundingClientRect().bottom + 6
                  : 0,
                right: anchorRef.current
                  ? window.innerWidth - anchorRef.current.getBoundingClientRect().right
                  : 0,
              }}
            >
              {/* Header */}
              <div className="flex shrink-0 items-center justify-between px-4 py-3">
                <h3 className="text-sm font-semibold text-dls-text-primary">
                  {t("session.history_questions_title")}
                </h3>
                <button
                  type="button"
                  onClick={close}
                  className="rounded-md p-1 text-dls-text-secondary hover:bg-dls-hover"
                  aria-label={t("common.close")}
                >
                  <X className="size-4" />
                </button>
              </div>

              {/* Divider */}
              <div className="mx-4 h-px bg-dls-border dark:bg-[color:var(--mw-divider)]" />

              {/* Question list */}
              <div className="max-h-80 overflow-y-auto" data-testid="history-questions-list">
                {questions.length === 0 ? (
                  <div className="px-4 py-8 text-center text-sm text-dls-text-secondary" data-testid="history-questions-empty">
                    {t("session.history_questions_empty")}
                  </div>
                ) : (
                  <div className="py-1">
                    {questions.map((q) => (
                      <button
                        key={q.messageId}
                        type="button"
                        data-testid="history-questions-item"
                        className="w-full px-4 py-2.5 text-left transition-colors hover:bg-gray-2/60 dark:hover:bg-[var(--mw-dropdown-row-hover)]"
                        onClick={() => handleSelect(q.messageId)}
                      >
                        <div className="text-sm font-medium leading-snug text-dls-text-primary break-words">
                          {q.text}
                        </div>
                        <div className="mt-1 text-dls-text-secondary text-[12px] text-[var(--mw-gray-4)]">
                          {formatHistoryTime(q.timestamp)}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
