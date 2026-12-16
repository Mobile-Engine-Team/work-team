import type { UIMessage } from "ai";
import { opencodeMessageFacts } from "./sync/opencode-message-metadata";

type AgentObservation = { messageId: string; agent: string };
export type SessionAgentSelection = {
  observed?: AgentObservation;
  pending?: { agent: string; messageId?: string };
};

/** 消费完整转录，包含确认计划后引擎插入、但正文不展示的用户消息。 */
export function observeSessionAgent(
  current: SessionAgentSelection,
  messages: UIMessage[],
): SessionAgentSelection {
  let latest = current.observed;
  let pending = current.pending;
  const observations = messages.flatMap((message) => {
    const facts = opencodeMessageFacts(message);
    // 分页可能只保留本轮助手消息。按父用户消息身份恢复，摘要角色不参与；
    // 迟到的旧轮助手消息也不能覆盖新一轮。乐观气泡没有引擎角色事实，不能确认发送。
    const messageId = message.role === "user" ? message.id
      : message.role === "assistant" && !facts?.summary ? facts?.parentID : undefined;
    return messageId && facts?.agent
      ? [{ messageId, agent: facts.agent }]
      : [];
  });
  const submittedId = pending?.messageId;
  if (submittedId && observations.some((observation) => observation.messageId === submittedId)) {
    pending = undefined;
  }
  for (const observation of observations) {
    if (latest && observation.messageId <= latest.messageId) continue;
    latest = observation;
  }
  return latest === current.observed && pending === current.pending
    ? current
    : { observed: latest, pending };
}

/** 只把本次实际发送的身份关联到选择，不能把引擎自己切换到同名角色当成已发送。 */
export function submitSessionAgent(current: SessionAgentSelection, agent: string, messageId: string): SessionAgentSelection {
  return current.pending?.agent === agent
    ? { ...current, pending: { agent, messageId } }
    : current;
}
