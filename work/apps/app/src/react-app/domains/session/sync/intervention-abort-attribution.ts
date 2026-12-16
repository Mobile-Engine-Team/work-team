import type { Message, SessionStatus } from "@opencode-ai/sdk/v2/client";
import { isAbortError } from "../errors/session-error-classifier";

/** 用服务端终态确定迟到的中止是否属于已介入轮次，不以当前会话状态猜测归属。 */
export function interventionAbortFromSnapshot(
  messages: Array<{ info: Message }>,
  status: SessionStatus,
  interventionTurns: readonly string[],
): { assistantId: string; parentId: string } | null {
  const latestUser = messages.findLast(message => message.info.role === "user");
  const latestAssistant = messages.findLast(message => message.info.role === "assistant");
  const aborted = messages.findLast(message => message.info.role === "assistant" && isAbortError(message.info.error));
  if (!aborted || aborted.info.role !== "assistant" || !interventionTurns.includes(aborted.info.parentID)) return null;
  // 新轮已空闲但没有助手终态时，不能用旧轮错误解释这次事件，保留异常提示。
  const belongsToLatestUser = latestUser?.info.id === aborted.info.parentID;
  const laterAssistantCompleted = latestAssistant?.info.role === "assistant"
    && latestAssistant.info.parentID === latestUser?.info.id
    && latestAssistant.info.time.completed !== undefined && latestAssistant.info.error === undefined;
  if (status.type === "idle" && !belongsToLatestUser && !laterAssistantCompleted) return null;
  return { assistantId: aborted.info.id, parentId: aborted.info.parentID };
}
