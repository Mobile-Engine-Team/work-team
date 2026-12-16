"use memo";

import * as React from "react"
import { FailureCardPortal, FailureCardPortalProvider } from "./failure-card-portal"
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  ExternalLink,
  FileIcon,
  Globe,
  HelpCircle,
  Loader2,
  Paperclip,
  Reply,
  X,
} from "lucide-react"
import {
  ToolCodeAnalyze,
  ToolCodeSearch,
  ToolCreateExpert,
  ToolCustom,
  ToolEditCode,
  ToolFetchWeb,
  ToolFileMatch,
  ToolLoadSkill,
  ToolReadFile,
  ToolRunCommand,
  ToolWebSearch,
  ToolWriteFile,
} from "@/components/chat/tool-call-icons"
import { CircleAlertIcon } from "@/components/design-icons"
import { LoadingTip } from "@/components/chat/loading-tip"
import { MessageFeedbackActions } from "@/react-app/domains/session/chat/message-feedback"
import { PermissionNoticeRow } from "@/react-app/domains/session/permission-notice-row"
import {
  MESSAGE_ACTION_HIT_CLASS,
  MessageActionCopyIcon,
  MessageActionMoreIcon,
  MessageActionUndoIcon,
} from "@/react-app/domains/session/chat/message-action-icons"
import {
  AnimatePresence,
  LayoutGroup,
  motion,
} from "motion/react"
import { PaperGrainGradient } from "@openwork/ui/react"
import {
  DynamicToolUIPart,
  isFileUIPart,
  ToolUIPart,
  type FileUIPart,
  type UIMessage,
} from "ai"
import type { SessionStatus } from "@opencode-ai/sdk/v2/client"
import { toast } from "@/components/ui/sonner"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { IssueFeedbackDialog } from "@/react-app/domains/settings/mobilework/components/issue-feedback-dialog"
import { deriveMessageTurn } from "./derive-message-turn"
import { SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX } from "@/app/types"
import { ApplyPatchTool } from "@/components/tools/apply-patch"
import { BashTool } from "@/components/tools/bash"
import { EditTool } from "@/components/tools/edit"
import { ReadFileTool, WriteFileTool } from "@/components/tools/file"
import { GlobTool } from "@/components/tools/glob"
import { GrepTool } from "@/components/tools/grep"
import { LspTool } from "@/components/tools/lsp"
import { QuestionTool } from "@/components/tools/question"
import { SkillTool } from "@/components/tools/skill"
import { WebfetchTool } from "@/components/tools/webfetch"
import { WebsearchTool } from "@/components/tools/websearch"
import { useMessageList, useOptionalMessageList, useSessionErrorMessage, useSessionErrorPresentation } from "@/components/chat/message-list-provider"
import { buildMobileWorkErrorDiagnosticReport } from "@/react-app/domains/shared/errors/mobilework-error-diagnostics"
import { abbreviateStoragePath, collectDirTargetValues, resolveStorageTooltipPath } from "@/components/chat/artifact-storage-path"
import { DeepThinkCard } from "@/components/chat/deep-think-card"
import { TaskSuggestions } from "@/components/chat/task-suggestions"
import { FileTypeIcon } from "@/components/chat/file-type-icons"
import { useMessageSelectionMenu } from "@/components/chat/message-selection-menu"
import { selectStepGroupOpen, useSessionStepDisclosureStore } from "@/react-app/domains/session/surface/step-disclosure-store"
import { stripSessionLanguageUserPromptPrefix } from "@/react-app/domains/session/sync/language-system-prompt"
import { streamingToolInputCharsOf, streamingToolInputOf, streamingToolInputPrefixOf } from "@/react-app/domains/session/sync/tool-input-placeholders"
import { isSubagentToolName } from "@/react-app/domains/session/subagent/subagent-tool-name"
import {
  buildUserSkillPromptDisplayParts,
  skillToolDisplayName,
  skillToolSummaryTitle,
} from "@/react-app/domains/shared/skill-display-names"
import { MobileWorkErrorDisplay } from "@/react-app/domains/shared/errors/mobilework-error-display"
import { NetworkFailureCard } from "@/react-app/domains/session/chat/network-failure-card"
import {
  SessionFailureCard,
  SessionFailureText,
  type SessionFailureVariant,
} from "@/react-app/domains/session/chat/session-failure-card"
import {
  parseSessionFailureMetadata,
  type SessionFailureMetadata,
} from "@/react-app/domains/session/sync/usechat-adapter"
import {
  planSessionFailureSlot,
  resolveSessionFailure,
  type SessionFailureRecord,
} from "@/react-app/domains/session/errors/session-failure"
import {
  dismissSessionFailureCard,
  selectSessionFailureCardDismissed,
  sessionFailureCardKey,
  useSessionFailureCardDismissalStore,
} from "@/react-app/domains/session/status/session-failure-card-dismissal-store"
import {
  isRetryNetworkUnreachableError,
  parseMobileWorkErrorMetadata,
  resolveMobileWorkError,
  resolveSessionRetryNetworkGatePresentation,
  type MobileWorkError,
} from "@/react-app/domains/shared/errors/mobilework-error"
import {
  ATTACHMENT_FILE_TOKEN_SOURCE,
  attachmentFileName,
  attachmentFileTokenPath,
  stripUserMessageMachineText,
} from "@/react-app/domains/session/sync/prompt-attachment-parts"
import { AI_MESSAGE_AVATAR_DARK_SRC, AI_MESSAGE_AVATAR_SRC, PRODUCT_NAME } from "@/react-app/shell/brand"
import { getResolvedThemeMode, subscribeToTheme } from "@/app/theme"
import { getSessionExpertBinding } from "@/react-app/domains/experts/expert-manager-session"
import {
  getSessionActivityStatusLabel,
  useSessionActivityStore,
  type SessionActivityStatus,
} from "@/react-app/domains/session/status/session-activity-store"
import {
  DescriptiveButtonContent,
  DescriptiveButtonDescription,
  DescriptiveButtonIcon,
  DescriptiveButtonTitle,
} from "@/components/descriptive-button"
import { Button } from "@/components/ui/button"
import { SEARCH_HIGHLIGHT_MARK_ATTR } from "@/components/markdown/text-highlights"
import {
  Message,
  MessageAction,
  MessageActions,
  MessageContent,
} from "@/components/ui/message"
import {
  Steps,
  StepsContent,
} from "@/components/ui/steps"
import { Tool } from "@/components/ui/tool"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu"
import { t } from "@/i18n"
import { isAbortErrorText } from "@/react-app/domains/session/sync/usechat-adapter"
import { SESSION_RETRY_BUTTON_ATTEMPT_THRESHOLD } from "@/react-app/domains/session/sync/retry-policy"
import {
  isApplyPatchToolPart,
  isBashToolPart,
  isCreateSubagentToolPart,
  isEditToolPart,
  isGlobToolPart,
  isGrepToolPart,
  isLspToolPart,
  isQuestionToolPart,
  isReadToolPart,
  isResultFileToolPart,
  resultFileInputPaths,
  isResultUrlToolPart,
  isSkillToolPart,
  isWebFetchToolPart,
  isWebSearchToolPart,
  isWriteToolPart,
  isSeedanceExpertCardToolPart,
  isSeedanceLifecycleToolPart,
  isSeedanceResultToolPart,
  isSeedanceFailedToolPart,
  isSeedanceStatusToolPart,
  isExpertProposeChangeToolPart,
  type ResultFileToolPart,
  type ResultUrlToolPart,
} from "@/lib/build-in-tools"
import { AUTOMATION_CREATE_TOOL } from "@openwork/types/automation-creation"
import { parseAutomationReceipt } from "@/react-app/domains/automation/automation-result"
import { AutomationResultCard } from "./automation-result-card"
import { ExpertProposalCard } from "./expert-proposal-card"
import {
  SeedanceExpertTeamCard,
  SeedanceLifecycleCard,
  SeedanceResultCard,
  SeedanceFailedCard,
  SeedanceStatusCard,
} from "./seedance-cards"
import type { ThreadStatus } from "@/lib/messages"
import { parseFilename, truncateText } from "@/components/tools/path"
import { cn } from "@/lib/utils"
import { PLAN_TOOL_DISPLAY_LABELS } from "@/lib/plan-tool-display"
import { CompactionProgress, CompactionDivider } from "./compaction-feedback"
import { getCompactionProgressReason, getCompactionGroupPresentation, createMessageGrouper, isCompactionSummaryMessage, isCompactionMarker, isMessageGroup, getLastTextPart, getAssistantRenderGroups, getFileTitle, isImageFilePart, isMafNoticeMessage, isSessionErrorMessage, resolveGroupRunStatus, type UIMessageWithIndex, type AssistantRenderGroup, getMessagesText } from "./utils"
import { VirtualMessageList } from "./virtual-message-list"
import { useMessageViewBoolean } from "./message-view-state"
import { classifyMessageSegments, type DeliverableRow, type ClassifiedGroup } from "./segment-classifier"
import { ProcessSection, DeliverableSection, messageGroupRunStatus, isProcessSectionCollapsed, type RunStatus } from "./message-segment"
import { MessageCompletionDetails } from "./message-completion-details"
import { MessageUsageStats } from "./message-usage-stats"
import { formatTokensPerSecond, readRunElapsedMs, readRunGeneration } from "@/react-app/domains/session/usage/token-usage"
import { isFailedTurnOutcome, isInnerRound, readTurnMsgIds, readTurnProviderIds, useInnerProviderIds, useTurnPointUsage } from "@/react-app/domains/session/usage/turn-points"
import { loadSessionAbortMark, selectSessionAbortMark, useAbortMarkStore } from "@/react-app/domains/session/status/abort-mark-store"
import { opencodeMessageFacts } from "@/react-app/domains/session/sync/opencode-message-metadata"
import { openWorkbenchFilePreview, openWorkbenchTool, openWorkbenchUrlPreview } from "@/react-app/domains/session/panel/workbench-store"
import { classifyFilePreview, fileNameFromUrl, fileTypeLabel, isAbsoluteHttpUrl, resultFilePreviewUrl } from "@/react-app/domains/session/artifacts/file-preview"
import { resolveCollectibleTargetByPath, fileTargetFromCatalogPath, type OpenTarget } from "@/react-app/domains/session/artifacts/open-target"
import { normalizeFileUri } from "@/react-app/domains/session/sync/prompt-file-parts"
import { deriveArtifactMenuState } from "@/react-app/domains/session/artifacts/artifact-actions"
import { ArtifactContextMenuContent } from "@/react-app/domains/session/artifacts/artifact-context-menu"
import { useOpenTargets } from "@/lib/target-provider"
import { useQuery } from "@tanstack/react-query"
import type { ReportQaStatus } from "@openwork/types/reporting"
import { formatBytes } from "@/app/utils"
import { resolveSessionDirectory } from "@/app/lib/session-directory-registry"

interface ToolMessageProps {
  part: ToolUIPart | DynamicToolUIPart
}

/** 折叠/展开一长串工具调用的开关条。 */
function ToolsCollapseToggle({
  expanded,
  latest,
  onToggle,
}: {
  expanded: boolean
  latest: { icon: React.ReactNode; title: React.ReactNode } | null
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="group flex w-fit w-full items-center gap-1.5 rounded-lg text-xs text-dls-secondary transition-colors hover:text-dls-text dark:hover:text-[var(--mw-process-row-hover-text)]"
    >
      <span className="flex min-w-0 max-w-[50%] items-center gap-1.5 text-[16px] text-[var(--mw-gray-3)] transition-colors group-hover:text-[var(--mw-process-row-hover-text)] dark:text-[var(--mw-text-muted-dark)] dark:group-hover:text-[var(--mw-process-row-hover-text)]">
        <span className="flex size-[13px] shrink-0 items-center justify-center">
          {latest?.icon}
        </span>
        <span className="truncate font-normal text-[14px]">
          {latest?.title ?? "工具调用"}
        </span>
      </span>
      {/* 常规灰态隐藏箭头；hover / 展开后才显示（展开 ↑，收起 hover ↓）。 */}
      {expanded ? (
        <ChevronUp className="size-4 shrink-0 text-[var(--mw-gray-4)] opacity-100" />
      ) : (
        <ChevronDown className="size-4 shrink-0 text-[var(--mw-gray-4)] opacity-0 transition-opacity group-hover:opacity-100" />
      )}
    </button>
  )
}

/**
 * 行内「在工作台查看详情」箭头按钮 —— 作为卡片同一行的末尾元素常显，点击在
 * 右栏「工作台」打开对应详情（迁移自 jax-ui 的工作台行为）。
 */
function WorkbenchArrowButton({ onOpen, label }: { onOpen: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      title={label}
      aria-label={label}
      className="flex size-[14px] shrink-0 items-center justify-center rounded text-[var(--mw-gray-3)] transition-colors hover:bg-dls-hover hover:text-[var(--mw-gray-4)]"
    >
      <ChevronRight className="size-4 shrink-0 text-[var(--mw-gray-4)]" />
    </button>
  )
}

/**
 * 交付文件行的主显示名决策（导出供测试）：交付卡的可见名必须锚定磁盘上的
 * 真实文件名，agent 自拟的 title/label 仅在路径缺失取不到文件名时兜底。
 */
export function resultFileDisplayName(path: string, displayName?: string): string {
  const fileName = path ? fileNameFromUrl(path) : ""
  return fileName || displayName?.trim() || "结果文件"
}

/**
 * 单个交付文件行：图标 + 名称 + 右侧箭头。点击卡片背景或箭头都在右侧工作台
 * 打开该文件（图片/视频/PDF/Office 等）。支持 http(s) URL 和同源 public
 * 路径；普通本地工作区路径仍走已解析的 OpenTarget。
 *
 * `variant`：`card` 为独立浮卡（单文件场景）；`row` 为分组卡内的列表项
 * （多文件场景，去掉外边框、用 hover 高亮以读作列表）。
 *
 * hover 显示文件存储路径的 Tooltip：解析顺序见 artifact-storage-path.ts 的
 * resolveStorageTooltipPath（原值 → 带目录的已解析目标 → 会话目录拼接）；
 * 超长按 abbreviateStoragePath 逐级省略父目录，≤100 字符。
 */
function ResultFileRow({
  path,
  displayName,
  variant = "card",
}: {
  path: string
  displayName?: string
  variant?: "card" | "row"
}) {
  const { openTargets, onOpenTarget } = useOpenTargets()
  const {
    workspaceId,
    sessionId,
    workbenchSessionId,
    onQuoteFile,
    onQuoteFileMatched,
    onRevealArtifact,
    onSaveArtifactAs,
    onQuoteUrl,
    onResolveArtifactAbsolutePath,
  } = useMessageList()
  const previewUrl = resultFilePreviewUrl(path)
  const fileName = path ? fileNameFromUrl(path) : ""
  const name = resultFileDisplayName(path, displayName)
  const kind = previewUrl ? classifyFilePreview(previewUrl) : classifyFilePreview(fileName)

  // 本地工作区路径（非直链/非 public 路径）：在工作台已解析的产物目标里按路径
  // 匹配，命中且可收集（exists 为真且类型可预览）时复用 onOpenTarget 走本地
  // 预览通道。agent 直接调用 result_file 时常报**绝对路径**，而已解析目标是 server
  // 归一后的**相对路径**，故用 matchFileTargetByPath 做精确 → 后缀 → basename 兜底。
  const localTarget: OpenTarget | null = React.useMemo(() => {
    if (previewUrl || !path) return null
    return resolveCollectibleTargetByPath(path, openTargets) ?? null
  }, [openTargets, path, previewUrl])

  // 兜底：绝对路径或尚未被 deriveOpenTargets 扫描到的文件，直接按路径构造
  // OpenTarget 尝试打开（与 UserFileCard 的兜底策略一致）。
  const fallbackTarget: OpenTarget | null = React.useMemo(() => {
    if (previewUrl || localTarget || !path) return null
    if (kind === "other") return null
    return fileTargetFromCatalogPath(path)
  }, [previewUrl, localTarget, path, kind])

  const canPreview = previewUrl !== null || localTarget !== null || fallbackTarget !== null
  const handlePreview = () => {
    if (previewUrl) {
      openWorkbenchFilePreview(workbenchSessionId, { url: previewUrl, name })
      return
    }
    if (localTarget) {
      onOpenTarget?.(localTarget)
      return
    }
    if (fallbackTarget) onOpenTarget?.(fallbackTarget)
  }

  // 右键菜单：reveal/saveAs/quote 的能力位来自 MessageListProvider 桥是否注入
  // （session-surface 场景注入，未注入时 → 菜单项置灰）。工作区
  // 路径优先用服务端归一后的 localTarget.value（agent 可能上报绝对路径）。
  // quote 统一走 onQuoteFileMatched：引用值与输入框 @ 引用同源（引擎文件列表
  // 匹配），不区分是否命中 localTarget——裸文件名刮取形态/绝对路径直接引用
  // 会在发送后暴雷 File not found。
  const menuState = deriveArtifactMenuState({
    kind: previewUrl ? "url" : "file",
    canPreview,
    canReveal: Boolean(onRevealArtifact) && !previewUrl,
    canSaveAs: Boolean(onSaveArtifactAs),
    canQuote: previewUrl ? Boolean(onQuoteUrl) : Boolean(onQuoteFileMatched),
  })
  const workspacePath = localTarget?.value ?? path
  const handleRevealInFolder = () => {
    if (!previewUrl && path) onRevealArtifact?.(workspacePath, sessionId)
  }
  const handleSaveAs = () => {
    if (!onSaveArtifactAs || !path) return
    if (previewUrl) {
      onSaveArtifactAs({ kind: "url", url: previewUrl, name }, sessionId)
      return
    }
    onSaveArtifactAs({ kind: "file", path: workspacePath, name }, sessionId)
  }
  const handleQuote = () => {
    if (previewUrl) {
      onQuoteUrl?.(previewUrl)
      return
    }
    if (path) onQuoteFileMatched?.(path, sessionId)
  }

  // Tooltip 展示的存储路径：解析顺序见 resolveStorageTooltipPath；带目录的
  // 命中候选收集逻辑在 collectDirTargetValues（artifact-storage-path.ts）。
  const storageTooltipPath = React.useMemo(
    () =>
      resolveStorageTooltipPath({
        path,
        dirTargetValues: collectDirTargetValues(openTargets, path),
        sessionDirectory: resolveSessionDirectory(workspaceId, sessionId),
      }),
    [openTargets, path, workspaceId, sessionId],
  )

  // Tooltip 的绝对路径：hover 打开时经服务端解析（与「打开所在文件夹」同一
  // 解析通道 + 进程内缓存），解析完成前先展示上面的兑底值，完成后替换为
  // 绝对路径；失败静默保持兑底，不影响任何点击/右键行为。
  const [resolvedAbsolutePath, setResolvedAbsolutePath] = React.useState<string | null>(null)
  const absolutePathRequested = React.useRef(false)
  const handleTooltipOpenChange = React.useCallback(
    (open: boolean) => {
      if (!open || previewUrl || absolutePathRequested.current || !onResolveArtifactAbsolutePath) return
      absolutePathRequested.current = true
      void onResolveArtifactAbsolutePath(path, sessionId).then((resolved) => {
        if (resolved) {
          setResolvedAbsolutePath(resolved)
        } else {
          // 解析失败时复位守卫：缓存层「失败不缓存，下次 hover 重试」，若保留
          // 一次性置位，重试承诺会在唯一 UI 链路上被堵死。
          absolutePathRequested.current = false
        }
      })
    },
    [onResolveArtifactAbsolutePath, path, previewUrl, sessionId],
  )

  const rowContent = (
    <>
      <span className="flex size-9 shrink-0 items-center justify-center">
        <FileTypeIcon fileName={fileName || name} className="size-6 shrink-0" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-dls-text">{name}</div>
      </div>
      {canPreview ? (
        <span
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-[var(--mw-gray-3)]"
        >
          <ArrowRight className="size-3.5" />
        </span>
      ) : null}
    </>
  )
   const rowClassName = cn(
    "flex items-center gap-3 bg-[var(--mw-gray-9)] dark:bg-[var(--mw-home-page)]",
    variant === "card"
      ? "rounded-xl border border-dls-border bg-white px-3 py-2.5 dark:bg-dls-canvas"
      : "rounded-lg px-2 py-1 transition-colors hover:bg-dls-hover flex-[0_0_calc(50%_-_12px)]",
    canPreview && "cursor-pointer",
  )

  // 无路径的兜底卡不挂 Tooltip。有路径时行元素本身作为 TooltipTrigger 的
  // render 元素（保留布局盒供浮层定位锚定——若包一层 display:contents，
  // 定位器取不到包围盒，浮层会飘到视口左上角）。右键菜单经
  // ContextMenuTrigger render 透传挂在同一行元素上（Base UI 组合模式）。
  if (!path) {
    return (
      <div onClick={canPreview ? handlePreview : undefined} className={rowClassName}>
        {rowContent}
      </div>
    )
  }

  return (
    <ContextMenu>
      <Tooltip onOpenChange={handleTooltipOpenChange}>
        <TooltipTrigger
          render={
            <ContextMenuTrigger
              render={
                <div onClick={canPreview ? handlePreview : undefined} className={rowClassName} />
              }
            />
          }
        >
          {rowContent}
        </TooltipTrigger>
        <TooltipContent className="max-w-none whitespace-nowrap rounded-[4px] text-pretty shadow-[0_0_12px_rgba(0,0,0,0.12)]">
          {abbreviateStoragePath(resolvedAbsolutePath ?? storageTooltipPath)}
        </TooltipContent>
      </Tooltip>
      <ArtifactContextMenuContent
        state={menuState}
        onOpen={handlePreview}
        onReveal={handleRevealInFolder}
        onSaveAs={handleSaveAs}
        onQuote={handleQuote}
      />
    </ContextMenu>
  )
}

/**
 * `result_file` 交付物卡片：不内联渲染文件本身，只给出名称 + 「预览」按钮。
 *
 * 兼容两种工具入参形态：
 * - 单文件：`output_path`（string）+ `title` —— 渲染一张独立浮卡。
 * - 多文件：`output_paths`（string[]）+ `label` —— 渲染分组卡，每个文件一行、
 *   各自带「预览」按钮。
 *
 * 可见名严格使用真实文件名（见 {@link resultFileDisplayName}）：agent 自拟的
 * `title`/`label` 不再作为可见标题 —— 同类任务下模型的概括性措辞会撞名，
 * 而磁盘文件各不相同，曾导致多张交付卡显示同名却指向不同文件。模型标题
 * 仅保留在分组卡容器的 hover `title` 上。
 */
function ResultFileTool({ part }: { part: ResultFileToolPart }) {
  const paths = resultFileInputPaths(part.input)

  if (paths.length === 0) {
    return <ResultFileRow path="" displayName={part.input.title} variant="card" />
  }

  if (paths.length === 1 && !part.input.output_paths && !part.input.paths) {
    return <ResultFileRow path={paths[0]!} displayName={part.input.title} variant="card" />
  }

  const modelLabel = part.input.label?.trim() || part.input.title?.trim() || ""

  return (
    <div
      className="rounded-xl border border-dls-border bg-white p-3 dark:bg-dls-canvas"
      title={modelLabel}
    >
      <div className="flex flex-col gap-[16px]">
        {paths.map((p) => (
          <ResultFileRow key={p} path={p} variant="row" />
        ))}
      </div>
    </div>
  )
}

