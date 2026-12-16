import * as React from "react"
import { motion } from "motion/react"
import { ChevronDown } from "lucide-react"
import { cn } from "@/lib/utils"
import { t } from "@/i18n"

/**
 * 按设计稿「AI消息生成过程及结果内容交互」重构的消息段组件。
 *
 * 设计稿结构（气泡内，从上到下）：
 *   1. 顶部状态行 —— 执行状态（执行中/已完成）+ 耗时 + 折叠箭头
 *   2. 执行过程   —— 工具调用 step（流式中展开，完成后收起）
 *   3. 结果正文   —— 由 MessageGroup 直接渲染最后一条 step 的 text
 *   4. 执行产物   —— 文件行（完整列表展示）
 *
 * 本文件导出两个组件：
 *   - ProcessSection     顶部状态行 + 可折叠的执行过程内容
 *   - DeliverableSection 产物区（文件行列表）
 *
 * 与旧版三段式（process/result/deliverable 段徽标+描边条）的区别：
 *   - 去掉段徽标和顶侧描边条，改为顶部统一状态行
 *   - 执行过程折叠控件移到状态行右侧箭头
 *   - 产物区扁平列表完整展示所有产物，不用徽标角标
 */

/** 执行状态：流式中 / 已完成 / 报错。错误来自同组的权威错误卡片。 */
export type RunStatus = "running" | "finished" | "failed" | "stopped"

export function messageGroupRunStatus(isStreaming: boolean, hasGroupError: boolean, intervened = false): RunStatus {
  if (isStreaming) return "running"
  if (intervened) return "stopped"
  return hasGroupError ? "failed" : "finished"
}

/**
 * ProcessSection 执行过程是否折叠：有过程、非 running、用户未展开。
 * 折叠态下状态行不留下边距（结果正文贴合状态行）；结果正文的
 * mt-4 也仅在此态出现（message-list.tsx 共用本判定，避免与状态行
 * mb-[16px] 叠加出 32px 间距）。
 */
export function isProcessSectionCollapsed(hasSteps: boolean, running: boolean, open: boolean): boolean {
  return hasSteps && !(running || open)
}

// ─── ProcessSection ────────────────────────────────────────────────

export interface ProcessSectionProps {
  /** 自动压缩后的续接沿用原任务头部，过程直接展开。 */
  continuation?: boolean
  /** 执行状态：running / finished / failed。 */
  status: RunStatus
  /** 耗时文案，如 "1m19s" / "23s"；null 时不显示耗时部分。 */
  durationLabel: string | null
  /** 执行过程是否有内容（工具调用 step）；无内容时不渲染折叠箭头。 */
  hasSteps: boolean
  /** 执行过程展开态。running 时上游应强制传 true（过程执行中不收起）。 */
  open: boolean
  onOpenChange: (next: boolean) => void
  children: React.ReactNode
}

/**
 * 顶部状态行 + 可折叠执行过程。
 *
 * 折叠规则（用户确认）：
 *   - running：强制展开，折叠箭头不响应点击（执行过程中不收起）
 *   - finished：默认收起，点击箭头展开查看工具调用细节
 *
 * 状态行始终显示（即便 hasSteps=false，也要显示「已完成」状态作为气泡顶部元信息）。
 */
export function ProcessSection({
  continuation = false,
  status,
  durationLabel,
  hasSteps,
  open,
  onOpenChange,
  children,
}: ProcessSectionProps) {
  const running = status === "running"
  // running 时强制展开，折叠按钮不响应
  const effectiveOpen = running ? true : open
  const canToggle = hasSteps && !running
  const collapsed = isProcessSectionCollapsed(hasSteps, running, open)

  const handleToggle = () => {
    if (!canToggle) return
    onOpenChange(!effectiveOpen)
  }

  if (continuation) {
    return hasSteps ? <div className="w-full space-y-3">{children}</div> : null
  }

  return (
    <div className="w-full">
      {/* 顶部状态行：文案 + 耗时 + 折叠箭头（紧挨文本右侧）。
          执行过程折叠时不需要下边距（正文与状态行贴合）；展开态保留
          16px 与过程内容的间距，无执行过程时也保持 16px。 */}
      <div className={cn("group flex items-center gap-1 mt-2", collapsed ? "" : "mb-[16px]")}>
        <span className="text-[13px] leading-none text-[var(--mw-gray-3)] dark:text-[var(--mw-text-muted-dark)] dark:group-hover:text-[var(--mw-process-row-hover-text)]">
          {running ? t("session_status.running") : status === "stopped" ? t("session.usage_status_stopped") : status === "failed" ? t("session_status.error") : t("session_status.done")}
        </span>
        {durationLabel ? (
          <span className="text-[13px] leading-none text-[var(--mw-gray-3)] dark:text-[var(--mw-text-muted-dark)] dark:group-hover:text-[var(--mw-process-row-hover-text)]">
            {running ? "" : " · "}{durationLabel}
          </span>
        ) : null}

        {hasSteps ? (
          <button
            type="button"
            onClick={handleToggle}
            disabled={!canToggle}
            aria-expanded={effectiveOpen}
            aria-label={effectiveOpen ? t("session.process_collapse") : t("session.process_expand")}
            className={cn(
              "flex items-center gap-1 rounded-md p-0.5 transition-colors",
              canToggle
                ? "text-[var(--mw-gray-3)] dark:text-[var(--mw-text-muted-dark)] hover:text-[var(--mw-gray-2)] dark:hover:text-[var(--mw-process-row-hover-text)] dark:group-hover:text-[var(--mw-process-row-hover-text)]"
                : "cursor-not-allowed text-[var(--mw-gray-3)] dark:text-[var(--mw-text-muted-dark)]/60",
            )}
          >
            <ChevronDown
              className={cn(
                "size-3.5 shrink-0 transition-transform",
                effectiveOpen ? "rotate-180" : "rotate-0",
              )}
            />
          </button>
        ) : null}
      </div>

      {/* 执行过程内容：高度动画（无 AnimatePresence，避免挂载/卸载开销 +
          双层 layout 动画冲突）。opacity 延迟避免白块：收起先淡出再收缩，
          展开先撑高再淡入。 */}
      {hasSteps ? (
        <motion.div
          initial={false}
          animate={{
            height: effectiveOpen ? "auto" : 0,
            opacity: effectiveOpen ? 1 : 0,
          }}
          transition={{
            height: { type: "spring", bounce: 0, duration: 0.18 },
            opacity: { duration: 0.1, delay: effectiveOpen ? 0.06 : 0 },
          }}
          className="overflow-hidden"
          style={{ pointerEvents: effectiveOpen ? "auto" : "none" }}
        >
          {/* 步骤堆叠：首步紧贴状态行不加顶距；后续步骤的首个工具折叠条 /
              深度思考卡（first-block-gap 标记）补 8px，修复跨步骤相邻时的 0 间距。 */}
          <div className="space-y-3 [&>*:not(:first-child)_.first-block-gap:first-child]:mt-2">{children}</div>
        </motion.div>
      ) : null}
    </div>
  )
}

// ─── DeliverableSection ────────────────────────────────────────────

export interface DeliverableSectionProps {
  /** 产物行列表（完整展示所有产物）。 */
  children: React.ReactNode
}

/**
 * 执行产物区：扁平文件行完整列表展示。
 */
export function DeliverableSection({
  children,
}: DeliverableSectionProps) {
  return (
    <div className="w-full space-y-[16px]">
      {children}
    </div>
  )
}
