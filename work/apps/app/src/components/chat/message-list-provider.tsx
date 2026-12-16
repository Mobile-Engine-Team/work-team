"use memo";

import { useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store"
import type { ArtifactSaveInput } from "@/react-app/domains/session/artifacts/artifact-actions"
import type { SessionFailureAction } from "@openwork/types/session-failure"
import * as React from "react"

interface MessageListContextValue {
  workspaceId: string
  sessionId: string
  /**
   * Session the right-side workbench should open for when a tool/file card is
   * clicked. Defaults to `sessionId`. For the sub-session read-only view it is
   * the *parent* session (the workbench is bound to the selected session), while
   * `sessionId` stays the child whose transcript holds the clicked tool.
   */
  workbenchSessionId: string
  showThinking: boolean
  developerMode: boolean
  providerConnectedCount: number
  dispatchAction: (action: DispatchAction) => void
  setPrompt: (prompt: string) => void
  /** 会话异常卡片动作（重新发送/继续执行/切换模型/检测网络/开启完全访问权限）。
   *  `anchor` 是触发按钮：切换模型的浮层贴着它弹出。 */
  onFailureAction?: (action: SessionFailureAction, anchor?: HTMLElement | null, cardKey?: string) => void
  /** 本轮仍在执行：异常卡片的动作按钮不可用。 */
  failureActionsDisabled?: boolean
  /** 当前轮异常卡的挂载点（输入框上方的槽位）；缺省时卡片留在消息流里。 */
  failureCardTarget?: HTMLElement | null
  /** 中断恢复卡已占据卡位，同轮异常不再重复展示。 */
  interruptedRecoveryCardVisible?: boolean
  onRevertToUserMessage: (messageId: string) => void
  onForkAtMessage: (messageId: string) => void
  skillDisplayNames: Readonly<Record<string, string>>
  /** When true, assistant tool-step groups render expanded by default. */
  defaultStepsOpen: boolean
  /** Current in-conversation search query; highlights matching text in messages. */
  searchQuery?: string
  /**
   * 文件引用回调：将文件路径以 @mention 形式插入到当前会话的输入框中。
   * 在文件卡片 hover 引号按钮点击时触发，与 @ 文件引用的行为一致。
   */
  onQuoteFile?: (filePath: string) => void
  /**
   * 产物右键菜单「打开所在文件夹」：服务端解析绝对路径后调用桌面壳在文件
   * 管理器中定位并高亮该产物（artifact-actions.revealArtifactInFolder）。
   * 消息列表卡片保持 dumb，IPC 细节由 session-surface 注入。缺失时菜单项置灰。
   */
  onRevealArtifact?: (path: string, sessionId: string) => void
  /**
   * 产物右键菜单「另存为」：先弹系统保存对话框（Web 端退化为浏览器下载），
   * 再按统一取数原语取回字节落盘（artifact-actions.saveArtifactAs）。
   * 缺失时菜单项置灰。
   */
  onSaveArtifactAs?: (input: ArtifactSaveInput, sessionId: string) => void
  /**
   * 产物右键菜单「添加到对话框」的 URL 分支：把直链产物以裸链接文本追加到
   * 当前会话输入框。文件产物走 onQuoteFile。缺失时 URL 产物菜单项置灰。
   */
  onQuoteUrl?: (url: string) => void
  /**
   * 产物右键菜单「添加到对话框」的引用值同源：产物行统一经引擎文件列表匹配
   * 取 @ 同形态的工作区相对路径再插入（不区分是否命中归一目标——裸文件名
   * 刮取形态发送会 File not found），失败 toast 且不插入。缺失时
   * 文件产物菜单项置灰。
   */
  onQuoteFileMatched?: (path: string, sessionId: string) => void
  /**
   * 产物 Tooltip 的绝对路径解析：hover 时经服务端把工作区相对路径解析为
   * 本机绝对路径（与「打开所在文件夹」同一解析通道 + 进程内缓存，见
   * workspace-file-path.ts）。返回 null 表示解析失败，卡片回退相对路径展示。
   * 缺失时直接用兑底值。
   */
  onResolveArtifactAbsolutePath?: (path: string, sessionId: string) => Promise<string | null>
  /**
   * 文件大小回调：按工作区相对路径查询文件大小（字节）；查询失败或文件
   * 不存在时返回 null。sessionId 由调用侧传入（scratch 工作区按会话子目录
   * 隔离文件路由，须用文件所在会话的 id）。用于文件卡片展示「类型 · 大小」。
   */
  statFile?: (filePath: string, sessionId: string) => Promise<number | null>
  /**
   * 专家修改提案的读取与确认。提案由引擎侧工具产生，卡片挂在那次工具调用的位置；
   * 卡片本身保持 dumb —— IPC 与提交后的同步/reload/读回事务都在 session-route。
   */
  expertProposal?: ExpertProposalBridge
}

/** 卡片需要展示的提案视图。读不到（已确认/已取消/已过期）时 describe 返回 null。 */
export interface ExpertProposalView {
  proposalId: string
  /** 专家显示名，用于卡片标题。 */
  expertName: string
  /** 机器生成的变更摘要（不是模型自述）。 */
  summary: string
  /** 纯文本差异。 */
  diff: string
  /** revision 短哈希，展示「旧 → 新」。 */
  previousRevision: string
  proposedRevision: string
}

export interface ExpertProposalBridge {
  describe: (proposalId: string) => Promise<ExpertProposalView | null>
  confirm: (proposalId: string) => Promise<void>
  cancel: (proposalId: string) => Promise<void>
}

const MessageListContext = React.createContext<MessageListContextValue | null>(null)

interface MessageListProviderProps {
  children: React.ReactNode
  workspaceId: string
  sessionId: string
  /** Defaults to `sessionId`; override for the sub-session view (= parent). */
  workbenchSessionId?: string
  showThinking: boolean
  developerMode: boolean
  onRevertToUserMessage: (messageId: string) => void
  onForkAtMessage: (messageId: string) => void
  skillDisplayNames: Readonly<Record<string, string>>
  providerConnectedCount: number
  dispatchAction: (action: DispatchAction) => void
  setPrompt: (prompt: string) => void
  /** 会话异常卡片动作（重新发送/继续执行/切换模型/检测网络/开启完全访问权限）。
   *  `anchor` 是触发按钮：切换模型的浮层贴着它弹出。 */
  onFailureAction?: (action: SessionFailureAction, anchor?: HTMLElement | null, cardKey?: string) => void
  /** 本轮仍在执行：异常卡片的动作按钮不可用。 */
  failureActionsDisabled?: boolean
  /** 当前轮异常卡的挂载点（输入框上方的槽位）；缺省时卡片留在消息流里。 */
  failureCardTarget?: HTMLElement | null
  /** 中断恢复卡已占据卡位，同轮异常不再重复展示。 */
  interruptedRecoveryCardVisible?: boolean
  defaultStepsOpen?: boolean
  searchQuery?: string
  /** 文件引用回调：将文件路径以 @mention 形式插入到当前会话的输入框中。 */
  onQuoteFile?: (filePath: string) => void
  /** 产物右键菜单「打开所在文件夹」；缺失时（远端工作区/Web）菜单项置灰。 */
  onRevealArtifact?: (path: string, sessionId: string) => void
  /** 产物右键菜单「另存为」；缺失时菜单项置灰。 */
  onSaveArtifactAs?: (input: ArtifactSaveInput, sessionId: string) => void
  /** 产物右键菜单「添加到对话框」URL 分支；缺失时 URL 产物菜单项置灰。 */
  onQuoteUrl?: (url: string) => void
  /** 产物右键菜单「添加到对话框」引用值同源；缺失时文件产物菜单项置灰。 */
  onQuoteFileMatched?: (path: string, sessionId: string) => void
  /** 产物 Tooltip 绝对路径解析（服务端 + 进程内缓存）；缺失时用兑底值。 */
  onResolveArtifactAbsolutePath?: (path: string, sessionId: string) => Promise<string | null>
  /** 文件大小回调：查询失败或文件不存在时返回 null；sessionId 由调用侧传入。 */
  statFile?: (filePath: string, sessionId: string) => Promise<number | null>
  /** 专家修改提案的读取与确认；见 {@link ExpertProposalBridge}。 */
  expertProposal?: ExpertProposalBridge
}

export interface DispatchAction {
  target: "settings"
  action: "open"
  section: "commands" | "skills" | "mcps" | "plugins" | "providers"
}

export function MessageListProvider({
  children,
  workspaceId,
  sessionId,
  workbenchSessionId,
  showThinking,
  developerMode,
  providerConnectedCount,
  dispatchAction,
  setPrompt,
  onFailureAction,
  failureActionsDisabled = false,
  failureCardTarget = null,
  interruptedRecoveryCardVisible = false,
  onRevertToUserMessage,
  onForkAtMessage,
  skillDisplayNames,
  defaultStepsOpen = false,
  searchQuery,
  onQuoteFile,
  onRevealArtifact,
  onSaveArtifactAs,
  onQuoteUrl,
  onQuoteFileMatched,
  onResolveArtifactAbsolutePath,
  statFile,
  expertProposal,
}: MessageListProviderProps) {
  const resolvedWorkbenchSessionId = workbenchSessionId ?? sessionId
  const value = React.useMemo(
    () => ({
      workspaceId,
      sessionId,
      workbenchSessionId: resolvedWorkbenchSessionId,
      showThinking,
      developerMode,
      providerConnectedCount,
      dispatchAction,
      setPrompt,
      onFailureAction,
      failureActionsDisabled,
      failureCardTarget,
      interruptedRecoveryCardVisible,
      onRevertToUserMessage,
      onForkAtMessage,
      skillDisplayNames,
      defaultStepsOpen,
      searchQuery,
      onQuoteFile,
      onRevealArtifact,
      onSaveArtifactAs,
      onQuoteUrl,
      onQuoteFileMatched,
      onResolveArtifactAbsolutePath,
      statFile,
      expertProposal,
    }),
    [
      workspaceId,
      sessionId,
      resolvedWorkbenchSessionId,
      showThinking,
      developerMode,
      providerConnectedCount,
      dispatchAction,
      setPrompt,
      onFailureAction,
      failureActionsDisabled,
      failureCardTarget,
      interruptedRecoveryCardVisible,
      onRevertToUserMessage,
      onForkAtMessage,
      skillDisplayNames,
      defaultStepsOpen,
      searchQuery,
      onQuoteFile,
      onRevealArtifact,
      onSaveArtifactAs,
      onQuoteUrl,
      onQuoteFileMatched,
      onResolveArtifactAbsolutePath,
      statFile,
      expertProposal,
    ],
  )

  return (
    <MessageListContext.Provider value={value}>
      {children}
    </MessageListContext.Provider>
  )
}

export function useMessageList() {
  const context = React.useContext(MessageListContext)

  if (!context) {
    throw new Error("useMessageList must be used within a MessageListProvider")
  }

  return context
}

/**
 * Like {@link useMessageList} but returns `null` instead of throwing when no
 * provider is present — used by components (e.g. the subagent pipeline) that
 * also render inside the workbench panel, which lives outside the transcript's
 * MessageListProvider.
 */
export function useOptionalMessageList() {
  return React.useContext(MessageListContext)
}

export function useSessionErrorMessage() {
  const { workspaceId, sessionId } = useMessageList();

  return useSessionActivityStore(state => state.getSessionError(workspaceId, sessionId));
}

export function useSessionErrorPresentation() {
  const { workspaceId, sessionId } = useMessageList();
  return useSessionActivityStore(state => {
    const record = state.recordsByWorkspaceId[workspaceId]?.[sessionId];
    return record?.errorActive ? record.errorPresentation ?? null : null;
  });
}
