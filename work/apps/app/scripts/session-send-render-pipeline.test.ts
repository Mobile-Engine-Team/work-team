import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";

import { getReactQueryClient } from "../src/react-app/infra/query-client";
import {
  __applySessionSyncEventForTest,
  __createWorkspaceSessionSyncForTest,
  __disposeWorkspaceSessionSyncForTest,
  seedOptimisticUserMessage,
  statusKey,
  trackWorkspaceSessionSync,
  transcriptKey,
} from "../src/react-app/domains/session/sync/session-sync";
import { deriveRenderedSessionMessages } from "../src/react-app/domains/session/surface/session-render-state";
import { useSessionActivityStore } from "../src/react-app/domains/session/status/session-activity-store";
import { createSessionEventFixtures } from "./support/session-event-fixtures";

/**
 * 发送→回显→流式→渲染→结束 的全链路集成测试。
 *
 * 驱动方式：事件进真实的 applyEvent 漏斗，断言真实
 * 的 React Query 缓存 / activity store / derive 渲染输出——测试看到的就是
 * 用户看到的。覆盖的回归目标：
 *   1. 任何时刻用户消息不空白（乐观气泡 → 真实回显无空档、不重复）；
 *   2. 流式期间 assistant 文本逐帧累积；
 *   3. 「思考中」不闪：标题生成产生的 idle 不能结束当前 generation；
 *   4. 结束收敛：匹配的 assistant 完成 + engine idle + MAF finalize 后才归 ready；
 *   5. 首发 user 的乐观态和服务端态共用同一个稳定 message id。
 */

const WORKSPACE = "workspace-a";
const SESSION = "session-a";
const syncInput = {
  workspaceId: WORKSPACE,
  baseUrl: "http://127.0.0.1:1234",
  opencodeAuth: { token: "token", mode: "openwork" as const },
};

const {
  assistantCompleted,
  assistantMessageUpdated,
  sessionIdle,
  sessionStatus,
  sessionTitleUpdated,
  textDelta,
  textPartUpdated,
  userMessageUpdated,
} = createSessionEventFixtures(SESSION);

/** delta 走 microtask 合帧（无 window 环境），两个 tick 保证 flush。 */
async function flushFrames() {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function renderedMessages(): UIMessage[] {
  const transcript = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(WORKSPACE, SESSION));
  return deriveRenderedSessionMessages({ transcriptState: transcript });
}

function visibleTextOf(messageId: string): string | null {
  const message = renderedMessages().find((item) => item.id === messageId);
  if (!message) return null;
  return message.parts
    .filter((part) => part.type === "text")
    .map((part) => (part as { text: string }).text)
    .join("");
}

function activityStatus(): string {
  return useSessionActivityStore.getState().getStatus(WORKSPACE, SESSION);
}

