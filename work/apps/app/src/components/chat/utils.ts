import { isReasoningUIPart, isToolUIPart, type DynamicToolUIPart, type FileUIPart, type ToolUIPart, type UIMessage } from "ai"
import type { ReportQaStatus } from "@openwork/types/reporting"
import type { ThreadStatus } from "@/lib/messages"
import { MAF_NOTICE_MESSAGE_PREFIX, SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX } from "@/app/types"
import { opencodeMessageFacts } from "@/react-app/domains/session/sync/opencode-message-metadata"
import { resolveRunQaStatus } from "@/react-app/domains/session/usage/token-usage"
import { isSubagentToolName } from "@/react-app/domains/session/subagent/subagent-tool-name"
import { isTodoWriteToolPart } from "@/lib/build-in-tools"

interface MessageGroup {
  afterManualCompaction?: boolean
  messages: UIMessageWithIndex[]
}

/**
 * opencode 压缩上下文后落下的 summary 消息。
 *
 * 它是一条 assistant 消息，但语义上不是助手的一次发言，而是「会话历史在这里被
 * 压缩过」这个事实。分成独立的 list item 而不是让它混进 assistant 分组：混进去
 * 的话，`{items.length} steps` 会把它算作一步（展开却找不到内容）、外层
 * `motion.div` 会留下一个空壳撑出额外间距、屏外测高也会把这个空壳算进去。
 * 过滤必须发生在分组之前，而不是等到最内层的组件里 `return null`。
 */
export interface CompactionMarker {
  compaction: UIMessageWithIndex
  mode: "auto" | "manual"
}

export type UIMessageWithIndex = { index: number, message: UIMessage }
export type MessageListItem = MessageGroup | UIMessageWithIndex | CompactionMarker

/** summary 消息的判据 —— 引擎给压缩产物打的 `info.summary` 标记。 */
export function isCompactionSummaryMessage(message: UIMessage): boolean {
  return opencodeMessageFacts(message)?.summary === true
}

/**
 * 「压缩完成」标记的判据 —— summary 消息真正收尾（写入侧已按
 * isCompletedCompactionSummary 折算成 compacted 标记）。引擎在压缩开始时就发布
 * summary 消息壳，只有完成态才升级为「上下文已整理」分隔标记；进行中的壳整条
 * 不渲染，进行态指示由转录末尾的 CompactionProgress 负责。
 */
export function isCompactionCompletedMessage(message: UIMessage): boolean {
  return opencodeMessageFacts(message)?.compacted === true
}

export function isCompactionMarker(item: MessageListItem): item is CompactionMarker {
  return "compaction" in item
}

/** 只认引擎压缩 part 的显式标记，不把用户输入的同名文字识别成手动压缩。 */
export function isManualCompactionRequest(message: UIMessage): boolean {
  return message.role === "user" && message.parts.some((part) =>
    part.type === "text" && part.providerMetadata?.opencode?.manualCompaction === true);
}

/** 开始事件缺失时，仍以最新未完成摘要这个引擎事实展示压缩进行态。 */
export function getCompactionProgressReason(
  messages: UIMessage[],
  running: boolean,
  activeReason?: "auto" | "manual",
): "auto" | "manual" | null {
  if (activeReason) return activeReason
  if (!running) return null
  const latest = messages.at(-1)
  if (!latest || latest.role !== "assistant") return null
  const facts = opencodeMessageFacts(latest)
  if (facts?.summary !== true || facts.compacted || facts.completed !== undefined || facts.finish || facts.errorName) return null
  const parent = messages.find(message => message.id === facts.compactionParentID)
  return parent && isManualCompactionRequest(parent) ? "manual" : "auto"
}

function getMessageText(message: UIMessage): string {
  return message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("")
    .trim()
}

export function getMessagesText(messages: UIMessage[]): string {
  return messages
    .map(getMessageText)
    .filter(Boolean)
    .join("\n\n")
}

