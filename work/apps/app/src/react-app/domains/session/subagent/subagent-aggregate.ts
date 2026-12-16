import type { DynamicToolUIPart, UIMessage } from "ai";

import { isSubagentToolName } from "./subagent-tool-name";
import { isToolInputStreamingPlaceholder } from "../sync/tool-input-placeholders";

/**
 * Subagent pipeline aggregation (M2).
 *
 * 引擎把子智能体调度作为父 assistant 轮上的一个工具调用派生：OpenCode 叫
 * `task`，MobileCoder 叫 `subagent`（双名判定 SSOT `subagent-tool-name.ts`）；
 * 子会话经工具块 `state.metadata.sessionId` 关联（M0 §1.3）。转录管线把子智能体
 * 工具块转成 `dynamic-tool` UI part，并由 `parse-tool-parts.ts` 把子会话 id 与
 * type 透传到 `callProviderMetadata.opencode`。本模块把它读回来，把每次调用
 * 关联到子会话转录。
 */

export type SubagentStatus = "pending" | "running" | "completed" | "error";

export interface SubagentItem {
  /** Stable key = the task tool part id. */
  id: string;
  /** Child session id (M0 §1.3 linkage); null until the task tool reports it. */
  childSessionId: string | null;
  /** e.g. "general" — `task` input.subagent_type. */
  subagentType: string;
  /** Card title — input.description || tool title. */
  task: string;
  /** Full task prompt handed to the subagent — `task` input.prompt (falls back to task). */
  prompt: string;
  status: SubagentStatus;
  /** Child session transcript (the app-native equivalent of M0 §1.4 `result`). */
  result: UIMessage[];
}

/** Shape carried on a task dynamic-tool part's `callProviderMetadata.opencode`. */
interface CarriedSubagentMeta {
  subagentSessionId: string | null;
  subagentType: string;
  subagentTitle: string;
  subagentStatus: SubagentStatus;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

const STATUSES: ReadonlySet<string> = new Set<SubagentStatus>([
  "pending",
  "running",
  "completed",
  "error",
]);

/** True for `dynamic-tool` parts produced from a subagent tool call (`subagent`/`task`). */
export function isTaskToolPart(part: UIMessage["parts"][number]): part is DynamicToolUIPart {
  return part.type === "dynamic-tool" && isSubagentToolName(part.toolName);
}

function readCarriedMeta(part: DynamicToolUIPart): CarriedSubagentMeta {
  const opencode = asRecord(asRecord(part.callProviderMetadata)?.opencode);
  const sessionId = opencode?.subagentSessionId;
  const type = opencode?.subagentType;
  const title = opencode?.subagentTitle;
  const status = opencode?.subagentStatus;
  return {
    subagentSessionId: typeof sessionId === "string" && sessionId ? sessionId : null,
    subagentType: typeof type === "string" && type ? type : "general",
    subagentTitle: typeof title === "string" ? title : "",
    subagentStatus:
      typeof status === "string" && STATUSES.has(status) ? (status as SubagentStatus) : "running",
  };
}

/**
 * Build the pipeline items for a set of task parts. `getChildMessages` resolves
 * a child session id to its transcript (in the app: the TanStack transcript
 * query for that session). Pure — no React, no globals — so it is unit-testable.
 */
export function aggregateSubagents(
  taskParts: DynamicToolUIPart[],
  getChildMessages: (sessionId: string) => UIMessage[] | undefined,
): SubagentItem[] {
  return taskParts.map((part) => {
    const meta = readCarriedMeta(part);
    const childSessionId = meta.subagentSessionId;
    const result = childSessionId ? getChildMessages(childSessionId) ?? [] : [];
    const input = asRecord(part.input);
    const prompt = input && typeof input.prompt === "string" ? input.prompt : "";
    const task = meta.subagentTitle || "子智能体任务";
    return {
      id: part.toolCallId,
      childSessionId,
      subagentType: meta.subagentType,
      task,
      prompt: prompt || task,
      status: meta.subagentStatus,
      result,
    } satisfies SubagentItem;
  });
}

/** Convenience: pull the task parts out of one assistant message's parts. */
export function collectTaskParts(parts: UIMessage["parts"]): DynamicToolUIPart[] {
  return parts.filter(isTaskToolPart);
}

/**
 * Args-streaming placeholder built by `session.next.tool.input.started`
 * (event-router.ts): marked by `streamingInput`（未过门控，参数原文）或
 * `streamingInputChars`（门控会话，仅字数）in `callProviderMetadata.opencode`。
 * The v1 `message.part.updated` (running/completed) replaces it in place and drops
 * the marker. If the v1 part never lands (aborted/retried generation), the
 * placeholder orphans in the transcript — it carries no subagent meta, so it must
 * not become a subagent card (untitled, stuck "running", unclickable).
 * 判定用 SSOT `isToolInputStreamingPlaceholder`（两种载荷形态都认）。
 *
 * Session-wide collector: every subagent tool call (`subagent`/`task`) across
 * the whole transcript, in chronological order. Drives the sub-session pill
 * row above the composer, which aggregates all child sessions of the parent
 * session (not one assistant turn).
 */
export function collectSessionTaskParts(messages: UIMessage[]): DynamicToolUIPart[] {
  const out: DynamicToolUIPart[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const part of message.parts) {
      if (isTaskToolPart(part) && !isToolInputStreamingPlaceholder(part)) out.push(part);
    }
  }
  return out;
}