describe("发送→渲染全链路（多轮）", () => {
  let cleanup: () => void;
  let releaseSession: () => void;

  beforeEach(() => {
    cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    releaseSession = trackWorkspaceSessionSync(syncInput, SESSION);
  });

  afterEach(() => {
    releaseSession();
    cleanup();
    __disposeWorkspaceSessionSyncForTest(syncInput);
    getReactQueryClient().removeQueries({ queryKey: transcriptKey(WORKSPACE, SESSION) });
    getReactQueryClient().removeQueries({ queryKey: statusKey(WORKSPACE, SESSION) });
    useSessionActivityStore.getState().removeSession(WORKSPACE, SESSION);
  });

  test("用户消息全程不空白：乐观气泡 → 真实回显无空档、不重复", async () => {
    const promptMessageId = "msg_prompt_1";
    // 1. 发送瞬间：乐观气泡立即可见
    seedOptimisticUserMessage(WORKSPACE, SESSION, "你好", promptMessageId);
    expect(visibleTextOf(promptMessageId)).toBe("你好");

    // 2. 首次启动时 part 可能先于 message.updated 到达；稳定 id 让它只更新同一条。
    __applySessionSyncEventForTest(syncInput, textPartUpdated("part_u1", promptMessageId, "你好"));
    __applySessionSyncEventForTest(syncInput, userMessageUpdated(promptMessageId, 1));
    const visibleUserTexts = renderedMessages()
      .filter((message) => message.role === "user")
      .map((message) => message.parts.map((part) => (part as { text?: string }).text ?? "").join(""));
    expect(visibleUserTexts.filter((text) => text.includes("你好")).length).toBe(1);

    // 3. 后续权威 part 仍是一次 upsert，不会产生「一条有时间、一条没时间」。
    __applySessionSyncEventForTest(syncInput, textPartUpdated("part_u1", promptMessageId, "你好"));
    const userMessages = renderedMessages().filter((message) => message.role === "user");
    expect(userMessages.length).toBe(1);
    expect(userMessages[0]!.id).toBe(promptMessageId);
    expect(visibleTextOf(promptMessageId)).toBe("你好");
  });

  test("assistant 流式逐帧累积，session.idle 后收敛", async () => {
    const promptMessageId = "msg_prompt_stream";
    seedOptimisticUserMessage(WORKSPACE, SESSION, "你好", promptMessageId);
    __applySessionSyncEventForTest(syncInput, userMessageUpdated(promptMessageId, 1));
    __applySessionSyncEventForTest(syncInput, textPartUpdated("part_u1", promptMessageId, "你好"));
    __applySessionSyncEventForTest(syncInput, sessionStatus("busy"));
    expect(activityStatus()).toBe("thinking");

    __applySessionSyncEventForTest(syncInput, assistantMessageUpdated("msg_a1", 2));
    __applySessionSyncEventForTest(syncInput, textPartUpdated("part_a1", "msg_a1", "你"));
    await flushFrames();
    expect(visibleTextOf("msg_a1")).toBe("你");
    expect(activityStatus()).toBe("responding");

    __applySessionSyncEventForTest(syncInput, textDelta("part_a1", "msg_a1", "好"));
    __applySessionSyncEventForTest(syncInput, textDelta("part_a1", "msg_a1", "！"));
    await flushFrames();
    expect(visibleTextOf("msg_a1")).toBe("你好！");

    __applySessionSyncEventForTest(syncInput, assistantCompleted("msg_a1", promptMessageId, 2));
    __applySessionSyncEventForTest(syncInput, sessionIdle());
    await flushFrames();
    expect(activityStatus()).toBe("idle");

    // 最终转录：用户一条 + 助手一条，顺序正确
    const finalMessages = renderedMessages();
    expect(finalMessages.map((message) => message.role)).toEqual(["user", "assistant"]);
  });

  test("标题生成的提前 idle 不结束当前 generation，匹配回复完成后才收敛", async () => {
    const promptMessageId = "msg_prompt_title";
    seedOptimisticUserMessage(WORKSPACE, SESSION, "你好", promptMessageId);
    __applySessionSyncEventForTest(syncInput, sessionStatus("busy"));
    expect(activityStatus()).toBe("thinking");

    // 引擎在标题生成与正式回复之间回播 idle，并更新侧边栏标题。
    __applySessionSyncEventForTest(syncInput, sessionStatus("idle"));
    __applySessionSyncEventForTest(syncInput, sessionTitleUpdated("实际标题"));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(activityStatus()).not.toBe("idle");

    __applySessionSyncEventForTest(syncInput, sessionStatus("busy"));
    __applySessionSyncEventForTest(syncInput, assistantMessageUpdated("msg_a1", 2));
    __applySessionSyncEventForTest(syncInput, textPartUpdated("part_a1", "msg_a1", "回答"));
    expect(activityStatus()).toBe("responding");

    // 只有同一 promptMessageId 的 assistant 完成和 engine idle 同时成立才结束。
    __applySessionSyncEventForTest(syncInput, assistantCompleted("msg_a1", promptMessageId, 2));
    __applySessionSyncEventForTest(syncInput, sessionIdle());
    await flushFrames();
    expect(activityStatus()).toBe("idle");
  });

  test("多轮第二轮：乐观气泡可再次种下并正确回收", async () => {
    // 第一轮
    seedOptimisticUserMessage(WORKSPACE, SESSION, "第一问", "msg_u1");
    __applySessionSyncEventForTest(syncInput, userMessageUpdated("msg_u1", 1));
    __applySessionSyncEventForTest(syncInput, textPartUpdated("part_u1", "msg_u1", "第一问"));
    __applySessionSyncEventForTest(syncInput, assistantMessageUpdated("msg_a1", 2));
    __applySessionSyncEventForTest(syncInput, textPartUpdated("part_a1", "msg_a1", "第一答"));
    __applySessionSyncEventForTest(syncInput, assistantCompleted("msg_a1", "msg_u1", 2));
    __applySessionSyncEventForTest(syncInput, sessionIdle());
    await flushFrames();

    // 第二轮
    seedOptimisticUserMessage(WORKSPACE, SESSION, "第二问", "msg_u2");
    expect(visibleTextOf("msg_u2")).toBe("第二问");
    __applySessionSyncEventForTest(syncInput, userMessageUpdated("msg_u2", 3));
    __applySessionSyncEventForTest(syncInput, textPartUpdated("part_u2", "msg_u2", "第二问"));

    const userMessages = renderedMessages().filter((message) => message.role === "user");
    expect(userMessages.map((message) => message.id)).toEqual(["msg_u1", "msg_u2"]);
    expect(visibleTextOf("msg_u2")).toBe("第二问");
  });

  test("真实 message id 的多会话依次完成后，只有当前会话运行", async () => {
    const firstGeneration = "msg_0123456789abABCDEFGHIJKLMN";
    seedOptimisticUserMessage(WORKSPACE, SESSION, "第一问", firstGeneration);
    __applySessionSyncEventForTest(syncInput, userMessageUpdated(firstGeneration, 1));
    __applySessionSyncEventForTest(syncInput, sessionStatus("busy"));
    __applySessionSyncEventForTest(syncInput, assistantMessageUpdated("assistant-first", 2));
    __applySessionSyncEventForTest(syncInput, assistantCompleted("assistant-first", firstGeneration, 2));
    __applySessionSyncEventForTest(syncInput, sessionIdle());
    await flushFrames();
    expect(useSessionActivityStore.getState().getStatus(WORKSPACE, SESSION)).toBe("idle");

    const secondSession = "session-b";
    const secondGeneration = "msg_abcdef012345NOPQRSTUVWXYZ0";
    const secondEvents = createSessionEventFixtures(secondSession);
    const releaseSecond = trackWorkspaceSessionSync(syncInput, secondSession);
    try {
      seedOptimisticUserMessage(WORKSPACE, secondSession, "第二问", secondGeneration);
      __applySessionSyncEventForTest(syncInput, secondEvents.userMessageUpdated(secondGeneration, 3));
      __applySessionSyncEventForTest(syncInput, secondEvents.sessionStatus("busy"));

      expect(useSessionActivityStore.getState().getStatus(WORKSPACE, SESSION)).toBe("idle");
      expect(useSessionActivityStore.getState().getStatus(WORKSPACE, secondSession)).toBe("thinking");

      __applySessionSyncEventForTest(syncInput, secondEvents.assistantMessageUpdated("assistant-second", 4));
      __applySessionSyncEventForTest(
        syncInput,
        secondEvents.assistantCompleted("assistant-second", secondGeneration, 4),
      );
      __applySessionSyncEventForTest(syncInput, secondEvents.sessionIdle());
      await flushFrames();

      expect(useSessionActivityStore.getState().getStatus(WORKSPACE, SESSION)).toBe("idle");
      expect(useSessionActivityStore.getState().getStatus(WORKSPACE, secondSession)).toBe("idle");
    } finally {
      releaseSecond();
      getReactQueryClient().removeQueries({ queryKey: transcriptKey(WORKSPACE, secondSession) });
      getReactQueryClient().removeQueries({ queryKey: statusKey(WORKSPACE, secondSession) });
      useSessionActivityStore.getState().removeSession(WORKSPACE, secondSession);
    }
  });
});

