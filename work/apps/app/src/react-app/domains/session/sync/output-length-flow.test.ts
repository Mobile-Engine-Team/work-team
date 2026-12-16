// finish=length + 截断工具参数的 live/snapshot 回归：必须终止、留痕、刷新一致，且不污染下一轮。

import { beforeEach, describe, expect, test } from "bun:test";
import type { DynamicToolUIPart, UIMessage } from "ai";

import type { OpencodeEvent } from "@/app/types";
import { installLocalStorageMock } from "../../../../test/helpers/mock-window";
import { getReactQueryClient } from "../../../infra/query-client";
import { useSessionActivityStore } from "../status/session-activity-store";
import { applyEvent } from "./event-router";
import { makeSyncEntry } from "./sync-registry";
import { transcriptKey } from "./sync-types";
import { messagesToUIMessages } from "./usechat-adapter";
import type { OutputLengthRecovery } from "@openwork/types/output-length-recovery";

installLocalStorageMock();

const workspaceId = "workspace-output-length";
const sessionId = "session-output-length";
const generation = "msg_0123456789abOutputLengthAAA";
const assistantMessageId = "msg_0123456789abOutputLengthBBB";

const invalidToolPart = {
  id: "part_invalid_write",
  sessionID: sessionId,
  messageID: assistantMessageId,
  type: "tool",
  callID: "call_invalid_write",
  tool: "invalid",
  state: {
    status: "error",
    input: {
      tool: "write",
      error: "Invalid input for tool write: JSON parsing failed: Unterminated string",
    },
    error: "Invalid input for tool write: JSON parsing failed: Unterminated string",
    time: { start: 10, end: 20 },
  },
} as const;

beforeEach(() => {
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  getReactQueryClient().clear();
});

function outputLengthMessageEvent(recovery?: OutputLengthRecovery): OpencodeEvent {
  return {
    type: "message.updated",
    properties: {
      info: {
        id: assistantMessageId,
        role: "assistant",
        sessionID: sessionId,
        parentID: generation,
        time: { created: 10, completed: 20 },
        finish: "length",
        ...(recovery ? { outputLengthRecovery: recovery } : {}),
      },
    },
  } as unknown as OpencodeEvent;
}

function firstTool(messages: UIMessage[]): DynamicToolUIPart | undefined {
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === "dynamic-tool") return part;
    }
  }
  return undefined;
}

describe("finish=length 快照恢复", () => {
  test("刷新后仍显示 write 出错卡和明确的任务中止原因", () => {
    const messages = messagesToUIMessages([{
      info: {
        id: assistantMessageId,
        role: "assistant",
        sessionID: sessionId,
        parentID: generation,
        time: { created: 10, completed: 20 },
        finish: "length",
      },
      parts: [invalidToolPart],
    }] as unknown as Parameters<typeof messagesToUIMessages>[0]);

    expect(firstTool(messages)).toMatchObject({ toolName: "write", state: "output-error" });
    const errorMessage = messages.find((message) => message.id === `session-error:${assistantMessageId}`);
    const text = errorMessage?.parts[0];
    expect(text && "text" in text ? text.text : null).toBe(
      "模型输出达到长度上限，本次任务已中止。请减少单次生成内容，或改为分块写入。",
    );
  });
});

