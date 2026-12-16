"use client"

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"
import {
  CheckCircle2,
  ChevronDown,
  Loader2,
  Settings,
  XCircle,
} from "lucide-react"
import { useState } from "react"
import type { DynamicToolUIPart, ToolUIPart } from "ai"

export type ToolPart = ToolUIPart | DynamicToolUIPart

export type ToolProps = {
  title?: string
  toolPart: ToolPart
  defaultOpen?: boolean
  className?: string
}

// 工具调用通用卡片 —— 迁移自旧版 jax-ui，重绘为 MobileWork 风格：
// dls 令牌 + 中文状态文案，与会话气泡内的子智能体卡片视觉统一。
const Tool = ({ title, toolPart, defaultOpen = false, className }: ToolProps) => {
  const [isOpen, setIsOpen] = useState(defaultOpen)

  const { state, input, toolCallId } = toolPart

  const getStateIcon = () => {
    switch (state) {
      case "input-streaming":
        return <Loader2 className="size-4 animate-spin text-[#0052D9]" />
      case "input-available":
        return <Settings className="size-4 text-amber-9" />
      case "output-available":
        return <CheckCircle2 className="size-4 text-green-9" />
      case "output-error":
        return <XCircle className="size-4 text-red-9" />
      default:
        return <Settings className="size-4 text-dls-secondary" />
    }
  }

  const getStateBadge = () => {
    const baseClasses = "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium"
    switch (state) {
      case "input-streaming":
        return <span className={cn(baseClasses, "bg-[#0052D9]/10 text-[#0052D9]")}>处理中</span>
      case "input-available":
        return <span className={cn(baseClasses, "bg-amber-3 text-amber-11")}>就绪</span>
      case "output-available":
        return <span className={cn(baseClasses, "bg-green-3 text-green-11")}>已完成</span>
      case "output-error":
        return <span className={cn(baseClasses, "bg-red-3 text-red-11")}>出错</span>
      default:
        return <span className={cn(baseClasses, "bg-dls-hover text-dls-secondary")}>等待</span>
    }
  }

  const formatValue = (value: unknown): string => {
    if (value === null) return "null"
    if (value === undefined) return "undefined"
    if (typeof value === "string") return value
    if (typeof value === "object") {
      return JSON.stringify(value, null, 2)
    }
    return String(value)
  }

  const toolName =
    toolPart.type === "dynamic-tool" ? toolPart.toolName : toolPart.type

  const hasInput = input !== null && input !== undefined
  const hasOutput = "output" in toolPart && toolPart.output !== undefined

  return (
    <div
      className={cn(
        "mt-2 overflow-hidden rounded-xl border border-dls-border bg-dls-surface",
        className
      )}
    >
      <Collapsible open={isOpen} onOpenChange={setIsOpen}>
        <CollapsibleTrigger
          className={cn(
            "flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-dls-canvas/60",
            isOpen && "border-b border-dls-border"
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            {getStateIcon()}
            <span className="truncate text-sm font-medium text-dls-text">
              {title || toolName}
            </span>
            {getStateBadge()}
          </div>
          <ChevronDown
            className={cn(
              "size-4 shrink-0 text-dls-secondary transition-transform",
              isOpen && "rotate-180"
            )}
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="space-y-3 p-3">
            {hasInput && (
              <div>
                <h4 className="mb-1.5 text-xs font-medium text-dls-secondary">输入</h4>
                <div className="rounded-lg border border-dls-border bg-dls-canvas p-2 font-mono text-xs text-dls-text">
                  <pre className="whitespace-pre-wrap wrap-break-word">
                    {formatValue(input)}
                  </pre>
                </div>
              </div>
            )}

            {hasOutput && (
              <div>
                <h4 className="mb-1.5 text-xs font-medium text-dls-secondary">输出</h4>
                <div className="max-h-60 overflow-auto rounded-lg border border-dls-border bg-dls-canvas p-2 font-mono text-xs text-dls-text">
                  <pre className="whitespace-pre-wrap wrap-break-word">
                    {formatValue(toolPart.output)}
                  </pre>
                </div>
              </div>
            )}

            {state === "output-error" && toolPart.errorText && (
              <div>
                <h4 className="mb-1.5 text-xs font-medium text-red-11">错误</h4>
                <div className="rounded-lg border border-red-5 bg-red-3/40 p-2 text-xs text-red-11">
                  {toolPart.errorText}
                </div>
              </div>
            )}

            {state === "input-streaming" && (
              <div className="text-xs text-dls-secondary">正在处理工具调用…</div>
            )}

            {toolCallId && (
              <div className="border-t border-dls-border pt-2 text-[11px] text-dls-secondary">
                <span className="font-mono">调用 ID：{toolCallId}</span>
              </div>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

export { Tool }
