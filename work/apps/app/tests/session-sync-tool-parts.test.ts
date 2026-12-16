import { afterEach, describe, expect, test } from "bun:test";
import type { Part } from "@opencode-ai/sdk/v2/client";
import type { UIMessage } from "ai";

import { getReactQueryClient } from "../src/react-app/infra/query-client";
import {
  __applySessionSyncEventForTest,
  __createWorkspaceSessionSyncForTest,
  trackWorkspaceSessionSync,
  transcriptKey,
} from "../src/react-app/domains/session/sync/session-sync";
import {
  parseDynamicToolUIPart,
  parseStructuredOutputUIPart,
  shouldDeferInProgressTool,
} from "../src/react-app/domains/session/sync/parse-tool-parts";

afterEach(() => {
  getReactQueryClient().clear();
});

describe("workspace file event routing", () => {
  for (const type of ["file.edited", "file.watcher.updated"]) {
    test(`${type} invalidates text and converted previews only in its workspace`, () => {
      const input = { workspaceId: "workspace-files", baseUrl: "http://127.0.0.1:1234" };
      const cleanup = __createWorkspaceSessionSyncForTest(input);
      const queryClient = getReactQueryClient();
      const keys = [
        ["artifact-panel", input.workspaceId, "session-a", "input.txt"],
        ["workspace-office-pdf", input.workspaceId, "session-a", "input.doc"],
        ["artifact-panel", "other-workspace", "session-a", "input.txt"],
        transcriptKey(input.workspaceId, "session-a"),
      ];
      try {
        for (const key of keys) queryClient.setQueryData(key, []);
        __applySessionSyncEventForTest(input, { type, properties: { file: "C:/workspace/input.txt", event: "change" } });
        expect(keys.map((key) => queryClient.getQueryState(key)?.isInvalidated)).toEqual([true, true, false, false]);
      } finally {
        cleanup();
      }
    });
  }
});

function writeToolPart(
  status: "pending" | "running" | "completed" | "error",
  input: Record<string, unknown>,
  overrides: Partial<Extract<Part, { type: "tool" }>> = {},
): Extract<Part, { type: "tool" }> {
  const base = {
    id: "part-write",
    sessionID: "session-a",
    messageID: "msg-a",
    type: "tool" as const,
    callID: "call-write",
    tool: "write",
  };

  if (status === "completed") {
    return {
      ...base,
      ...overrides,
      state: {
        status: "completed",
        input,
        output: "ok",
        title: "Write",
        metadata: {},
        time: { start: 1, end: 2 },
      },
    };
  }

  if (status === "error") {
    return {
      ...base,
      ...overrides,
      state: {
        status: "error",
        input,
        error: "failed",
        time: { start: 1, end: 2 },
      },
    };
  }

  if (status === "running") {
    return {
      ...base,
      ...overrides,
      state: {
        status: "running",
        input,
        time: { start: 1 },
      },
    };
  }

  return {
    ...base,
    ...overrides,
    state: {
      status: "pending",
      input,
      raw: "",
    },
  };
}