describe("generation 状态机语义补充", () => {
  let cleanup: () => void;
  let releaseSession: () => void;

  beforeEach(() => {
    cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    releaseSession = trackWorkspaceSessionSync(syncInput, SESSION);
  });

  afterEach(() => {
    releaseSession();
    cleanup();
    __disposeWorkspaceSessionSyncForTest(syncInput);
    getReactQueryClient().removeQueries({ queryKey: transcriptKey(WORKSPACE, SESSION) });
    getReactQueryClient().removeQueries({ queryKey: statusKey(WORKSPACE, SESSION) });
    useSessionActivityStore.getState().removeSession(WORKSPACE, SESSION);
  });

  test("非 live status 后无 assistant 完成：无论等待多久都不能猜测结束", async () => {
    seedOptimisticUserMessage(WORKSPACE, SESSION, "你好", "msg_prompt_wait");
    __applySessionSyncEventForTest(syncInput, sessionStatus("busy"));
    __applySessionSyncEventForTest(syncInput, sessionStatus("idle"));
    expect(activityStatus()).not.toBe("idle");
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(activityStatus()).not.toBe("idle");
  });

  test("非 live status 后有 delta 输出：仍属于同一 generation，不闪", async () => {
    seedOptimisticUserMessage(WORKSPACE, SESSION, "你好", "msg_u1");
    __applySessionSyncEventForTest(syncInput, userMessageUpdated("msg_u1", 1));
    __applySessionSyncEventForTest(syncInput, textPartUpdated("part_u1", "msg_u1", "你好"));
    __applySessionSyncEventForTest(syncInput, assistantMessageUpdated("msg_a1", 2));
    __applySessionSyncEventForTest(syncInput, sessionStatus("busy"));
    __applySessionSyncEventForTest(syncInput, sessionStatus("idle"));
    // 回播之后输出继续（delta）→ run 进入 responding，不能被提前 idle 结束。
    __applySessionSyncEventForTest(syncInput, textPartUpdated("part_a1", "msg_a1", "继续"));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(activityStatus()).not.toBe("idle");
    __applySessionSyncEventForTest(syncInput, assistantCompleted("msg_a1", "msg_u1", 2));
    __applySessionSyncEventForTest(syncInput, sessionIdle());
    await flushFrames();
    expect(activityStatus()).toBe("idle");
  });
});

