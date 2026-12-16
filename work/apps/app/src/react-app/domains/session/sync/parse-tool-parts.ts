import type { DynamicToolUIPart, TextUIPart } from "ai";
import type { ToolPart } from "@opencode-ai/sdk/v2/client";

import { safeStringify } from "@/app/utils";
import { isSubagentToolName } from "../subagent/subagent-tool-name";
import { opencodeGenerationTime } from "./opencode-part-metadata";

export const STRUCTURED_OUTPUT_TOOL = "StructuredOutput";

export function shouldDeferInProgressTool(part: ToolPart) {
  if (part.state.status === "completed" || part.state.status === "error") {
    return false;
  }

  return Object.keys(part.state.input).length === 0;
}

export function parseStructuredOutputUIPart(part: ToolPart): TextUIPart | null {
  if (part.state.status === "error") {
    return null;
  }

  const text = safeStringify(part.state.input);

  if (text === "{}" && part.state.status !== "completed") {
    return null;
  }

  return {
    type: "text",
    text,
    state: part.state.status === "completed" ? "done" : "streaming",
    providerMetadata: { opencode: { partId: `structured-output-${part.callID}`, toolPartId: part.id } },
  };
}

// 子智能体调度工具双名兼容：MobileCoder 引擎叫 `subagent`，OpenCode 引擎叫
// `task`；子会话只有 `state.metadata.sessionId` 一条关联通道（M0 §1.3）。通用
// DynamicToolUIPart 丢掉 `state.metadata`，所以对子智能体 part（isSubagentToolName
// 双名判定）把关联（+ type/title/status）透传到 `callProviderMetadata.opencode`，
// 供聚合层（`subagent/subagent-aggregate.ts`）读回。
function opencodeToolMeta(part: ToolPart): Record<string, string | boolean | number | null> {
  // Use the tool-call-level callID (stable across part-updated events)
  // instead of part.id (per-event, changes on each state transition) so
  // upsertPart replaces the existing tool card rather than appending a
  // duplicate every time the tool's status / output changes.
  const base: Record<string, string | boolean | number | null> = { partId: part.callID };
  // 工具调用没有 part 级 time：state.time.start 是参数生成完、开始执行的时刻，等同于该 step
  // 的「最后一个 token」（工具执行时段不算生成，state.time.end 不用）。
  Object.assign(base, opencodeGenerationTime({
    end: "time" in part.state ? part.state.time.start : undefined,
  }));
  if (
    part.tool === "result_file"
    && "metadata" in part.state
    && part.state.metadata?.mobileworkFinalizer === true
  ) {
    base.mobileworkFinalizer = true;
  }
  if (!isSubagentToolName(part.tool)) return base;

  const input = part.state.input as { subagent_type?: unknown; description?: unknown };
  const metadata =
    "metadata" in part.state && part.state.metadata && typeof part.state.metadata === "object"
      ? (part.state.metadata as { sessionId?: unknown })
      : undefined;
  const title = "title" in part.state && typeof part.state.title === "string" ? part.state.title : "";

  base.subagentSessionId = typeof metadata?.sessionId === "string" ? metadata.sessionId : null;
  base.subagentType = typeof input.subagent_type === "string" ? input.subagent_type : "general";
  base.subagentTitle = typeof input.description === "string" ? input.description : title;
  base.subagentStatus = part.state.status;
  return base;
}

export function parseDynamicToolUIPart(part: ToolPart): DynamicToolUIPart | null {
  if (part.tool === STRUCTURED_OUTPUT_TOOL) {
    return null;
  }

  if (part.state.status === "error") {
    return {
      type: "dynamic-tool",
      toolName: part.tool,
      toolCallId: part.callID,
      state: "output-error",
      input: part.state.input,
      errorText: part.state.error,
      callProviderMetadata: { opencode: opencodeToolMeta(part) },
    };
  }

  if (part.state.status === "completed") {
    return {
      type: "dynamic-tool",
      toolName: part.tool,
      toolCallId: part.callID,
      state: "output-available",
      input: part.state.input,
      output: part.state.output,
      callProviderMetadata: { opencode: opencodeToolMeta(part) },
    };
  }

  // OpenCode emits pending/running tool parts with `{}` input before args
  // (e.g. filePath) are filled in. Skip UI until the next part.updated.
  if (shouldDeferInProgressTool(part)) {
    return null;
  }

  return {
    type: "dynamic-tool",
    toolName: part.tool,
    toolCallId: part.callID,
    state: "input-streaming",
    input: part.state.input,
    callProviderMetadata: { opencode: opencodeToolMeta(part) },
  };
}
