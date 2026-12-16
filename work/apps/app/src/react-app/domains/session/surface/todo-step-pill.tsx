/** @jsxImportSource react */
import { memo, useLayoutEffect, useRef } from "react";
import { ChevronRight } from "lucide-react";

import type { TodoItem } from "@/app/types";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toggleWorkbenchTodos } from "@/react-app/domains/session/panel/workbench-store";

/**
 * 从 todo 列表计算「第 N 步 / 共 M 步」。
 * N = 正在执行的步骤（in_progress 索引+1）；无 in_progress 时取 completed+1（全部完成则 N=M）。
 * M = 有效步骤总数（排除空内容 / cancelled）。
 */
export function computeTodoStep(todos: TodoItem[]): { current: number; total: number } | null {
  const valid = todos.filter((t) => t.content.trim() && t.status !== "cancelled");
  if (valid.length === 0) return null;
  const inProgressIndex = valid.findIndex((t) => t.status === "in_progress");
  if (inProgressIndex >= 0) return { current: inProgressIndex + 1, total: valid.length };
  const completedCount = valid.filter((t) => t.status === "completed").length;
  return { current: Math.min(completedCount + 1, valid.length), total: valid.length };
}

/**
 * 「第 N 步 / 共 M 步」步骤条胶囊（对齐 MasterGo 设计稿 layer 947:25805）。
 * 点击 toggle 工作台代办面板（已开则关，已关则开）。
 * Hover 提示走共用 Tooltip（黑底白字、圆角、软阴影、箭头），不用原生 title。
 * onWidthChange 上报胶囊实测宽度，父组件据此决定步骤条放胶囊行同行还是上方。
 */
export const TodoStepPill = memo(function TodoStepPill({
  current,
  total,
  sessionId,
  onWidthChange,
}: {
  current: number;
  total: number;
  sessionId: string;
  onWidthChange?: (width: number) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !onWidthChange) return;
    const report = () => onWidthChange(el.scrollWidth);
    report();
    const observer = new ResizeObserver(report);
    observer.observe(el);
    return () => observer.disconnect();
  }, [onWidthChange]);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            ref={ref}
            type="button"
            onClick={() => toggleWorkbenchTodos(sessionId)}
            aria-label={`第 ${current} 步，共 ${total} 步，查看待办步骤`}
            className="flex h-[42px] shrink-0 items-center gap-2 rounded-full border border-[var(--mw-gray-7)] bg-white px-3 text-[12px] leading-5 shadow-[0px_10px_30px_0px_rgba(240,240,240,0.45)] transition-colors hover:border-[var(--mw-brand)]/40 hover:bg-[var(--mw-brand-bg)] dark:bg-transparent dark:shadow-[0px_10px_30px_0px_rgba(0,0,0,0.45)]"
          >
            <span className="text-[var(--mw-gray-3)] dark:text-[var(--mw-gray-2)]">
              第 <span className="text-[var(--mw-gray-1)] dark:text-[#fff]">{current}</span> 步 / 共{" "}
              <span className="text-[var(--mw-gray-1)] dark:text-[#fff]">{total}</span> 步
            </span>
            <ChevronRight className="size-3.5 text-[var(--mw-gray-3)]" />
          </button>
        }
      />
      <TooltipContent side="bottom" sideOffset={6} showArrow>
        查看待办步骤
      </TooltipContent>
    </Tooltip>
  );
});
