import * as React from "react"
import { ChevronDown, ChevronUp } from "lucide-react"
import { MarkdownBlock } from "@/components/markdown/markdown"
import { useMessageViewBoolean } from "./message-view-state"
import { t } from "@/i18n"

export type DeepThinkCardProps = {
  stateKey?: string
  text: string
  /** reasoning part 是否仍在流式输出：「深度思考中」vs「深度思考完成」。 */
  isStreaming: boolean
}

/**
 * AI 深度思考区块（对照「对话-工具调用-深度思考」高保真）：气泡内结构 ——
 * 顶部任务状态标题（任务执行中…/任务执行完成）、中部灰色深度思考卡（灯泡图标
 * + 折叠箭头，内容区展开后固定最大高度超出走滚动条）。
 */
export function DeepThinkCard({ text, isStreaming, stateKey = "reasoning" }: DeepThinkCardProps) {
  // 思考中默认展开，已完成默认折叠（减少历史消息视觉噪音）。
  const [open, setOpen] = useMessageViewBoolean(`${stateKey}:open`, isStreaming)
  const [wasStreaming, setWasStreaming] = useMessageViewBoolean(`${stateKey}:streaming`, isStreaming)
  const scrollRef = React.useRef<HTMLDivElement>(null)

  // 思考完成（isStreaming true→false）时自动折叠，与执行过程
  // 「running 展开 / finished 收起」的交互一致。用户手动展开不受干扰——
  // effect 只在 isStreaming 变化时触发，完成后不再覆盖用户操作。
  React.useEffect(() => {
    if (wasStreaming && !isStreaming) setOpen(false)
    setWasStreaming(isStreaming)
  }, [isStreaming, wasStreaming, setOpen, setWasStreaming])

  // 流式中钉底跟随增量；手动展开已完成内容时从顶部看起（勿滚到底）。
  React.useEffect(() => {
    const el = scrollRef.current
    if (!el || !open) return
    el.scrollTop = isStreaming ? el.scrollHeight : 0
  }, [text, isStreaming, open])

  return (
    <div className="w-full">
      <div>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="group flex w-full cursor-pointer items-center gap-1 text-start"
        >
          <span className="min-w-0 text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)] dark:text-[var(--mw-text-muted-dark)] transition-colors group-hover:text-[var(--mw-process-row-hover-text)] dark:group-hover:text-[var(--mw-process-row-hover-text)]">
            { t("session.deep_thinking_done")}
          </span>
          {/* 常规灰态隐藏箭头；hover / 展开后才显示（展开 ↑，收起 hover ↓）。 */}
          {open ? (
            <ChevronUp className="size-4 shrink-0 text-[var(--mw-gray-3)] opacity-100 transition-colors group-hover:text-[var(--mw-process-row-hover-text)] dark:text-[var(--mw-text-muted-dark)] dark:group-hover:text-[var(--mw-process-row-hover-text)]" />
          ) : (
            <ChevronDown className="size-4 shrink-0 text-[var(--mw-gray-3)] opacity-0 transition-opacity group-hover:opacity-100 group-hover:text-[var(--mw-process-row-hover-text)] dark:text-[var(--mw-text-muted-dark)] dark:group-hover:text-[var(--mw-process-row-hover-text)]" />
          )}
        </button>
        {open ? (
          <div
            ref={scrollRef}
            className="deep-think-body mt-2 max-h-[200px] overflow-y-auto border-l border-[var(--mw-gray-7)] py-1 pl-4 dark:border-[var(--mw-composer-inner)]"
          >
            <MarkdownBlock
              text={text}
              streaming={isStreaming}
              // 链接（<a>）用品牌蓝 var(--mw-brand)=#1890FF，仅覆盖深度思考卡内部。
              className="text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)] dark:text-[var(--mw-text-muted-dark)] [&_a]:text-[var(--mw-brand)] [&_a]:no-underline [&_a]:transition-colors [&_a:hover]:text-[var(--mw-brand)]"
            />
          </div>
        ) : null}
      </div>
    </div>
  )
}
