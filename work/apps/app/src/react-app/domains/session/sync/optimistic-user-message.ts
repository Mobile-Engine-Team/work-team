import type { UIMessage } from "ai";

const OPTIMISTIC_USER_MESSAGE_PREFIX = "__openwork_optimistic_user__:";

export function createOptimisticUserMessage(
  sessionId: string,
  text: string,
  messageId?: string,
): UIMessage | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  return {
    id: messageId?.trim() || `${OPTIMISTIC_USER_MESSAGE_PREFIX}${sessionId}`,
    role: "user",
    // 带上本地创建时间，让占位气泡参与 upsertMessageByChronology 的时间插位，
    // 与真实消息保持一致的排序语义。
    metadata: { opencode: { created: Date.now() } },
    parts: [{
      type: "text",
      text: trimmed,
      state: "done",
      // The authoritative part id is assigned by OpenCode after promptAsync.
      // Mark this local part so the canonical reducer replaces it in place
      // instead of appending the echoed text to the same stable message.
      providerMetadata: { opencode: { optimisticUserPart: true } },
    }],
  };
}

export function isOptimisticUserPart(part: UIMessage["parts"][number]): boolean {
  if (part.type !== "text") return false;
  const metadata = part.providerMetadata?.opencode;
  return Boolean(
    metadata
    && typeof metadata === "object"
    && "optimisticUserPart" in metadata
    && metadata.optimisticUserPart === true,
  );
}

/**
 * 回收乐观用户消息：只认 part 上的 `optimisticUserPart` 标记，不认消息 id 形态
 *（development-guidelines §3 SSOT）。常规路径乐观消息用稳定 `msg_` id，若按合成 id
 * 过滤会对它漏回收——发送失败后幽灵气泡永驻（前科：session-flow 审查 P0-2）。
 * 真实回显消息不带该标记，同 id 替换不受影响。
 */
export function removeOptimisticUserMessages(messages: UIMessage[]) {
  return messages.filter((message) => !message.parts.some(isOptimisticUserPart));
}

export function messageHasRenderableContent(message: UIMessage) {
  return message.parts.some((part) => {
    if (part.type === "text" || part.type === "reasoning") return part.text.trim().length > 0;
    return part.type === "file" || part.type === "dynamic-tool";
  });
}