/**
 * `result_url` 交付物卡片：展示链接 + 右侧「打开」按钮；点击在右侧工作台用
 * iframe 打开该网页。
 */
function ResultUrlTool({ part }: { part: ResultUrlToolPart }) {
  const { workbenchSessionId } = useMessageList()
  const url = part.input.output_url?.trim() ?? ""
  const canOpen = isAbsoluteHttpUrl(url)
  const name = part.input.title?.trim() || url || "链接"

  return (
    <div className="flex items-center gap-3 rounded-xl border border-dls-border bg-white px-3 py-2.5 dark:bg-dls-canvas">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-sky-3 text-sky-11">
        <Globe className="size-5" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-dls-text" title={name}>{name}</div>
        <div className="truncate text-xs text-dls-secondary" title={url}>{url || "链接"}</div>
      </div>
      {canOpen ? (
        <button
          type="button"
          onClick={() => openWorkbenchUrlPreview(workbenchSessionId, { url, name })}
          title="在工作台打开"
          className="flex shrink-0 items-center gap-1 rounded-lg border border-[#0052D9]/30 bg-[#0052D9]/[0.06] px-2.5 py-1.5 text-xs font-medium text-[#0052D9] transition-colors hover:bg-[#0052D9]/[0.12]"
        >
          <ExternalLink className="size-3.5" />
          打开
        </button>
      ) : null}
    </div>
  )
}

/**
 * Error boundary around tool-part rendering. Tool inputs from streamed or
 * interrupted runs can violate their type contracts (partial/undefined
 * input); without this boundary a single bad part unmounts the entire app
 * (white screen). Seen in production on v0.15.3 via a todowrite part with
 * missing input.todos.
 */
class ToolMessageBoundary extends React.Component<ToolMessageProps, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: unknown) {
    console.error("[tool-part] render failed", error)
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="text-xs text-muted-foreground">Tool step unavailable</div>
      )
    }
    return <ToolMessageInner part={this.props.part} />
  }
}

export const ToolMessage = (props: ToolMessageProps) => <ToolMessageBoundary {...props} />

const ToolMessageInner = ({ part }: ToolMessageProps) => {
  const messageList = useOptionalMessageList()

  if (isBashToolPart(part)) {
    return <BashTool part={part} />
  }

  if (isEditToolPart(part)) {
    return <EditTool part={part} />
  }

  if (isWriteToolPart(part)) {
    return <WriteFileTool part={part} />
  }

  if (isReadToolPart(part)) {
    return <ReadFileTool part={part} />
  }

  if (isGrepToolPart(part)) {
    return <GrepTool part={part} />
  }

  if (isGlobToolPart(part)) {
    return <GlobTool part={part} />
  }

  if (isLspToolPart(part)) {
    return <LspTool part={part} />
  }

  if (isApplyPatchToolPart(part)) {
    return <ApplyPatchTool part={part} />
  }

  if (isSkillToolPart(part)) {
    const skillDisplayNames = messageList?.skillDisplayNames ?? {}
    return <SkillTool part={part} skillDisplayNames={skillDisplayNames} />
  }

  if (isWebFetchToolPart(part)) {
    return <WebfetchTool part={part} />
  }

  if (isWebSearchToolPart(part)) {
    return <WebsearchTool part={part} />
  }

  if (isQuestionToolPart(part)) {
    return <QuestionTool part={part} />
  }

  return <Tool toolPart={part} />
}

type ToolPartState = (ToolUIPart | DynamicToolUIPart)["state"]

/** 工具调用状态徽标：✔（完成，绿色）/ spinner（进行中，蓝色）/ ✘（失败，红色）。 */
function ToolStatusBadge({ state }: { state: ToolPartState }) {
  const iconClass = "size-3.5 shrink-0"
  switch (state) {
    case "input-streaming":
    case "input-available":
      return <Loader2 className={cn(iconClass, "animate-spin text-[var(--mw-brand-500)]")} />
    case "output-available":
      return <Check className={cn(iconClass, "text-[#22CE76]")} />
    case "output-error":
      return <X className={cn(iconClass, "text-[#F5222D]")} />
    case "approval-requested":
    case "approval-responded":
    case "output-denied":
      return <Loader2 className={cn(iconClass, "animate-spin text-[var(--mw-brand-500)]")} />
    default:
      return null
  }
}

/**
 * 从尚未闭合的流式 JSON 里尽力提取字符串字段（如 filePath）。只匹配已完整
 * 闭合的 `"key": "value"`，值带转义时按 JSON 语义解码。
 */
function extractStreamingJsonString(raw: string, key: string): string | undefined {
  const match = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(raw)
  if (!match) return undefined
  try {
    const decoded: unknown = JSON.parse(`"${match[1]}"`)
    return typeof decoded === "string" ? decoded : undefined
  } catch {
    return match[1]
  }
}

/** 参数未齐时先从流式原文里取 filePath，让标题在参数生成早期就可用。 */
function toolFilePathOf(part: ToolUIPart | DynamicToolUIPart): string | undefined {
  if (part.type !== "dynamic-tool") return undefined
  const input = part.input as { filePath?: unknown } | undefined
  if (typeof input?.filePath === "string" && input.filePath) return input.filePath
  return extractStreamingJsonString(streamingToolInputPrefixOf(part) ?? "", "filePath")
    ?? extractStreamingJsonString(streamingToolInputOf(part) ?? "", "filePath")
}

/** 把多对象名拼成「前缀 + 名称1 + 名称2 + ...」，最多 2 个，超过用 ...。前缀用 span 包裹以区分类型名与对象名。 */
function joinObjectLabels(prefix: string, labels: string[]): React.ReactNode {
  const valid = labels.filter((s) => Boolean(s?.trim()))
  if (valid.length === 0) return <span>{prefix}</span>
  const unique: string[] = []
  for (const v of valid) if (!unique.includes(v)) unique.push(v)
  if (unique.length <= 2) {
    return (
      <>
        <span className="text-[var(--mw-gray-3)] dark:text-[var(--mw-text-muted-dark)]">{prefix}</span> {unique.join("、")}
      </>
    )
  }
  return (
    <>
      <span className="text-[var(--mw-gray-3)] dark:text-[var(--mw-text-muted-dark)]">{prefix}</span> {unique[0]}、{unique[1]}...
    </>
  )
}

/**
 * 从 QuestionToolPart.output 里正则抽取答案列表。
 * 两种来源：
 *   - output 是 string（引擎常见格式，多行 "问题"="答案"，含 Unanswered）
 *   - output 是 QuestionMetadata { answers: string[][] }
 * 按顺序把每个答案值推入结果，正则抽取完成后再过滤掉 Unanswered/空值。
 */
function extractQuestionAnswers(part: { state: string; output?: unknown }): string[] {
  const out = (part as { output?: unknown }).output
  const isAnswered = (s: string) => {
    const trimmed = s.trim()
    return trimmed.length > 0 && trimmed.toLowerCase() !== "unanswered"
  }
  if (out && typeof out === "object" && Array.isArray((out as { answers?: unknown }).answers)) {
    return (out as { answers: string[][] }).answers
      .flat()
      .map((s) => String(s ?? ""))
      .filter(isAnswered)
  }
  if (typeof out !== "string" || !out.trim()) return []
  const kvRegex = /"([^"\\]*(?:\\.[^"\\]*)*)"\s*=\s*"([^"\\]*(?:\\.[^"\\]*)*)"/g
  const answers: string[] = []
  let m: RegExpExecArray | null
  while ((m = kvRegex.exec(out)) !== null) answers.push(m[2])
  if (answers.length === 0) {
    // 兜底：没有 kv 时尝试整行非空作为答案，避免格式漂移时什么都不显示。
    out.split(/\r?\n/).forEach((l) => {
      const trimmed = l.trim()
      if (trimmed) answers.push(trimmed)
    })
  }
  return answers.filter(isAnswered)
}

// ============================================================
// 工具类型元数据注册表：label / icon / 内容提取的唯一事实源。
// 由它派生：toolTypeLabel（类型名）、getToolCardSummary（卡片标题）、
// getToolContentSummary（折叠展开行内容）、buildMixedIcon（label→icon）。
// 命名约定（历史行为，注册表必须保持一致）：
//   read/write/edit/webfetch/websearch -> label + 对象名（joinObjectLabels）
//   grep/glob -> 搜索/匹配 + pattern；lsp -> 分析 + 文件名
//   bash -> 描述/命令（不带 label）；skill -> 加载技能 + 显示名
// ============================================================

/** 从工具输入里安全读取字符串字段（input 字段按工具类型而异，统一按 unknown 读取）。 */
function inputString(part: ToolUIPart | DynamicToolUIPart, key: string): string {
  const input = part.input as Record<string, unknown> | undefined
  const value = input?.[key]
  return typeof value === "string" ? value.trim() : ""
}

interface ToolKindMeta {
  /** 命中判定（按数组顺序，首个命中生效）。 */
  is: (part: ToolUIPart | DynamicToolUIPart) => boolean
  /** 中文类型名（折叠组聚合命名、卡片标题、展开行兜底共用）。 */
  label: string
  icon: React.ReactNode
  /** 内容提取（折叠展开行只显示它，无内容时回落到 label）。 */
  detail: (
    part: ToolUIPart | DynamicToolUIPart,
    skills: Readonly<Record<string, string>>,
  ) => string
  /** 非 compact 卡片标题；缺省 = joinObjectLabels(label, [detail])。 */
  title?: (
    part: ToolUIPart | DynamicToolUIPart,
    skills: Readonly<Record<string, string>>,
  ) => React.ReactNode
}

const TOOL_KINDS: ToolKindMeta[] = [
  {
    is: isBashToolPart,
    label: "运行命令",
    icon: <ToolRunCommand />,
    // 标题/内容都不带 label 前缀，直接显示描述或命令。
    detail: (p) => inputString(p, "description") || inputString(p, "command"),
    title: (p) => inputString(p, "description") || inputString(p, "command") || "运行命令",
  },
  { is: isReadToolPart, label: "读取文件", icon: <ToolReadFile />, detail: (p) => parseFilename(toolFilePathOf(p)) },
  { is: isWriteToolPart, label: "写入文件", icon: <ToolWriteFile />, detail: (p) => parseFilename(toolFilePathOf(p)) },
  { is: isEditToolPart, label: "修改文件", icon: <ToolEditCode />, detail: (p) => parseFilename(toolFilePathOf(p)) },
  {
    is: isGrepToolPart,
    label: "搜索代码",
    icon: <ToolCodeSearch />,
    detail: (p) => {
      const pattern = inputString(p, "pattern")
      return pattern ? truncateText(pattern, 44) : ""
    },
    // 标题用「搜索 <pattern>」，与 label 不同。
    title: (p) => {
      const pattern = inputString(p, "pattern")
      return pattern ? `搜索 ${truncateText(pattern, 44)}` : "搜索代码"
    },
  },
  {
    is: isGlobToolPart,
    label: "匹配文件",
    icon: <ToolFileMatch />,
    detail: (p) => {
      const pattern = inputString(p, "pattern")
      return pattern ? truncateText(pattern, 44) : ""
    },
    title: (p) => {
      const pattern = inputString(p, "pattern")
      return pattern ? `匹配 ${truncateText(pattern, 44)}` : "匹配文件"
    },
  },
  {
    is: isLspToolPart,
    label: "分析代码",
    icon: <ToolCodeAnalyze />,
    detail: (p) => parseFilename(inputString(p, "filePath")),
    title: (p) => `分析 ${parseFilename(inputString(p, "filePath"))}`,
  },
  {
    is: isApplyPatchToolPart,
    label: "应用补丁",
    icon: <ToolEditCode />,
    detail: () => "",
    title: () => "应用补丁",
  },
  {
    is: isSkillToolPart,
    label: "加载技能",
    icon: <ToolLoadSkill />,
    detail: (p, s) => {
      const name = inputString(p, "name")
      return name ? skillToolSummaryTitle(name, s) : ""
    },
    title: (p, s) => skillToolSummaryTitle(inputString(p, "name"), s),
  },
  { is: isWebFetchToolPart, label: "抓取网页", icon: <ToolFetchWeb />, detail: (p) => inputString(p, "url") },
  { is: isWebSearchToolPart, label: "网页搜索", icon: <ToolWebSearch />, detail: (p) => inputString(p, "query") },
  {
    // 引擎 plan 模式切换工具：tool 名（plan_exit / plan_enter）是引擎内部协议标识，
    // 落到动态工具兜底会在对话里显示英文 id；这里统一显示产品模式名（文案唯一来源
    // 见 @/lib/plan-tool-display）。
    is: (p) => p.type === "dynamic-tool" && p.toolName === "plan_exit",
    label: PLAN_TOOL_DISPLAY_LABELS.plan_exit,
    icon: <ToolRunCommand />,
    detail: () => "",
    title: () => PLAN_TOOL_DISPLAY_LABELS.plan_exit,
  },
  {
    is: (p) => p.type === "dynamic-tool" && p.toolName === "plan_enter",
    label: PLAN_TOOL_DISPLAY_LABELS.plan_enter,
    icon: <ToolCodeAnalyze />,
    detail: () => "",
    title: () => PLAN_TOOL_DISPLAY_LABELS.plan_enter,
  },
  {
    is: isQuestionToolPart,
    label: "向用户提问",
    icon: <HelpCircle />,
    detail: (p) => {
      const answers = extractQuestionAnswers(p as unknown as { state: string; output?: unknown })
      const visible = answers.length > 2 ? [answers[0], answers[1] + "..."] : answers
      return visible.length > 0 ? visible.join(",") : ""
    },
    // 标题在答案前保留一个空格前缀（历史行为）。
    title: (p) => {
      const answers = extractQuestionAnswers(p as unknown as { state: string; output?: unknown })
      const visible = answers.length > 2 ? [answers[0], answers[1] + "..."] : answers
      return joinObjectLabels("向用户提问", [visible.length > 0 ? ` ${visible.join(",")}` : ""])
    },
  },
  {
    is: isCreateSubagentToolPart,
    label: "创建专家",
    icon: <ToolCreateExpert />,
    detail: (p) => inputString(p, "role"),
    title: (p) => inputString(p, "role") || "创建专家",
  },
]

/** 动态工具兜底：类型名即 label，无额外内容。 */
function dynamicFallbackMeta(part: ToolUIPart | DynamicToolUIPart): ToolKindMeta {
  const toolName = part.type === "dynamic-tool" ? part.toolName : part.type
  return { is: () => true, label: toolName, icon: <ToolCustom />, detail: () => "", title: () => toolName }
}

function toolKindMetaOf(part: ToolUIPart | DynamicToolUIPart): ToolKindMeta {
  return TOOL_KINDS.find((k) => k.is(part)) ?? dynamicFallbackMeta(part)
}

/** 工具 part → 中文类型名（折叠组聚合命名时按类型去重）。 */
function toolTypeLabel(part: ToolUIPart | DynamicToolUIPart): string {
  return toolKindMetaOf(part).label
}

/**
 * 对话流中工具调用的统一摘要：图标 + 一行中文标题。详情不再就地展开，
 * 而是经卡片右上角的「工作台」按钮在右栏查看（见 WorkbenchOpenable）。
 */
function getToolCardSummary(
  part: ToolUIPart | DynamicToolUIPart,
  skillDisplayNames: Readonly<Record<string, string>>,
): {
  icon: React.ReactNode
  title: React.ReactNode
} {
  const meta = toolKindMetaOf(part)
  return {
    icon: meta.icon,
    title: meta.title
      ? meta.title(part, skillDisplayNames)
      : joinObjectLabels(meta.label, [meta.detail(part, skillDisplayNames)]),
  }
}

/**
 * 工具 part → 仅内容摘要（不含图标与类型 label）。
 * 折叠容器展开后每行只显示内容；无内容时回落到中文类型名。
 */
function getToolContentSummary(
  part: ToolUIPart | DynamicToolUIPart,
  skillDisplayNames: Readonly<Record<string, string>>,
): React.ReactNode {
  const meta = toolKindMetaOf(part)
  return meta.detail(part, skillDisplayNames) || meta.label
}

/** label → icon 映射（由注册表派生，buildMixedIcon 查表）。 */
const LABEL_TO_ICON = new Map(TOOL_KINDS.map((k) => [k.label, k.icon]))

/**
 * 对话流里单个工具调用的卡片（图标 + 标题 + 状态/箭头）。
 * 单个工具走工作台箭头模式（非 compact）：图标 + label + 标题 + 工作台箭头；
 * 合并组内工具走状态徽标模式（compact）：只显示内容（无图标、无 label）+ 状态徽标。
 */
function ToolSummaryCard({
  part,
  onOpen,
  openLabel,
  compact,
}: {
  part: ToolUIPart | DynamicToolUIPart
  onOpen: () => void
  openLabel: string
  /** 合并模式：整行可点击 + 状态徽标替代工作台箭头，无流式参数预览。 */
  compact?: boolean
}) {
  const { skillDisplayNames } = useMessageList()
  const { icon, title } = getToolCardSummary(part, skillDisplayNames)
  const content = compact ? getToolContentSummary(part, skillDisplayNames) : null
  const streamingInput = part.state === "input-streaming" ? streamingToolInputOf(part) : null
  const streamingChars = part.state === "input-streaming" ? streamingToolInputCharsOf(part) : null

  const inner = (
    <div className="flex items-center gap-3 w-full">
      {compact ? (
        <span className="min-w-0 truncate text-sm font-normal text-[var(--mw-gray-3)] dark:text-[var(--mw-text-muted-dark)] transition-colors group-hover:text-[var(--mw-process-row-hover-text)] dark:group-hover:text-[var(--mw-process-row-hover-text)]">
          {content}
        </span>
      ) : (
        <span className="flex min-w-0 items-center gap-2">
          <span className="flex size-[13px] shrink-0 items-center justify-center text-[var(--mw-gray-3)] dark:text-[var(--mw-text-muted-dark)]">
            {icon}
          </span>
          <span className="truncate text-sm font-normal text-[var(--mw-gray-3)] dark:text-[var(--mw-text-muted-dark)]">
            {title}
          </span>
        </span>
      )}
      <span className="flex shrink-0 items-center gap-2">
        {compact ? (
          <ToolStatusBadge state={part.state} />
        ) : (
          <WorkbenchArrowButton onOpen={onOpen} label={openLabel} />
        )}
      </span>
    </div>
  )

  return (
    <div className="rounded-lg w-full">
      {compact ? (
        <button
          type="button"
          onClick={onOpen}
          className="group flex w-1/2 cursor-pointer items-center gap-3 rounded-lg text-start transition-colors hover:text-[var(--mw-process-row-hover-text)] dark:hover:text-[var(--mw-process-row-hover-text)]"
        >
          {inner}
        </button>
      ) : (
        inner
      )}
      {!compact && part.state === "input-streaming" ? (
        // 参数流式生成中的实时反馈：展示累积原文的尾部（像正在键入），让用户
        // 在大参数（如 write 长文件内容）生成期间看到持续推进而不是「卡住」。
        // 高度限制在约 4 行并可垂直滚动；每次渲染后把滚动条钉在底部，跟随最新增量。
        <div className="mt-4 flex items-end gap-0.5 flex-1 w-full rounded-lg bg-dls-hover px-2.5 py-1.5 font-mono text-[11px] leading-relaxed text-dls-secondary">
          {streamingInput ? (
            <div
              ref={(el) => {
                if (el) el.scrollTop = el.scrollHeight
              }}
              className="max-h-[72px] min-w-0 flex-1 overflow-y-auto break-all whitespace-pre-wrap"
            >
              {streamingInput}
            </div>
          ) : streamingChars !== null ? (
            // 合规门控生效：参数原文要等 tool.execute.before 送检通过才可见，
            // 这里只报进度。用户要的是「它还在动」，而不是逐字看到未审内容。
            <span className="min-w-0 flex-1">{t("session.tool_input_generating_chars", { count: streamingChars })}</span>
          ) : (
            <span>正在生成工具参数…</span>
          )}
        </div>
      ) : null}
      <PermissionNoticeRow
        callId={part.toolCallId}
        completed={part.state === "output-available" || part.state === "output-error"}
        failed={part.state === "output-error"}
      />
    </div>
  )
}

/** 文件类工具种类：read / write / edit。null 表示非文件类。 */
function fileToolKind(part: ToolUIPart | DynamicToolUIPart): "read" | "write" | "edit" | null {
  if (isReadToolPart(part)) return "read"
  if (isWriteToolPart(part)) return "write"
  if (isEditToolPart(part)) return "edit"
  return null
}

/** 网络类工具种类：webfetch / websearch。null 表示非网络类。 */
function webToolKind(part: ToolUIPart | DynamicToolUIPart): "webfetch" | "websearch" | null {
  if (isWebFetchToolPart(part)) return "webfetch"
  if (isWebSearchToolPart(part)) return "websearch"
  return null
}

/** 命令类工具种类：bash。null 表示非命令类。 */
function bashToolKind(part: ToolUIPart | DynamicToolUIPart): "bash" | null {
  return isBashToolPart(part) ? "bash" : null
}

/** 技能类工具种类：skill。null 表示非技能类。 */
function skillToolKind(part: ToolUIPart | DynamicToolUIPart): "skill" | null {
  return isSkillToolPart(part) ? "skill" : null
}

/** 技能工具的可读名称：从 input.name 提取，空时返回空串。 */
function skillName(part: ToolUIPart | DynamicToolUIPart): string {
  if (!isSkillToolPart(part)) return ""
  return part.input?.name?.trim() || ""
}

const isEmptyMessage = (message: UIMessage): boolean => message.parts.length === 0

type RetryStatus = Extract<SessionStatus, { type: "retry" }>

function sessionErrorPresentation(message: UIMessage): MobileWorkError | null {
  for (const part of message.parts) {
    if (part.type !== "text" || !part.providerMetadata) continue
    const presentation = parseMobileWorkErrorMetadata(part.providerMetadata.mobilework)
    if (presentation) return presentation
  }
  return null
}

function sessionErrorFailure(message: UIMessage): SessionFailureMetadata | null {
  for (const part of message.parts) {
    if (part.type !== "text" || !part.providerMetadata) continue
    const failure = parseSessionFailureMetadata(part.providerMetadata.sessionFailure)
    if (failure) return failure
  }
  return null
}

/**
 * 会话级运行状态卡片（重试/网络门/兜底错误）的聚合载体。
 *
 * retryStatus / networkGate 是会话运行状态（非 UIMessage），始终通过
 * trailingStatus 嵌入**最后一条**助手消息气泡末尾。
 *
 * error 的两种来源与渲染位置：
 *  - 合成错误消息（transcript 中有位置）→ 由所在 MessageGroup 的
 *    extractGroupSessionError **就地渲染**，不进 trailingStatus。
 *  - store error（无合成消息时）→ 作为兜底进 trailingStatus，显示在
 *    最后一条助手消息气泡末尾。
 */
interface TrailingStatus {
  retryStatus: RetryStatus | null
  networkGate: { target: string | null } | null
  error: string | null
  errorPresentation: MobileWorkError | null
  onRetryStop?: () => void
  onRetryResend?: () => void
}

type GroupSessionError = {
  error: string
  presentation: MobileWorkError | null
  failure: SessionFailureMetadata | null
  /** 合成错误消息挂载的轮次：卡片的异常现场片段用它绑定会话轮次。 */
  turnKey: string
}

/**
 * 从 MessageGroup 的原始 items 中提取合成错误消息，返回错误文本 + presentation。
 *
 * 合成错误消息（id 以 SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX 开头）在 transcript
 * 中有明确位置——它紧跟在出错的助手消息之后。本函数让每个 MessageGroup 就地
 * 渲染自己的错误卡片，而不是把所有错误集中到最后一条助手消息。
 *
 * 返回 null 表示该组无合成错误消息。
 */
function extractGroupSessionError(
  rawItems: UIMessageWithIndex[],
): GroupSessionError | null {
  const errorItems = rawItems.filter((it) => isSessionErrorMessage(it.message))
  if (errorItems.length === 0) return null
  const text =
    errorItems
      .map((it) => getMessagesText([it.message]))
      .filter(Boolean)
      .join("\n\n") || "Session failed"
  const presentation =
    errorItems
      .map((it) => sessionErrorPresentation(it.message))
      .find((p): p is MobileWorkError => p !== null) ?? null
  const failure =
    errorItems
      .map((it) => sessionErrorFailure(it.message))
      .find((f): f is SessionFailureMetadata => f !== null) ?? null
  const firstId = errorItems[0].message.id
  const turnKey = firstId.slice(SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX.length) || firstId
  return { error: text, presentation, failure, turnKey }
}

/**
 * 消息尾部统计行的取值：积分、速率、耗时、终态**四项全部取本轮**。
 *
 * 一轮 = 一条用户消息之后的全部 assistant 消息（`groupMessages` 的 MessageGroup），与上报
 * 插件按 `turnId = 用户消息 id` 聚合的一「轮」同界。用户口径：每一轮对话的积分与速率各自
 * 重置，不累计之前几轮（详见 `react-app/domains/session/usage/token-usage`）。两处尾部行
 * 共用这一份取值；实时行另由 MessageList 计算本轮速率。
 */
type UsageStats = {
  /** 本轮每秒速率；分母或分子无意义时为 null（不渲染该项）。 */
  rate: string | null
  /**
   * 本轮执行耗时（首条发起 → 末条完成）；时间戳不足时为 null。
   * 与顶部状态行既有的 durationLabel 不是同一个口径，见 token-usage 的说明。
   */
  elapsedLabel: string | null
  /** 本轮 5 档终态；无从判定时为 null。 */
  outcome: ReportQaStatus | null
  /**
   * 本轮已消耗的积分（接口 3，按 `x-msg-id` 查询）；null = 接口报错/无数据，尾部行显示「—」。
   * 只对已结束的轮次查询，实时行不展示积分。
   */
  points: number | null
  /** 积分仍在结算（核对最后一次模型调用 / 等待云端入账）：尾部行显示「计算中...」。 */
  pointsPending: boolean
}

/** 渲染 trailingStatus 内部的状态卡片（无头像、无外层气泡，纯内容片段）。 */
function TrailingStatusContent({
  status,
  groupSessionError = null,
  prevIsMarkdown = false,
  isCurrentTurn = true,
  hasNewerUserTurn = false,
}: {
  status: TrailingStatus
  groupSessionError?: GroupSessionError | null
  /** 上一段内容是 markdown 正文：转发给 ErrorMessage，中止卡不加 mt-4。 */
  prevIsMarkdown?: boolean
  /**
   * 本组是否为最后一条助手消息所在组：只有它能占用输入框上方的卡位。
   * 缺省 true 只对「本来就只可能是当前轮」的挂载点成立（单条助手消息、无助手消息兜底）。
   */
  isCurrentTurn?: boolean
  /** 这一轮之后用户又发了新消息：上一条失败已经过期，只留文字。 */
  hasNewerUserTurn?: boolean
}) {
  const messageList = useOptionalMessageList()
  // 用户点过「可能消除错误」的动作（重新发送/继续执行/切换模型）：这条失败不再出卡。
  const dismissed = useSessionFailureCardDismissalStore((state) => (
    messageList
      ? selectSessionFailureCardDismissed(
          state,
          messageList.workspaceId,
          messageList.sessionId,
          groupSessionError?.turnKey ?? null,
        )
      : false
  ))
  // 同一中断可能同时写入恢复记录与消息错误，恢复卡已提供继续入口。
  if (isCurrentTurn && messageList?.interruptedRecoveryCardVisible) return null
  const failureIsLive = isCurrentTurn && !dismissed && !hasNewerUserTurn
  // 单卡槽：一次会话只出一张卡，历史轮、已处理与已过期的记录都降级（见 planSessionFailureSlot）。
  const sessionError = status.error?.trim() || null
  const plan = planSessionFailureSlot({
    isCurrentTurn: failureIsLive,
    hasGroupError: groupSessionError !== null,
    hasSessionError: sessionError !== null,
    groupIdentity: groupSessionError?.presentation?.id ?? null,
    sessionIdentity: status.errorPresentation?.id ?? null,
  })
  const networkFromGroup = isRetryNetworkUnreachableError(groupSessionError?.presentation)
    ? groupSessionError.presentation
    : null
  const networkFromStatus = isRetryNetworkUnreachableError(status.errorPresentation)
    ? status.errorPresentation
    : null
  const networkFailure =
    networkFromGroup
    ?? networkFromStatus
    ?? (status.networkGate
      ? resolveSessionRetryNetworkGatePresentation(status.networkGate.target)
      : null)
  // 网络异常时，组内错误如果是同一个网络错误就不再重复出卡。
  const visibleGroupError = networkFailure && networkFromGroup ? null : groupSessionError
  // 卡位只有一个：网络终态 > 会话级错误 > 本组错误。只有最新且未被处理的那条能占卡。
  const cardOwner: "network" | "session" | "group" | null = (() => {
    if (networkFailure !== null && failureIsLive) return "network"
    if (plan.session === "card" && sessionError !== null) return "session"
    if (plan.group === "card" && visibleGroupError !== null) return "group"
    return null
  })()
  const groupCardError = cardOwner === "group" ? visibleGroupError : null
  const groupTextError = visibleGroupError !== null && cardOwner !== "group" ? visibleGroupError : null
  const networkCard = cardOwner === "network" ? networkFailure : null
  const networkText = networkFailure !== null && cardOwner !== "network" ? networkFailure : null
  // 会话级错误只在自己拿到卡位时出卡、被处理过之后降为文字；重试横幅期间不叠加。
  const sessionCardError = cardOwner === "session" && !status.retryStatus ? sessionError : null
  // 网络终态已经接管这条失败的呈现（卡片或文字），会话级错误不再重复一行。
  const sessionTextError = plan.session === "text" && !status.retryStatus && networkFailure === null
    ? sessionError
    : null
  const retryBanner = !networkFailure && status.retryStatus ? (
    <RetryMessage
      status={status.retryStatus}
      onStop={status.onRetryStop}
      onResend={status.onRetryResend}
    />
  ) : null

  const hasCard = groupCardError !== null || networkCard !== null || sessionCardError !== null
  // 当前轮的异常卡抬到输入框上方（高保「会话异常信息」）；历史轮次只在其原位留一行文字。
  return (
    <>
      {hasCard ? (
        <FailureCardPortal>
          {groupCardError ? (
            <ErrorMessage variant="card" error={groupCardError.error} presentation={groupCardError.presentation} failure={groupCardError.failure} turnKey={groupCardError.turnKey} prevIsMarkdown={prevIsMarkdown} />
          ) : null}
          {networkCard ? (
            <NetworkFailureCard
              error={networkCard}
              onRefresh={status.onRetryResend}
              turnKey={groupSessionError?.turnKey ?? null}
            />
          ) : null}
          {sessionCardError ? (
            <ErrorMessage variant="card" error={sessionCardError} presentation={status.errorPresentation} prevIsMarkdown={prevIsMarkdown} />
          ) : null}
        </FailureCardPortal>
      ) : null}
      {groupTextError ? (
        <ErrorMessage variant="text" error={groupTextError.error} presentation={groupTextError.presentation} failure={groupTextError.failure} turnKey={groupTextError.turnKey} prevIsMarkdown={prevIsMarkdown} />
      ) : null}
      {networkText ? <NetworkFailureCard error={networkText} onRefresh={status.onRetryResend} variant="text" /> : null}
      {sessionTextError ? (
        <ErrorMessage variant="text" error={sessionTextError} presentation={status.errorPresentation} prevIsMarkdown={prevIsMarkdown} />
      ) : null}
      {retryBanner}
    </>
  )
}

function retryDelaySeconds(status: RetryStatus) {
  return Math.max(0, Math.round((status.next - Date.now()) / 1000))
}

interface FileMessageProps {
  part: FileUIPart
  tone: "user" | "assistant"
}

export function FileMessage({ part, tone }: FileMessageProps) {
  const { openTargets, onOpenTarget } = useOpenTargets()
  const { sessionId } = useMessageList()
  const title = getFileTitle(part)
  // 徽标按文件名扩展名取标签（fileTypeLabel，与 UserFileCard/工作台同源），
  // 不用 part.mediaType：发送链路把文本类文件统一归一为 text/plain（server 按它
  // 抢先 Read 内联），按 mime 取子类型会让 .md/.xlsx/.pdf 全部显示成 PLAIN。
  const badge = fileTypeLabel(title)
  const isImage = isImageFilePart(part)

  // 文本类产物（md/txt/html/csv/json/pdf…）被「添加到对话框」@ 引用并发送后，就是
  // 这种 file part（二进制产物走「附件文件」标记，由 UserFileCard 承载）。part.url
  // 是发送时 toFileUrl 出来的工作区绝对地址，这里还原成路径后在**已核验**产物集里
  // 命中才算可点：非工作区地址（data:/http:）与已删除的文件都不给打开，避免点开报
  // File not found。命中后复用会话页既有 onOpenTarget 通道落工作台，不另写打开路径。
  const openTarget = React.useMemo(() => {
    if (!onOpenTarget || !part.url || part.url.startsWith("data:")) return null
    const path = normalizeFileUri(part.url)
    return path ? resolveCollectibleTargetByPath(path, openTargets) : null
  }, [onOpenTarget, openTargets, part.url])

  // data: 直传 file part（落盘上传失败时的回退分支）：字节就完整留在消息里，点击
  // 转 blob 落工作台预览，不依赖已核验产物集。name 带扩展名——FilePreviewView 对
  // blob: URL 判不出类型时会回退按 name 分类。blob URL 在预览面板存活期内持有，
  // 不主动回收（与 data URL 重复持有同量级，首版不做清理）。
  const handleLocalPreview = React.useCallback(async () => {
    if (!part.url?.startsWith("data:") || !sessionId) return
    const blobUrl = URL.createObjectURL(await (await fetch(part.url)).blob())
    openWorkbenchFilePreview(sessionId, { url: blobUrl, name: title })
  }, [part.url, sessionId, title])

  const isLocalPreviewable = Boolean(part.url?.startsWith("data:"))
  const canOpen = openTarget != null || isLocalPreviewable

  // 图片直传(VL 模型)的 file part：用户气泡不内嵌图片，按文件名渲染成与其他附件
  // 同款的文件卡片（点击预览走上方 canOpen 通道）；助手侧暂无图片展示契约，维持跳过。
  // 注意：须位于全部 Hook 之后，提前 return 会让 react-hooks/rules-of-hooks 判定条件调用。
  if (isImage && tone !== "user") {
    return null
  }

  return (
    <div
      className={cn(
        "flex h-auto w-fit min-w-0 max-w-full shrink items-center justify-start gap-1.5 rounded-xl border border-[var(--mw-gray-7)] bg-white px-4 py-2 text-left text-sm leading-[22px] text-[var(--mw-text-body)] whitespace-normal dark:border-[var(--mw-gray-6)] dark:bg-white/5",
        canOpen && "cursor-pointer transition-shadow hover:shadow-sm",
      )}
      onClick={canOpen ? () => (openTarget ? onOpenTarget?.(openTarget) : void handleLocalPreview()) : undefined}
      title={canOpen ? t("session.preview_in_workbench") : undefined}
    >
      <DescriptiveButtonIcon>
        <FileIcon className="size-8 shrink-0" />
      </DescriptiveButtonIcon>
      <DescriptiveButtonContent className="gap-0.5">
        <DescriptiveButtonTitle>{title}</DescriptiveButtonTitle>
        {badge ? (
          <DescriptiveButtonDescription className="text-xs leading-5 text-[var(--mw-gray-4)]">
            {badge}
          </DescriptiveButtonDescription>
        ) : null}
      </DescriptiveButtonContent>
    </div>
  )
}

function EmptyMessage({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "mx-auto flex w-full flex-col items-start gap-2 text-muted-foreground",
        className
      )}
      {...props}
    >
      Empty message
    </div>
  )
}

