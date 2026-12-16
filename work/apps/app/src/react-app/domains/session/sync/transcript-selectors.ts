import type { UIMessage } from "ai";

export function messageHasVisibleAssistantOutput(message: UIMessage) {
  if (message.role !== "assistant") return false;
  return message.parts.some((part) => {
    if ("text" in part && typeof part.text === "string") return part.text.trim().length > 0;
    return part.type === "dynamic-tool" || part.type === "file";
  });
}

export function assistantOutputAfterLatestUser(messages: UIMessage[]) {
  let lastUserIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      lastUserIndex = index;
      break;
    }
  }
  return messages.slice(lastUserIndex + 1).some(messageHasVisibleAssistantOutput);
}

/**
 * 未过滤原始消息里最新一条 user 消息的 id。messagesToUIMessages 会隐藏续跑
 * synthetic user 消息,但 generation 迁移必须看见它(与 SSE 路径
 * migrateSessionRunGeneration 同规则)——快照回填的头必须取自 raw 列表,
 * 不能取自过滤后的 UI 列表,否则刷新后 run 身份停在根消息上。
 */
export function latestRawUserMessageId(messages: Array<{ info: { id: string; role: string } }>): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.info.role === "user") return message.info.id;
  }
  return null;
}
