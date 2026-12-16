export interface ConversationTranscriptMessage {
  info: {
    id?: string;
    role?: string;
    model?: { providerID?: string; modelID?: string };
  };
  parts: Array<{ type: string; text?: string; synthetic?: boolean }>;
}

export type ConversationMemoryModelRef = {
  providerID: string;
  modelID: string;
};

export type IncrementalUserTranscript = {
  transcript: string;
  lastMessageId: string | null;
  model: ConversationMemoryModelRef | null;
};

const MAX_TRANSCRIPT_CHARS = 12_000;

/**
 * 只组装 checkpoint 之后的真实用户文本。助手回答是模型生成物，不应反向成为
 * 用户长期记忆；保留输入尾部，避免长会话把最新偏好截掉。
 */
export function buildIncrementalUserTranscript(
  messages: ConversationTranscriptMessage[],
  afterMessageId: string | null = null,
): IncrementalUserTranscript {
  const checkpointIndex = afterMessageId
    ? messages.findIndex((message) => message.info.id === afterMessageId)
    : -1;
  const candidates = checkpointIndex >= 0 ? messages.slice(checkpointIndex + 1) : messages;
  const lines: string[] = [];
  let lastMessageId = afterMessageId;
  let model: ConversationMemoryModelRef | null = null;
  for (const message of candidates) {
    if (message.info.role !== "user" || typeof message.info.id !== "string") continue;
    lastMessageId = message.info.id;
    const candidateModel = message.info.model;
    model =
      typeof candidateModel?.providerID === "string" && candidateModel.providerID &&
      typeof candidateModel.modelID === "string" && candidateModel.modelID
        ? { providerID: candidateModel.providerID, modelID: candidateModel.modelID }
        : null;
    const text = message.parts
      .filter((part) => part.type === "text" && !part.synthetic && typeof part.text === "string")
      .map((part) => part.text?.trim() ?? "")
      .filter(Boolean)
      .join("\n");
    if (text) lines.push(`用户：${text}`);
  }
  const transcript = lines.join("\n");
  return {
    transcript: transcript.slice(-MAX_TRANSCRIPT_CHARS),
    lastMessageId,
    model,
  };
}

/** Assemble user-authored text for manual memory regeneration. */
export function buildTranscript(messages: ConversationTranscriptMessage[]): string {
  return buildIncrementalUserTranscript(messages).transcript;
}
