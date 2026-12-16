// 引擎完成时刻 time.completed 透传回归：事件路径（event-router）与快照路径
// （usechat-adapter）都必须把 completed 写进消息 metadata.opencode——
// 渲染侧 computeRunDurationMs 的完成耗时口径依赖它。

import { beforeEach, describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";

import type { OpencodeEvent } from "@/app/types";
import { installLocalStorageMock } from "../../../../test/helpers/mock-window";
import { getReactQueryClient } from "../../../infra/query-client";
import { applyEvent } from "./event-router";
import { makeSyncEntry } from "./sync-registry";
import { transcriptKey } from "./sync-types";
import { messagesToUIMessages } from "./usechat-adapter";

installLocalStorageMock();

const workspaceId = "workspace-completed-time";
const sessionId = "session-completed-time";
const messageId = "msg_0123456789abCompletedTimeAAA";

beforeEach(() => {
  getReactQueryClient().clear();
});

function completedMessageEvent(completed?: number): OpencodeEvent {
  return {
    type: "message.updated",
    properties: {
      info: {
        id: messageId,
        role: "assistant",
        sessionID: sessionId,
        time: completed === undefined ? { created: 10 } : { created: 10, completed },
      },
    },
  } as unknown as OpencodeEvent;
}

describe("time.completed 透传进消息 metadata", () => {
  test("快照路径：completed 存在时写入 metadata.opencode", () => {
    const messages = messagesToUIMessages([{
      info: { id: messageId, role: "assistant", sessionID: sessionId, time: { created: 10, completed: 20 } },
      parts: [],
    }] as unknown as Parameters<typeof messagesToUIMessages>[0]);
    const metadata = messages[0]?.metadata as { opencode?: { completed?: number } } | undefined;
    expect(metadata?.opencode?.completed).toBe(20);
  });

  test("快照路径：只有 created 时不写 completed 键", () => {
    const messages = messagesToUIMessages([{
      info: { id: messageId, role: "assistant", sessionID: sessionId, time: { created: 10 } },
      parts: [],
    }] as unknown as Parameters<typeof messagesToUIMessages>[0]);
    const metadata = messages[0]?.metadata as { opencode?: { completed?: number } } | undefined;
    expect(metadata?.opencode?.completed).toBeUndefined();
  });

  test("事件路径：message.updated 携带 completed 时写入 transcript metadata", () => {
    const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
    entry.trackedSessionRefs.set(sessionId, 1);
    applyEvent(entry, workspaceId, completedMessageEvent(20));
    const transcript = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [];
    const target = transcript.find((m) => m.id === messageId);
    const metadata = target?.metadata as { opencode?: { completed?: number } } | undefined;
    expect(metadata?.opencode?.completed).toBe(20);
  });

  test("事件路径：completed 缺失时不写该键", () => {
    const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
    entry.trackedSessionRefs.set(sessionId, 1);
    applyEvent(entry, workspaceId, completedMessageEvent());
    const transcript = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [];
    const target = transcript.find((m) => m.id === messageId);
    const metadata = target?.metadata as { opencode?: { completed?: number } } | undefined;
    expect(metadata?.opencode?.completed).toBeUndefined();
  });
})
