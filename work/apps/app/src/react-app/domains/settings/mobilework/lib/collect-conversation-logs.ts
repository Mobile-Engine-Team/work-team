/**
 * 对话日志收集：把选中会话的消息投影脱敏后序列化为 JSON（每会话一份），
 * 由弹窗经 IPC 分批写入主进程暂存目录。脱敏复用 issue-report 的键名脱敏
 * （bundle/redact.ts，SSOT 不复制）。
 */

import type { createOpenworkServerClient } from "@/app/lib/openwork-server";
import { redact } from "@/react-app/domains/session/bundle/redact";

type OpenworkServerClient = ReturnType<typeof createOpenworkServerClient>;

export interface ConversationLogEntry {
  sessionId: string;
  fileName: string;
  content: string;
}

/**
 * 拉取单个会话消息并脱敏序列化（v1 只取本会话，不含子代理树；
 * 需要子会话时换 pullSessionTree）。
 * 拉取失败向上抛出，由弹窗决定中断或跳过。
 */
export async function collectConversationLog(
  client: OpenworkServerClient,
  workspaceId: string,
  sessionId: string,
): Promise<ConversationLogEntry> {
  const response = await client.getSessionMessages(workspaceId, sessionId);
  const messages = response?.items ?? [];
  const redacted = redact(messages);
  return {
    sessionId,
    fileName: `${sessionId}.json`,
    content: JSON.stringify(
      { schema: "mobilework-feedback-conversation/v1", sessionId, messages: redacted },
      null,
      2,
    ),
  };
}
