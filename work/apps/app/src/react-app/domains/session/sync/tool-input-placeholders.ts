import type { DynamicToolUIPart, ToolUIPart, UIMessage } from "ai";

type DynamicToolPart = Extract<UIMessage["parts"][number], { type: "dynamic-tool" }>;
/** `callProviderMetadata` 单个 provider 槽位的类型（ai SDK 的 JSONObject，未单独导出）。 */
type ToolCallProviderMetadata = NonNullable<DynamicToolPart["callProviderMetadata"]>[string];

/** 仅用于临时预览；完整工具参数仍由权威 running/completed part 提供。 */
export const STREAMING_INPUT_PREVIEW_CHARS = 1200;

function previewSlice(raw: string, from: number, to?: number): string {
  const slice = raw.slice(from, to);
  // 复制有界片段，避免切片字符串继续持有 MB 级原始参数。
  return raw.length > STREAMING_INPUT_PREVIEW_CHARS ? Array.from(slice).join("") : slice;
}

function codePointCount(value: string): number {
  let count = 0;
  for (const _ of value) count++;
  return count;
}

/**
 * A synthetic card created while v2 tool input is still streaming.
 *
 * 两种载荷二选一：未过门控的会话带 `streamingInput`（参数原文，用于滚动预览），
 * 门控生效的会话只带 `streamingInputChars`（已生成字数）——未审内容不进转录缓存，
 * 见 event-router 的 `toolInputPlaceholderMetadata`。
 */
export function isToolInputStreamingPlaceholder(part: UIMessage["parts"][number]) {
  if (part.type !== "dynamic-tool" || part.state !== "input-streaming") return false;
  const metadata = part.callProviderMetadata?.opencode;
  if (!metadata || typeof metadata !== "object") return false;
  return "streamingInput" in metadata || "streamingInputChars" in metadata;
}

/**
 * 流式占位卡的载荷。合规门控生效时**只落字数、不落原文**。
 *
 * 工具参数的送检发生在引擎侧的 `tool.execute.before`，也就是参数**全部生成完毕、
 * 即将执行**的那一刻；而 v2 的 `tool.input.delta` 在参数生成期间就逐字到达。照原样
 * 上屏等于让一段还没过审的模型自由文本（write 的 content 往往就是正文本身）先给
 * 用户看完，再由插件决定拦不拦——拦住的只是执行，不是已经看到的内容。
 *
 * 门控开着时改为只记「已生成多少字」：进度照旧可见（这正是流式参数卡的初衷），
 * 未审原文既不上屏也不进转录缓存。参数齐全并通过送检之后，v1 的 running/completed
 * part 会带着权威 input 原位替换整张卡，文件名等信息那时才出现。
 */
export function toolInputPlaceholderMetadata(gated: boolean, partId: string): ToolCallProviderMetadata {
  return gated ? { partId, streamingInputChars: 0 } : { partId, streamingInput: "" };
}

/** 按现有载荷的形态推进一段增量：带原文的追加原文，门控态的只累加字数。 */
export function advanceToolInputPlaceholderMetadata(
  metadata: ToolCallProviderMetadata,
  delta: string,
): ToolCallProviderMetadata {
  if (typeof metadata.streamingInputChars === "number") {
    return { ...metadata, streamingInputChars: metadata.streamingInputChars + codePointCount(delta) };
  }
  const previous = typeof metadata.streamingInput === "string" ? metadata.streamingInput : "";
  const prefix = typeof metadata.streamingInputPrefix === "string" ? metadata.streamingInputPrefix : previous;
  return {
    ...metadata,
    streamingInput: previewSlice(previous + previewSlice(delta, -STREAMING_INPUT_PREVIEW_CHARS), -STREAMING_INPUT_PREVIEW_CHARS),
    streamingInputPrefix: previewSlice(prefix + previewSlice(delta, 0, STREAMING_INPUT_PREVIEW_CHARS), 0, STREAMING_INPUT_PREVIEW_CHARS),
  };
}

/** 参数全量原文到达时的收口：门控态同样只留字数。 */
export function settleToolInputPlaceholderMetadata(
  metadata: ToolCallProviderMetadata,
  raw: string,
): ToolCallProviderMetadata {
  if (typeof metadata.streamingInputChars === "number") {
    return { ...metadata, streamingInputChars: codePointCount(raw) };
  }
  return {
    ...metadata,
    streamingInput: previewSlice(raw, -STREAMING_INPUT_PREVIEW_CHARS),
    streamingInputPrefix: previewSlice(raw, 0, STREAMING_INPUT_PREVIEW_CHARS),
  };
}

/** Locate a streaming tool placeholder by call id across synthetic/v1 messages. */
export function findToolInputPlaceholder(messages: UIMessage[], callId: string) {
  for (let messageIndex = 0; messageIndex < messages.length; messageIndex += 1) {
    const message = messages[messageIndex]!;
    for (let partIndex = 0; partIndex < message.parts.length; partIndex += 1) {
      const part = message.parts[partIndex]!;
      if (part.type === "dynamic-tool" && part.toolCallId === callId && isToolInputStreamingPlaceholder(part)) {
        return { messageIndex, partIndex };
      }
    }
  }
  return null;
}

/**
 * 流式生成中的工具参数原文（JSON 片段），由 event-router 在处理
 * session.next.tool.input.* 事件时累积到 callProviderMetadata 上。
 * 参数生成完毕（v1 running/completed part 全量替换卡片）后该字段消失。
 */
export function streamingToolInputOf(part: ToolUIPart | DynamicToolUIPart): string | null {
  if (part.type !== "dynamic-tool") return null;
  const metadata = part.callProviderMetadata?.opencode;
  if (!metadata || typeof metadata !== "object" || !("streamingInput" in metadata)) return null;
  const raw = metadata.streamingInput;
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

/** 文件名通常在参数开头；滚动预览只保留尾部后，标题仍可读取有界前缀。 */
export function streamingToolInputPrefixOf(part: ToolUIPart | DynamicToolUIPart): string | null {
  if (part.type !== "dynamic-tool") return null;
  const prefix = part.callProviderMetadata?.opencode?.streamingInputPrefix;
  return typeof prefix === "string" ? prefix : streamingToolInputOf(part);
}

/**
 * 合规门控生效的会话只落「已生成字数」，不落参数原文——未审内容不上屏
 * （见 event-router 的 toolInputPlaceholderMetadata）。进度照旧可见。
 */
export function streamingToolInputCharsOf(part: ToolUIPart | DynamicToolUIPart): number | null {
  if (part.type !== "dynamic-tool") return null;
  const metadata = part.callProviderMetadata?.opencode;
  if (!metadata || typeof metadata !== "object" || !("streamingInputChars" in metadata)) return null;
  const chars = metadata.streamingInputChars;
  return typeof chars === "number" && chars > 0 ? chars : null;
}

/** Remove tool-input placeholders that cannot receive a terminal v1 part. */
export function sweepOrphanToolInputPlaceholders(messages: UIMessage[]): UIMessage[] {
  let changed = false;
  const nextMessages: UIMessage[] = [];
  for (const message of messages) {
    const parts = message.parts.filter((part) => {
      const orphan = isToolInputStreamingPlaceholder(part);
      if (orphan) changed = true;
      return !orphan;
    });
    if (parts.length === message.parts.length) {
      nextMessages.push(message);
      continue;
    }
    if (parts.length > 0 || message.role !== "assistant") {
      nextMessages.push({ ...message, parts });
    }
  }
  return changed ? nextMessages : messages;
}