export function getLastTextPart(message: UIMessage): UIMessage | null {
  const lastTextPart = message.parts.findLast((part) => part.type === "text")

  return lastTextPart ? { ...message, parts: [lastTextPart] } : null
}

export function getFileTitle(part: FileUIPart) {
  if (part.filename) {
    return part.filename
  }

  if (part.url.startsWith("data:")) {
    return "Attached file"
  }

  return part.url || "File"
}

/** 图片直传 file part：助手气泡跳过，用户气泡按文件名渲染文件卡片（不内嵌图片）。 */
export function isImageFilePart(part: FileUIPart) {
  return part.mediaType.startsWith("image/") && Boolean(part.url)
}

export function isMessageGroup(item: MessageListItem): item is MessageGroup {
  return "messages" in item
}

/** 合成错误消息（会话级错误卡片 / 失败事实的载体）。 */
export function isSessionErrorMessage(message: UIMessage) {
  return message.id.startsWith(SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX)
}

/** MAF 合规提示气泡：本轮按安全拦截计。 */
export function isMafNoticeMessage(message: UIMessage) {
  return message.id.startsWith(MAF_NOTICE_MESSAGE_PREFIX)
}

/**
 * 本轮 5 档终态：共享判决表（与上报同一个 deriveReportQaStatus）+ 两个宿主侧事实。
 *
 * - `intercept` 优先：MAF 拦截轮挂的合规提示气泡就是「安全拦截」，与上报的
 *   intercept 同义。
 * - `stop` / `timeout` 的分界是「这一轮是不是用户主动停的」。普通停止沿用上报侧的权威事实：
 *   桌面主进程写、上报插件与界面同源读的**中止标记文件**
 *   （`plugin-reporting/abort-marks/<sessionId>.json`，判据 `parseAbortMark`）——
 *   引擎的 `MessageAbortedError` 只带「被中止」，不带原因。调用方给的就是这份标记
 *   的读数（见 `status/abort-mark-store`），不再按 generation 归属：标记的粒度
 *   本来就是会话级（会话里有中止标记 ⇒ 本轮的中止算用户停止，无标记 ⇒ 归 timeout，
 *   与平台同一取舍）。
 *
 * 人工介入在界面中另使用已记录的逐轮用户手势，确保历史展示不随会话级标记变化；
 * 该展示归因不修改插件上报规则。
 *
 * 界面尾部行与轮次结束结算（接口 4 的 success/fail）共用这一个判决，避免同一轮在
 * 卡片上显示失败、上报却算成功。
 */
export function resolveGroupRunStatus(
  rawItems: UIMessageWithIndex[],
  userStopped: boolean,
): ReportQaStatus | null {
  if (rawItems.some((entry) => isMafNoticeMessage(entry.message))) return "intercept"
  const status = resolveRunQaStatus(rawItems.map((entry) => entry.message), { userStopped })
  // 合成错误可能没有引擎 metadata，不能被前面已完成的工具步骤掩盖。
  if ((status === null || status === "success") && rawItems.some((entry) => isSessionErrorMessage(entry.message))) return "fail"
  return status
}

export function getAutomaticCompactionPart(message: UIMessage) {
  return message.role === "user" ? message.parts.find(part => part.type === "data-compaction") : undefined
}

function replayContent(message: UIMessage): string | null {
  if (!message.parts.length) return null
  const content = []
  for (const part of message.parts) {
    if (part.type === "text") content.push({ type: part.type, text: part.text })
    else if (part.type === "file") content.push({ type: part.type, url: part.url, filename: part.filename, mediaType: part.mediaType })
    else return null
  }
  return JSON.stringify(content)
}

