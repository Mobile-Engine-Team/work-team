import { describe, expect, it } from "bun:test";
import type { ToolPart } from "@opencode-ai/sdk/v2/client";

import { parseDynamicToolUIPart } from "../src/react-app/domains/session/sync/parse-tool-parts";
import { isSubagentToolName, SUBAGENT_TOOL_NAME, TASK_TOOL_NAME } from "../src/react-app/domains/session/subagent/subagent-tool-name";

describe("parseDynamicToolUIPart", () => {
  it("把后端 result_file finalizer 标记传递到 UI part", () => {
    const part = {
      id: "prt_finalizer",
      sessionID: "s1",
      messageID: "a1",
      type: "tool",
      callID: "call_finalizer",
      tool: "result_file",
      state: {
        status: "completed",
        input: { output_paths: ["report.docx"] },
        output: "done",
        title: "本轮交付文件",
        metadata: { mobileworkFinalizer: true },
        time: { start: 1, end: 1 },
      },
    } satisfies ToolPart;

    const parsed = parseDynamicToolUIPart(part);
    const opencode = parsed?.callProviderMetadata?.opencode;

    expect(opencode?.mobileworkFinalizer).toBe(true);
  });

  // 子智能体调度工具双名兼容：MobileCoder 引擎叫 `subagent`，OpenCode 叫 `task`。
  // 两个名字都必须把 state.metadata.sessionId / input.subagent_type /
  // input.description / state.status 透传到 callProviderMetadata.opencode，
  // 否则胶囊条整条不渲染、子会话导航丢失。
  for (const tool of [SUBAGENT_TOOL_NAME, TASK_TOOL_NAME]) {
    it(`透传 ${tool} 工具块的子会话关联元数据（双名兼容）`, () => {
      expect(isSubagentToolName(tool)).toBe(true);
      const part = {
        id: `prt_${tool}`,
        sessionID: "s1",
        messageID: "a1",
        type: "tool",
        callID: `call_${tool}`,
        tool,
        state: {
          status: "completed",
          input: {
            subagent_type: "dl-report-writer",
            description: "撰写第三章",
            prompt: "请基于证据写第三章",
          },
          output: "<task_result>done</task_result>",
          title: "Subagent",
          metadata: { sessionId: "ses_child_1" },
          time: { start: 1, end: 2 },
        },
      } satisfies ToolPart;

      const parsed = parseDynamicToolUIPart(part);
      const opencode = parsed?.callProviderMetadata?.opencode;

      expect(parsed?.toolName).toBe(tool);
      expect(opencode?.subagentSessionId).toBe("ses_child_1");
      expect(opencode?.subagentType).toBe("dl-report-writer");
      expect(opencode?.subagentTitle).toBe("撰写第三章");
      expect(opencode?.subagentStatus).toBe("completed");
    });

    it(`${tool} 工具块 running 态缺 metadata.sessionId 时置 null（创建前属正常）`, () => {
      const part = {
        id: `prt_${tool}_running`,
        sessionID: "s1",
        messageID: "a1",
        type: "tool",
        callID: `call_${tool}_running`,
        tool,
        state: {
          status: "running",
          input: { subagent_type: "general", description: "调研" },
          time: { start: 1 },
        },
      } satisfies ToolPart;

      const parsed = parseDynamicToolUIPart(part);
      const opencode = parsed?.callProviderMetadata?.opencode;

      expect(opencode?.subagentSessionId).toBeNull();
      expect(opencode?.subagentStatus).toBe("running");
    });
  }

  it("普通工具块不透传子智能体元数据", () => {
    const part = {
      id: "prt_write",
      sessionID: "s1",
      messageID: "a1",
      type: "tool",
      callID: "call_write",
      tool: "write",
      state: {
        status: "completed",
        input: { filePath: "a.ts" },
        output: "ok",
        title: "Write",
        metadata: { sessionId: "ses_child_1" },
        time: { start: 1, end: 2 },
      },
    } satisfies ToolPart;

    const parsed = parseDynamicToolUIPart(part);
    const opencode = parsed?.callProviderMetadata?.opencode;

    expect(opencode?.subagentSessionId).toBeUndefined();
  });

  it("isSubagentToolName 只认 subagent/task 两个名字", () => {
    expect(isSubagentToolName("subagent")).toBe(true);
    expect(isSubagentToolName("task")).toBe(true);
    expect(isSubagentToolName("create_subagent")).toBe(false);
    expect(isSubagentToolName("write")).toBe(false);
    expect(isSubagentToolName("tasks")).toBe(false);
  });
});
