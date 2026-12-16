"use client"

import { useMessageList } from "@/components/chat/message-list-provider"
import { cn } from "@/lib/utils"
import { WelcomeHero } from "@/react-app/domains/session/surface/welcome-hero"

interface TaskSuggestionsProps {
  className?: string
}

/**
 * In-session empty state: renders the MobileWork welcome hero. Clicking a
 * quick-action tag fills the composer via setPrompt; a connect-provider hint
 * shows when no model is configured.
 */
export function TaskSuggestions({ className }: TaskSuggestionsProps) {
  // 纯展示组件：是否显示由会话页的统一内容阶段选择器决定（只有真正没有历史
  // 消息的任务才显示欢迎页），这里不再自行判断加载/配置开关。
  const { providerConnectedCount, dispatchAction, setPrompt } = useMessageList()

  const noProviders = providerConnectedCount === 0

  return (
    <WelcomeHero
      className={cn("pt-1", className)}
      onPickPrompt={setPrompt}
      footer={
        noProviders ? (
          <button
            type="button"
            onClick={() => dispatchAction({ target: "settings", action: "open", section: "providers" })}
            className="rounded-lg border border-[#CFE0FF] bg-[#EEF5FF] px-4 py-2 text-sm font-medium text-[#0052D9] transition-colors hover:bg-[#E0ECFF]"
          >
            ⚡ 配置模型后开始使用
          </button>
        ) : null
      }
    />
  )
}