interface CopyMessageButtonProps {
  messages: UIMessage[]
}

function CopyMessageButton({ messages }: CopyMessageButtonProps) {
  const [copied, setCopied] = React.useState(false)
  const { skillDisplayNames } = useMessageList()
  // 复制内容只含文本：先统一剥离 `[附件文件:path]` 标记与 attachment-policy 机器文案
  // （与气泡渲染同一事实源），技能标记 `[skill xxx]` 再按渲染语义替换为技能显示名。
  const text = React.useMemo(() => {
    const raw = getMessagesText(messages)
    if (!raw) return ""
    const cleaned = stripUserMessageMachineText(raw)
    return buildUserSkillPromptDisplayParts(cleaned, skillDisplayNames)
      .map((part) => (part.type === "skill" ? part.displayName : part.text))
      .join("")
      .trim()
  }, [messages, skillDisplayNames])

  const onCopy = React.useCallback(async () => {
    if (!text) {
      return
    }

    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
      toast.success(t("config.copied"))
    } catch {
      // ignore clipboard failures
    }
  }, [text])

  if (!text) {
    return null
  }

  return (
    <MessageAction tooltip={copied ? t("config.copied") : t("config.copy")}>
      <button
        type="button"
        aria-label={t("session.copy_message")}
        onClick={() => void onCopy()}
        className={MESSAGE_ACTION_HIT_CLASS}
      >
        {copied ? <Check className="size-4" strokeWidth={2} /> : <MessageActionCopyIcon />}
      </button>
    </MessageAction>
  )
}

/** 「一键上报」菜单图标（高保真 3:0891 的 16×16 反馈气泡形）。颜色跟菜单文字。 */
function IssueReportIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0.12 16 15.76"
      width="16"
      height="15.76"
      aria-hidden="true"
    >
      <path
        d="M8.0000238440625,7.456801899609375C8.3313951540625,7.456802399609375,8.6000242140625,7.188172799609375,8.6000242140625,6.856801999609375L8.6000242140625,3.1184019996093753C8.6000242140625,2.7870311696093752,8.3313951540625,2.518402099609375,8.0000247940625,2.518402099609375C7.6686534840625,2.518402099609375,7.4000244140625,2.7870311696093752,7.4000244140625,3.1184019996093753L7.4000244140625,6.856801999609375C7.4000244140625,7.188002099609375,7.6688241940625,7.456801899609375,8.0000238440625,7.456801899609375Z"
        fill="currentColor"
      />
      <path
        d="M8.80001260703125,9.059185981015625Q8.80001260703125,9.137979091015625,8.78464080703125,9.215258241015626Q8.76926900703125,9.292537491015626,8.73911620703125,9.365332691015626Q8.70896340703125,9.438128091015624,8.66518820703125,9.503642191015626Q8.62141300703125,9.569156291015625,8.56569790703125,9.624871491015625Q8.50998270703125,9.680586591015626,8.44446860703125,9.724361791015625Q8.37895450703125,9.768136991015625,8.30615910703125,9.798289791015625Q8.23336390703125,9.828442591015625,8.15608465703125,9.843814391015625Q8.07880550703125,9.859186191015626,8.00001239703125,9.859186191015626Q7.92121922703125,9.859186191015626,7.84394001703125,9.843814391015625Q7.76666092703125,9.828442591015625,7.69386553703125,9.798289791015625Q7.62107014703125,9.768136991015625,7.55555608703125,9.724361791015625Q7.49004196703125,9.680586591015626,7.43432682703125,9.624871491015625Q7.37861165703125,9.569156291015625,7.33483654703125,9.503642191015626Q7.29106141603125,9.438128091015624,7.26090858903125,9.365332691015626Q7.23075576103125,9.292537491015626,7.21538398403125,9.215258241015626Q7.20001220703125,9.137979091015625,7.20001220703125,9.059185981015625Q7.20001220703125,8.980392811015625,7.21538398403125,8.903113601015624Q7.23075576103125,8.825834511015625,7.26090858903125,8.753039121015625Q7.29106141603125,8.680243731015626,7.33483654703125,8.614729671015626Q7.37861165703125,8.549215551015624,7.43432682703125,8.493500411015624Q7.49004196703125,8.437785241015625,7.55555605703125,8.394010131015625Q7.62107014703125,8.350235000015624,7.69386553703125,8.320082173015624Q7.76666092703125,8.289929345015626,7.84394007703125,8.274557568015625Q7.92121922703125,8.259185791015625,8.00001239703125,8.259185791015625Q8.07880550703125,8.259185791015625,8.15608465703125,8.274557568015625Q8.23336390703125,8.289929345015626,8.30615910703125,8.320082173015624Q8.37895450703125,8.350235000015624,8.44446860703125,8.394010131015625Q8.50998270703125,8.437785241015625,8.56569790703125,8.493500411015624Q8.62141300703125,8.549215551015624,8.66518820703125,8.614729641015625Q8.70896340703125,8.680243731015626,8.73911620703125,8.753039121015625Q8.76926900703125,8.825834511015625,8.78464080703125,8.903113661015626Q8.80001260703125,8.980392811015625,8.80001260703125,9.059185981015625Z"
        fill="currentColor"
      />
      <path
        d="M13.8,0.1199951171875L2.2,0.1199951171875C0.98552179,0.1213178112875,0.0013228675,1.1055166671875,0,2.3199951171875L0,10.3199951171875C0.00088259979,11.5346561171875,0.98533964,12.5191131171875,2.2,12.5199951171875L5.776,12.5199951171875L7.4759998,15.5719951171875C7.5819664,15.7619771171875,7.7824636,15.8797221171875,8,15.8797221171875C8.2175369,15.8797221171875,8.4180336,15.7619771171875,8.5240002,15.5719951171875L10.3952,12.2119951171875C10.556688,11.9223771171875,10.452818,11.5566821171875,10.163199,11.3951941171875C9.8735819,11.2337051171875,9.5078878,11.3375771171875,9.3463993,11.6271951171875L8,14.0471951171875L6.6528001,11.6279951171875C6.5469046,11.4379081171875,6.3463941,11.3200501171875,6.1287999,11.3199961171875L2.2,11.3199961171875C1.6488001,11.3199961171875,1.2,10.8711961171875,1.2,10.3199961171875L1.2,2.3199959171875C1.2,1.7687958171875,1.6488,1.3199957171875,2.2,1.3199957171875L13.8,1.3199957171875C14.3512,1.3199957171875,14.8,1.7687957171875,14.8,2.3199959171875L14.8,10.3199961171875C14.8,10.8711961171875,14.3512,11.3199961171875,13.8,11.3199961171875L13.088,11.3199961171875C12.75663,11.3199961171875,12.488001,11.5886251171875,12.488001,11.9199951171875C12.488001,12.2513661171875,12.75663,12.5199961171875,13.088,12.5199961171875L13.8,12.5199961171875C15.014661,12.5191141171875,15.999118,11.5346561171875,16,10.3199951171875L16,2.3199949171875C15.999118,1.1053340471875,15.014661,0.1208771988775,13.8,0.1199951171875Z"
        fill="currentColor"
      />
    </svg>
  )
}

/**
 * 消息操作栏的「...」菜单（高保真 3:0891）：当前只有「一键上报」一项，浮层在按钮
 * 上方（side="top"）。结构化分组与纯对话分组共用本组件——两条渲染路径各写一遍
 * 曾在仓库里反复漂移。
 */