describe("tool part mapper", () => {
  test("defers in-progress tools with empty input", () => {
    expect(shouldDeferInProgressTool(writeToolPart("pending", {}))).toBe(true);
    expect(shouldDeferInProgressTool(writeToolPart("running", {}))).toBe(true);
    expect(parseDynamicToolUIPart(writeToolPart("pending", {}))).toBeNull();
  });

  test("maps in-progress tools with partial input as input-streaming", () => {
    const part = writeToolPart("running", { content: "hello" });
    expect(parseDynamicToolUIPart(part)).toMatchObject({
      type: "dynamic-tool",
      toolName: "write",
      state: "input-streaming",
      input: { content: "hello" },
    });
  });

  test("maps completed tools", () => {
    const part = writeToolPart("completed", { content: "hello", filePath: "src/a.ts" });
    expect(parseDynamicToolUIPart(part)).toMatchObject({
      state: "output-available",
      input: { content: "hello", filePath: "src/a.ts" },
      output: "ok",
    });
  });

  test("skips empty structured output while streaming", () => {
    const part = writeToolPart("running", {}, { tool: "StructuredOutput" });
    expect(parseStructuredOutputUIPart(part)).toBeNull();
    expect(Object.keys(part.state.input).length).toBe(0);
  });

  test("keeps completed structured output even when input is {}", () => {
    const part = writeToolPart("completed", {}, { tool: "StructuredOutput" });
    expect(parseStructuredOutputUIPart(part)).toMatchObject({
      type: "text",
      text: "{}",
      state: "done",
    });
  });

  test("session sync defers empty in-progress write tools until input arrives", () => {
    const syncInput = {
      workspaceId: "workspace-a",
      baseUrl: "http://127.0.0.1:1234",
      opencodeAuth: { token: "token", mode: "openwork" as const },
    };
    const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    const release = trackWorkspaceSessionSync(syncInput, "session-a");

    try {
      __applySessionSyncEventForTest(syncInput, {
        type: "message.updated",
        properties: { info: { id: "msg-a", role: "assistant", sessionID: "session-a" } },
      } as any);
      __applySessionSyncEventForTest(syncInput, {
        type: "message.part.updated",
        properties: { part: writeToolPart("pending", {}) },
      } as any);

      let transcript = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey("workspace-a", "session-a"));
      expect(transcript?.[0]?.parts ?? []).toEqual([]);

      __applySessionSyncEventForTest(syncInput, {
        type: "message.part.updated",
        properties: {
          part: writeToolPart("running", { content: "hello", filePath: "src/main.ts" }),
        },
      } as any);

      transcript = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey("workspace-a", "session-a"));
      expect(transcript?.[0]?.parts[0]).toMatchObject({
        type: "dynamic-tool",
        toolName: "write",
        state: "input-streaming",
        input: { content: "hello", filePath: "src/main.ts" },
      });
    } finally {
      release();
      cleanup();
    }
  });
});

