// 0 产出失败轮次（如 provider 400 找不到模型）的快照恢复回归：
// 空 assistant 残骸必须被丢弃，转录里只剩一条带 modelUnavailable 错误码的合成错误消息，
// 不能留给 MessageGroup 一个只有空残骸的组，否则 UI 会渲染 "Empty message"。

import { beforeEach, describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";

import type { OpencodeEvent } from "@/app/types";
import { installLocalStorageMock } from "../../../../test/helpers/mock-window";
import { getReactQueryClient } from "../../../infra/query-client";
import { useSessionActivityStore } from "../status/session-activity-store";
import { applyEvent } from "./event-router";
import { makeSyncEntry } from "./sync-registry";
import { transcriptKey } from "./sync-types";
import { messagesToUIMessages } from "./usechat-adapter";

installLocalStorageMock();

const sessionId = "session-model-not-found";
const generation = "msg_0123456789abModelNotFoundUser";
const assistantMessageId = "msg_0123456789abModelNotFoundAssistant";

function modelNotFoundError() {
  return {
    name: "APIError",
    data: {
      message: "找不到模型: jiutian-lan-35b",
      statusCode: 400,
      isRetryable: false,
      responseBody: '{"error":{"code":400,"message":"找不到模型: jiutian-lan-35b"}}',
    },
  };
}

beforeEach(() => {
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  getReactQueryClient().clear();
});

function mobileworkPresentation(message: UIMessage | undefined) {
  const firstPart = message?.parts[0];
  if (!firstPart || !("providerMetadata" in firstPart)) return undefined;
  return (firstPart.providerMetadata as Record<string, unknown> | undefined)?.mobilework as
    | { code?: string; id?: string }
    | undefined;
}

describe("0 产出模型失败轮次", () => {
  test("快照刷新后只保留合成错误消息，携带 modelUnavailable 错误码", () => {
    const messages = messagesToUIMessages([
      {
        info: {
          id: assistantMessageId,
          role: "assistant",
          sessionID: sessionId,
          parentID: generation,
          time: { created: 10, completed: 20 },
          error: modelNotFoundError(),
        },
        parts: [],
      },
    ] as unknown as Parameters<typeof messagesToUIMessages>[0]);

    // 空残骸被丢弃；只剩一条合成错误消息。
    expect(messages).toHaveLength(1);
    expect(messages[0]!.id).toBe(`session-error:${assistantMessageId}`);
    expect(mobileworkPresentation(messages[0])).toMatchObject({
      id: "modelUnavailable",
      code: "MW104030001",
    });
  });

  test("实时 session.error 后转录包含合成错误消息，且保留诊断信息", () => {
    const entry = makeSyncEntry({ workspaceId: "workspace-model-not-found", baseUrl: "http://127.0.0.1:1" });
    entry.trackedSessionRefs.set(sessionId, 1);

    applyEvent(entry, "workspace-model-not-found", {
      type: "session.error",
      properties: {
        sessionID: sessionId,
        error: modelNotFoundError(),
      },
    } as unknown as OpencodeEvent);

    const transcript =
      getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey("workspace-model-not-found", sessionId)) ?? [];
    const errorMessage = transcript.find((m) => m.id === `session-error:${sessionId}`);
    expect(errorMessage).toBeTruthy();
    expect(mobileworkPresentation(errorMessage)).toMatchObject({
      id: "modelUnavailable",
      code: "MW104030001",
    });
  });
});
