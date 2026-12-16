import * as React from "react";
import type { UIMessage } from "ai";
import { Box } from "lucide-react";
import { t } from "@/i18n";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatCompletionTime, readCompletionDetails } from "@/react-app/domains/session/usage/completion-details";

// 所有历史消息共用一个跨日时钟；最后一个订阅卸载时清理，不为每条消息建定时器。
const listeners = new Set<() => void>();
let today = Date.now();
let timer: ReturnType<typeof setTimeout> | undefined;
function refreshDay() {
  today = Date.now();
  for (const listener of listeners) listener();
  if (timer !== undefined) clearTimeout(timer);
  const now = new Date(today);
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  timer = setTimeout(refreshDay, Math.max(1, midnight - today));
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    refreshDay();
    window.addEventListener("focus", refreshDay);
    document.addEventListener("visibilitychange", refreshDay);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearTimeout(timer);
      timer = undefined;
      window.removeEventListener("focus", refreshDay);
      document.removeEventListener("visibilitychange", refreshDay);
    }
  };
}
const snapshot = () => today;

export function MessageCompletionDetails({ messages, running = false }: { messages: readonly UIMessage[]; running?: boolean }) {
  const now = React.useSyncExternalStore(subscribe, snapshot, snapshot);
  const details = readCompletionDetails(messages);
  if (running) return null;
  const completionTime = formatCompletionTime(details.completed, now);
  return (
    <span className="inline-flex min-w-0 flex-1 items-center gap-2 text-xs leading-5 text-[color:var(--mw-gray-3)] dark:text-[var(--mw-text-muted-dark)]">
      <span aria-hidden="true" className="h-[13px] w-px shrink-0 bg-[color:var(--mw-gray-7)]" />
      <Tooltip>
        <TooltipTrigger render={<span aria-label={t("session.completion_model")} className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap"><Box aria-hidden="true" className="size-3.5 shrink-0" /><span>{details.model}</span></span>} />
        <TooltipContent side="top" sideOffset={6} showArrow className="break-all">
          {details.model}
        </TooltipContent>
      </Tooltip>
      <span aria-hidden="true" className="h-[13px] w-px shrink-0 bg-[color:var(--mw-gray-7)]" />
      <Tooltip>
        <TooltipTrigger
          render={
            <span aria-label={t("session.completion_time")} className="min-w-0 truncate select-none">
              {completionTime}
            </span>
          }
        />
        <TooltipContent side="top" sideOffset={6} showArrow>
          {completionTime}
        </TooltipContent>
      </Tooltip>
    </span>
  );
}