function IssueReportMenuItem({ onSelect }: { onSelect: () => void }) {
  return (
    <MessageAction tooltip={t("session.issue_report_menu")}>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={t("session.issue_report_menu")}
          className={MESSAGE_ACTION_HIT_CLASS}
        >
          <MessageActionMoreIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          side="top"
          sideOffset={6}
          className="w-auto min-w-0 rounded-[4px] bg-[var(--mw-dropdown-surface)] px-2 py-3 shadow-[0px_2px_8px_0px_rgba(0,0,0,0.15)] ring-0"
        >
          <DropdownMenuItem
            className="gap-2 rounded-[3px] px-2 py-0.5 text-[14px] font-normal leading-[22px] text-[color:var(--mw-gray-2)]"
            onClick={onSelect}
          >
            <IssueReportIcon />
            {t("session.issue_report_label")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </MessageAction>
  )
}

type AssistantMessageProps = {
  message: UIMessage
  isLastMessage: boolean
  isStreaming: boolean
  isLastStep: boolean
  /** 最后一条助手消息才传，在气泡内容末尾渲染状态卡片（重试/网络门/错误）。 */
  trailingStatus?: TrailingStatus | null
  /** 这一轮之后用户又发了新消息：上一条失败已经过期，只留文字。 */
  hasNewerUserTurn?: boolean
}

type ToolRenderGroup = Extract<AssistantRenderGroup, { kind: "tool" }>

/** 单个工具卡片（无独立灰底，灰底由外层 ToolCluster 托盘统一提供）。 */
function ToolCard({ group, sessionId, compact }: { group: ToolRenderGroup; sessionId: string; compact?: boolean }) {
  const { workbenchSessionId } = useMessageList()
  // result_file / result_url 不进折叠式工具卡，而是渲染为带「预览」/「打开」
  // 按钮的交付物卡片。
  if (isResultFileToolPart(group.part)) {
    return <ResultFileTool part={group.part} />
  }

  if (isResultUrlToolPart(group.part)) {
    return <ResultUrlTool part={group.part} />
  }

  // 专家修改提案：待确认时渲染确认卡；已确认/取消/过期后卡片自行消失，
  // 这条工具调用回落到下面的折叠式工具卡。
  if (isExpertProposeChangeToolPart(group.part)) {
    return <ExpertProposalCard part={group.part} />
  }

  // Seedance (A2A video generation) synthetic cards.
  if (isSeedanceStatusToolPart(group.part)) {
    return <SeedanceStatusCard part={group.part} />
  }
  if (isSeedanceExpertCardToolPart(group.part)) {
    return <SeedanceExpertTeamCard part={group.part} />
  }
  if (isSeedanceLifecycleToolPart(group.part)) {
    return <SeedanceLifecycleCard part={group.part} />
  }
  if (isSeedanceResultToolPart(group.part)) {
    return <SeedanceResultCard part={group.part} />
  }
  if (isSeedanceFailedToolPart(group.part)) {
    return <SeedanceFailedCard part={group.part} />
  }

  return (
    <ToolSummaryCard
      part={group.part}
      // 面板绑定主会话（workbenchSessionId）；工具来自当前 transcript 会话（sessionId，
      // 查看子会话时为子会话）。两者相同时即常规主会话行为。
      onOpen={() => openWorkbenchTool(workbenchSessionId, group.part.toolCallId, sessionId)}
      openLabel="在工作台查看工具调用详情"
      compact={compact}
    />
  )
}

/**
 * 把连续同类 mergeable 工具合并为 run。
 *  - read/write/edit/bash：连续同类型多个 → 合并 run；单个 → 单卡。
 *  - webfetch/websearch：无论单个或多个 → 始终合并 run（始终有展开箭头）。
 *  - 非合并类型（grep/glob/...） → 单卡。
 */
type ToolRun =
  | { kind: "single"; group: ToolRenderGroup; key: number }
  | { kind: "merged"; parts: (ToolUIPart | DynamicToolUIPart)[]; key: number }

function computeMergedRuns(groups: { group: ToolRenderGroup; key: number }[]): ToolRun[] {
  const runs: ToolRun[] = []
  let i = 0
  while (i < groups.length) {
    const part = groups[i].group.part
    const fk = fileToolKind(part)
    const wk = webToolKind(part)
    const bk = bashToolKind(part)
    const sk = skillToolKind(part)
    if (fk === null && wk === null && bk === null && sk === null) {
      runs.push({ kind: "single", group: groups[i].group, key: groups[i].key })
      i++
      continue
    }
    // 收集连续同 kind 的 parts
    const sameKind: typeof groups = [groups[i]]
    let j = i + 1
    while (j < groups.length) {
      const np = groups[j].group.part
      const sameFk = fk !== null && fileToolKind(np) === fk
      const sameWk = wk !== null && webToolKind(np) === wk
      const sameBk = bk !== null && bashToolKind(np) === bk
      const sameSk = sk !== null && skillToolKind(np) === sk
      if (sameFk || sameWk || sameBk || sameSk) {
        sameKind.push(groups[j])
        j++
      } else break
    }
    // 文件类/bash/skill 仅 >1 合并；网络类始终合并。
    if ((fk !== null || bk !== null || sk !== null) && sameKind.length === 1) {
      runs.push({ kind: "single", group: sameKind[0].group, key: sameKind[0].key })
    } else {
      runs.push({
        kind: "merged",
        parts: sameKind.map((g) => g.group.part),
        key: sameKind[0].key,
      })
    }
    i = j
  }
  return runs
}

// ============================================================
// 混合段：连续的 tool + reasoning 组合，数量 > 1 时合并为一个带开关条的容器。
// 深度思考参与合并触发计数（参与 items.length），但不参与命名（标题只含工具
// Labels + 详细名称）。reasoning 在展开内容中保留独立展开/收起，且会打断工具
// 子合并（前后工具分别走 computeMergedRuns）。
// ============================================================

type ReasoningRenderGroup = Extract<AssistantRenderGroup, { kind: "reasoning" }>

/** 混合段条目：工具或深度思考，按原始顺序保留。 */
export type MixedSegmentItem =
  | { kind: "tool"; group: ToolRenderGroup; key: number }
  | { kind: "reasoning"; group: ReasoningRenderGroup; key: number }

/** 混合段展开后的子 run：reasoning 打断工具合并。 */
export type MixedRun =
  | { kind: "single-tool"; group: ToolRenderGroup; key: number }
  | { kind: "merged-tool"; parts: (ToolUIPart | DynamicToolUIPart)[]; key: number }
  | { kind: "reasoning"; group: ReasoningRenderGroup; key: number }

/** 混合段折叠条件：tool + reasoning 组合数量 > 1。 */
export function shouldCollapseMixed(items: MixedSegmentItem[]): boolean {
  return items.length > 1
}

export function reasoningToToolState(isStreaming: boolean): ToolPartState {
  return isStreaming ? "input-streaming" : "output-available"
}

/** 取段内最后一项的状态作为开关条状态。 */
export function getMixedLatestState(items: MixedSegmentItem[]): ToolPartState {
  const last = items[items.length - 1]
  if (last.kind === "tool") return last.group.part.state
  return reasoningToToolState(last.group.isStreaming)
}

/**
 * 取合并段第一个 tool 的图标（label → icon，由 TOOL_KINDS 注册表派生）。
 * toolLabels 已在 buildMixedTitle 中过滤深度思考（reasoning 不参与命名），
 * 故 toolLabels[0] 即第一个 tool 的类型。单类型与多类型一致，都用第一个 tool 的图标。
 */
export function buildMixedIcon(toolLabels: string[]): React.ReactNode {
  return LABEL_TO_ICON.get(toolLabels[0] ?? "") ?? <ToolCustom />
}

/**
 * 混合段命名：工具Labels（去重 + 顿号） + 空格 + 技能/文件名（前2个 + 省略号）。
 * 深度思考不参与命名（用户要求：标题只反映工具，深度思考仅参与合并触发计数）。
 * bash 命令描述不进入命名（与 ToolSummaryCard compact 模式标题策略一致）。
 */
export function buildMixedTitle(
  items: MixedSegmentItem[],
  skillDisplayNames: Readonly<Record<string, string>>,
): { icon: React.ReactNode; title: string } {
  const toolLabels: string[] = []
  const seenLabels = new Set<string>()
  const detailNames: string[] = []

  items.forEach((item) => {
    if (item.kind !== "tool") return // 深度思考跳过命名
    const part = item.group.part
    const label = toolTypeLabel(part)
    if (!seenLabels.has(label)) {
      seenLabels.add(label)
      toolLabels.push(label)
    }
    if (isSkillToolPart(part)) {
      const name = skillName(part)
      if (name) detailNames.push(skillToolDisplayName(name, skillDisplayNames) ?? name)
    } else if (isReadToolPart(part) || isWriteToolPart(part) || isEditToolPart(part)) {
      const filename = parseFilename(toolFilePathOf(part))
      if (filename) detailNames.push(filename)
    }
  })

  const labelsPart = toolLabels.join("、")
  const detailsPart = detailNames.length > 0
    ? ` ${detailNames.slice(0, 2).join("，")}${detailNames.length > 2 ? "…" : ""}`
    : ""
  return { icon: buildMixedIcon(toolLabels), title: `${labelsPart}${detailsPart}` }
}

/**
 * 展开内容子合并：reasoning 打断工具合并 —— reasoning 前后的工具分别走
 * computeMergedRuns，不能跨过 reasoning 合并。保持原始顺序。
 */
export function computeMixedRuns(items: MixedSegmentItem[]): MixedRun[] {
  const runs: MixedRun[] = []
  let toolBuffer: { group: ToolRenderGroup; key: number }[] = []

  const flushToolBuffer = () => {
    if (toolBuffer.length === 0) return
    const merged = computeMergedRuns(toolBuffer)
    merged.forEach((run) => {
      if (run.kind === "merged") {
        runs.push({ kind: "merged-tool", parts: run.parts, key: run.key })
      } else {
        runs.push({ kind: "single-tool", group: run.group, key: run.key })
      }
    })
    toolBuffer = []
  }

  items.forEach((item) => {
    if (item.kind === "tool") {
      toolBuffer.push({ group: item.group, key: item.key })
    } else {
      flushToolBuffer()
      runs.push({ kind: "reasoning", group: item.group, key: item.key })
    }
  })
  flushToolBuffer()
  return runs
}

/**
 * 混合段折叠容器：tool + reasoning 组合 > 1 时合并为一个开关条 + 展开内容。
 * 折叠态：ToolsCollapseToggle（标题：仅工具Labels + 详细名称，深度思考不参与命名）。
 * 展开态：按原顺序渲染 ToolSummaryCard(compact) / ToolCard / DeepThinkCard。
 */
function MixedSegmentCollapse({
  stateKey,
  items,
  sessionId,
}: {
  stateKey: string
  items: MixedSegmentItem[]
  sessionId: string
}) {
  const { skillDisplayNames, workbenchSessionId } = useMessageList()
  const [expanded, setExpanded] = useMessageViewBoolean(stateKey)
  const { icon, title } = buildMixedTitle(items, skillDisplayNames)
  const runs = React.useMemo(() => computeMixedRuns(items), [items])

  return (
    <div className="w-full space-y-2 rounded-xl first-block-gap">
      <ToolsCollapseToggle
        expanded={expanded}
        latest={{ icon, title }}
        onToggle={() => setExpanded((value) => !value)}
      />
      {expanded ? (
        // 13px 图标 + 6px gap = 19px，展开子项左缘与开关条标题对齐。
        <div className="space-y-2 pl-[19px]">
          {runs.flatMap((run) => {
            if (run.kind === "reasoning") {
              return [
                <DeepThinkCard
                  key={`reasoning-${run.key}`}
                  stateKey={`${stateKey}:reasoning-${run.group.partId ?? run.key}`}
                  text={run.group.text}
                  isStreaming={run.group.isStreaming}
                />,
              ]
            }
            if (run.kind === "merged-tool") {
              return run.parts.map((p, idx) => (
                <ToolSummaryCard
                  key={`merged-${run.key}-${idx}`}
                  part={p}
                  onOpen={() => openWorkbenchTool(workbenchSessionId, p.toolCallId, sessionId)}
                  openLabel="在工作台查看工具调用详情"
                  compact
                />
              ))
            }
            return [
              <ToolCard
                key={`tool-${run.key}`}
                group={run.group}
                sessionId={sessionId}
                compact
              />,
            ]
          })}
        </div>
      ) : null}
    </div>
  )
}

/**
 * 一段连续工具调用的统一灰底托盘 —— 整体一个灰色区域标识「工具调用区」，
 * 而非逐个工具各加灰底。当段长度 > 1（同类或多类型）时折叠为一条内嵌最新
 * 工具状态的开关条，标题按顿号分割去重后的类型名；点击展开全部工具卡。
 * 同类型连续调用合并为 ToolSummaryCard(compact)（文件类/bash/skill >1 合并，网络类始终合并）。
 */
function ToolCluster({
  groups,
  sessionId,
}: {
  groups: { group: ToolRenderGroup; key: number }[]
  sessionId: string
}) {
  const { workbenchSessionId, skillDisplayNames } = useMessageList()
  const [expanded, setExpanded] = useMessageViewBoolean(`tools:${groups[0]?.group.part.toolCallId}`)
  // 折叠条件：段长度 > 1（与 MixedSegmentCollapse 对齐，同类连续调用也折叠）。
  const collapsible = groups.length > 1
  const collapsed = collapsible && !expanded
  // 统一走 buildMixedTitle：groups → MixedSegmentItem[]（全 tool，无 reasoning）。
  const mixedItems = React.useMemo<MixedSegmentItem[]>(
    () => groups.map((g) => ({ kind: "tool" as const, group: g.group, key: g.key })),
    [groups],
  )
  const latestSummary = buildMixedTitle(mixedItems, skillDisplayNames)

  const runs = React.useMemo(() => computeMergedRuns(groups), [groups])

  return (
    <div className="w-full space-y-2 rounded-xl first-block-gap">
      {collapsible ? (
        <ToolsCollapseToggle
          expanded={expanded}
          latest={latestSummary}
          onToggle={() => setExpanded((value) => !value)}
        />
      ) : null}
      {collapsed ? null : collapsible ? (
        // 13px 图标 + 6px gap = 19px，展开子项左缘与开关条标题对齐；
        // 非 collapsible（单工具、无开关条）保持 x=0 不缩进。
        <div className="space-y-2 pl-[19px]">
          {runs.flatMap((run) =>
            run.kind === "merged" ? (
              run.parts.map((p, idx) => (
                <ToolSummaryCard
                  key={`merged-${run.key}-${idx}`}
                  part={p}
                  onOpen={() => openWorkbenchTool(workbenchSessionId, p.toolCallId, sessionId)}
                  openLabel="在工作台查看工具调用详情"
                  compact
                />
              ))
            ) : (
              [
                <ToolCard
                  key={`single-${run.key}`}
                  group={run.group}
                  sessionId={sessionId}
                  compact={collapsible}
                />,
              ]
            ),
          )}
        </div>
      ) : (
        runs.flatMap((run) =>
          run.kind === "merged" ? (
            run.parts.map((p, idx) => (
              <ToolSummaryCard
                key={`merged-${run.key}-${idx}`}
                part={p}
                onOpen={() => openWorkbenchTool(workbenchSessionId, p.toolCallId, sessionId)}
                openLabel="在工作台查看工具调用详情"
                compact
              />
            ))
          ) : (
            [
              <ToolCard
                key={`single-${run.key}`}
                group={run.group}
                sessionId={sessionId}
                compact={collapsible}
              />,
            ]
          ),
        )
      )}
    </div>
  )
}

/**
 * 把一串 AssistantRenderGroup 渲染为合并后的 blocks（工具/深度思考跨 step 合并的核心）。
 *
 * 与 AssistantMessageContent 的区别：
 *  - 输入是完整的 AssistantRenderGroup[]（可能来自多条 step 拼接）
 *  - 输出是合并后的 ReactNode[]，内部跑 segment 收集 → flush → ToolCluster / MixedSegmentCollapse
 *  - 不带头像、外层气泡、时间戳——这些由外层（MessageGroup / AssistantMessage）负责
 */
function buildRenderedBlocks(
  groups: AssistantRenderGroup[],
  opts: {
    viewKey: string
    sessionId: string
    isStreaming: boolean
    searchQuery?: string
  },
): React.ReactNode[] {
  const { viewKey, sessionId, isStreaming, searchQuery } = opts

  const renderNonTool = (group: AssistantRenderGroup, index: number): React.ReactNode => {
    if (group.kind === "text") {
      return (
        <MessageContent
          key={`text-${index}`}
          className="text-foreground prose w-full min-w-0 flex-1 rounded-lg bg-transparent p-0"
          markdown
          isStreaming={isStreaming}
          highlightQuery={searchQuery}
        >
          {group.text}
        </MessageContent>
      )
    }
    if (group.kind === "reasoning") {
      return (
        <DeepThinkCard
          key={`reasoning-${index}`}
          stateKey={`${viewKey}:reasoning-${group.partId ?? index}`}
          text={group.text}
          isStreaming={group.isStreaming}
        />
      )
    }
    return (
      <div key={`file-${index}`} className="w-full">
        {group.kind === "file" ? <FileMessage part={group.part} tone="assistant" /> : null}
      </div>
    )
  }

  // 连续的 tool + reasoning 组合收集为混合段；其他 kind（text/file/产物）
  // 打断段。混合段内 tool 和 reasoning 一起收集，超过 1 个时合并为
  // MixedSegmentCollapse（深度思考参与触发计数但不参与命名）。
  const rendered: React.ReactNode[] = []
  let segment: MixedSegmentItem[] = []
  const flushSegment = () => {
    if (segment.length === 0) return
    const items = segment
    segment = []
    const allTools = items.every((i) => i.kind === "tool")
    const allReasoning = items.every((i) => i.kind === "reasoning")
    if (allTools) {
      rendered.push(
        <ToolCluster
          key={`cluster-${items[0].key}`}
          groups={items as { group: ToolRenderGroup; key: number }[]}
          sessionId={sessionId}
        />,
      )
      return
    }
    if (allReasoning) {
      for (const item of items) {
        if (item.kind !== "reasoning" || !item.group.text.trim()) continue
        rendered.push(
          <div key={`reasoning-${item.key}`} className="w-full first-block-gap">
            <DeepThinkCard stateKey={`${viewKey}:reasoning-${item.group.partId ?? item.key}`} text={item.group.text} isStreaming={item.group.isStreaming} />
          </div>,
        )
      }
      return
    }
    rendered.push(
      <MixedSegmentCollapse
        stateKey={`${viewKey}:mixed-${items[0].key}`}
        key={`mixed-${items[0].key}`}
        items={items}
        sessionId={sessionId}
      />,
    )
  }

  groups.forEach((group, index) => {
    if (group.kind === "tool") {
      if (isResultFileToolPart(group.part) || isResultUrlToolPart(group.part)) {
        flushSegment()
        rendered.push(<ToolCard key={`tool-${index}`} group={group} sessionId={sessionId} />)
        return
      }
      segment.push({ kind: "tool", group, key: index })
      return
    }
    if (group.kind === "reasoning") {
      segment.push({ kind: "reasoning", group, key: index })
      return
    }
    flushSegment()
    rendered.push(renderNonTool(group, index))
  })
  flushSegment()

  return rendered
}

/**
 * 单 step 尾部折叠（TailFold）：渲染块总高超过动态预算（budgetPx）时，仅保留
 * 最后一个渲染块（尾块），其余块折叠进「查看更多」；尾块自身超高时通过
 * justify-end + overflow-hidden 裁掉顶部、保留尾部（流式场景下尾部即最新输出）。
 *
 * 状态机（warn-and-proceed，如实记录、无错误拦截）：
 *  - everExceeded：只升不降 latch——一旦测得内容超出预算即保持折叠结构，
 *    避免「收起后溢出消失→反向展开」振荡（对齐组级 everOverflowed 约定）。
 *  - open：用户点击「查看更多/收起」的粘性态；展开后不被自动收起。
 *  - forceExpand：多 step 场景由 step 级「查看更多」联动强制展开；此时
 *    TailFold 不渲染自己的按钮（任何时刻只有一层折叠按钮，showButton=false）。
 *
 * budgetPx = clamp(240, 视口 scroller 高度 × 0.5, 960)：窗口缩放时由
 * ResizeObserver 重算，折叠预算随视口动态自适应。scroller 复用
 * [data-session-messages] 查找（与 useChatViewportOverflow 同口径），不新增全局监听。
 */
function TailFoldBlocks({
  messageId,
  blocks,
  forceExpand,
  showButton,
}: {
  messageId: string
  blocks: React.ReactNode[]
  /** 外部强制展开（多 step 展开态联动），优先级高于 open/everExceeded。 */
  forceExpand: boolean
  /** 是否渲染 TailFold 自己的「查看更多/收起」按钮（多 step 收起态下为 false，按钮由 step 级提供）。 */
  showButton: boolean
}) {
  const ref = React.useRef<HTMLDivElement | null>(null)
  const [budgetPx, setBudgetPx] = React.useState(480)
  const [everExceeded, setEverExceeded] = useMessageViewBoolean(`tail-exceeded:${messageId}`)
  const [open, setOpen] = useMessageViewBoolean(`tail-open:${messageId}`)

  React.useEffect(() => {
    const el = ref.current
    if (!el) return
    const scroller = el.closest<HTMLElement>("[data-session-messages]")
    if (!scroller) return
    let frame = 0
    // 内容高度只用于「一次折叠判定」：一旦测出超过预算（latch 升 true），立即断开
    // 对内容容器的观察——此后内容流式增长不再触发 RO/重排/裁剪（消除高频卡顿），
    // 预算仅由视口（scroller）提供，而视口只在窗口缩放时才变化（低频）。
    let contentObserved = true
    const check = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const next = Math.min(960, Math.max(240, Math.round(scroller.clientHeight * 0.5)))
        setBudgetPx((prev) => (prev === next ? prev : next))
        // 4px 容差，与 useChatViewportOverflow 同口径；判定一次后即断开内容观察。
        if (contentObserved && el.scrollHeight > next + 4) {
          contentObserved = false
          contentRO?.disconnect()
          setEverExceeded(true)
        }
      })
    }
    check()
    // 视口：始终观察（预算跟随窗口缩放）。
    const scrollerRO = new ResizeObserver(check)
    scrollerRO.observe(scroller)
    // 内容：仅用于首次折叠判定，latched 后由 check 断开。
    const contentRO = new ResizeObserver(check)
    contentRO.observe(el)
    return () => {
      cancelAnimationFrame(frame)
      scrollerRO.disconnect()
      contentRO.disconnect()
    }
  }, [])

  const collapsed = everExceeded && !open && !forceExpand
  const tail = blocks.length > 0 ? blocks[blocks.length - 1]! : null

  // 展开态（未折叠 / 用户展开 / 外部强制展开）：全量渲染，无高度约束。
  // 根 div 常驻以保证 ref/ResizeObserver 在收起切换时不失联。
  if (!collapsed || tail === null) {
    return <div ref={ref} className="flex min-w-0 flex-1 flex-col">{blocks}</div>
  }

  return (
    <div ref={ref} className="flex min-w-0 flex-1 flex-col">
      {showButton ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex items-center gap-1 rounded-md px-0.5 py-0.5 text-xs text-[var(--mw-brand-500)] transition-colors hover:text-[var(--mw-brand-600)]"
        >
          {t("session.process_view_more")}
          <ChevronRight className="size-3.5 shrink-0" />
        </button>
      ) : null}
      {/* justify-end + overflow-hidden：尾块超出预算时顶部被裁剪，始终保留尾部。 */}
      <div
        className="flex w-full min-w-0 flex-col justify-end overflow-hidden"
        style={{ maxHeight: budgetPx }}
      >
        {tail}
      </div>
      {showButton ? (
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="flex items-center gap-1 rounded-md px-0.5 py-0.5 text-xs text-[var(--mw-brand-500)] transition-colors hover:text-[var(--mw-brand-600)]"
        >
          {t("session.process_view_less")}
          <ChevronDown className="size-3.5 shrink-0" />
        </button>
      ) : null}
    </div>
  )
}

/**
 * 助手消息内容（parts → text/reasoning/tool/file 的渲染），**不带头像，不带外层气泡**。
 *
 * 拆分动机：
 *  - MessageGroup（多 step 合并场景）：组级渲染共享头像 + 共享大背景气泡，
 *    内部循环渲染多个 AssistantMessageContent（每条 step 一个），避免每条 step
 *    都带自己的头像和独立气泡造成视觉冗余。
 *  - AssistantMessage（单 step 场景）：薄壳带头像 + 独立气泡 + 内嵌 AssistantMessageContent。
 *
 * 注：跨 step 合并场景下，MessageGroup 直接调用 buildRenderedBlocks 拼接所有
 * step 的 groups，不再走此组件。此组件仅保留给单 step 场景。
 */
const AssistantMessageContent = React.memo(
  ({
    message,
    isStreaming,
    isLastStep,
    allowParts,
    showTimestamp = true,
    tailFold,
  }: {
    message: UIMessage
    isStreaming: boolean
    /** 组内最后一条才显示时间戳，避免每条消息都出现时间。 */
    isLastStep: boolean
    /** 可选的 part 过滤函数；传了就只渲染返回 true 的 part（用于三段式时过滤产物 part）。 */
    allowParts?: (part: UIMessage["parts"][number]) => boolean
    /** 是否在内容底部渲染时间戳。MessageGroup 场景传 false，时间戳改由操作按钮行渲染。 */
    showTimestamp?: boolean
    /** 单 step 尾部折叠（TailFold）：传入即启用。showButton=是否渲染自己的折叠按钮（多 step 收起态下为 false，按钮由 step 级提供）。 */
    tailFold?: { forceExpand: boolean; showButton: boolean }
  }) => {
    const { showThinking, sessionId, searchQuery } = useMessageList()
    const filteredParts = React.useMemo(
      () => allowParts ? message.parts.filter(allowParts) : message.parts,
      [message.parts, allowParts],
    )
    const assistantRenderGroups = React.useMemo(
      () => getAssistantRenderGroups(filteredParts, showThinking),
      [filteredParts, showThinking],
    )

    const rendered = buildRenderedBlocks(assistantRenderGroups, { viewKey: message.id, sessionId, isStreaming, searchQuery })

    // AssistantMessageContent 只负责 parts 内容渲染，不带外层白气泡样式。
    // 外层白气泡由调用方负责：
    //  - MessageGroup 内：多条消息共享一个大背景气泡（右侧整列统一 bg-white）
    //  - 单条 AssistantMessage：薄壳层包独立白气泡
    return (
      <div
        className="flex min-w-0 flex-1 flex-col gap-0"
        data-message-id={message.id}
        data-message-role={message.role}
      >
        {tailFold ? (
          <TailFoldBlocks
            messageId={message.id}
            blocks={rendered}
            forceExpand={tailFold.forceExpand}
            showButton={tailFold.showButton}
          />
        ) : (
          rendered
        )}
        {/* 时间戳只在组内最后一条显示，避免每条消息都出现时间。
            MessageGroup 场景由 showTimestamp=false 关闭，改由操作按钮行渲染。 */}
        {showTimestamp && isLastStep && !isStreaming ? (
          (() => {
            const ts = getMessageCreatedAt(message)
            if (!ts) return null
            return (
              <span className="select-none text-[11px] leading-none text-dls-secondary">
                {formatMessageTime(ts)}
              </span>
            )
          })()
        ) : null}
      </div>
    )
  },
)
AssistantMessageContent.displayName = "AssistantMessageContent"

