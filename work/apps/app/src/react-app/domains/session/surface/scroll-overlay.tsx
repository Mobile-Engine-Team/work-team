import { memo, useCallback } from "react";

import { t } from "@/i18n";

import {
  selectSessionCanScroll,
  selectSessionIsAtTop,
  selectSessionIsStickyBottom,
  useSessionScrollStore,
} from "./scroll-store";

function useSessionScrollOverlayState(sessionId: string) {
  const isAtBottom = useSessionScrollStore((state) => selectSessionIsStickyBottom(state.sessions, sessionId));
  const isAtTop = useSessionScrollStore((state) => selectSessionIsAtTop(state.sessions, sessionId));
  const canScroll = useSessionScrollStore((state) => selectSessionCanScroll(state.canScrollById, sessionId));

  return { isAtBottom, isAtTop, canScroll };
}

type JumpToStartButtonProps = {
  onJumpToStartOfMessage: (behavior?: ScrollBehavior) => void;
};

const JumpToStartButton = memo(function JumpToStartButton({
  onJumpToStartOfMessage,
}: JumpToStartButtonProps) {
  const handleClick = useCallback(() => {
    onJumpToStartOfMessage("smooth");
  }, [onJumpToStartOfMessage]);

  return (
    <button
      type="button"
      className="rounded-full px-3 py-1.5 text-xs text-dls-text transition-colors hover:bg-dls-hover dark:hover:bg-[var(--mw-dropdown-row-hover)]"
      onClick={handleClick}
    >
      {t("session.jump_to_start")}
    </button>
  );
});

type JumpToLatestButtonProps = {
  onJumpToLatest: (behavior?: ScrollBehavior) => void;
};

const JumpToLatestButton = memo(function JumpToLatestButton({
  onJumpToLatest,
}: JumpToLatestButtonProps) {
  const handleClick = useCallback(() => {
    onJumpToLatest("smooth");
  }, [onJumpToLatest]);

  return (
    <button
      type="button"
      className="rounded-full px-3 py-1.5 text-xs text-dls-text transition-colors hover:bg-dls-hover dark:hover:bg-[var(--mw-dropdown-row-hover)]"
      onClick={handleClick}
    >
      {t("session.jump_to_latest")}
    </button>
  );
});

type SessionScrollOverlayProps = {
  sessionId: string;
  isStreaming: boolean;
  /** 会话里已有可跳转的消息；空会话不展示「跳转到开头」。 */
  hasTranscript: boolean;
  onJumpToLatest: (behavior?: ScrollBehavior) => void;
  onJumpToStartOfMessage: (behavior?: ScrollBehavior) => void;
};

/**
 * 会话滚动浮层（「跳转到开头」/「跳转到最新消息」）。
 *
 * 显示（均需内容可滚动，无滚动条时不出现）：
 * - 「跳转到开头」：非流式、已有消息、且未贴顶（贴顶后只留「跳转到最新消息」）；
 * - 「跳转到最新消息」：当前不在吸底（浏览中 / 贴顶）。
 *
 * 由会话滚动容器内的消息列渲染为**最后一个子元素**：`sticky bottom-0` 让它在浏览时贴在滚动
 * 容器内容区底部（容器自身的 `py-4` 之下），滚到末尾则落回内容流、与消息尾部保持 `mt-3` 的
 * 间隔，因此不会盖住尾部的消耗统计行与时间戳。
 */
export const SessionScrollOverlay = memo(function SessionScrollOverlay({
  sessionId,
  isStreaming,
  hasTranscript,
  onJumpToLatest,
  onJumpToStartOfMessage,
}: SessionScrollOverlayProps) {
  const { isAtBottom, isAtTop, canScroll } = useSessionScrollOverlayState(sessionId);
  const showJumpToStart = canScroll && !isStreaming && hasTranscript && !isAtTop;
  const showJumpToLatest = canScroll && !isAtBottom;

  if (!showJumpToStart && !showJumpToLatest) {
    return null;
  }

  return (
    <div className="pointer-events-none sticky bottom-0 z-30 mt-3 flex translate-y-2 justify-center">
      <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-dls-border bg-dls-surface/95 p-1 shadow-(--dls-card-shadow) backdrop-blur-md dark:border-[color:var(--mw-divider)] dark:bg-[var(--mw-dropdown-surface)] dark:shadow-[0_0_10px_rgba(0,0,0,0.1)] dark:backdrop-blur-none">
        {showJumpToStart ? (
          <JumpToStartButton onJumpToStartOfMessage={onJumpToStartOfMessage} />
        ) : null}
        {showJumpToLatest ? (
          <JumpToLatestButton onJumpToLatest={onJumpToLatest} />
        ) : null}
      </div>
    </div>
  );
});
