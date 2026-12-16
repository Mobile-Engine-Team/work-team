import type { UIMessage } from "ai";
import { useCallback, useState } from "react";

const EMPTY_MESSAGES: UIMessage[] = [];

type HistoryQuestionsSource = {
  workspaceId: string | null;
  sessionId: string | null;
  messages: UIMessage[];
};

/**
 * 历史提问的数据源：surface 上报时连同当时的 workspace/session 一起记录，读取时按 key 匹配。
 * 因此切换会话后旧条目会立即失效，不依赖父组件清空 effect 的执行时机。
 */
export function useHistoryQuestionsMessages(
  workspaceId: string | null,
  sessionId: string | null,
) {
  const [source, setSource] = useState<HistoryQuestionsSource | null>(null);

  const report = useCallback(
    (messages: UIMessage[]) => {
      setSource({ workspaceId, sessionId, messages });
    },
    [sessionId, workspaceId],
  );

  const messages =
    source && source.workspaceId === workspaceId && source.sessionId === sessionId
      ? source.messages
      : EMPTY_MESSAGES;

  return { messages, report };
}