/**
 * 助手头像 + 名称标签组件。
 *
 * 默认显示品牌名 PRODUCT_NAME（MobileWork）；
 * 若当前会话绑定了专家/专家团，则显示专家/专家团名称。
 * 名称通过 useAssistantDisplayName hook 获取，自动响应会话专家绑定变化。
 */
function useAssistantDisplayName(): string {
  const { workspaceId, sessionId } = useMessageList()
  return React.useMemo(() => {
    const binding = getSessionExpertBinding(workspaceId, sessionId)
    return binding?.displayName ?? PRODUCT_NAME
  }, [workspaceId, sessionId])
}

function AssistantAvatar() {
  const name = useAssistantDisplayName()
  const theme = React.useSyncExternalStore(subscribeToTheme, getResolvedThemeMode, getResolvedThemeMode)
  return (
    <div className="flex shrink-0 items-center gap-3">
      <img
        src={theme === "dark" ? AI_MESSAGE_AVATAR_DARK_SRC : AI_MESSAGE_AVATAR_SRC}
        alt=""
        className="size-[29px] shrink-0 object-contain"
        draggable={false}
      />
      <span className="max-w-[270px] truncate text-[16px] font-medium leading-6 text-[var(--mw-gray-1)]">
        {name}
      </span>
    </div>
  )
}

/**
 * 助手消息（单条场景）——带头像的薄壳。
 * 白气泡样式在这一层负责（AssistantMessageContent 只负责内容不含气泡）。
 */
const AssistantMessage = React.memo(
  ({ message, isStreaming, isLastStep, trailingStatus, hasNewerUserTurn = false }: AssistantMessageProps) => (
    <Message
      className="flex w-full max-w-3xl flex-row items-start gap-2.5 px-2 pl-[0px] 333"
      data-message-id={message.id}
      data-message-role={message.role}
    >
      <AssistantAvatar />
      {/* 单条场景：独立白气泡样式在外层薄壳包回 */}
      <div className="flex min-w-0 flex-1 flex-col gap-0 space-y-2 rounded-2xl rounded-tl-none bg-white p-4 dark:border-dls-border dark:bg-dls-canvas">
        <AssistantMessageContent
          message={message}
          isStreaming={isStreaming}
          isLastStep={isLastStep}
        />
        {trailingStatus ? (
          <TrailingStatusContent status={trailingStatus} hasNewerUserTurn={hasNewerUserTurn} />
        ) : null}
      </div>
    </Message>
  ),
)

AssistantMessage.displayName = "AssistantMessage"

type UserMessageProps = {
  message: UIMessage
  isStreaming: boolean
}

// 先拆分落盘附件；结构化技能引用由 buildUserSkillPromptDisplayParts
// 结合当前会话的权威技能映射识别，避免把普通正文误渲染成胶囊。
const USER_ATTACHMENT_TOKEN_RE = new RegExp(`(${ATTACHMENT_FILE_TOKEN_SOURCE})`)

function renderHighlightedUserText(text: string, query: string | undefined, keyPrefix: string): React.ReactNode {
  const needle = query?.trim()
  if (!needle) return text

  const lowerText = text.toLowerCase()
  const lowerNeedle = needle.toLowerCase()
  const parts: React.ReactNode[] = []
  let start = 0
  let matchIndex = lowerText.indexOf(lowerNeedle)

  while (matchIndex >= 0) {
    if (matchIndex > start) parts.push(text.slice(start, matchIndex))
    const end = matchIndex + needle.length
    parts.push(
      <mark
        key={`${keyPrefix}:${matchIndex}`}
        {...{ [SEARCH_HIGHLIGHT_MARK_ATTR]: "true" }}
        className="rounded bg-amber-4/70 px-0.5 text-current"
      >
        {text.slice(matchIndex, end)}
      </mark>,
    )
    start = end
    matchIndex = lowerText.indexOf(lowerNeedle, start)
  }

  if (start < text.length) parts.push(text.slice(start))
  return parts
}

function UserSkillChip(props: { name: string; displayName: string; searchQuery?: string }) {
  return (
    <span
      className="mx-0.5 inline-flex items-center gap-1 rounded-lg bg-[#F0EFFE] px-2.5 py-1 text-xs font-medium text-[var(--mw-gray-2)] align-middle"
      title={props.displayName}
      data-skill-name={props.name}
    >
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" className="size-3.5 shrink-0" xmlns="http://www.w3.org/2000/svg">
        <path
          d="M7.6056404,0.87673438L6.6465096,6.0684457L10.1368122,6.0821896L5.3943589,13.123309L6.3534889,7.4110384L2.86318582,7.397294L7.6056404,0.87673438ZM7.6056404,0.000014495849L7.5390759,0.000014495849C7.3525925,0.027374493,7.1661263,0.10956648,6.9928675,0.31507045L6.9528956,0.36977443L2.17046873,6.8629584C1.970619909,7.1506701,1.944012906,7.4657264,2.10376441,7.7807827C2.25041437,8.0684948,2.54343474,8.2602377,2.86318618,8.2602377L5.3276544,8.273982L4.5417652,12.972637C4.4750612,13.369903,4.6882756,13.767151,5.047860399999999,13.931551C5.1545372,13.986399,5.2744405,14,5.3943591,14C5.647406800000001,14,5.8738624999999995,13.876703,6.0471039,13.643839L10.8295307,6.6027355C11.0293789,6.3150392,11.0559864,5.9999676,10.8962355,5.6849117C10.7363605,5.3698559,10.4831715,5.2054553,10.1368141,5.2054553L7.6723447,5.2054553L8.4449911,1.0820798C8.458217099999999,1.0136317,8.4716001,0.94516784,8.4716001,0.87671995C8.4716001,0.39726388,8.0852671,0,7.6456127,0L7.6056404,0.000014495849Z"
          fill="var(--mw-gray-2)"
        />
      </svg>
      {renderHighlightedUserText(props.displayName, props.searchQuery, `skill:${props.name}`)}
    </span>
  )
}

/** 落盘上传文件的胶囊:只显示文件名,hover(title)显示完整工作区相对路径。 */
function UserFileChip(props: { path: string; searchQuery?: string }) {
  const fileName = attachmentFileName(props.path)
  return (
    <span
      className="mx-0.5 inline-flex max-w-[16rem] items-center gap-1 rounded-full border border-[color:var(--mw-brand)]/25 bg-[color:var(--mw-brand-bg)] px-2.5 py-1 text-xs font-medium text-[color:var(--mw-brand)] align-middle"
      title={props.path}
    >
      <Paperclip className="size-3 shrink-0" />
      <span className="truncate">
        {renderHighlightedUserText(fileName, props.searchQuery, `file:${props.path}`)}
      </span>
    </span>
  )
}

/** 从用户消息文本中提取所有 `[附件文件:path]` 的工作区相对路径。 */
function extractAttachmentFilePaths(text: string): string[] {
  const re = new RegExp(`\\[${ATTACHMENT_FILE_TOKEN_SOURCE.slice(2, -2)}\\]`, "g")
  const paths: string[] = []
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    const path = attachmentFileTokenPath(match[0])
    if (path && !paths.includes(path)) paths.push(path)
  }
  return paths
}

/** 上传文件的对话卡片:图标+文件名+「类型 · 大小」,hover 显示引用按钮,点击卡片主体打开文件。 */
function UserFileCard({ path, onQuote }: { path: string; onQuote?: (filePath: string) => void }) {
  const { workspaceId, sessionId, statFile } = useMessageList()
  const { openTargets, onOpenTarget } = useOpenTargets()
  const fileName = attachmentFileName(path)
  const kind = classifyFilePreview(fileName)

  // 按工作区相对路径异步查询文件大小；文件已删除或查询失败时 size 为 null，显示 —。
  const { data: size } = useQuery({
    queryKey: ["user-file-card-stat", workspaceId, sessionId, path],
    queryFn: () => statFile?.(path, sessionId) ?? null,
    enabled: Boolean(statFile),
    staleTime: Infinity,
    retry: false,
  })

  // 在工作台已解析的产物目标里按路径匹配，命中且可收集时走精确预览通道；
  // 未命中时仍构造一个 exists:true 的 OpenTarget 交给 onOpenTarget 尝试打开。
  const localTarget: OpenTarget | null = React.useMemo(
    () => resolveCollectibleTargetByPath(path, openTargets) ?? null,
    [openTargets, path],
  )

  const handleOpen = () => {
    if (localTarget) {
      onOpenTarget?.(localTarget)
      return
    }
    // 兜底：直接按路径构造 OpenTarget 尝试打开（适用于 inbox 等尚未被
    // deriveOpenTargets 扫描到的文件）。
    onOpenTarget?.(fileTargetFromCatalogPath(path))
  }

  return (
    <div
      className={cn(
        "group/card flex items-center gap-3 rounded-xl bg-white px-3 py-2.5 mx-3 my-2.5 transition-shadow hover:shadow-sm dark:bg-[var(--mw-composer-inner)] cursor-pointer",
      )}
      onClick={handleOpen}
      title="点击打开文件"
    >
      <span className="flex size-9 shrink-0 items-center justify-center">
        <FileTypeIcon fileName={fileName} className="size-8 shrink-0" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-dls-text" title={path}>
          {fileName}
        </div>
        <div className="truncate text-xs text-dls-secondary" title={path}>
          {fileTypeLabel(fileName)} · {size != null ? formatBytes(size) : "—"}
        </div>
      </div>
      {onQuote ? (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onQuote(path); }}
          className="flex shrink-0 items-center gap-1 rounded-lg border border-dls-border bg-dls-surface px-2.5 py-1.5 text-xs font-medium text-dls-secondary opacity-0 transition-all hover:border-[color:var(--mw-brand)]/30 hover:bg-[color:var(--mw-brand-bg)] hover:text-[color:var(--mw-brand)] group-hover/card:opacity-100"
          title="引用文件到输入框"
        >
          <Reply className="size-3.5" />
        </button>
      ) : null}
    </div>
  )
}

function getMessageCreatedAt(message: UIMessage): Date | null {
  const created = opencodeMessageFacts(message)?.created
  if (typeof created === "number" && created > 0) return new Date(created)
  return null
}

/** 完成时刻：引擎落笔完成的 time.completed；缺失（如出错中断）时退回 createdAt。 */
function getMessageCompletedAt(message: UIMessage): Date | null {
  const completed = opencodeMessageFacts(message)?.completed
  if (typeof completed === "number" && completed > 0) return new Date(completed)
  return getMessageCreatedAt(message)
}

