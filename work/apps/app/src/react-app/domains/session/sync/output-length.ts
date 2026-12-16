import type { DynamicToolUIPart, UIMessage } from "ai";

import { resolveMobileWorkError } from "../../shared/errors/mobilework-error";
import type { AssistantCompletionInfo } from "./turn-completion";

/** Provider 明确声明输出因长度上限结束；summary 压缩消息由压缩状态机单独处理。 */
export function isOutputLengthAssistantMessage(
  info: AssistantCompletionInfo & { summary?: unknown },
): boolean {
  return info.role === "assistant" && info.summary !== true && info.finish === "length";
}

function stringProperty(value: unknown, key: string): string | null {
  if (!value || typeof value !== "object") return null;
  const candidate = Reflect.get(value, key);
  return typeof candidate === "string" && candidate.trim() ? candidate.trim() : null;
}

/**
 * finish=length 时工具参数可能停在 input-streaming，或被引擎包装成名为 invalid 的
 * JSON 解析错误工具。统一改成现有工具错误卡；已成功完成的真实工具不受影响。
 */
export function normalizeOutputLengthToolPart(
  part: UIMessage["parts"][number],
): UIMessage["parts"][number] {
  if (part.type !== "dynamic-tool") return part;

  const invalidWrapper = part.toolName.trim().toLowerCase() === "invalid";
  if (part.state === "output-available" && !invalidWrapper) return part;

  const originalToolName = invalidWrapper ? stringProperty(part.input, "tool") : null;
  const preservesResultMetadata = part.state === "output-available" || part.state === "output-error";
  const normalized: DynamicToolUIPart = {
    type: "dynamic-tool",
    toolName: originalToolName ?? part.toolName,
    toolCallId: part.toolCallId,
    ...(part.title !== undefined ? { title: part.title } : {}),
    ...(part.providerExecuted !== undefined ? { providerExecuted: part.providerExecuted } : {}),
    state: "output-error",
    input: part.input,
    errorText: resolveMobileWorkError("outputLength").description,
    ...(part.callProviderMetadata !== undefined
      ? { callProviderMetadata: part.callProviderMetadata }
      : {}),
    ...(preservesResultMetadata && part.resultProviderMetadata !== undefined
      ? { resultProviderMetadata: part.resultProviderMetadata }
      : {}),
    ...(preservesResultMetadata && part.approval !== undefined
      ? { approval: part.approval }
      : {}),
  };
  return normalized;
}

export function normalizeOutputLengthToolParts(
  parts: UIMessage["parts"],
): UIMessage["parts"] {
  return parts.map(normalizeOutputLengthToolPart);
}

/** Live part frames can arrive after their finish=length message shell. */
export function isOutputLengthUIMessage(message: UIMessage | undefined): boolean {
  const metadata = message?.metadata;
  if (!metadata || typeof metadata !== "object") return false;
  const opencode = Reflect.get(metadata, "opencode");
  return opencode !== null && typeof opencode === "object" && Reflect.get(opencode, "outputLength") === true;
}