describe("tool input streaming (session.next.tool.input.*)", () => {
  const syncInput = {
    workspaceId: "workspace-stream",
    baseUrl: "http://127.0.0.1:1234",
    opencodeAuth: { token: "token", mode: "openwork" as const },
  };

  function toolInputEvent(type: string, extra: Record<string, unknown>) {
    return {
      type,
      properties: {
        sessionID: "session-s",
        assistantMessageID: "msg-s",
        callID: "call-s",
        ...extra,
      },
    } as any;
  }

  function transcriptParts() {
    const transcript = getReactQueryClient().getQueryData<UIMessage[]>(
      transcriptKey("workspace-stream", "session-s"),
    );
    return transcript?.find((message) => message.id === "msg-s")?.parts ?? [];
  }

  async function flushMicrotasks() {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  test("started creates the tool card immediately; deltas accumulate; ended parses full input; v1 running replaces it", async () => {
    const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    const release = trackWorkspaceSessionSync(syncInput, "session-s");

    try {
      __applySessionSyncEventForTest(syncInput, toolInputEvent("session.next.tool.input.started", { name: "write" }));

      let parts = transcriptParts();
      expect(parts[0]).toMatchObject({
        type: "dynamic-tool",
        toolName: "write",
        toolCallId: "call-s",
        state: "input-streaming",
        input: {},
        callProviderMetadata: { opencode: { partId: "call-s", streamingInput: "" } },
      });

      // v1 的 pending（input 为空）不得吞掉已建立的流式卡。
      __applySessionSyncEventForTest(syncInput, {
        type: "message.part.updated",
        properties: {
          part: writeToolPart("pending", {}, {
            id: "part-s",
            sessionID: "session-s",
            messageID: "msg-s",
            callID: "call-s",
          }),
        },
      } as any);
      expect(transcriptParts()[0]).toMatchObject({ state: "input-streaming" });

      __applySessionSyncEventForTest(syncInput, toolInputEvent("session.next.tool.input.delta", { delta: '{"filePath":"src/big.ts","content":"aaa' }));
      __applySessionSyncEventForTest(syncInput, toolInputEvent("session.next.tool.input.delta", { delta: 'bbb"' }));
      await flushMicrotasks();

      parts = transcriptParts();
      expect(parts[0]).toMatchObject({
        state: "input-streaming",
        callProviderMetadata: {
          opencode: { streamingInput: '{"filePath":"src/big.ts","content":"aaabbb"' },
        },
      });

      const full = '{"filePath":"src/big.ts","content":"aaabbb"}';
      __applySessionSyncEventForTest(syncInput, toolInputEvent("session.next.tool.input.ended", { text: full }));

      parts = transcriptParts();
      expect(parts[0]).toMatchObject({
        state: "input-streaming",
        input: { filePath: "src/big.ts", content: "aaabbb" },
        callProviderMetadata: { opencode: { streamingInput: full } },
      });

      // v1 running 带权威 input 全量替换，流式标记随之消失。
      __applySessionSyncEventForTest(syncInput, {
        type: "message.part.updated",
        properties: {
          part: writeToolPart("running", { filePath: "src/big.ts", content: "aaabbb" }, {
            id: "part-s",
            sessionID: "session-s",
            messageID: "msg-s",
            callID: "call-s",
          }),
        },
      } as any);

      parts = transcriptParts();
      expect(parts).toHaveLength(1);
      expect(parts[0]).toMatchObject({
        type: "dynamic-tool",
        toolName: "write",
        state: "input-streaming",
        input: { filePath: "src/big.ts", content: "aaabbb" },
      });
      const metadata = parts[0]?.type === "dynamic-tool" ? parts[0].callProviderMetadata?.opencode : undefined;
      expect(metadata && "streamingInput" in metadata).not.toBe(true);

      // running 之后迟到的 delta 不再追加（防止污染权威卡片）。
      __applySessionSyncEventForTest(syncInput, toolInputEvent("session.next.tool.input.delta", { delta: "late" }));
      await flushMicrotasks();
      expect(transcriptParts()[0]).toMatchObject({ input: { filePath: "src/big.ts", content: "aaabbb" } });
    } finally {
      release();
      cleanup();
    }
  });

  test("转录末尾已有本轮 assistant 消息时，占位直接挂上去而不新建合成消息", () => {
    const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    const release = trackWorkspaceSessionSync(syncInput, "session-s");

    try {
      // 模型先出了一段文本：v1 真实 assistant 消息（msg-real）已在转录末尾。
      __applySessionSyncEventForTest(syncInput, {
        type: "message.updated",
        properties: {
          info: {
            id: "msg-real",
            role: "assistant",
            sessionID: "session-s",
            time: { created: 1 },
          },
        },
      } as any);
      __applySessionSyncEventForTest(syncInput, {
        type: "message.part.updated",
        properties: {
          part: {
            id: "part-text",
            type: "text",
            sessionID: "session-s",
            messageID: "msg-real",
            text: "先写点正文",
          },
        },
      } as any);

      // v2 的 assistantMessageID（msg-s）与 v1 的 messageID（msg-real）不是同一个 id。
      __applySessionSyncEventForTest(syncInput, toolInputEvent("session.next.tool.input.started", { name: "write" }));

      const transcript = getReactQueryClient().getQueryData<UIMessage[]>(
        transcriptKey("workspace-stream", "session-s"),
      );
      // 没有凭空多出一条 v2 合成消息，工具卡就在正文那条消息里。
      expect(transcript?.find((message) => message.id === "msg-s")).toBeUndefined();
      expect(transcript?.find((message) => message.id === "msg-real")?.parts).toMatchObject([
        { type: "text" },
        { type: "dynamic-tool", toolCallId: "call-s", state: "input-streaming" },
      ]);
    } finally {
      release();
      cleanup();
    }
  });

  test("orphan placeholder is swept on session.idle when the v1 part never lands", async () => {
    const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    const release = trackWorkspaceSessionSync(syncInput, "session-s");

    try {
      __applySessionSyncEventForTest(syncInput, toolInputEvent("session.next.tool.input.started", { name: "task" }));
      __applySessionSyncEventForTest(syncInput, toolInputEvent("session.next.tool.input.delta", { delta: '{"description":"Generate page 9' }));
      await flushMicrotasks();
      expect(transcriptParts()).toHaveLength(1);

      // 生成中断：v1 message.part.updated 永不到达。session.idle 是权威结束信号，
      // 孤儿占位必须被清扫（否则子智能体面板出现无标题、卡 running、不可点击的幽灵卡片）。
      __applySessionSyncEventForTest(syncInput, {
        type: "session.idle",
        properties: { sessionID: "session-s" },
      } as any);

      // sessionRunFinalizer 是 async(recovery settle 在清扫之前 await),idle 的
      // 清扫在微任务后落地,断言前先放掉微任务。
      await flushMicrotasks();

      const transcript = getReactQueryClient().getQueryData<UIMessage[]>(
        transcriptKey("workspace-stream", "session-s"),
      );
      // 占位是该合成 assistant 消息唯一的 part，整条消息一并移除。
      expect(transcript?.find((message) => message.id === "msg-s")).toBeUndefined();
    } finally {
      release();
      cleanup();
    }
  });

  test("orphan placeholder is swept on non-recoverable session.error", async () => {
    const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    const release = trackWorkspaceSessionSync(syncInput, "session-s");

    try {
      __applySessionSyncEventForTest(syncInput, toolInputEvent("session.next.tool.input.started", { name: "task" }));
      await flushMicrotasks();
      expect(transcriptParts()).toHaveLength(1);

      __applySessionSyncEventForTest(syncInput, {
        type: "session.error",
        properties: {
          sessionID: "session-s",
          error: { name: "UnknownError", data: { message: "provider exploded" } },
        },
      } as any);

      const transcript = getReactQueryClient().getQueryData<UIMessage[]>(
        transcriptKey("workspace-stream", "session-s"),
      );
      expect(transcript?.find((message) => message.id === "msg-s")).toBeUndefined();
    } finally {
      release();
      cleanup();
    }
  });

  test("ended drops buffered deltas for the call (full text is authoritative)", async () => {
    const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    const release = trackWorkspaceSessionSync(syncInput, "session-s");

    try {
      __applySessionSyncEventForTest(syncInput, toolInputEvent("session.next.tool.input.started", { name: "write" }));
      __applySessionSyncEventForTest(syncInput, toolInputEvent("session.next.tool.input.delta", { delta: '{"filePath":"a.ts"' }));
      // ended 与未合帧的 delta 同批到达：ended 的全量原文已包含这些增量。
      __applySessionSyncEventForTest(syncInput, toolInputEvent("session.next.tool.input.ended", { text: '{"filePath":"a.ts"}' }));
      await flushMicrotasks();

      const parts = transcriptParts();
      expect(parts[0]).toMatchObject({
        input: { filePath: "a.ts" },
        callProviderMetadata: { opencode: { streamingInput: '{"filePath":"a.ts"}' } },
      });
    } finally {
      release();
      cleanup();
    }
  });

  // 引擎（opencode processor 双写）里 v2 镜像事件的 assistantMessageID 是 v2
  // 管线自己生成的消息 id，与 v1 part 的 messageID 不是同一个。这组测试用
  // 不一致的 id 复现真实时序：占位必须按 callID 迁进真实消息，全程一张卡。
  describe("v2/v1 消息 id 不一致（真实引擎行为）", () => {
    function transcriptAll() {
      return getReactQueryClient().getQueryData<UIMessage[]>(
        transcriptKey("workspace-stream", "session-s"),
      ) ?? [];
    }

    function toolCards(callId: string) {
      return transcriptAll()
        .flatMap((message) => message.parts)
        .filter((part) => part.type === "dynamic-tool" && part.toolCallId === callId);
    }

    test("pending 帧把占位迁进 v1 真实消息，delta/ended/running 都落在同一张卡上", async () => {
      const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
      const release = trackWorkspaceSessionSync(syncInput, "session-s");

      try {
        // 文本先落在 v1 真实消息上。
        __applySessionSyncEventForTest(syncInput, {
          type: "message.part.updated",
          properties: {
            part: {
              id: "part-text",
              sessionID: "session-s",
              messageID: "msg-real",
              type: "text",
              text: "先读取文件内容",
            },
          },
        } as any);
        // v2 started：assistantMessageID 是合成 id，与 v1 messageID 不同。
        __applySessionSyncEventForTest(syncInput, toolInputEvent("session.next.tool.input.started", {
          name: "read",
          assistantMessageID: "msg-v2",
          callID: "call-read",
        }));
        __applySessionSyncEventForTest(syncInput, toolInputEvent("session.next.tool.input.delta", {
          assistantMessageID: "msg-v2",
          callID: "call-read",
          delta: '{"filePath":"/tmp/a',
        }));
        await flushMicrotasks();
        // 迁移前的瞬时状态：占位挂在合成消息上。
        expect(transcriptAll().find((message) => message.id === "msg-v2")?.parts[0])
          .toMatchObject({ state: "input-streaming" });

        // v1 pending 帧（空 input，本身不渲染）触发迁移。
        __applySessionSyncEventForTest(syncInput, {
          type: "message.part.updated",
          properties: {
            part: writeToolPart("pending", {}, {
              id: "part-read",
              sessionID: "session-s",
              messageID: "msg-real",
              callID: "call-read",
              tool: "read",
            }),
          },
        } as any);

        // 合成消息消失，占位迁入真实消息（文本 + 工具卡共 2 个 part）。
        expect(transcriptAll().find((message) => message.id === "msg-v2")).toBeUndefined();
        const real = transcriptAll().find((message) => message.id === "msg-real");
        expect(real?.parts).toHaveLength(2);
        expect(toolCards("call-read")).toHaveLength(1);

        // 迁移后 delta 继续累积在同一张卡上。
        __applySessionSyncEventForTest(syncInput, toolInputEvent("session.next.tool.input.delta", {
          assistantMessageID: "msg-v2",
          callID: "call-read",
          delta: '.txt"}',
        }));
        await flushMicrotasks();
        let card = toolCards("call-read")[0];
        expect(card?.type === "dynamic-tool" && card.callProviderMetadata?.opencode?.streamingInput)
          .toBe('{"filePath":"/tmp/a.txt"}');

        // ended 解析全量参数。
        const full = '{"filePath":"/tmp/a.txt"}';
        __applySessionSyncEventForTest(syncInput, toolInputEvent("session.next.tool.input.ended", {
          assistantMessageID: "msg-v2",
          callID: "call-read",
          text: full,
        }));
        card = toolCards("call-read")[0];
        expect(card).toMatchObject({ input: { filePath: "/tmp/a.txt" } });

        // running/completed 原位替换，全程只有一张卡。
        __applySessionSyncEventForTest(syncInput, {
          type: "message.part.updated",
          properties: {
            part: writeToolPart("running", { filePath: "/tmp/a.txt" }, {
              id: "part-read",
              sessionID: "session-s",
              messageID: "msg-real",
              callID: "call-read",
              tool: "read",
            }),
          },
        } as any);
        expect(toolCards("call-read")).toHaveLength(1);
        card = toolCards("call-read")[0];
        const metadata = card?.type === "dynamic-tool" ? card.callProviderMetadata?.opencode : undefined;
        expect(metadata && "streamingInput" in metadata).not.toBe(true);

        __applySessionSyncEventForTest(syncInput, {
          type: "message.part.updated",
          properties: {
            part: writeToolPart("completed", { filePath: "/tmp/a.txt" }, {
              id: "part-read",
              sessionID: "session-s",
              messageID: "msg-real",
              callID: "call-read",
              tool: "read",
            }),
          },
        } as any);
        expect(toolCards("call-read")).toHaveLength(1);
        expect(transcriptAll().find((message) => message.id === "msg-real")?.parts).toHaveLength(2);
      } finally {
        release();
        cleanup();
      }
    });

    test("pending 帧被合并丢弃时，running 帧兜底清除合成消息里的占位副本", async () => {
      const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
      const release = trackWorkspaceSessionSync(syncInput, "session-s");

      try {
        __applySessionSyncEventForTest(syncInput, toolInputEvent("session.next.tool.input.started", {
          name: "write",
          assistantMessageID: "msg-v2",
          callID: "call-write-x",
        }));
        __applySessionSyncEventForTest(syncInput, toolInputEvent("session.next.tool.input.delta", {
          assistantMessageID: "msg-v2",
          callID: "call-write-x",
          delta: '{"filePath":"big.ts"',
        }));
        await flushMicrotasks();
        expect(toolCards("call-write-x")).toHaveLength(1);

        // pending 帧丢失，running 直接到达真实消息。
        __applySessionSyncEventForTest(syncInput, {
          type: "message.part.updated",
          properties: {
            part: writeToolPart("running", { filePath: "big.ts", content: "x" }, {
              id: "part-write-x",
              sessionID: "session-s",
              messageID: "msg-real",
              callID: "call-write-x",
            }),
          },
        } as any);

        expect(transcriptAll().find((message) => message.id === "msg-v2")).toBeUndefined();
        const cards = toolCards("call-write-x");
        expect(cards).toHaveLength(1);
        expect(cards[0]).toMatchObject({ input: { filePath: "big.ts", content: "x" } });
        expect(
          transcriptAll().find((message) => message.id === "msg-real")?.parts
            .some((part) => part.type === "dynamic-tool" && part.toolCallId === "call-write-x"),
        ).toBe(true);
      } finally {
        release();
        cleanup();
      }
    });
  });
});
