// 写入侧端到端：引擎帧 → 转录缓存 → 消费方事实。
//
// 为什么需要这一层：usage/token-usage 的单测与 message-usage-stats 的渲染测试都是
// **手搓 metadata**，写入侧（event-router / 快照适配器）从未被验证过。速率等消费方
// 只认缓存里的事实，这类问题恰好只会出在这条链上，所以这里重放真实帧序列。

import { beforeEach, describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";
import type { UserMessage } from "@opencode-ai/sdk/v2/client";

import type { OpencodeEvent } from "@/app/types";
import { installLocalStorageMock } from "../../../../test/helpers/mock-window";
import { getReactQueryClient } from "../../../infra/query-client";
import { useSessionActivityStore } from "../status/session-activity-store";
import { applyEvent } from "./event-router";
import { opencodeMessageFacts } from "./opencode-message-metadata";
import { makeSyncEntry } from "./sync-registry";
import { transcriptKey } from "./sync-types";
import { messagesToUIMessages } from "./usechat-adapter";
import { observeSessionAgent } from "../session-agent-selection";

installLocalStorageMock();

const workspaceId = "workspace-token-usage";
const sessionId = "session-token-usage";
const userId = "msg_user_token";
const assistantId = "msg_assistant_token";

const ZERO_TOKENS = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };

/** 引擎 assistant 消息 info（真实指纹：字段齐、tokens 恒在，未跑完时为全 0）。 */
function assistantInfo(overrides: Record<string, unknown> = {}) {
  return {
    id: assistantId,
    role: "assistant",
    sessionID: sessionId,
    parentID: userId,
    time: { created: 1_000 },
    agent: "build",
    mode: "build",
    modelID: "m",
    providerID: "p",
    path: { cwd: "/w", root: "/w" },
    cost: 0,
    tokens: ZERO_TOKENS,
    ...overrides,
  };
}

function frame(info: Record<string, unknown>): OpencodeEvent {
  return { type: "message.updated", properties: { info } } as unknown as OpencodeEvent;
}

function transcript(): UIMessage[] {
  return getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId)) ?? [];
}

function readAssistantFacts() {
  const message = transcript().find((entry) => entry.id === assistantId);
  expect(message).toBeDefined();
  return opencodeMessageFacts(message!);
}

beforeEach(() => {
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  getReactQueryClient().clear();
});

test("实时帧与历史快照都保留无可见正文的模式切换事实", () => {
  const info: UserMessage = { id: "msg_switch", role: "user", sessionID: sessionId, time: { created: 1100 }, agent: "plan", model: { providerID: "p", modelID: "m" } };
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  applyEvent(entry, workspaceId, frame(info));
  const history = messagesToUIMessages([{ info, parts: [{ type: "text", id: "prt_switch", sessionID: sessionId, messageID: info.id, text: "进入计划", synthetic: true }] }]);
  expect(observeSessionAgent({}, transcript()).observed?.agent).toBe("plan");
  expect(history[0]?.parts).toEqual([]);
  expect(observeSessionAgent({}, history)).toEqual(observeSessionAgent({}, transcript()));
});

describe("引擎帧 → 转录缓存", () => {
  test("step 结束帧把 token 五桶落进 metadata", () => {
    const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
    entry.trackedSessionRefs.set(sessionId, 1);

    applyEvent(entry, workspaceId, frame({ id: userId, role: "user", sessionID: sessionId, time: { created: 900 } }));
    // step 1 进行中：消息壳已在，tokens 全 0（引擎指纹）。
    applyEvent(entry, workspaceId, frame(assistantInfo()));
    expect(readAssistantFacts()?.tokens).toEqual({
      input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0,
    });

    // step 1 结束：该 step 的 tokens + completed 一起落下。
    applyEvent(entry, workspaceId, frame(assistantInfo({
      time: { created: 1_000, completed: 4_000 },
      finish: "stop",
      tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 1_000, write: 50 } },
    })));

    const facts = readAssistantFacts();
    // 五个桶一个都不能少——缓存桶漏了就会少算（event-router 的 tokens 解析曾缺 cache）。
    expect(facts?.tokens).toEqual({ input: 100, output: 20, reasoning: 5, cacheRead: 1_000, cacheWrite: 50 });
    expect(facts?.finish).toBe("stop");
    expect(facts?.completed).toBe(4_000);
  });

  test("错误所需的事实（errorName）同样落进 metadata", () => {
    const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
    entry.trackedSessionRefs.set(sessionId, 1);
    applyEvent(entry, workspaceId, frame(assistantInfo({
      time: { created: 1_000, completed: 4_000 },
      error: { name: "MessageAbortedError", data: { message: "aborted" } },
      tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
    })));

    const facts = readAssistantFacts();
    expect(facts?.errorName).toBe("MessageAbortedError");
    expect(facts?.finish).toBeUndefined();
  });

  test("快照路径产出与实时帧同一份事实（历史消息同样有消耗数字）", () => {
    const messages = messagesToUIMessages([{
      info: assistantInfo({
        time: { created: 1_000, completed: 4_000 },
        finish: "stop",
        tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 1_000, write: 50 } },
      }),
      parts: [],
    }] as unknown as Parameters<typeof messagesToUIMessages>[0]);

    const facts = opencodeMessageFacts(messages[0]!);
    expect(facts?.tokens).toEqual({ input: 100, output: 20, reasoning: 5, cacheRead: 1_000, cacheWrite: 50 });
  });
});

test("摘要实时帧保留父请求身份，历史恢复与实时展示使用同一关联依据", () => {
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  applyEvent(entry, workspaceId, frame(assistantInfo({
    summary: true, parentID: "manual-compaction-request",
    time: { created: 1000, completed: 2000 }, finish: "stop",
  })));
  expect(readAssistantFacts()?.compactionParentID).toBe("manual-compaction-request");
  expect(readAssistantFacts()?.compacted).toBe(true);
});

test("模型身份和真实响应名称在实时完成帧与历史快照中一致", () => {
  const info = assistantInfo({ responseModel: "deepseek-v4-flash", modelID: "auto", providerID: "mw-auto", time: { created: 100, completed: 200 } });
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  applyEvent(entry, workspaceId, frame(info));
  const live = readAssistantFacts();
  const snapshot = messagesToUIMessages([{ info: { ...info, role: "assistant" }, parts: [] }]);
  expect(live?.responseModel).toBe("deepseek-v4-flash");
  expect(live?.modelID).toBe("auto");
  expect(live?.providerID).toBe("mw-auto");
  expect(opencodeMessageFacts(snapshot[0]!)).toEqual(live);
});
