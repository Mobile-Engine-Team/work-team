import type { UIMessage } from "ai";

import { stripUserMessageMachineText } from "../sync/prompt-attachment-parts";

export function messageToReadableText(message: UIMessage): string {
  const header = message.role === "user" ? "You" : message.role === "assistant" ? "MobileWork" : message.role;
  const body = message.parts
    .flatMap((part) => {
      if (part.type === "text") {
        // 用户消息的 text parts 含「附件标记 + attachment-policy」等发送期机器文案，
        // 复制到剪贴板前统一剥离，与气泡渲染同一事实源。
        return message.role === "user" ? [stripUserMessageMachineText(part.text)] : [part.text];
      }
      if (part.type === "reasoning") return [part.text];
      if (part.type === "dynamic-tool") {
        if (part.state === "output-error") return [`[tool:${part.toolName}] ${part.errorText}`];
        if (part.state === "output-available") return [`[tool:${part.toolName}] ${JSON.stringify(part.output)}`];
        return [`[tool:${part.toolName}] ${JSON.stringify(part.input)}`];
      }
      return [];
    })
    .filter((s) => s.trim().length > 0)
    .join("\n\n");
  return `${header}\n${body}`.trim();
}