describe("finish=length 实时终止", () => {
  test("服务端恢复状态保留运行态；失败后才报错，自动消息不进入 transcript", () => {
    const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
    entry.trackedSessionRefs.set(sessionId, 1);
    const activity = useSessionActivityStore.getState();
    activity.beginRun(workspaceId, sessionId, generation);
    activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
    applyEvent(entry, workspaceId, outputLengthMessageEvent({ state: "pending", rootMessageId: generation }));
    expect(activity.getSessionError(workspaceId, sessionId)).toBeNull();
    expect(entry.outputLengthTerminations.has(sessionId)).toBe(false);
    const key = transcriptKey(workspaceId, sessionId);
    expect(getReactQueryClient().getQueryData<UIMessage[]>(key)?.some((m) => m.id.startsWith("session-error:"))).toBe(false);
    applyEvent(entry, workspaceId, outputLengthMessageEvent({ state: "failed", rootMessageId: generation, reason: "budget-exhausted" }));
    expect(activity.getStatus(workspaceId, sessionId)).toBe("error");
    applyEvent(entry, workspaceId, outputLengthMessageEvent({ state: "failed", rootMessageId: generation, reason: "budget-exhausted" }));
    expect(getReactQueryClient().getQueryData<UIMessage[]>(key)?.filter((m) => m.id.startsWith("session-error:"))).toHaveLength(1);
  });

  test("已恢复或用户停止的截断消息，刷新后不出现任务失败卡", () => {
    for (const state of ["pending", "continued", "cancelled"] as const) {
      const info = { id: assistantMessageId, role: "assistant" as const, sessionID: sessionId,
        parentID: generation, time: { created: 10, completed: 20 }, finish: "length",
        agent: "build", mode: "build", modelID: "model", providerID: "provider", path: { cwd: "/tmp", root: "/tmp" },
        cost: 0, tokens: { input: 1, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
        outputLengthRecovery: { state, rootMessageId: generation } };
      const messages = messagesToUIMessages([{ info, parts: [] }]);
      expect(messages.some((m) => m.id.startsWith("session-error:"))).toBe(false);
    }
  });
  test("受管续跑的迟到工具帧仍按截断工具错误归一化", () => {
    const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
    entry.trackedSessionRefs.set(sessionId, 1);
    const activity = useSessionActivityStore.getState();
    activity.beginRun(workspaceId, sessionId, generation);
    activity.setRunStatus(workspaceId, sessionId, { type: "busy" });

    applyEvent(entry, workspaceId, outputLengthMessageEvent({ state: "pending", rootMessageId: generation }));
    applyEvent(entry, workspaceId, {
      type: "message.part.updated",
      properties: { part: invalidToolPart },
    } as unknown as OpencodeEvent);

    const transcript = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [];
    expect(firstTool(transcript)).toMatchObject({ toolName: "write", state: "output-error" });
    expect(entry.outputLengthTerminations.has(sessionId)).toBe(false);
  });
  test("截断帧立即转错误终局，迟到 retry 不复活，下一 generation 可正常开始", () => {
    const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
    entry.trackedSessionRefs.set(sessionId, 1);
    const activity = useSessionActivityStore.getState();
    activity.beginRun(workspaceId, sessionId, generation);
    activity.markRunSubmitted(workspaceId, sessionId, generation);
    activity.setRunStatus(workspaceId, sessionId, { type: "busy" });

    applyEvent(entry, workspaceId, {
      type: "message.part.updated",
      properties: { part: invalidToolPart },
    } as unknown as OpencodeEvent);
    applyEvent(entry, workspaceId, outputLengthMessageEvent());

    expect(activity.getStatus(workspaceId, sessionId)).toBe("error");
    expect(activity.getSessionError(workspaceId, sessionId)).toContain("输出达到长度上限");
    const transcript = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [];
    expect(firstTool(transcript)).toMatchObject({ toolName: "write", state: "output-error" });
    expect(transcript.some((message) => message.id === `session-error:${assistantMessageId}`)).toBe(true);

    applyEvent(entry, workspaceId, {
      type: "session.error",
      properties: {
        sessionID: sessionId,
        error: { name: "MessageAbortedError", data: { message: "Aborted" } },
      },
    } as unknown as OpencodeEvent);
    applyEvent(entry, workspaceId, {
      type: "session.status",
      properties: { sessionID: sessionId, status: { type: "retry", attempt: 1, message: "retry" } },
    } as unknown as OpencodeEvent);
    expect(activity.getStatus(workspaceId, sessionId)).toBe("error");

    const nextGeneration = "msg_1123456789abOutputLengthCCC";
    activity.beginRun(workspaceId, sessionId, nextGeneration);
    applyEvent(entry, workspaceId, {
      type: "message.updated",
      properties: {
        info: {
          id: nextGeneration,
          role: "user",
          sessionID: sessionId,
          time: { created: 30 },
        },
      },
    } as unknown as OpencodeEvent);
    applyEvent(entry, workspaceId, {
      type: "session.status",
      properties: { sessionID: sessionId, status: { type: "busy" } },
    } as unknown as OpencodeEvent);

    expect(entry.outputLengthTerminations.has(sessionId)).toBe(false);
    expect(activity.getStatus(workspaceId, sessionId)).toBe("thinking");
  });
});
