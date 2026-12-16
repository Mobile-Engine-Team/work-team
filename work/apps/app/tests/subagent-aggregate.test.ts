import { describe, expect, test } from "bun:test";
import type { DynamicToolUIPart, UIMessage } from "ai";

import {
  aggregateSubagents,
  collectSessionTaskParts,
} from "../src/react-app/domains/session/subagent/subagent-aggregate";
import { SUBAGENT_TOOL_NAME, TASK_TOOL_NAME } from "../src/react-app/domains/session/subagent/subagent-tool-name";

// 从 callProviderMetadata 反推元素类型，而不是写 Record<string, unknown>：后者的
// unknown 不满足 JSONValue 约束。JSONObject 本身出自 @ai-sdk/provider（app 的间接
// 依赖），不宜直接 import。
type TaskPartMetadata = NonNullable<DynamicToolUIPart["callProviderMetadata"]>[string];

// 按 state 分支构造：DynamicToolUIPart 是判别联合，input-streaming 变体不带
// output（原来无论什么 state 都塞 output: ""，对流式态是不成立的形状）。
// 参数也从整个 state 联合收窄到实际用到的两个，否则对不准联合成员。
// toolName 双名：MobileCoder 引擎叫 `subagent`，OpenCode 叫 `task`。
function taskPart(
  toolCallId: string,
  metadata: TaskPartMetadata,
  state: "output-available" | "input-streaming" = "output-available",
  toolName: string = TASK_TOOL_NAME,
): DynamicToolUIPart {
  const callProviderMetadata = { opencode: metadata };
  if (state === "input-streaming") {
    return { type: "dynamic-tool", toolName, toolCallId, state, input: {}, callProviderMetadata };
  }
  return { type: "dynamic-tool", toolName, toolCallId, state, input: {}, output: "", callProviderMetadata };
}

function assistantMessage(parts: DynamicToolUIPart[]): UIMessage {
  return { id: "msg-a", role: "assistant", parts };
}

describe("collectSessionTaskParts", () => {
  test("过滤掉 tool.input.started 建立的流式占位 part（v1 part 未落地的孤儿）", () => {
    // 回归：参数流式占位 part 若因生成中断/重试而未被 v1 part.updated 原位替换，
    // 会永久残留在 transcript 里。它不带 subagent 元信息，渲染成无标题、卡在
    // running、不可点击的幽灵子智能体卡片（8 个真实 task 渲染出 15 张卡片）。
    const real = taskPart("call-real-1", {
      partId: "call-real-1",
      subagentSessionId: "ses_child",
      subagentType: "general",
      subagentTitle: "Generate page 1 HTML",
      subagentStatus: "completed",
    });
    const orphan = taskPart("call-orphan", {
      partId: "call-orphan",
      streamingInput: "{\"description\":\"Generate page 9",
    }, "input-streaming");

    const collected = collectSessionTaskParts([assistantMessage([real, orphan])]);

    expect(collected.map((part) => part.toolCallId)).toEqual(["call-real-1"]);
  });

  test("门控会话的占位 part（只带 streamingInputChars 字数）同样过滤（P1-2）", () => {
    // 合规门控生效的会话占位卡只落字数、不落原文（toolInputPlaceholderMetadata）；
    // 只认 streamingInput 的本地判定会漏认它 → 聚合成卡 running 的坏胶囊。
    const real = taskPart("call-real-2", {
      partId: "call-real-2",
      subagentSessionId: "ses_child_3",
      subagentType: "general",
      subagentTitle: "Generate page 3 HTML",
      subagentStatus: "completed",
    });
    const gatedOrphan = taskPart("call-gated-orphan", {
      partId: "call-gated-orphan",
      streamingInputChars: 128,
    }, "input-streaming");

    const collected = collectSessionTaskParts([assistantMessage([real, gatedOrphan])]);

    expect(collected.map((part) => part.toolCallId)).toEqual(["call-real-2"]);
  });

  test("保留真正的 running task part（无 streamingInput 标记）", () => {
    const running = taskPart("call-running", {
      partId: "call-running",
      subagentSessionId: "ses_child_2",
      subagentType: "general",
      subagentTitle: "Generate page 2 HTML",
      subagentStatus: "running",
    });

    const collected = collectSessionTaskParts([assistantMessage([running])]);

    expect(collected).toHaveLength(1);
  });

  test("双名兼容：subagent 与 task 两个工具名都收集为子智能体胶囊", () => {
    // MobileCoder 引擎工具名是 `subagent`；只认 `task` 会让胶囊条整条不渲染。
    const mobileCoderPart = taskPart("call-sub", {
      partId: "call-sub",
      subagentSessionId: "ses_child_sub",
      subagentType: "dl-report-writer",
      subagentTitle: "撰写第三章",
      subagentStatus: "completed",
    }, "output-available", SUBAGENT_TOOL_NAME);
    const opencodePart = taskPart("call-task", {
      partId: "call-task",
      subagentSessionId: "ses_child_task",
      subagentType: "general",
      subagentTitle: "Generate page 1 HTML",
      subagentStatus: "completed",
    }, "output-available", TASK_TOOL_NAME);
    const ordinaryTool: DynamicToolUIPart = {
      ...taskPart("call-write", { partId: "call-write" }),
      toolName: "write",
    };

    const collected = collectSessionTaskParts([
      assistantMessage([mobileCoderPart, opencodePart, ordinaryTool]),
    ]);

    expect(collected.map((part) => part.toolCallId)).toEqual(["call-sub", "call-task"]);
  });

  test("双名兼容：aggregateSubagents 对两个工具名都生成胶囊条 items", () => {
    const parts = [
      taskPart("call-sub", {
        partId: "call-sub",
        subagentSessionId: "ses_child_sub",
        subagentType: "dl-report-writer",
        subagentTitle: "撰写第三章",
        subagentStatus: "completed",
      }, "output-available", SUBAGENT_TOOL_NAME),
      taskPart("call-task", {
        partId: "call-task",
        subagentSessionId: "ses_child_task",
        subagentType: "general",
        subagentTitle: "Generate page 1 HTML",
        subagentStatus: "running",
      }, "output-available", TASK_TOOL_NAME),
    ];

    const items = aggregateSubagents(parts, (sessionId) =>
      sessionId === "ses_child_sub" ? [{ id: "child-msg", role: "assistant", parts: [] }] : undefined,
    );

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      id: "call-sub",
      childSessionId: "ses_child_sub",
      subagentType: "dl-report-writer",
      task: "撰写第三章",
      status: "completed",
    });
    expect(items[0]?.result).toHaveLength(1);
    expect(items[1]).toMatchObject({
      id: "call-task",
      childSessionId: "ses_child_task",
      status: "running",
      result: [],
    });
  });
});