/** 引擎未标记重放来源；只隐藏完整证据链下紧随超限摘要的复制消息，证据不足则保留。 */
function isCompactionReplay(messages: UIMessage[], index: number): boolean {
  const replay = messages[index]
  const summary = messages[index - 1]
  const request = messages[index - 2]
  if (replay.role !== "user" || !summary || !request || !isCompactionCompletedMessage(summary)) return false
  const facts = opencodeMessageFacts(summary)
  const marker = getAutomaticCompactionPart(request)
  if (facts?.compactionParentID !== request.id || marker?.type !== "data-compaction"
    || typeof marker.data !== "object" || marker.data === null || !("overflow" in marker.data) || marker.data.overflow !== true) return false
  const created = opencodeMessageFacts(replay)?.created
  if (created === undefined || facts.completed === undefined || created < facts.completed || created - facts.completed > 1000) return false
  const source = messages.slice(0, index - 2).findLast(message => message.role === "user")
  if (!source || isManualCompactionRequest(source)) return false
  const content = replayContent(source)
  return content !== null && content === replayContent(replay)
}

export function groupMessages(messages: UIMessage[], status: ThreadStatus): MessageListItem[] {
  return groupMessagesFrom(messages, 0)
}

function groupMessagesFrom(messages: UIMessage[], start: number): MessageListItem[] {
  const items: MessageListItem[] = []
  const manualRequestIds = new Set(messages.filter(isManualCompactionRequest).map((message) => message.id))
  let index = start
  let afterManualCompaction = false

  while (index < messages.length) {
    const message = messages[index]

    if (isManualCompactionRequest(message)) {
      afterManualCompaction = true
      index++
      continue
    }
    if (getAutomaticCompactionPart(message) || isCompactionReplay(messages, index)) {
      index++
      continue
    }

    if (message.role !== "assistant") {
      items.push({ index, message })
      index++
      continue
    }

    // 完成摘要作为独立压缩事件展示；正文仍是内部数据，不进入普通回复分组。
    if (isCompactionSummaryMessage(message)) {
      if (isCompactionCompletedMessage(message)) items.push({ compaction: { index, message }, mode: manualRequestIds.has(opencodeMessageFacts(message)?.compactionParentID ?? "") ? "manual" : "auto" })
      index++
      continue
    }

    const assistantMessages: UIMessageWithIndex[] = []

    while (index < messages.length && messages[index].role === "assistant") {
      if (isCompactionSummaryMessage(messages[index])) {
        if (isCompactionCompletedMessage(messages[index])) break
        // 进行中的壳由列表末尾的进行态承担，不提前显示完成。
        index++
        continue
      }
      assistantMessages.push({ message: messages[index], index });
      index++
    }

    // 空分组（连续 summary 后没有 assistant 消息）不产出 item
    if (assistantMessages.length > 0) {
      items.push({ messages: assistantMessages, ...(afterManualCompaction ? { afterManualCompaction: true } : {}) });
      afterManualCompaction = false
    }
  }

  return items
}

export function messageListItemIndex(item: MessageListItem): number {
  return isMessageGroup(item) ? item.messages[0].index : isCompactionMarker(item) ? item.compaction.index : item.index
}

export function messageListItemKey(item: MessageListItem): string {
  return isMessageGroup(item) ? item.messages[0].message.id : isCompactionMarker(item) ? item.compaction.message.id : item.message.id
}

/** 每个列表独占，只重建第一个变化所在用户回合及其后缀；卸载即释放历史引用。 */
export function createMessageGrouper() {
  let previous: UIMessage[] = []
  let items: MessageListItem[] = []
  return (messages: UIMessage[]): MessageListItem[] => {
    if (messages === previous) return items
    let start = 0
    while (start < messages.length && messages[start] === previous[start]) start++
    if (start === messages.length && start === previous.length) { previous = messages; return items }
    start = Math.max(0, Math.min(start, messages.length - 1))
    while (start > 0 && messages[start].role !== "user") start--
    const prefix = items.filter(item => messageListItemIndex(item) < start)
    items = [...prefix, ...groupMessagesFrom(messages, start)]
    previous = messages
    return items
  }
}