function formatMessageTime(ts: Date): string {
  const yyyy = ts.getFullYear()
  const mm = String(ts.getMonth() + 1).padStart(2, "0")
  const dd = String(ts.getDate()).padStart(2, "0")
  const hh = String(ts.getHours()).padStart(2, "0")
  const mi = String(ts.getMinutes()).padStart(2, "0")
  const ss = String(ts.getSeconds()).padStart(2, "0")
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`
}

/**
 * 把毫秒耗时格式化为简短文案，用于顶部状态行「已完成 1m19s」。
 *  - <60s    → "Xs"
 *  - <60m    → "Xm Xs"
 *  - <24h    → "Xh Xm Xs"
 *  - >=24h   → "Xd Xh Xm"
 * 0 或负值返回空串（时间戳缺失时不显示耗时）。
 */
function formatRunDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return ""
  const totalSec = Math.floor(ms / 1000)
  const d = Math.floor(totalSec / 86400)
  const h = Math.floor((totalSec % 86400) / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  if (d > 0) return `${d}d ${h}h ${m}m`
  if (h > 0) return `${h}h ${m}m ${s}s`
  if (m > 0) return `${m}m ${s}s`
  return `${s}s`
}

/**
 * 计算一条消息组（多 step）的执行耗时文案。
 *
 * 口径：首条 step 的 createdAt → 末条 step 的完成时刻（time.completed）。
 * 用 completed 而非末条 createdAt：单条消息的轮次 createdAt 差值为 0，会退化成
 * 「已完成但无耗时」；completed 反映真实生成时长，缺失（出错中断等）时退回
 * createdAt（此时单条轮次仍为 0 → 空串不显示，与旧口径一致）。
 * - finished：固定差值，不随时间变化。
 * - running：用「首条 createdAt → 当前时刻」，组件侧用 useRunningClock 触发重渲染。
 *
 * 返回 null 表示时间戳缺失（无法计算），状态行不显示耗时部分。
 * 导出仅供回归测试（与 message-segment 的 messageGroupRunStatus 同例）。
 */
export function computeRunDurationMs(
  items: UIMessageWithIndex[],
  runFinished: boolean,
  now: number,
): number | null {
  if (items.length === 0) return null
  const first = getMessageCreatedAt(items[0]!.message)
  if (!first) return null
  const firstMs = first.getTime()
  if (!runFinished) {
    return now - firstMs
  }
  const last = getMessageCompletedAt(items[items.length - 1]!.message)
  if (!last) return null
  return last.getTime() - firstMs
}

/**
 * 流式执行中的实时时钟——每秒触发一次重渲染，让「执行中 Xs」计时走起来。
 * runFinished 后停止计时（返回固定值），避免无谓重渲染。
 */
function useRunningClock(active: boolean): number {
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

/**
 * 检测聊天滚动容器（[data-session-messages]）是否出现垂直滚动条。
 *
 * 用于「过程信息溢出时自动收起已完成 step」交互：当屏幕出现滚动条时，
 * 把已执行完成的过程 step（工具调用、深度思考、内容输出）收起为「查看更多」，
 * 只保留最后一条正在执行的展开；再次溢出时继续收起新完成的 step。
 *
 * 实现细节：
 *  - 从 ref 元素向上 closest('[data-session-messages]') 找到聊天滚动容器
 *    （session-surface.tsx 的主滚动 div，class 含 overflow-y-auto）
 *  - ResizeObserver 监听容器和 MessageGroup 自身尺寸变化（流式输出撑高）
 *  - MutationObserver 监听子树内容变化（新 step 追加 / 文本流式增长）
 *  - requestAnimationFrame 节流，状态翻转时才 setState 避免无谓重渲染
 */
function useChatViewportOverflow(): {
  ref: React.RefObject<HTMLDivElement | null>
  isOverflowing: boolean
} {
  const ref = React.useRef<HTMLDivElement | null>(null)
  const [isOverflowing, setIsOverflowing] = React.useState(false)
  React.useEffect(() => {
    const el = ref.current
    if (!el) return
    const scroller = el.closest<HTMLElement>("[data-session-messages]")
    if (!scroller) return
    let frame = 0
    const check = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        // 4px 容差，避免亚像素导致频繁翻转
        const next = scroller.scrollHeight - scroller.clientHeight > 4
        setIsOverflowing((prev) => (prev === next ? prev : next))
      })
    }
    check()
    const ro = new ResizeObserver(check)
    ro.observe(scroller)
    ro.observe(el)
    const mo = new MutationObserver(check)
    mo.observe(scroller, { childList: true, subtree: true, characterData: true })
    return () => {
      cancelAnimationFrame(frame)
      ro.disconnect()
      mo.disconnect()
    }
  }, [])
  return { ref, isOverflowing }
}

function renderUserTextWithSkillChips(
  text: string,
  skillDisplayNames: Readonly<Record<string, string>>,
  searchQuery?: string,
) {
  let keyIndex = 0
  return text.split(USER_ATTACHMENT_TOKEN_RE).flatMap((segment) => {
    const key = `${keyIndex}:${segment}`
    keyIndex += 1
    const filePath = attachmentFileTokenPath(segment)
    if (filePath) return <UserFileChip key={key} path={filePath} searchQuery={searchQuery} />
    return buildUserSkillPromptDisplayParts(segment, skillDisplayNames).map((part) => {
      const partKey = `${key}:${keyIndex}`
      keyIndex += 1
      if (part.type === "skill") {
        return (
          <UserSkillChip
            key={partKey}
            name={part.machineName}
            displayName={part.displayName}
            searchQuery={searchQuery}
          />
        )
      }
      return (
        <React.Fragment key={partKey}>
          {renderHighlightedUserText(part.text, searchQuery, partKey)}
        </React.Fragment>
      )
    })
  })
}
const UserMessage = React.memo(
  ({ message, isStreaming }: UserMessageProps) => {
    const { onQuoteFile, searchQuery, skillDisplayNames } = useMessageList()

    // 提取用户消息中的所有落盘文件标记 `[附件文件:path]`，以便在文本气泡之外
    // 渲染为独立的可点击文件卡片。同时从展示文本中移除这些标记，避免作为纯文本显示。
    const rawText = message.parts
      .filter((part) => part.type === "text")
      .map((part) => (part as { text: string }).text)
      .join("")
    const filePaths = extractAttachmentFilePaths(rawText)
    const cleanText = stripUserMessageMachineText(rawText)
    const displayText = stripSessionLanguageUserPromptPrefix(cleanText)
    const hasTextContent = message.parts.some((part) => part.type === "text" && (part as { text: string }).text)
    // 直传文件 parts（图片/视频等按模型能力直传）：统一渲染文件卡片（图片不内嵌）；
    // 全部计入气泡门槛，纯图片消息不会渲染空气泡。
    const directFileParts = message.parts.filter(isFileUIPart)
    const hasFileParts = directFileParts.length > 0
    const hasVisibleText = displayText.trim().length > 0

    return (
      <Message
        className="mx-auto max-w-3xl px-2 pr-0 mr-0"
        data-message-id={message.id}
        data-message-role={message.role}
      >
        <div className="group flex w-full flex-row-reverse items-start gap-2.5">
          {/* <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-[color:var(--mw-brand-bg)] text-sm text-[color:var(--mw-brand)]">
            👤
          </div> */}
          <div className="flex min-w-0 max-w-full flex-1 flex-col items-end gap-1.5">
          {/* 落盘文件卡片：从文本标记中提取，在气泡上方独立渲染，可预览 + 可引用 */}
          {filePaths.length > 0 ? (
            <div className="flex max-w-[min(85%,36rem)] flex-col gap-2 sm:max-w-[min(75%,36rem)] text-[var(--mw-gray-1)] bg-[var(--mw-home-page)] rounded-3xl rounded-tr-[0px] dark:bg-[var(--mw-composer-shell)]">
              {filePaths.map((filePath) => (
                <UserFileCard key={filePath} path={filePath} onQuote={onQuoteFile} />
              ))}
            </div>
          ) : null}
          {/* 直传文件 parts（图片/视频等按模型能力直传）：统一渲染文件卡片（图片不内嵌）。
              包一层用户气泡，避免白卡片贴白页面。 */}
          {hasFileParts ? (
            <div className="flex max-w-[min(85%,36rem)] flex-col gap-2 rounded-3xl rounded-tr-[0px] bg-[var(--mw-home-page)] px-4 py-3 text-[var(--mw-gray-1)] sm:max-w-[min(75%,36rem)] dark:bg-[var(--mw-composer-inner)]">
              {directFileParts.map((part, index) => (
                <FileMessage key={`${part.url}-${index}`} part={part} tone="user" />
              ))}
            </div>
          ) : null}
          {/* 文本气泡：仅当有可见文本时显示；纯文件消息不显示空气泡 */}
          {hasTextContent && hasVisibleText ? (
            <MessageContent
              layoutId={message.id}
              // Short bubbles hug content (w-fit); long ones cap at max-w.
              // Pair overflow-x-hidden with overflow-y-auto to avoid a stray x-scrollbar.
              className="not-prose w-fit max-h-[14rem] max-w-[min(85%,36rem)] overflow-x-hidden overflow-y-auto rounded-[16px] rounded-tr-none bg-[var(--mw-home-page)] px-4 py-3 text-[16px] font-normal leading-6 text-[var(--mw-gray-1)] whitespace-pre-wrap sm:max-w-[min(75%,36rem)] overflow-x-auto dark:bg-[var(--mw-composer-inner)]"
            >
              {/* 文件标记已在上方独立卡片渲染，此处只渲染 skill 胶囊 */}
              {renderUserTextWithSkillChips(displayText, skillDisplayNames, searchQuery)}
            </MessageContent>
          ) : null}
          {!isStreaming ? (
            <div className="flex items-center gap-3 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
              {(() => {
                const ts = getMessageCreatedAt(message)
                if (!ts) return null
                return (
                  <span className="select-none text-[10px] leading-none text-[color:var(--mw-gray-4)]">
                    {formatMessageTime(ts)}
                  </span>
                )
              })()}
              <CopyMessageButton messages={[message]} />
            </div>
          ) : null}
          </div>
        </div>
      </Message>
    )
  }
)

UserMessage.displayName = "UserMessage"

type MessageComponentProps = {
  message: UIMessage
  isLastMessage: boolean
  isStreaming: boolean
  isLastStep: boolean
  /** 最后一条助手消息才传，透传到 AssistantMessage 气泡末尾渲染状态卡片。 */
  trailingStatus?: TrailingStatus | null
  /** 这一轮之后用户又发了新消息：上一条失败已经过期，只留文字。 */
  hasNewerUserTurn?: boolean
}

const MessageComponent = React.memo(
  ({ message, isLastMessage, isStreaming, isLastStep, trailingStatus, hasNewerUserTurn = false }: MessageComponentProps) => {
    if (isMafNoticeMessage(message)) {
      return <MafNoticeMessage notice={getMessagesText([message])} />
    }

    // 合成错误消息不再独立渲染：其内容由 trailingStatus 统一嵌入最后一条助手气泡。
    if (isSessionErrorMessage(message)) {
      return null
    }

    if (isEmptyMessage(message) && !isStreaming) {
      return (
        <EmptyMessage
          data-message-id={message.id}
          data-message-role={message.role}
        />
      )
    }

    if (message.role === "assistant") {
      return (
        <AssistantMessage
          message={message}
          isLastMessage={isLastMessage}
          isStreaming={isStreaming}
          isLastStep={isLastStep}
          trailingStatus={trailingStatus}
          hasNewerUserTurn={hasNewerUserTurn}
        />
      )
    }

    return (
      <UserMessage
        message={message}
        isStreaming={isStreaming}
      />
    )
  }
)

/** 高保真「重试」块的 loading 图标：双圆环（basic/loading-blue 组件形态）。
 *  自身无填充色，描边走 currentColor；旋转动画由调用方挂 animate-spin。 */
function LoadingRingIcon({ className }: { className?: string }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M8,12.5C10.485281,12.5,12.5,10.485281,12.5,8C12.5,5.5147185,10.485281,3.5,8,3.5C5.5147185,3.5,3.5,5.5147185,3.5,8C3.5,10.485281,5.5147185,12.5,8,12.5Z M8,14.5C11.58985,14.5,14.5,11.58985,14.5,8C14.5,4.4101491,11.58985,1.5,8,1.5C4.4101491,1.5,1.5,4.4101491,1.5,8C1.5,11.58985,4.4101491,14.5,8,14.5Z"
        fill="none"
        fillRule="evenodd"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  )
}

/**
 * 内容被合规检测拦下时的提示气泡。
 *
 * 刻意**不用** ErrorMessage 的错误态（红底 + destructive 文字）：内容被拦不是
 * 系统故障，用报错的样子呈现会让用户以为应用坏了、进而反复重试。这里用中性的
 * 提示态——极浅底 + 琥珀色圆形感叹号 + 常规正文色。
 */
function MafNoticeMessage({ notice }: { notice: string }) {
  if (!notice.trim()) return null
  return (
    <Message className="not-prose  flex w-full flex-col items-start gap-2 px-0">
      <div
        className="flex min-w-0 flex-row items-start gap-2 rounded-lg border px-3 py-2"
        style={{
          borderColor: "var(--mw-notice-line)",
          backgroundColor: "var(--mw-notice-surface)",
          color: "var(--mw-notice)",
        }}
        data-testid="maf-notice"
      >
        <CircleAlertIcon className="mt-0.5 shrink-0" />
        <p className="whitespace-pre-wrap text-sm" style={{ color: "var(--mw-text-body)" }}>
          {notice}
        </p>
      </div>
    </Message>
  )
}

MessageComponent.displayName = "MessageComponent"

function LoadingIcon() {
  return (
      <svg width="16" height="16" viewBox="0 0 18 18" style={{ animation: "spin 4s linear infinite" }}>
          <defs>
            <clipPath>
                <rect x="0" y="0" width="18" height="18" rx="0" />
            </clipPath>
        </defs>
        <g>
            <path d="M9,0.84375Q9.84375,0.84375,9.84375,1.6875L9.84375,4.21875Q9.84375,5.0625,9,5.0625Q8.15625,5.0625,8.15625,4.21875L8.15625,1.6875Q8.15625,0.84375,9,0.84375Z" fill="var(--mw-brand-400)" fillOpacity="1" />
            <path d="M9,12.65625Q9.84375,12.65625,9.84375,13.5L9.84375,16.03125Q9.84375,16.875,9,16.875Q8.15625,16.875,8.15625,16.03125L8.15625,13.5Q8.15625,12.65625,9,12.65625Z" fill="var(--mw-brand-400)" fillOpacity="1" />
            <path d="M17.015623599999998,8.859375C17.015625,9.3253649,16.6378646,9.703125,16.1718738,9.703125L13.64062363,9.703125C13.1746344,9.703125,12.796875,9.3253655,12.796875,8.859375C12.796875,8.3933844,13.1746344,8.015625,13.64062363,8.015625L16.1718738,8.015625C16.6378646,8.015625,17.015625,8.39338508,17.015623599999998,8.859375Z" fill="var(--mw-brand)" fillOpacity="1" />
            <path d="M5.203125,8.859375C5.2031255,9.3253655,4.8253658,9.703125,4.359375,9.703125L1.82812494,9.703125C1.36213467,9.703125,0.984375,9.3253655,0.984375,8.859375C0.984375,8.3933844,1.36213467,8.015625,1.82812494,8.015625L4.359375,8.015625C4.8253658,8.015625,5.2031255,8.3933844,5.203125,8.859375Z" fill="var(--mw-brand-400)" fillOpacity="1"/>
            <path d="M14.6683993,3.19019085375C14.997409600000001,3.5196107637500003,14.997409600000001,4.05327089375,14.6683993,4.38269099375L12.8796493,6.17369099375C12.5500965,6.50394869375,12.01516664,6.50435949375,11.68510574,6.1746098937500005C11.355044857,5.84486009375,11.354952842,5.3099288937499995,11.68489975,4.9800660937500005L13.4747744,3.19019085375C13.804323,2.86043122375,14.3388507,2.86043122375,14.6683993,3.19019085375Z" fill="var(--mw-brand-400)" fillOpacity="1"/>
            <path d="M6.31500935,11.54329331625C6.64476895,11.87284195625,6.64476895,12.40736935625,6.31500935,12.73691795625L4.5251344499999995,14.52679275625C4.1975779499999994,14.86624555625,3.6553432900000002,14.87120865625,3.32162879,14.537807956249999C2.987914279,14.20440845625,2.9923658,13.66217015625,3.33150929,13.33429285625L5.12025925,11.54329331625C5.4499356500000005,11.21278198025,5.9853327499999995,11.21278198025,6.31500935,11.54329331625Z" fill="var(--mw-brand-400)" fillOpacity="1"/>
            <path d="M3.3326949,3.19019085375C3.003684916,3.51961112375,3.003684916,4.05327129375,3.3326949,4.38269099375L5.1214449,6.17369099375C5.4510558,6.50361179375,5.9857113,6.50386379375,6.3156327999999995,6.17425369375C6.6455538,5.844642893750001,6.6458054,5.30998709375,6.3161950000000004,4.9800660937500005L4.5263196,3.19019085375C4.196771,2.86043122375,3.66224319,2.86043122375,3.3326949,3.19019085375Z" fill="var(--mw-brand-400)" fillOpacity="1"  />
            <path d="M11.68481942,11.54329329625C11.355059966,11.87284189625,11.355059966,12.40736935625,11.68481942,12.73691795625L13.474694,14.52679275625C13.8022501,14.86625095625,14.3444898,14.87121655625,14.6782064,14.53781345625C15.0119231,14.204409856249999,15.0074685,13.66216735625,14.6683187,13.33429265625L12.8795688,11.54329329625C12.5498925,11.21278268125,12.01449579,11.21278268125,11.68481942,11.54329329625Z" fill="var(--mw-brand-400)" fillOpacity="1" />
        </g>
    </svg>
  )
}
/**
 * 转录末尾活动指示：loading 文案 + 实时速率。
 *
 * `usageStats` 只有活动指示器（thinking/responding/waiting）会给：统计讲的是本轮速率，
 * 活动提示复用本组件时只取 loading 那截，
 * 不挂统计（高保的统计行也只画在「思考中」这类活动态右侧）。
 */
function AssistantIndicatorMessage({ label, showTip = false, usageStats }: {
  label: string
  showTip?: boolean
  usageStats?: LiveUsageStats
}) {
  return (
    <Message className="flex w-full max-w-3xl flex-wrap items-center gap-2 transition-opacity duration-150">
      <div className="flex flex-col gap-0">
        <div className="flex items-center gap-1.5 py-1 text-sm rounded-2xl rounded-tl-sm text-[var(--mw-gray-3)] dark:text-dls-foreground">
          <LoadingIcon/>
          <span className="shrink-0 text-[12px]">{label}</span>
          {/* 高保 3:1694：loading 右侧以竖线分隔的实时统计；
              任务刚启动、引擎还没发出任何用量时整块不渲染（只留 label）。 */}
          {usageStats ? (
            <MessageUsageStats rate={usageStats.rate} />
          ) : null}
          {/* 加载欢迎语：仅活动指示器（思考中/正在回复/压缩指示）展示。 */}
          {showTip ? <LoadingTip /> : null}
        </div>
      </div>
    </Message>
  )
}

const AssistantActivityIndicator = React.memo(({ status, usageStats }: {
  status: SessionActivityStatus
  usageStats: LiveUsageStats
}) => (
  <AssistantIndicatorMessage
    showTip
    label={`${getSessionActivityStatusLabel(status)}…`}
    usageStats={usageStats}
  />
))

/**
 * 转录末尾实时统计的输入：**当前这一轮**（末尾那组 assistant 消息）的速率。
 * 与最终行共用 MessageUsageStats 与同一口径，任务结束时数字不跳变（同一个消息组）。
 */
type LiveUsageStats = { rate: string | null }

AssistantActivityIndicator.displayName = "AssistantActivityIndicator"

interface ErrorMessageProps {
  error: string | null
  presentation?: MobileWorkError | null
  failure?: SessionFailureMetadata | null
  /** 合成错误消息挂载的轮次：一键上报的异常现场片段用它绑定轮次。 */
  turnKey?: string | null
  /** 上一段内容是 markdown 正文：中止卡（isAbort）不再加 mt-4（正文自带段落间距）。 */
  prevIsMarkdown?: boolean
  /** card：最新一次失败，占输入框上方的卡位；text：历史轮次，只留一行说明。 */
  variant?: SessionFailureVariant
}

function ErrorMessage({ error, presentation, failure, turnKey = null, prevIsMarkdown = false, variant = "card" }: ErrorMessageProps) {
  const messageList = useOptionalMessageList()
  // 右上角关闭：与「重新发送 / 继续执行」同一条已处理规则——卡片收起，原位留一行文字。
  // 会话级错误没有转录轮次，落会话键（与宿主 selectSessionFailureCardDismissed 的读法一致）。
  const dismissCard = messageList
    ? () => dismissSessionFailureCard(messageList.workspaceId, messageList.sessionId, sessionFailureCardKey(turnKey))
    : undefined
  // 中止原因只认随消息固化的元数据：模块级的「最近一次停止原因」只描述当前轮，
  // 拿它给历史消息补原因会在 10 分钟窗口内把旧消息误标成「用户停止」。
  const record: SessionFailureRecord | null = failure?.transient
    ? null
    : resolveSessionFailure({
        presentation,
        aborted: isAbortErrorText(error) || failure?.state === "abort",
        abortReason: failure?.abortReason ?? null,
        traceId: failure?.traceId ?? null,
        httpStatus: failure?.httpStatus ?? null,
        retryAttempt: failure?.retryAttempt ?? null,
        occurredAt: failure?.occurredAt,
      })
  if (failure?.intervened) return null
  if (record) {
    return (
      <div className={cn("w-full", prevIsMarkdown ? undefined : "mt-4")}>
        {variant === "text" ? (
          <SessionFailureText record={record} />
        ) : (
          <SessionFailureCard
            record={record}
            turnKey={turnKey}
            actionsDisabled={messageList?.failureActionsDisabled}
            onDismiss={dismissCard}
            onAction={messageList?.onFailureAction
              ? (action, anchor, cardKey) => messageList.onFailureAction?.(action, anchor, cardKey)
              : undefined}
          />
        )}
      </div>
    )
  }
  // 没有可归类身份的纯文本错误（或 transient 错误）：也走统一异常卡。
  // 标题给「任务未能完成」兜底，说明保留原始错误文本；动作只保留卡片自己能完成的
  // 上报/反馈，不渲染没有处理器的「重新发送」。
  const fallbackRecord: SessionFailureRecord = {
    identity: presentation?.id ?? "sessionFailed",
    state: "failure",
    code: presentation?.code ?? null,
    title: presentation?.title ?? resolveMobileWorkError("sessionFailed").title,
    description: presentation?.description ?? error ?? "",
    traceId: presentation?.traceId ?? null,
    httpStatus: presentation?.httpStatus ?? null,
    retryAttempt: null,
    occurredAt: Date.now(),
    actions: ["report", "feedback"],
    diagnostic: presentation ? buildMobileWorkErrorDiagnosticReport(presentation) : (error ?? ""),
  }
  return (
    <div className={cn("w-full", prevIsMarkdown ? undefined : "mt-4")}>
      {variant === "text" ? (
        <SessionFailureText record={fallbackRecord} />
      ) : (
        <SessionFailureCard
          record={fallbackRecord}
          turnKey={turnKey}
          actionsDisabled={messageList?.failureActionsDisabled}
          onDismiss={dismissCard}
        />
      )}
    </div>
  )
}

interface RetryMessageProps {
  status: RetryStatus
  /** attempt 到达阈值后出现:「终止」停止本次请求。 */
  onStop?: () => void
  /** attempt 到达阈值后出现:「重新发送」终止并原样重发上一条用户消息。 */
  onResend?: () => void
}

const RetryMessage = React.memo(({ status, onStop, onResend }: RetryMessageProps) => {
  const [seconds, setSeconds] = React.useState(() => retryDelaySeconds(status))
  const retryPresentation = React.useMemo(() => resolveMobileWorkError("sessionRetryInProgress"), [])

  React.useEffect(() => {
    const update = () => setSeconds(retryDelaySeconds(status))
    update()
    const timer = window.setInterval(update, 1000)
    return () => window.clearInterval(timer)
  }, [status])

  const info = seconds > 0
    ? t("session.retrying_in", { seconds, attempt: status.attempt })
    : t("session.retrying", { attempt: status.attempt })
  const action = status.action
  const showRetryActions = status.attempt >= SESSION_RETRY_BUTTON_ATTEMPT_THRESHOLD
    && (onStop !== undefined || onResend !== undefined)
  const showEngineMessage = status.message.trim() !== ""
    && status.message.trim() !== retryPresentation.description.trim()

  return (
    <div className="w-full space-y-2">
      <div className="flex items-start gap-6 rounded-lg border-[0.5px] border-[var(--mw-notice)] p-4">
        <LoadingRingIcon className="mt-[3px] shrink-0 animate-spin text-[var(--mw-skill-accent-orange)]" />
        <div className="min-w-0 flex-1 space-y-2">
          <MobileWorkErrorDisplay
            error={retryPresentation}
            variant="standard"
            className="space-y-0.5"
            titleClassName="whitespace-pre-wrap text-sm font-medium leading-[22px] text-[var(--mw-skill-accent-orange)]"
            descriptionClassName="whitespace-pre-wrap text-xs leading-[20px] text-[var(--mw-skill-accent-orange)]/80"
          />
          {showEngineMessage ? (
            <p className="whitespace-pre-wrap text-xs leading-[20px] text-[var(--mw-skill-accent-orange)]/80">{status.message}</p>
          ) : null}
          <p className="text-xs leading-[20px] text-[var(--mw-skill-accent-orange)]/80">{info}</p>
        </div>
      </div>
      {action ? (
        <div className="space-y-1 pt-2">
          <p className="text-xs font-medium text-[var(--mw-skill-accent-orange)]">{action.title}</p>
          <p className="text-xs text-[var(--mw-skill-accent-orange)]">{action.message}</p>
        </div>
      ) : null}
      {showRetryActions ? (
        <div className="space-y-2 pt-2">
          <p className="text-xs text-[var(--mw-skill-accent-orange)]">{t("session.retry_action_hint")}</p>
          <div className="flex gap-3">
            {onResend ? (
              <Button
                variant="outline"
                size="sm"
                className="h-7 border-[var(--mw-skill-accent-orange)] text-xs text-[var(--mw-skill-accent-orange)] bg-transparent hover:bg-[var(--mw-skill-accent-orange)]/8  hover:border-[var(--mw-skill-accent-orange)] hover:text-[var(--mw-skill-accent-orange)]"
                onClick={onResend}
              >
                {t("session.retry_resend")}
              </Button>
            ) : null}
            {onStop ? (
              <Button
                variant="outline"
                size="sm"
                className="h-7 border-[var(--mw-error)] text-xs text-[var(--mw-error)] bg-transparent hover:bg-[var(--mw-error)]/8 hover:border-[var(--mw-error)] hover:text-[var(--mw-error)]"
                onClick={onStop}
              >
                {t("session.retry_stop")}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
})

RetryMessage.displayName = "RetryMessage"

const isMessageEmptyGroup = (messages: UIMessageWithIndex[]) =>
  messages.every(message => isEmptyMessage(message.message));

const getRenderableMessages = (messages: UIMessageWithIndex[]) =>
  messages.flatMap((item) => {
    const renderableMessage = getRenderableMessage(item.message);

    return renderableMessage ? [{ ...item, message: renderableMessage }] : []
  })

function getRenderableMessage(message: UIMessage) {
  const parts = message.parts.filter((part) => part.type === "text" || part.type === "file");

  return parts.length > 0 ? { ...message, parts } : null;
}

interface AssistantMessageGroupProps {
  continuation: boolean
  precedesAutoCompaction: boolean
  items: UIMessageWithIndex[]
  messageCount: number
  messagesRef: React.RefObject<UIMessage[]>
  isStreaming: boolean
  /** 最后一条助手消息组才传，嵌入共享气泡末尾渲染状态卡片。 */
  trailingStatus?: TrailingStatus | null
  /** 本组是否为最后一条助手消息所在组：决定异常卡出卡还是只留一行文字（单卡槽）。 */
  isCurrentTurn: boolean
  /** 这一轮之后用户又发了新消息：上一条失败已经过期，只留文字。 */
  hasNewerUserTurn: boolean
}

/** 用于产物 part 的统一 allowParts 过滤——把 result_file/result_url 从
 *  process / result 段里剔除，这些已经抽到 deliverable 段统一渲染，
 *  若留在原 step 里会出现产物"显示两次"的问题。 */
function nonDeliverablePart(part: UIMessage["parts"][number]): boolean {
  if (part.type !== "dynamic-tool") return true
  const toolName = (part as { toolName?: string }).toolName
  if (toolName === AUTOMATION_CREATE_TOOL && parseAutomationReceipt(part.output)) return false
  return toolName !== "result_file" && toolName !== "result_url"
}

/** 在一段 processStepIndices 指定的范围内，把每个 step 的
 *  AssistantMessageContent 渲染到节点数组，step 之间加细分隔线。
 *  抽出工具函数，避免展开态 / 三段结构里重复写相同的分隔与运动包裹。
 *
 *  跨 step 合并：当可见区覆盖所有 step（viewMoreOpen=true 或无收起）时，
 *  把所有 step 的 groups 拼接后用 buildRenderedBlocks 统一渲染，实现
 *  工具调用 / 深度思考的跨 step 合并。收起区仍保持逐 step 渲染。
 */
function renderProcessSteps(params: {
  items: UIMessageWithIndex[]
  stepIndices: number[]
  lastContentGroupIndex: number
  isStreaming: boolean
  messagesLength: number
  layoutEnabled: boolean
  layoutTransition: unknown
  onLayoutAnimationComplete: () => void
  /** 哪些 step 允许带时间戳。单 resultStep 的场景下通常传 [resultIndex]，
   *  process 段则传 -1（不含时间戳），保证整个气泡只出现一次时间戳。 */
  allowTimestampForStepIndex?: number
  keyPrefix?: string
  /** 滚动溢出时，把除最后一条之外的已完成 step 收起为「查看更多」。 */
  collapseCompleted?: boolean
  /** 「查看更多」展开态。 */
  viewMoreOpen?: boolean
  /** 切换「查看更多」展开/收起。 */
  onToggleViewMore?: () => void
  /** 当前会话 ID，供 buildRenderedBlocks 渲染工具卡。 */
  sessionId: string
  /** 当前搜索关键词，供 MessageContent 高亮。 */
  searchQuery?: string
  /** 是否显示深度思考。 */
  showThinking: boolean
}): React.ReactNode[] {
  const {
    items,
    stepIndices,
    lastContentGroupIndex,
    isStreaming,
    messagesLength,
    layoutEnabled,
    layoutTransition,
    onLayoutAnimationComplete,
    allowTimestampForStepIndex = -1,
    keyPrefix = "step",
    collapseCompleted = false,
    viewMoreOpen = false,
    onToggleViewMore,
    sessionId,
    searchQuery,
    showThinking,
  } = params

  // 渲染单个 step 的公共逻辑——收起区和可见区共用，避免重复。
  const renderStep = (stepIndex: number): React.ReactNode | null => {
    const item = items[stepIndex]
    if (!item) return null
    const isLastMessage = item.index === messagesLength - 1
    const hasRenderableContent = item.message.parts.some(
      (p) =>
        p.type === "text" ||
        p.type === "file" ||
        (p.type === "dynamic-tool" && !isSubagentToolName(p.toolName)) ||
        p.type.startsWith("tool-"),
    )
    if (!hasRenderableContent && !isStreaming) return null
    const isLastStep =
      stepIndex === allowTimestampForStepIndex && stepIndex === lastContentGroupIndex
    return (
      <motion.div
        key={item.message.id}
        layoutId={layoutEnabled ? `msg-${item.message.id}` : undefined}
        layout={layoutEnabled ? (layoutTransition as any) : false}
        transition={layoutTransition as any}
        onLayoutAnimationComplete={onLayoutAnimationComplete}
      >
        <AssistantMessageContent
          message={item.message}
          isStreaming={isLastMessage && isStreaming}
          isLastStep={isLastStep}
          allowParts={nonDeliverablePart}
          showTimestamp={false}
          tailFold={
            collapseCompleted
              ? {
                  // 多 step 展开态（viewMoreOpen=true）联动强制展开；
                  // showButton=!shouldCollapse 保证任何时刻只有一层折叠按钮：
                  // 单 step（shouldCollapse=false）由 TailFold 出按钮，
                  // 多 step（shouldCollapse=true）由 step 级「查看更多」出按钮。
                  forceExpand: viewMoreOpen,
                  showButton: !shouldCollapse,
                }
              : undefined
          }
        />
      </motion.div>
    )
  }

  // 滚动溢出 + 多条 step：
  //   - 收起态（viewMoreOpen=false）：前 N-1 条 step 不渲染（=隐藏），仅最后 1 条可见。
  //   - 展开态（viewMoreOpen=true）：所有 step 可见，走跨 step 合并（工具/深度思考跨 step 并簇）。
  // 不用常驻 DOM + height 动画：展开态走跨 step 合并是不同的 DOM 结构，收起态直接
  // 不渲染前 N-1 条即可实现隐藏，避免「该隐藏时反而显示」的旧 bug（height 写死 auto）。
  const shouldCollapse = collapseCompleted && stepIndices.length > 1
  const visibleIndices = shouldCollapse && !viewMoreOpen ? [stepIndices[stepIndices.length - 1]!] : stepIndices

  // 可见 step 内容：当所有 step 都可见时，跨 step 合并渲染（工具/深度思考合并为一个块）。
  const contentNodes: React.ReactNode[] = []
  const allVisible = viewMoreOpen || !shouldCollapse
  if (allVisible && visibleIndices.length > 1) {
    // 收集所有可见 step 的 groups，拼接后统一渲染。
    const allGroups: AssistantRenderGroup[] = []
    for (const stepIndex of visibleIndices) {
      const item = items[stepIndex]
      if (!item) continue
      const filteredParts = item.message.parts.filter(nonDeliverablePart)
      const groups = getAssistantRenderGroups(filteredParts, showThinking)
      allGroups.push(...groups)
    }
    const blocks = buildRenderedBlocks(allGroups, { viewKey: items[0].message.id, sessionId, isStreaming, searchQuery })
    contentNodes.push(
      <motion.div
        key={`${keyPrefix}-merged`}
        layoutId={layoutEnabled ? `msg-${keyPrefix}-merged` : undefined}
        layout={layoutEnabled ? (layoutTransition as any) : false}
        transition={layoutTransition as any}
        onLayoutAnimationComplete={onLayoutAnimationComplete}
      >
        {blocks}
      </motion.div>,
    )
  } else {
    for (const stepIndex of visibleIndices) {
      const node = renderStep(stepIndex)
      if (node) contentNodes.push(node)
    }
  }

  // 「查看更多/收起」按钮——仅会话进行中（shouldCollapse=true）渲染。
  // 位置：收起态（viewMoreOpen=false）按钮在顶部（最后1条 step 上方）；
  // 展开态（viewMoreOpen=true）按钮在合并内容正下方（结果正文之前，非整条消息最下方）。
  const buttonNode = shouldCollapse ? (
    <button
      key={`${keyPrefix}-view-more-btn`}
      type="button"
      onClick={onToggleViewMore}
      className="flex items-center gap-1 rounded-md px-0.5 py-0.5 text-xs text-[var(--mw-brand-500)] transition-colors hover:text-[var(--mw-brand-600)]"
    >
      {viewMoreOpen ? t("session.process_view_less") : t("session.process_view_more")}
      {viewMoreOpen ? (
        <ChevronDown className="size-3.5 shrink-0" />
      ) : (
        <ChevronRight className="size-3.5 shrink-0" />
      )}
    </button>
  ) : null

  const rendered: React.ReactNode[] = buttonNode
    ? viewMoreOpen
      ? [...contentNodes, buttonNode]
      : [buttonNode, ...contentNodes]
    : contentNodes

  return rendered
}

/** deliverable 段内部的扁平产物行渲染：最多展示 5 项，超出显示滚动条。 */
function DeliverableList({
  rows,
}: {
  rows: DeliverableRow[]
}) {
  return (
    <div className="w-full flex flex-wrap gap-x-6 gap-y-2 rounded-lg max-h-[17rem] overflow-y-auto pr-1">
      {rows.map((row) =>
        row.kind === "file" ? (
          <ResultFileRow
            key={row.id}
            path={row.path!}
            displayName={row.displayName}
            variant="row"
          />
        ) : (
          <ResultUrlTool key={row.id} part={row.sourcePart as any} />
        ),
      )}
    </div>
  )
}

const MessageGroup = React.memo(function MessageGroup({
  continuation,
  precedesAutoCompaction,
  items: rawItems,
  messageCount,
  messagesRef,
  isStreaming,
  trailingStatus,
  isCurrentTurn,
  hasNewerUserTurn,
}: AssistantMessageGroupProps) {
  const { workspaceId, sessionId, onRevertToUserMessage, showThinking, searchQuery } = useMessageList()
  // 合成错误消息不进 step 渲染：它们不是正常回复内容。
  const items = rawItems.filter((it) => !isSessionErrorMessage(it.message))
  // 该组内合成错误消息的就地错误卡片——紧跟在出错的助手消息之后显示，
  // 而非集中到最后一条助手消息。
  const groupSessionError = extractGroupSessionError(rawItems)
  // 本轮是否被用户主动停止——事实源是与上报插件同一份的中止标记文件（会话级，
  // 见 status/abort-mark-store）。不再读 run 的终止意图：那份状态在轮结算时就复位了，
  // 消息落地后再读只会得到缺省档 timeout（「点了停止却显示执行超时」的成因）。
  // hook 必须留在下方流式空组早退之上（与 useRunningClock 同理，否则 React #300）。
  const userStopped = useAbortMarkStore(
    (state) => selectSessionAbortMark(state, workspaceId, sessionId) !== null,
  )
  const firstItem = items[0]
  const stepGroupId = firstItem?.message.id ?? "empty-assistant-group"
  const open = useSessionStepDisclosureStore((state) =>
    selectStepGroupOpen(state.stepGroupsByWorkspace, workspaceId, sessionId, stepGroupId),
  )
  const setStepGroupOpen = useSessionStepDisclosureStore((state) => state.setStepGroupOpen)
  const [isAnimating, setIsAnimating] = React.useState(false)
  const layoutEnabled = isAnimating && !isStreaming
  const layoutTransition = layoutEnabled
    ? { type: "spring" as const, bounce: 0.1, duration: 0.1 }
    : { duration: 0 }

  // 段级折叠态：process / deliverable 各自的展开/收起
  // 由列表持有临时偏好，虚拟行卸载后可恢复；不落全局 store，列表卸载即释放。
  // processOpen：finished 时默认收起（执行完成后收起），running 时由 ProcessSection
  // 内部强制展开（执行过程中不收起），符合用户确认的交互规则。
  const [processOpen, setProcessOpen] = useMessageViewBoolean("process")

  // 「查看更多」自动收起：聊天滚动容器出现滚动条时，把已执行完成的 process step
  // （工具调用、深度思考、内容输出）收起为「查看更多」，只保留最后一条正在执行
  // 的展开。独立于 ProcessSection 的 running/finished 逻辑，只在 ProcessSection
  // 展开时生效。
  //
  // 关键设计——迟滞 + 单向触发，避免与滚动检测 / ProcessSection 形成正反馈振荡：
  //  1. auto-latch：同一 step 数量下，一旦曾经检测到溢出（everOverflowed），
  //     就保持收起，不再因「收起后溢出消失」反向展开——打破「收起→溢出消失→
  //     展开→溢出出现→收起」的死循环。
  //  2. userOverride 三态（null | 'expanded' | 'collapsed'）：
  //       - null       → 按 auto-latch 逻辑（默认收起）
  //       - 'expanded' → 用户点过展开，保持展开，不再自动收起（新 step 到来也不重置）
  //       - 'collapsed'→ 用户从 expanded 主动再收起，恢复 auto-latch（= null）
  //  3. 新 step 追加（items.length 增加）：仅当用户未展开（override != 'expanded'）时
  //     重置 everOverflowed + userOverride，重新判定——符合「再次出现过程信息输出
  //     需要向上滚动时，再次收起」。用户已展开则保持展开，不被自动折叠。
  type UserOverride = null | "expanded" | "collapsed"
  const { ref: overflowRef, isOverflowing } = useChatViewportOverflow()
  const [viewMoreOpen, setViewMoreOpen] = useMessageViewBoolean("view-more")
  const userOverrideRef = React.useRef<UserOverride>(viewMoreOpen ? "expanded" : null)
  // 用 useState 而非 ref：保证溢出触发 latch 升时 React 正确重渲染（下一帧即生效），
  // 避免 ref 升了但渲染没跟上导致「查看更多」按钮晚一帧出现/不出现。
  const [everOverflowed, setEverOverflowed] = useMessageViewBoolean("overflowed")
  const prevItemCountRef = React.useRef(items.length)
  // effect 顺序：1) 先 step-count 变化 reset；2) 再当前溢出升 latch（只升不降）。
  // 用户已主动展开（override='expanded'）时不重置，保持展开不被自动折叠；
  // 用户未展开或已主动收起（override=null/'collapsed'）时正常重置。
  React.useEffect(() => {
    if (items.length > prevItemCountRef.current) {
      if (userOverrideRef.current !== "expanded") {
        userOverrideRef.current = null
        // 不重置 everOverflowed：items.length 变化触发的 effect 跑在 rAF 之前，
        // 此时 isOverflowing 仍是旧值（很可能是 false），重置会让 enableViewMore
        // 短暂为 false → 内容平铺「展开」→ 下一帧 rAF 升 true → 收起为查看更多，
        // 视觉上呈现「加载一条信息就自动展开再隐藏」的抖动。
        // latch 一旦升 true 即保持 true，新 step 加入只把交互态回到收起
        // （viewMoreOpen=false）；enableViewMore 由 isOverflowing effect 升 true。
        setViewMoreOpen(false)
      }
    }
    prevItemCountRef.current = items.length
  }, [items.length])
  React.useEffect(() => {
    if (isOverflowing) setEverOverflowed(true)
  }, [isOverflowing])

  // 是否启用「查看更多」分区（即 UI 结构：前 N-1 条包在折叠区、最后 1 条单独在外）。
  // 只要同一 step-count 内曾经溢出（everOverflowed=true）就保持启用，
  // 不会因「收起后溢出消失 / 用户展开」反向关掉结构——：
  //   · 用户从展开态还能再点"收起"回到折叠；
  //   · 收起后溢出消失 → 不再反向切回全平铺 → 根绝和 ProcessSection / 滚动
  //     检测的正反馈抖动。
  // 实际的展开 / 收起视觉由 viewMoreOpen（state + 用户交互）控制。
  // finished 时 ProcessSection 默认收起（processOpen=false），内容不渲染，
  // enableViewMore 即使为 true 也不生效（renderProcessSteps 不被调用）。
  const enableViewMore = everOverflowed

  const lastItem = items[items.length - 1]
  // 尾部 hover 操作栏与积分查询的唯一可见判据：本轮有正文可展示。
  // lastTextMessage 也是后续 hover 动作取 id / 时间戳的唯一事实源。
  const lastTextMessage = lastItem ? getLastTextPart(lastItem.message) : null
  const runFinished = !isStreaming
  // 只有该消息组内的权威错误卡能把本轮标成失败。trailingStatus.error 是会话级
  // 兜底，可能来自下一条尚未落成 user 消息的发送失败，不能反向污染上一轮。
  const runStatus: RunStatus = messageGroupRunStatus(!runFinished, groupSessionError !== null, groupSessionError?.failure?.intervened === true)
  // 流式中实时计时，让顶部状态行「执行中 Xs」走起来；完成后停表避免无谓重渲染。
  // hooks 必须留在流式空组早退之上：已终止的会话再次进入流式会走该分支，
  // 若跳过末尾 hook 会触发 React #300（hook 数量变少）并卸载整棵树。
  const now = useRunningClock(runStatus === "running")
  const classified: ClassifiedGroup = React.useMemo(
    () => classifyMessageSegments(items),
    [items],
  )
  // 任务级意见上报：消息 hover「...」→ 一键上报（意见反馈弹窗，预填轮次开篇语）。
  // 与上面两个 hook 同理必须留在流式空组早退之上（跳过 hook 会触发 React #300）。
  const [issueReportContent, setIssueReportContent] = React.useState<string | null>(null)
  const openIssueReport = React.useCallback(() => {
    if (!lastTextMessage) return
    const turn = deriveMessageTurn(messagesRef.current, lastTextMessage.id)
    setIssueReportContent(turn > 0 ? t("session.issue_report_turn_prefix", { turn }) : "")
  }, [lastTextMessage, messagesRef])

  // 本轮积分：锚点是 assistant 消息的 parentID（= 该轮用户消息 id，与网关 x-msg-id 同源）。
  // 续跑段（output-length / 压缩后的 synthetic 用户消息）会带第二个 id，全部查询后求和。
  // 失败轮（失败/超时/安全拦截）由云端按失败返还，界面固定显示 0；成功轮等结算后再读数。
  // 外部（用户自配）模型轮次不过云犀网关、不产生积分记账：不查询，尾部隐藏消耗项
  // （判定与上报 modelSource 同源，见 turn-points 的 isInnerRound）。
  const turnMsgIds = React.useMemo(
    () => readTurnMsgIds(rawItems.map((entry) => entry.message)),
    [rawItems],
  )
  const turnProviderIds = React.useMemo(
    () => readTurnProviderIds(rawItems.map((entry) => entry.message)),
    [rawItems],
  )
  const innerProviderIds = useInnerProviderIds()
  const roundIsInner = isInnerRound(turnProviderIds, innerProviderIds)
  const groupOutcome = resolveGroupRunStatus(rawItems, userStopped || groupSessionError?.failure?.intervened === true)
  const hasFinalUsageRow = !isStreaming && lastTextMessage !== null
  const pointUsage = useTurnPointUsage(
    turnMsgIds,
    hasFinalUsageRow && roundIsInner,
    isFailedTurnOutcome(groupOutcome),
  )

  // 流式期间空组（消息壳已建、part 未到达）不渲染：空气泡会与列表底部的
  // LoadingMessage / 活动指示重复。非流式空组不早退——落到下方统一尾部决策：
  // 有 groupSessionError 渲染错误卡片，否则由 renderableItems 空兜底 EmptyMessage。
  // 「空组怎么显示」只在尾部决策一次；此前非流式早退会先一步 return EmptyMessage,
  // 把 0 产出失败轮次（如 provider 400）的合成错误卡片整个吞掉。
  if (isStreaming && (!lastItem || isMessageEmptyGroup(items))) return null

  const durationMs = computeRunDurationMs(items, runFinished, now)
  const durationLabel = durationMs != null ? formatRunDuration(durationMs) : null

  // 消息尾部统计（两处尾部行共用同一份）：四项全取**本轮**——都传本轮那一组
  // 消息，理由见 UsageStats。
  const runMessages = rawItems.map((entry) => entry.message)
  const runElapsedMs = readRunElapsedMs(runMessages, {
    running: runStatus === "running",
    now,
  })
  // 速率的分母是生成时段（首 token → 末 token），与上面的「耗时」不是同一个量。
  const runGeneration = readRunGeneration(runMessages)
  const usageStats: UsageStats = {
    rate: formatTokensPerSecond(runGeneration.outputTokens, runGeneration.generationMs ?? 0),
    elapsedLabel: runElapsedMs != null ? formatRunDuration(runElapsedMs) : null,
    outcome: groupOutcome,
    points: pointUsage.points,
    pointsPending: pointUsage.pending,
  }

  // 最后一条有内容的 step 索引——分两段使用：
  //  - result 段出现（resultStepIndex != null）时，时间戳归 result 段；
  //  - 流式中（resultStepIndex == null）时，时间戳归 process 段最后一条。
  const lastContentGroupIndex = (() => {
    if (classified.resultStepIndex != null) return classified.resultStepIndex
    const indices = items
      .map((item, i) => ({ item, i }))
      .filter(({ item }) => {
        const hasContent = item.message.parts.some(
          (p) =>
            p.type === "text" ||
            p.type === "file" ||
            (p.type === "dynamic-tool" && !isSubagentToolName(p.toolName)) ||
            p.type.startsWith("tool-"),
        )
        return hasContent || isStreaming
      })
      .map(({ i }) => i)
    return indices.length ? indices[indices.length - 1]! : -1
  })()

  const renderableItems = getRenderableMessages(items)

  const issueFeedbackSlot =
    issueReportContent !== null ? (
      <IssueFeedbackDialog
        open
        onClose={() => setIssueReportContent(null)}
        defaultContent={issueReportContent}
        session={{ workspaceId, sessionId }}
      />
    ) : null

  // —— 纯对话早退：没有执行、没有产物，直接扁平渲染 step，不套三段容器。
  // 保留：共享头像 + 共享气泡 + step 间细分隔线 + 最后一条时间戳。
  if (classified.isConversational) {
    return renderPlainConversationalGroup({
      continuation,
      precedesAutoCompaction,
      items,
      messageCount,
      isStreaming,
      lastContentGroupIndex,
      layoutEnabled,
      layoutTransition,
      setIsAnimating,
      open,
      lastTextMessage,
      renderableItems,
      workspaceId,
      sessionId,
      stepGroupId,
      setStepGroupOpen,
      onRevertToUserMessage,
      classified,
      runStatus,
      durationLabel,
      trailingStatus: trailingStatus ?? null,
      groupSessionError,
      isCurrentTurn,
      hasNewerUserTurn,
      usageStats: usageStats,
      roundIsInner,
      completionMessages: runMessages,
      onIssueReport: openIssueReport,
      issueFeedbackSlot,
    })
  }

  const messagesLength = messageCount
  const processHasSteps = classified.processStepIndices.length > 0
  const resultHasStep = classified.resultStepIndex != null
  const deliverableHasRows = classified.deliverableCount > 0
  // 结果正文分块（与 AssistantMessageContent 渲染同源，SSOT；空 text 已被过滤）：
  // 首块类型供正文容器免 mt-4 判定；末块类型供「已中止」卡间距判定——
  // 中止卡上一段是 markdown 正文时不加 mt-4（正文自带段落间距）。
  const resultGroups = resultHasStep
    ? getAssistantRenderGroups(items[classified.resultStepIndex!].message.parts, showThinking)
    : []
  const resultFirstIsMarkdown = resultGroups[0]?.kind === "text"
  const resultLastIsMarkdown = resultGroups.at(-1)?.kind === "text"

  return (
    <LayoutGroup>
      <div ref={overflowRef} className="group/message-group flex flex-col gap-2">
        <Steps
          className="mx-auto w-full"
          open={open}
          onOpenChange={(next) => {
            setIsAnimating(true)
            setStepGroupOpen(workspaceId, sessionId, stepGroupId, next)
          }}
        >
          <StepsContent>
            {/* 展开态：共享一个 AI 头像 + 共享一个大背景气泡；
                气泡内按设计稿结构排列：顶部状态行 → 执行过程 → 结果正文 → 产物区。 */}
            <div className="flex w-full flex-col items-start">
              {/* 全组共享 AI 头像 + 名称 */}
              {!continuation ? <AssistantAvatar /> : null}
              {/* 共享大背景气泡：顶部状态行 + 执行过程 + 结果正文 + 产物区 */}
              <div className="flex min-w-0 w-full flex-1 flex-col bg-transparent py-1 dark:border-dls-border">
                {/* 顶部状态行 + 可折叠执行过程（流式展开/完成收起）。
                    hasSteps=false 时只显示状态行（如只有结果无过程的情形）。 */}
                <ProcessSection
                  continuation={continuation}
                  status={runStatus}
                  durationLabel={durationLabel}
                  hasSteps={processHasSteps}
                  open={processOpen}
                  onOpenChange={setProcessOpen}
                >
                  {processHasSteps ? (
                    renderProcessSteps({
                      items,
                      stepIndices: classified.processStepIndices,
                      lastContentGroupIndex,
                      isStreaming,
                      messagesLength,
                      layoutEnabled,
                      layoutTransition,
                      onLayoutAnimationComplete: () => setIsAnimating(false),
                      // result 段存在时 process 段不含时间戳；流式中 process 最后一条带
                      allowTimestampForStepIndex: resultHasStep ? -1 : lastContentGroupIndex,
                      keyPrefix: "proc",
                      // 流式中启用「查看更多」分区结构（曾经溢出就保持启用，避免振荡
                      // + 让用户能再收起）；当前轮结束后移除「查看更多」，过程步骤全部
                      // 平铺，改由外层 ProcessSection 的「已完成」折叠箭头统一展开/收起查看。
                      collapseCompleted: enableViewMore && isStreaming,
                      // 用户展开（override=expanded）后 viewMoreOpen=true 且不再被自动收起；
                      // 用户主动再收起（override=null→回到 auto-latch，viewMoreOpen=false）。
                      viewMoreOpen:
                        userOverrideRef.current === "expanded" ? true : viewMoreOpen,
                      onToggleViewMore: () => {
                        // 三态流转：
                        //  1. 用户从收起态（viewMoreOpen=false）点展开
                        //     → override='expanded'，保持展开不再自动收起
                        //  2. 用户从展开态（viewMoreOpen=true）再点收起
                        //     → override=null（恢复 auto-latch），即「主动再收起则继续
                        //        根据之前逻辑隐藏内容」
                        if (userOverrideRef.current === "expanded") {
                          userOverrideRef.current = null
                          setViewMoreOpen(false)
                        } else {
                          userOverrideRef.current = "expanded"
                          setViewMoreOpen(true)
                        }
                      },
                      sessionId,
                      searchQuery,
                      showThinking,
                    })
                  ) : null}
                </ProcessSection>

                {/* 结果正文：最后一条有内容的 step（收尾总结）；永远展开，无折叠控件。
                    首块是 markdown 正文时不加 mt-4（状态行 mb-[16px] 已够），
                    工具折叠条/深度思考卡开头则保留与执行过程的间距。 */}
                {resultHasStep ? (
                  (() => {
                    const processCollapsed = isProcessSectionCollapsed(
                      processHasSteps,
                      runStatus === "running",
                      processOpen,
                    )
                    // 与执行过程的分隔间距：过程内容可见（展开态）时恒需 16px；
                    // 折叠时过程不可见，仅首块非 markdown 才补 16px（markdown
                    // 正文贴合状态行）；无过程时状态行 mb-[16px] 已提供，不叠加。
                    const needGap = processHasSteps && (processCollapsed ? !resultFirstIsMarkdown : true)
                    return (
                      <div className={cn("space-y-3", needGap ? "mt-4" : undefined)}>
                        {renderProcessSteps({
                          items,
                          stepIndices: [classified.resultStepIndex!],
                          lastContentGroupIndex,
                          isStreaming,
                          messagesLength,
                          layoutEnabled,
                          layoutTransition,
                          onLayoutAnimationComplete: () => setIsAnimating(false),
                          allowTimestampForStepIndex: lastContentGroupIndex,
                          keyPrefix: "res",
                          sessionId,
                          searchQuery,
                          showThinking,
                        })}
                      </div>
                    )
                  })()
                ) : null}

                {items.flatMap(item => item.message.parts.flatMap(part => {
                  if (part.type !== "dynamic-tool" || part.toolName !== AUTOMATION_CREATE_TOOL) return [];
                  const receipt = parseAutomationReceipt(part.output);
                  return receipt ? [<AutomationResultCard key={part.toolCallId} receipt={receipt} />] : [];
                }))}
                {/* 产物区：扁平文件行完整列表展示 */}
                {deliverableHasRows ? (
                  <DeliverableSection>
                    <DeliverableList rows={classified.deliverableRows} />
                  </DeliverableSection>
                ) : null}
                {/* 该组合成错误 + 会话级状态卡片（重试/网络门/兜底错误）。
                    中止卡上一段是 markdown 正文（无产物区）时不加 mt-4。 */}
                {trailingStatus || groupSessionError ? (
                  <TrailingStatusContent
                    prevIsMarkdown={resultLastIsMarkdown && !deliverableHasRows}
                    status={trailingStatus ?? {
                      retryStatus: null,
                      networkGate: null,
                      error: null,
                      errorPresentation: null,
                    }}
                    groupSessionError={groupSessionError}
                    isCurrentTurn={isCurrentTurn}
                    hasNewerUserTurn={hasNewerUserTurn}
                  />
                ) : null}
            </div>
            </div>
          </StepsContent>
        </Steps>

        <AnimatePresence initial={false}>
          {/* 折叠态：结构与展开态一致；只渲染最后一条有内容的 step
              + 右下角摘要角标（过程 N 步 · 产物 M 个） */}
          {!open ? (
            <div className="flex w-full max-w-3xl flex-row items-start gap-2.5 px-2">
              {!continuation ? <AssistantAvatar /> : null}
              <div className="flex min-w-0 flex-1 flex-col gap-0 rounded-2xl rounded-tl-none bg-white p-4 dark:border-dls-border dark:bg-dls-canvas">
                {(() => {
                  let target: (UIMessageWithIndex & { isLastMessage: boolean }) | null = null
                  for (let i = items.length - 1; i >= 0; i--) {
                    const it = items[i]!
                    const hasAnyContent = it.message.parts.some(
                      (p) =>
                        p.type === "text" ||
                        p.type === "file" ||
                        (p.type === "dynamic-tool" && !isSubagentToolName(p.toolName)) ||
                        p.type.startsWith("tool-"),
                    )
                    const renderable = getRenderableMessage(it.message)
                    if (renderable || (!target && hasAnyContent)) {
                      target = {
                        ...it,
                        message: renderable ?? it.message,
                        isLastMessage: it.index === messageCount - 1,
                      }
                      if (renderable) break
                    }
                  }
                  if (!target) return null
                  const { message: targetMsg, isLastMessage } = target

                  return (
                    <>
                      <motion.div
                        key={targetMsg.id}
                        layoutId={layoutEnabled ? `msg-${targetMsg.id}` : undefined}
                        layout={layoutEnabled ? (layoutTransition as any) : false}
                        transition={layoutTransition as any}
                        onLayoutAnimationComplete={() => setIsAnimating(false)}
                      >
                        <AssistantMessageContent
                          message={targetMsg}
                          isStreaming={isLastMessage && isStreaming}
                          isLastStep={true}
                          showTimestamp={false}
                        />
                      </motion.div>
                      {/* 折叠态摘要角标：过程 N 步 · 产物 M 个（非纯对话才显示） */}
                      {!classified.isConversational ? (
                        <div className="mt-2 self-end">
                          <span className="rounded-full bg-gray-50 px-2 py-0.5 text-[11px] text-[var(--mw-gray-4)]">
                            {t("session.process_summary", {
                              steps: classified.processStepIndices.length + (classified.resultStepIndex != null ? 1 : 0),
                            })}
                            {classified.deliverableCount > 0
                              ? t("session.deliverable_count_suffix", { count: classified.deliverableCount })
                              : ""}
                          </span>
                        </div>
                      ) : null}
                    </>
                  )
                })()}
            </div>
            </div>
          ) : null}
        </AnimatePresence>

        {lastTextMessage && !isStreaming && (
          <div className="flex w-full min-w-0 flex-nowrap items-center gap-2 opacity-0 transition-opacity duration-150 group-hover/message-group:opacity-100">
            <MessageActions className="flex items-center gap-4">
              <CopyMessageButton messages={renderableItems.map((item) => item.message)} />
              <MessageFeedbackActions messageId={lastTextMessage.id} />
              <MessageAction tooltip={t("session.revert_label")}>
                <button
                  type="button"
                  aria-label={t("session.revert_label")}
                  className={MESSAGE_ACTION_HIT_CLASS}
                  onClick={() => onRevertToUserMessage(lastTextMessage.id)}
                >
                  <MessageActionUndoIcon />
                </button>
              </MessageAction>
              <IssueReportMenuItem onSelect={openIssueReport} />
            </MessageActions>
            {/* 本轮积分与终态：与实时行同源（高保 3:1958 的四项统计在操作栏内）。 */}
            <MessageUsageStats
              points={usageStats.points}
              pointsPending={usageStats.pointsPending}
              hideConsumptionItem={!roundIsInner}
              className="gap-2"
              rate={usageStats.rate}
              durationLabel={usageStats.elapsedLabel}
              status={usageStats.outcome}
            />
            <MessageCompletionDetails messages={runMessages} />
          </div>
        )}
        {issueFeedbackSlot}
        {/* 空组兜底只在「无错误可展示」时出现：有合成错误卡片 / 会话级状态卡片
            （重试、网络门、兜底错误）时,EmptyMessage 是同屏噪音且会掩盖失败。 */}
        {renderableItems.length === 0 && !precedesAutoCompaction && !isStreaming && !groupSessionError && !trailingStatus ? <EmptyMessage /> : null}
      </div>
    </LayoutGroup>
  )
})

/**
 * 纯对话（isConversational=true）的 MessageGroup 渲染：不套三段容器，
 * 扁平 step + 共享头像 + 共享气泡，视觉与旧版一致，零回归。
 * 抽出为独立函数，避免 MessageGroup 内 if 分支嵌套过深。
 */
function renderPlainConversationalGroup(params: {
  continuation: boolean
  precedesAutoCompaction: boolean
  items: UIMessageWithIndex[]
  messageCount: number
  isStreaming: boolean
  lastContentGroupIndex: number
  layoutEnabled: boolean
  layoutTransition: unknown
  setIsAnimating: (b: boolean) => void
  open: boolean
  lastTextMessage: UIMessage | null
  renderableItems: UIMessageWithIndex[]
  workspaceId: string
  sessionId: string
  stepGroupId: string
  setStepGroupOpen: (w: string, s: string, g: string, next: boolean) => void
  onRevertToUserMessage: (id: string) => void
  classified: ClassifiedGroup
  /** 执行状态：流式 running / 完成 finished。仅在 finished 时渲染顶部状态行。 */
  runStatus: RunStatus
  /** 执行耗时文案，如 "1m19s"；null 时不显示耗时部分。 */
  durationLabel: string | null
  /** 状态卡片（重试/网络门/兜底错误），嵌入气泡末尾。 */
  trailingStatus: TrailingStatus | null
  /** 该组合成错误消息的就地错误卡片。 */
  groupSessionError: GroupSessionError | null
  /** 本组是否为最后一条助手消息所在组：决定异常卡出卡还是只留一行文字（单卡槽）。 */
  isCurrentTurn: boolean
  /** 这一轮之后用户又发了新消息：上一条失败已经过期，只留文字。 */
  hasNewerUserTurn: boolean
  /** 本轮的积分、速率、耗时与终态（与实时行、结构化分组同源，见 UsageStats）。 */
  usageStats: UsageStats
  /** 本轮是否内部（官方）模型：外部模型轮隐藏尾部消耗项（判定见 turn-points）。 */
  roundIsInner: boolean
  completionMessages: UIMessage[]
  /** 打开任务级意见上报弹窗（预填当前轮次开篇语）。 */
  onIssueReport: () => void
  /** 意见反馈弹窗节点（每个消息组持有一个实例，关闭时不渲染）。 */
  issueFeedbackSlot: React.ReactNode
}): React.ReactNode {
  const {
    continuation,
    precedesAutoCompaction,
    items,
    messageCount,
    isStreaming,
    lastContentGroupIndex,
    layoutEnabled,
    layoutTransition,
    setIsAnimating,
    open,
    lastTextMessage,
    renderableItems,
    workspaceId,
    sessionId,
    stepGroupId,
    setStepGroupOpen,
    onRevertToUserMessage,
    runStatus,
    durationLabel,
    trailingStatus,
    groupSessionError,
    isCurrentTurn,
    hasNewerUserTurn,
    usageStats,
    roundIsInner,
    completionMessages,
  } = params
  const messagesLength = messageCount

  const renderStepsFlat = () => {
    const rendered: React.ReactNode[] = []
    let hasPrevious = false
    items.forEach((item, groupIndex) => {
      const isLastMessage = item.index === messagesLength - 1
      const isLastStep = groupIndex === lastContentGroupIndex
      const hasRenderableContent = item.message.parts.some(
        (p) => p.type === "text" || p.type === "step-start",
      )
      if (!hasRenderableContent && !isStreaming) return

      if (hasPrevious) {
        rendered.push(
          <div
            key={`sep-${item.message.id}`}
            className="my-3 h-px w-full bg-[var(--mw-gray-7)]"
          />,
        )
      }
      rendered.push(
        <motion.div
          key={`${groupIndex}-${item.message.id}`}
          layoutId={layoutEnabled ? `msg-${item.message.id}` : undefined}
          layout={layoutEnabled ? (layoutTransition as any) : false}
          transition={layoutTransition as any}
          onLayoutAnimationComplete={() => setIsAnimating(false)}
        >
          <AssistantMessageContent
            message={item.message}
            isStreaming={isLastMessage && isStreaming}
            isLastStep={isLastStep}
            showTimestamp={false}
          />
        </motion.div>,
      )
      hasPrevious = true
    })
    return rendered
  }

  return (
    <LayoutGroup>
      <div className="group/message-group flex flex-col gap-2">
        <Steps
          className="mx-auto w-full max-w-[1038px]"
          open={open}
          onOpenChange={(next) => {
            setIsAnimating(true)
            setStepGroupOpen(workspaceId, sessionId, stepGroupId, next)
          }}
        >
          <StepsContent>
            <div className="flex w-full flex-col items-start gap-2.5 px-2 pl-[0px]">
              {!continuation ? <AssistantAvatar /> : null}
              <div className="flex min-w-0 w-full flex-1 flex-col rounded-2xl rounded-tl-none py-1 dark:border-dls-border">
                {/* 顶部状态行：running 显示「执行中 耗时」（走表实时，与 ProcessSection 同款
                    不带「·」），非 running 有错误卡时显示「报错」，否则「已完成 · 耗时」。
                    不带折叠箭头。样式与 ProcessSection 顶部状态行一致，保持气泡间视觉统一，
                    避免纯对话轮次执行中整行空白。
                    空组（0 产出失败轮次）lastContentGroupIndex=-1 且非 running，不显示
                    「已完成」——失败轮次标已完成会误导，组内只有紧随的错误卡片。 */}
                {!continuation && (lastContentGroupIndex !== -1 || runStatus === "running") ? (
                  <div className="group flex items-center gap-1 pb-2">
                    <span className="text-[13px] leading-none text-[var(--mw-gray-3)] dark:text-[var(--mw-text-muted-dark)] dark:group-hover:text-[var(--mw-process-row-hover-text)]">
                      {runStatus === "running" ? t("session_status.running") : runStatus === "stopped" ? t("session.usage_status_stopped") : runStatus === "failed" ? t("session_status.error") : t("session_status.done")}
                    </span>
                    {durationLabel ? (
                      <span className="text-[13px] leading-none text-[var(--mw-gray-3)] dark:text-[var(--mw-text-muted-dark)] dark:group-hover:text-[var(--mw-process-row-hover-text)]">{runStatus === "running" ? "" : " · "}{durationLabel}</span>
                    ) : null}
                  </div>
                ) : null}
                {renderStepsFlat()}
                {/* 该组合成错误 + 会话级状态卡片（重试/网络门/兜底错误） */}
                {trailingStatus || groupSessionError ? (
                  <TrailingStatusContent
                    status={trailingStatus ?? {
                      retryStatus: null,
                      networkGate: null,
                      error: null,
                      errorPresentation: null,
                    }}
                    groupSessionError={groupSessionError}
                    isCurrentTurn={isCurrentTurn}
                    hasNewerUserTurn={hasNewerUserTurn}
                  />
                ) : null}
            </div>
            </div>
          </StepsContent>
        </Steps>

        <AnimatePresence initial={false}>
          {!open ? (
            <div className="flex w-full max-w-3xl flex-row items-start gap-2.5 px-2">
              {!continuation ? <AssistantAvatar /> : null}
              <div className="flex min-w-0 flex-1 flex-col rounded-2xl rounded-tl-none bg-white p-4 dark:border-dls-border dark:bg-dls-canvas">
                {(() => {
                  let target: (UIMessageWithIndex & { isLastMessage: boolean }) | null = null
                  for (let i = items.length - 1; i >= 0; i--) {
                    const it = items[i]!
                    const renderable = getRenderableMessage(it.message)
                    if (renderable) {
                      target = {
                        ...it,
                        message: renderable,
                        isLastMessage: it.index === messageCount - 1,
                      }
                      break
                    }
                  }
                  if (!target) return null
                  const { message: targetMsg, isLastMessage } = target
                  return (
                    <motion.div
                      key={targetMsg.id}
                      layoutId={layoutEnabled ? `msg-${targetMsg.id}` : undefined}
                      layout={layoutEnabled ? (layoutTransition as any) : false}
                      transition={layoutTransition as any}
                      onLayoutAnimationComplete={() => setIsAnimating(false)}
                    >
                      <AssistantMessageContent
                        message={targetMsg}
                        isStreaming={isLastMessage && isStreaming}
                        isLastStep={true}
                        showTimestamp={false}
                      />
                    </motion.div>
                  )
                })()}
            </div>
            </div>
          ) : null}
        </AnimatePresence>

        {lastTextMessage && !isStreaming && (
          <div className="flex w-full min-w-0 flex-nowrap items-center gap-2 opacity-0 transition-opacity duration-150 group-hover/message-group:opacity-100">
            <MessageActions className="flex items-center gap-4">
              <CopyMessageButton messages={renderableItems.map((i) => i.message)} />
              <MessageFeedbackActions messageId={lastTextMessage.id} />
              <MessageAction tooltip={t("session.revert_label")}>
                <button
                  type="button"
                  aria-label={t("session.revert_label")}
                  className={MESSAGE_ACTION_HIT_CLASS}
                  onClick={() => onRevertToUserMessage(lastTextMessage.id)}
                >
                  <MessageActionUndoIcon />
                </button>
              </MessageAction>
              <IssueReportMenuItem onSelect={params.onIssueReport} />
            </MessageActions>
            {/* 本轮积分与终态：与实时行、结构化分组同源（高保 3:1958）。 */}
            <MessageUsageStats
              points={usageStats.points}
              pointsPending={usageStats.pointsPending}
              hideConsumptionItem={!roundIsInner}
              className="gap-2"
              rate={usageStats.rate}
              durationLabel={usageStats.elapsedLabel}
              status={usageStats.outcome}
            />
            <MessageCompletionDetails messages={completionMessages} />
          </div>
        )}
        {params.issueFeedbackSlot}
        {/* 与结构化路径同一判据：有错误/状态卡片时不显示 EmptyMessage。 */}
        {renderableItems.length === 0 && !precedesAutoCompaction && !isStreaming && !groupSessionError && !trailingStatus ? <EmptyMessage /> : null}
      </div>
    </LayoutGroup>
  )
}

interface MessageListProps {
  messages: UIMessage[]
  /**
   * 是否显示「新建任务」欢迎页。由会话页统一内容阶段选择器判定（只有
   * 「原始会话确实为空」才为 true）；MessageList 不再根据消息条数自行推断空态。
   */
  showEmptyWelcome?: boolean
  status: ThreadStatus
  retryStatus?: RetryStatus | null
  /** 网络检测不通、已自动终止时置位:重试横幅消失后改挂只留「重新发送」的横幅。 */
  networkGate?: { target: string | null } | null
  /** 重试多次仍失败时的处置动作:「终止」与「重新发送」。 */
  onRetryStop?: () => void
  onRetryResend?: () => void
  /**
   * 转录末尾活动指示档位（thinking / responding / waiting）。
   * 文案见 session-activity-store 的 getSessionActivityStatusLabel；
   * 恢复条已中断时由 session-surface 传 null，避免与横幅同屏。
   */
  assistantActivityStatus?: SessionActivityStatus | null
}

export function MessageList({ messages, showEmptyWelcome = false, status, retryStatus, networkGate, onRetryStop, onRetryResend, assistantActivityStatus = null }: MessageListProps) {
  const isStreaming = status === "streaming" || status === "retrying"
  const messagesRef = React.useRef(messages);
  React.useLayoutEffect(() => { messagesRef.current = messages; }, [messages]);
  const groupMessages = React.useMemo(createMessageGrouper, []);
  const items = React.useMemo(() => groupMessages(messages), [groupMessages, messages]);
  const { contextMenuProps, renderMenu } = useMessageSelectionMenu();
  const error = useSessionErrorMessage();
  const errorPresentation = useSessionErrorPresentation();
  const listContext = useOptionalMessageList();
  const failureCardTarget = listContext?.failureCardTarget ?? null;
  const abortMarkWorkspaceId = listContext?.workspaceId ?? null;
  const abortMarkSessionId = listContext?.sessionId ?? null;
  // 「用户主动停止」的标记文件是持久的：进入会话时读一次，停止那几轮的状态行
  // （以及重载后的历史轮）才有「执行停止」可判。停止路径写入后会自己刷这个缓存
  // （见 sync/session-sync 的 abort 回调），这里只负责进会话时对齐一次。
  React.useEffect(() => {
    if (!abortMarkWorkspaceId || !abortMarkSessionId) return;
    void loadSessionAbortMark(abortMarkWorkspaceId, abortMarkSessionId);
  }, [abortMarkWorkspaceId, abortMarkSessionId]);
  const compaction = useSessionActivityStore((state) => {
    if (!listContext) return null;
    const record = state.recordsByWorkspaceId[listContext.workspaceId]?.[listContext.sessionId];
    // 判据与 store 的 getCompaction 一致：以 run.contextPhase 为准，附属数据不会脱节。
    return record && record.run.contextPhase === "compacting" ? record.compaction : null;
  });
  // 合成错误消息：event-router 出错时同时写 store（errorActive/errorMessage）和
  // transcript（合成消息）。合成消息有明确位置，由所在 MessageGroup 就地渲染
  // （extractGroupSessionError）；store error 仅在无合成消息时作为兜底进 trailingStatus。
  const sessionErrorMsg = React.useMemo(
    () => messages.find(isSessionErrorMessage) ?? null,
    [messages],
  )

  const compactionReason = getCompactionProgressReason(messages, isStreaming, compaction?.reason)
  // trailingStatus 只承载会话级运行状态（retryStatus / networkGate）+ 兜底 error。
  // 有合成错误消息时 error 设为 null——该错误已由所在 MessageGroup 就地渲染，
  // 不再集中到最后一条助手消息。
  const hasSyntheticError = sessionErrorMsg !== null
  // 提交失败没有新转录消息，历史轮次的合成错误不能吞掉本次提交错误。
  const fallbackError = !hasSyntheticError || errorPresentation ? error : null
  const trailingStatus: TrailingStatus | null =
    retryStatus || (!retryStatus && networkGate) || fallbackError
      ? {
          retryStatus: retryStatus ?? null,
          networkGate: networkGate ?? null,
          error: fallbackError,
          errorPresentation,
          onRetryStop,
          onRetryResend,
        }
      : null

  // 最后一条真实助手消息在 items 中的索引——trailingStatus 传给它的气泡。
  // 跳过独立的合成错误消息（它们由 MessageComponent return null 跳过，
  // 其错误内容由所在 MessageGroup 的 groupSessionError 就地渲染）。
  const lastAssistantItemIndex = (() => {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]!
      if (isCompactionMarker(item)) continue
      if (isMessageGroup(item)) return i
      if (item.message.role === "assistant" && !isSessionErrorMessage(item.message)) return i
    }
    return -1
  })()
  // 最后一条用户消息的位置：它落在某一轮之后，说明用户已经重新发起了对话，
  // 那一轮的失败不再是「当前这次失败」（失败已过期，只留文字）。
  const lastUserMessageIndex = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]!.role === "user") return i
    }
    return -1
  })()

  // 新一轮 run 是否已「落地」：transcript 尾部是 assistant 消息。发送链路存在
  // 发送前的模型与连接准备，期间 status
  // 已是 streaming 但新轮首条 assistant 消息尚未写入 transcript——此时尾部仍是
  // 上一轮组，若照常标流式，lastAssistantItemIndex 会把已完成的上一轮拉回
  // running，其耗时按 now - firstCreatedAt 继续累加，直到新轮首条消息落地才
  // 恢复原值。此空窗的运行反馈由列表末尾的活动指示承担，组级流式标记直接抑制。
  const lastMessage = messages[messages.length - 1]
  const runAdmitted = lastMessage?.role === "assistant" && !isCompactionSummaryMessage(lastMessage) && !compactionReason

  // —— 实时统计：速率取**本轮那一组**（判据同 runAdmitted）。
  //  本轮首条 assistant 消息尚未落地、或本轮第一步还没跑完时，属于本轮的用量还不存在
  //  （引擎只在 step 结束时产生用量）——不回落到上一轮的数字（那是上一轮的账，比不显示更
  //  糟）：此时统计整块不渲染，只留 loading 文案。
  const liveRunMessages = (() => {
    if (!runAdmitted) return []
    const last = items[items.length - 1]
    return last !== undefined && isMessageGroup(last)
      ? last.messages.map((entry) => entry.message)
      : []
  })()
  // 速率只累计已落定 step 的 token 与生成时段，所以在飞 step 里数字不动（不再需要秒级时钟）。
  const liveRunGeneration = readRunGeneration(liveRunMessages)
  const liveUsageStats: LiveUsageStats = {
    rate: formatTokensPerSecond(
      liveRunGeneration.outputTokens,
      liveRunGeneration.generationMs ?? 0,
    ),
  }

  return (
    <div className={cn("flex flex-col gap-2 @container/message-list")} {...contextMenuProps}>
      {showEmptyWelcome ? <TaskSuggestions className="w-full max-w-3xl shrink-0 px-3 pb-3 md:px-5 md:pb-5 grow" /> : null}

      <VirtualMessageList key={`${abortMarkWorkspaceId}:${abortMarkSessionId}`} items={items} searchActive={Boolean(listContext?.searchQuery?.trim())} pinnedIndices={lastAssistantItemIndex >= 0 ? [lastAssistantItemIndex] : []}>{(item, i) => {
        const itemKey = isCompactionMarker(item)
          ? item.compaction.message.id
          : isMessageGroup(item)
            ? (item.messages[0]?.message.id ?? "empty-assistant-group")
            : item.message.id
        // 这一轮之后用户又发了新消息（例如失败后直接重发，而不是点卡上的「重新发送」）：
        // 上一条失败已经过期，不再占卡，只留一行文字。
        const rendered = (() => {
          if (isCompactionMarker(item)) {
            return <CompactionDivider messageId={item.compaction.message.id} />
          }

          if (isMessageGroup(item)) {
            const groupLastIndex = item.messages.reduce((max, entry) => Math.max(max, entry.index), -1)
            return (
              <MessageGroup
                {...getCompactionGroupPresentation(items, i)}
                items={item.messages}
                messageCount={messages.length}
                messagesRef={messagesRef}
                isStreaming={i === lastAssistantItemIndex && isStreaming && runAdmitted}
                trailingStatus={i === lastAssistantItemIndex ? trailingStatus : null}
                isCurrentTurn={i === lastAssistantItemIndex}
                hasNewerUserTurn={lastUserMessageIndex > groupLastIndex}
              />
            )
          }

          const isLastMessage = item.index === messages.length - 1
          const isLastStep =
            !messages[item.index + 1] || messages[item.index + 1].role !== item.message.role

          return (
            <div>
              <MessageComponent
                message={item.message}
                isLastMessage={isLastMessage}
                isStreaming={isLastMessage && isStreaming}
                isLastStep={isLastStep}
                trailingStatus={i === lastAssistantItemIndex && item.message.role === "assistant" ? trailingStatus : null}
                hasNewerUserTurn={lastUserMessageIndex > item.index}
              />
            </div>
          )
        })()
        // 只有当前轮（最后一条助手消息所在的组）把异常卡挂到输入框上方。
        return (
          <FailureCardPortalProvider
            key={itemKey}
            target={i === lastAssistantItemIndex ? failureCardTarget : null}
          >
            {rendered}
          </FailureCardPortalProvider>
        )
      }}</VirtualMessageList>

      {/* 压缩指示优先于活动档位指示：压缩状态由专用组件承担。 */}
      {compactionReason ? (
        <CompactionProgress reason={compactionReason} icon={<LoadingIcon />} />
      ) : assistantActivityStatus ? (
        <AssistantActivityIndicator status={assistantActivityStatus} usageStats={liveUsageStats} />
      ) : null}
      {/* 无助手消息时，状态卡片无处附着，用裸助手气泡兜底。
          合成错误消息作为独立 item 被 MessageComponent 跳过时，也在此兜底显示。 */}
      {(() => {
        if (lastAssistantItemIndex !== -1) return null
        // 合成错误消息是独立 item（无前置助手消息）：从合成消息提取错误兜底显示
        const fallback = sessionErrorMsg
          ? {
              retryStatus: retryStatus ?? null,
              networkGate: networkGate ?? null,
              error: null,
              errorPresentation: null,
              onRetryStop,
              onRetryResend,
            }
          : trailingStatus
        if (!fallback) return null
        const fallbackGroupError = sessionErrorMsg
          ? {
              error: getMessagesText([sessionErrorMsg]) || "Session failed",
              presentation: sessionErrorPresentation(sessionErrorMsg),
              failure: sessionErrorFailure(sessionErrorMsg),
              turnKey:
                sessionErrorMsg.id.slice(SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX.length)
                || sessionErrorMsg.id,
            }
          : null
        return (
          <div className="flex w-full flex-col items-start gap-2.5 px-2 pl-[0px]">
            <AssistantAvatar />
            <div className="flex min-w-0 flex-1 flex-col gap-0 space-y-2 rounded-2xl rounded-tl-none p-4 dark:border-dls-border dark:bg-dls-canvas">
              <FailureCardPortalProvider target={failureCardTarget}>
                <TrailingStatusContent
                  status={fallback}
                  groupSessionError={fallbackGroupError}
                  hasNewerUserTurn={sessionErrorMsg !== null && lastUserMessageIndex > messages.indexOf(sessionErrorMsg)}
                />
              </FailureCardPortalProvider>
            </div>
          </div>
        )
      })()}
      {renderMenu({
        items: [
          {
            key: "copy",
            label: t("config.copy"),
            icon: <Copy size={14} />,
            onSelect: () => {
              const text = window.getSelection()?.toString() ?? ""
              if (text.trim()) {
                void navigator.clipboard.writeText(text)
                toast.success(t("config.copied"))
              }
            },
          },
        ],
      })}
    </div>
  )
}