describe("F2/F3 修复回归", () => {
  let cleanup: () => void;
  let releaseSession: () => void;

  beforeEach(() => {
    cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    releaseSession = trackWorkspaceSessionSync(syncInput, SESSION);
  });

  afterEach(() => {
    releaseSession();
    cleanup();
    __disposeWorkspaceSessionSyncForTest(syncInput);
    getReactQueryClient().removeQueries({ queryKey: transcriptKey(WORKSPACE, SESSION) });
    getReactQueryClient().removeQueries({ queryKey: statusKey(WORKSPACE, SESSION) });
    useSessionActivityStore.getState().removeSession(WORKSPACE, SESSION);
  });

  test("F2：run 起点的回播 session.idle 不打闪；真结束正常收敛", async () => {
    seedOptimisticUserMessage(WORKSPACE, SESSION, "你好", "msg_u1");
    __applySessionSyncEventForTest(syncInput, userMessageUpdated("msg_u1", 1));
    __applySessionSyncEventForTest(syncInput, textPartUpdated("part_u1", "msg_u1", "你好"));
    __applySessionSyncEventForTest(syncInput, sessionStatus("busy"));
    // 回播 idle（标题生成前）：不打闪
    __applySessionSyncEventForTest(syncInput, sessionIdle());
    expect(activityStatus()).not.toBe("idle");
    // 随后输出到达 → 回播降级被丢弃
    __applySessionSyncEventForTest(syncInput, assistantMessageUpdated("msg_a1", 2));
    __applySessionSyncEventForTest(syncInput, textPartUpdated("part_a1", "msg_a1", "你"));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(activityStatus()).not.toBe("idle");
    // 真结束：匹配的 assistant 完成 + idle 后收敛。
    __applySessionSyncEventForTest(syncInput, assistantCompleted("msg_a1", "msg_u1", 2));
    __applySessionSyncEventForTest(syncInput, sessionIdle());
    await flushFrames();
    expect(activityStatus()).toBe("idle");
  });

  test("F3：流式期间落后的 part.updated 不缩短文本；完结帧仍可替换", async () => {
    seedOptimisticUserMessage(WORKSPACE, SESSION, "你好", "msg_u1");
    __applySessionSyncEventForTest(syncInput, userMessageUpdated("msg_u1", 1));
    __applySessionSyncEventForTest(syncInput, textPartUpdated("part_u1", "msg_u1", "你好"));
    __applySessionSyncEventForTest(syncInput, assistantMessageUpdated("msg_a1", 2));
    __applySessionSyncEventForTest(syncInput, sessionStatus("busy"));
    __applySessionSyncEventForTest(syncInput, textPartUpdated("part_a1", "msg_a1", "hello"));
    __applySessionSyncEventForTest(syncInput, textDelta("part_a1", "msg_a1", " world"));
    await flushFrames();
    expect(visibleTextOf("msg_a1")).toBe("hello world");

    // 落后的 cumulative 帧到达：不得缩短
    __applySessionSyncEventForTest(syncInput, textPartUpdated("part_a1", "msg_a1", "hel"));
    expect(visibleTextOf("msg_a1")).toBe("hello world");

    // 真结束后再到的权威帧仍可替换（去重/收尾以其为准）
    __applySessionSyncEventForTest(syncInput, assistantCompleted("msg_a1", "msg_u1", 2));
    __applySessionSyncEventForTest(syncInput, sessionIdle());
    await flushFrames();
    __applySessionSyncEventForTest(syncInput, textPartUpdated("part_a1", "msg_a1", "hello world!"));
    expect(visibleTextOf("msg_a1")).toBe("hello world!");
  });
});