/** 自动压缩只切展示段落；中间出现真实用户消息或手动压缩即开始新的回复。 */
export function getCompactionGroupPresentation(items: MessageListItem[], index: number) {
  let previous = index - 1
  while (previous >= 0) {
    const item = items[previous]
    if (!isCompactionMarker(item) || item.mode !== "auto") break
    previous--
  }
  const current = items[index]
  const continuation = !(isMessageGroup(current) && current.afterManualCompaction) && previous < index - 1 && previous >= 0 && isMessageGroup(items[previous])
  const next = items[index + 1]
  const precedesAutoCompaction = next !== undefined && isCompactionMarker(next) && next.mode === "auto"
  return { continuation, precedesAutoCompaction }
}

export type AssistantRenderGroup =
  | { kind: "text"; text: string }
  | { kind: "reasoning"; text: string; isStreaming: boolean; partId: string | null }
  | { kind: "file"; part: FileUIPart }
  | { kind: "tool"; part: ToolUIPart | DynamicToolUIPart }

function reasoningPartId(part: UIMessage["parts"][number]): string | null {
  if (!isReasoningUIPart(part)) return null
  const metadata = part.providerMetadata?.opencode
  if (!metadata || typeof metadata !== "object" || !("partId" in metadata)) return null
  const partId = metadata.partId
  return typeof partId === "string" && partId.trim().length > 0 ? partId : null
}

// 子智能体 part 不进普通 tool 分组：由输入框上方的子智能体胶囊条统一呈现，
// 重复渲染成工具卡会与胶囊重复展示。双名判定（subagent/task）见 SSOT。
function isTaskPart(part: UIMessage["parts"][number]): part is DynamicToolUIPart {
  return part.type === "dynamic-tool" && isSubagentToolName(part.toolName)
}

export function getAssistantRenderGroups(
  parts: UIMessage["parts"],
  showThinking: boolean
): AssistantRenderGroup[] {
  const filteredParts = parts.filter((part) => showThinking || !isReasoningUIPart(part))
  const groups: AssistantRenderGroup[] = []

  const appendText = (text: string) => {
    if (!text) {
      return
    }

    const previous = groups.at(-1)
    if (previous?.kind === "text") {
      previous.text += text
      return
    }

    groups.push({ kind: "text", text })
  }

  const appendReasoning = (part: UIMessage["parts"][number]) => {
    if (!isReasoningUIPart(part)) {
      return
    }

    const partId = reasoningPartId(part)
    const previous = groups.at(-1)
    // 同一段思考的连续碎片拼在一起。另一次思考有自己的 part id 时单独成段，
    // 即使中间只隔了不展示的步骤，也不能把正文接到上一次上面。
    if (previous?.kind === "reasoning" && previous.partId === partId) {
      previous.text += part.text
      previous.isStreaming = previous.isStreaming || part.state === "streaming"
      return
    }

    if (!part.text.trim()) {
      return
    }

    groups.push({
      kind: "reasoning",
      text: part.text,
      isStreaming: part.state === "streaming",
      partId,
    })
  }

  for (const part of filteredParts) {
    if (part.type === "text") {
      appendText(part.text)
      continue
    }

    if (isReasoningUIPart(part)) {
      if (showThinking) {
        appendReasoning(part)
      }
      continue
    }

    if (part.type === "file") {
      groups.push({ kind: "file", part })
      continue
    }

    // OpenCode subagents (`task` tool calls) are no longer rendered inline in
    // the transcript — they surface as the sub-session pill row above the
    // composer (see `subagent/subsession-pills.tsx`). Skip them here.
    if (isTaskPart(part)) {
      continue
    }

    if (isToolUIPart(part)) {
      // 待办消息（todowrite 工具调用）不在会话消息中展示 —— 在此展示层过滤，
      // 原始数据保留不变。与其他工具调用一样会经过 isToolUIPart 收敛到此分支。
      if (isTodoWriteToolPart(part)) {
        continue
      }
      groups.push({ kind: "tool", part })
    }
  }

  return groups
}
