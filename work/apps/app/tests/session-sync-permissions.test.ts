import { afterEach, describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";
import type { PermissionRequest, QuestionRequest } from "@opencode-ai/sdk/v2/client";

import type { PendingPermission, PendingQuestion } from "../src/app/types";
import type { OpenworkSessionSnapshot } from "../src/app/lib/openwork-server";
import {
  registerSessionParent,
  resetSessionParentRegistry,
} from "../src/app/lib/session-parent-registry";
import { getReactQueryClient } from "../src/react-app/infra/query-client";
import {
  __applySessionSyncEventForTest,
  __createWorkspaceSessionSyncForTest,
  __disposeWorkspaceSessionSyncForTest,
  __hasWorkspaceSessionSyncForTest,
  __hitlRetainedCountForTest,
  __isSessionTrackedForTest,
  coalescePendingDeltas,
  ensureWorkspaceSessionSync,
  permissionKey,
  questionKey,
  seedPermissionState,
  seedQuestionState,
  seedSessionState,
  trackWorkspaceSessionSync,
  transcriptKey,
} from "../src/react-app/domains/session/sync/session-sync";

function permission(id: string, sessionID: string): PermissionRequest {
  return {
    id,
    sessionID,
    permission: "bash",
    patterns: ["echo ok"],
    metadata: {},
    // 见 permission-approval-modal.test.ts：SDK 的 always 已改为 string[]。
    always: [],
  };
}

function question(id: string, sessionID: string): QuestionRequest {
  return {
    id,
    sessionID,
    questions: [
      {
        header: "Choice",
        question: "Pick one",
        options: [{ label: "Yes", description: "Proceed" }],
      },
    ],
  };
}

function uiMessage(id: string, role: "user" | "assistant", text: string): UIMessage {
  return {
    id,
    role,
    parts: [{ type: "text", text, state: "done" }],
  };
}

function snapshotWithMessages(
  messages: Array<{ id: string; role: "user" | "assistant"; text: string }>,
  sessionId = "session-a",
): OpenworkSessionSnapshot {
  return {
    session: {
      id: sessionId,
      parentID: undefined,
      title: "Test session",
      time: { created: 1, updated: 2 },
      share: undefined,
      version: "0",
    },
    messages: messages.map((message, index) => ({
      info: {
        id: message.id,
        role: message.role,
        sessionID: sessionId,
        time: { created: index + 1 },
      },
      parts: [
        {
          id: `part_${message.id}`,
          type: "text",
          text: message.text,
          sessionID: sessionId,
          messageID: message.id,
        },
      ],
    })),
    todos: [],
    status: { type: "idle" },
  } as unknown as OpenworkSessionSnapshot;
}

afterEach(() => {
  getReactQueryClient().clear();
  resetSessionParentRegistry();
});

/**
 * 子智能体跑在独立子会话里。此前同步层对 HITL 事件也套 isTrackedSession 闸门，而权限
 * 等待期 opencode 会发 session.idle —— 涉事会话恰恰不在路由的「活跃会话」列表里、不被
 * track，于是形成死循环：不 track 就不收请求，不收请求就永远没有理由 track。实机后果是
 * 并发派发的 7 个子智能体全部静默死锁（界面显示「待确认」却没有弹框，渲染层权限缓存恒为空）。
 */
describe("subagent HITL 上浮到根会话", () => {
  const syncInput = {
    workspaceId: "workspace-a",
    baseUrl: "http://127.0.0.1:1234",
    opencodeAuth: { token: "token", mode: "openwork" as const },
  };

  test("核心回归：根会话未被 track 时，子会话的 permission.asked 仍然写入", () => {
    registerSessionParent("workspace-a", "child-1", "session-a");
    const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    try {
      // 刻意不 track 任何会话 —— 这正是实机现场的状态（全都 idle）。
      __applySessionSyncEventForTest(syncInput, {
        type: "permission.asked",
        properties: permission("perm-child", "child-1"),
      } as any);

      expect(getReactQueryClient().getQueryData<PendingPermission[]>(permissionKey("workspace-a", "session-a"))).toMatchObject([
        { id: "perm-child", sessionID: "child-1" },
      ]);
    } finally {
      cleanup();
    }
  });

  test("pending 的 sessionID 保持子会话原值(回复要落到正确的会话)", () => {
    registerSessionParent("workspace-a", "child-1", "session-a");
    const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    try {
      __applySessionSyncEventForTest(syncInput, {
        type: "permission.asked",
        properties: permission("perm-child", "child-1"),
      } as any);
      const rows = getReactQueryClient().getQueryData<Array<{ sessionID: string }>>(
        permissionKey("workspace-a", "session-a"),
      )!;
      expect(rows[0]!.sessionID).toBe("child-1");
      // 子会话自己的键上不应有副本，否则渲染层会重复计数。
      expect(getReactQueryClient().getQueryData<PendingPermission[]>(permissionKey("workspace-a", "child-1"))).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  test("多层子会话一路上浮到根", () => {
    registerSessionParent("workspace-a", "grandchild", "child-1");
    registerSessionParent("workspace-a", "child-1", "session-a");
    const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    try {
      __applySessionSyncEventForTest(syncInput, {
        type: "permission.asked",
        properties: permission("perm-deep", "grandchild"),
      } as any);
      expect(getReactQueryClient().getQueryData<PendingPermission[]>(permissionKey("workspace-a", "session-a"))).toMatchObject([
        { id: "perm-deep", sessionID: "grandchild" },
      ]);
    } finally {
      cleanup();
    }
  });

  test("父子关系未知时退化为写自身键，不丢事件", () => {
    const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    try {
      __applySessionSyncEventForTest(syncInput, {
        type: "permission.asked",
        properties: permission("perm-orphan", "orphan-child"),
      } as any);
      expect(getReactQueryClient().getQueryData<PendingPermission[]>(permissionKey("workspace-a", "orphan-child"))).toMatchObject([
        { id: "perm-orphan", sessionID: "orphan-child" },
      ]);
    } finally {
      cleanup();
    }
  });

  test("question.asked 同样上浮(同一类阻塞态，只修一半没有意义)", () => {
    registerSessionParent("workspace-a", "child-1", "session-a");
    const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    try {
      __applySessionSyncEventForTest(syncInput, {
        type: "question.asked",
        properties: question("q-child", "child-1"),
      } as any);
      expect(getReactQueryClient().getQueryData<PendingQuestion[]>(questionKey("workspace-a", "session-a"))).toMatchObject([
        { id: "q-child", sessionID: "child-1" },
      ]);
    } finally {
      cleanup();
    }
  });

  test("session.updated 在任何闸门之前登记父子关系", () => {
    const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    try {
      __applySessionSyncEventForTest(syncInput, {
        type: "session.updated",
        properties: { sessionID: "child-2", info: { id: "child-2", parentID: "session-a" } },
      } as any);
      __applySessionSyncEventForTest(syncInput, {
        type: "permission.asked",
        properties: permission("perm-child2", "child-2"),
      } as any);
      expect(getReactQueryClient().getQueryData<PendingPermission[]>(permissionKey("workspace-a", "session-a"))).toMatchObject([
        { id: "perm-child2", sessionID: "child-2" },
      ]);
    } finally {
      cleanup();
    }
  });
});

describe("HITL 保活", () => {
  const syncInput = {
    workspaceId: "workspace-a",
    baseUrl: "http://127.0.0.1:1234",
    opencodeAuth: { token: "token", mode: "openwork" as const },
  };

  test("收到请求时把根会话登记进 track(否则缓存会被 GC，卡片消失)", () => {
    registerSessionParent("workspace-a", "child-1", "session-a");
    const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    try {
      expect(__isSessionTrackedForTest(syncInput, "session-a")).toBe(false);
      __applySessionSyncEventForTest(syncInput, {
        type: "permission.asked",
        properties: permission("perm-child", "child-1"),
      } as any);
      expect(__isSessionTrackedForTest(syncInput, "session-a")).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("答复完最后一条后释放保活", () => {
    registerSessionParent("workspace-a", "child-1", "session-a");
    const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    try {
      __applySessionSyncEventForTest(syncInput, {
        type: "permission.asked",
        properties: permission("perm-child", "child-1"),
      } as any);
      __applySessionSyncEventForTest(syncInput, {
        type: "permission.replied",
        properties: { sessionID: "child-1", requestID: "perm-child" },
      } as any);
      expect(getReactQueryClient().getQueryData<PendingPermission[]>(permissionKey("workspace-a", "session-a"))).toEqual([]);
      // 释放后进入 retained 宽限期(仍算 tracked)，而不是立刻消失 —— 这是既有的 GC 语义。
      expect(__isSessionTrackedForTest(syncInput, "session-a")).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("还有其它未答复请求时不释放(避免提前 GC 掉仍在等的卡片)", () => {
    registerSessionParent("workspace-a", "child-1", "session-a");
    registerSessionParent("workspace-a", "child-2", "session-a");
    const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    try {
      __applySessionSyncEventForTest(syncInput, {
        type: "permission.asked",
        properties: permission("perm-1", "child-1"),
      } as any);
      __applySessionSyncEventForTest(syncInput, {
        type: "permission.asked",
        properties: permission("perm-2", "child-2"),
      } as any);
      __applySessionSyncEventForTest(syncInput, {
        type: "permission.replied",
        properties: { sessionID: "child-1", requestID: "perm-1" },
      } as any);

      const rest = getReactQueryClient().getQueryData<Array<{ id: string }>>(
        permissionKey("workspace-a", "session-a"),
      )!;
      expect(rest.map((r) => r.id)).toEqual(["perm-2"]);
      expect(__isSessionTrackedForTest(syncInput, "session-a")).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("重复的 asked 不叠加保活引用", () => {
    registerSessionParent("workspace-a", "child-1", "session-a");
    const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    try {
      const evt = { type: "permission.asked", properties: permission("perm-dup", "child-1") } as any;
      __applySessionSyncEventForTest(syncInput, evt);
      __applySessionSyncEventForTest(syncInput, evt);
      expect(__hitlRetainedCountForTest(syncInput)).toBe(1);
      expect(getReactQueryClient().getQueryData<unknown[]>(permissionKey("workspace-a", "session-a"))).toHaveLength(1);
    } finally {
      cleanup();
    }
  });
});

describe("HITL 快照 seed 覆盖子会话", () => {
  test("seedPermissionState 纳入后代，排除同目录的无关会话", () => {
    registerSessionParent("workspace-a", "child-1", "session-a");
    seedPermissionState("workspace-a", "session-a", [
      permission("perm-self", "session-a"),
      permission("perm-child", "child-1"),
      permission("perm-other", "session-b"),
    ]);
    const seeded = getReactQueryClient().getQueryData<Array<{ id: string }>>(
      permissionKey("workspace-a", "session-a"),
    )!;
    expect(seeded.map((s) => s.id).sort()).toEqual(["perm-child", "perm-self"]);
  });

  test("seedQuestionState 同样纳入后代", () => {
    registerSessionParent("workspace-a", "child-1", "session-a");
    seedQuestionState("workspace-a", "session-a", [
      question("q-child", "child-1"),
      question("q-other", "session-b"),
    ]);
    expect(getReactQueryClient().getQueryData<PendingQuestion[]>(questionKey("workspace-a", "session-a"))).toMatchObject([
      { id: "q-child", sessionID: "child-1" },
    ]);
  });
});

describe("session permission sync", () => {
  test("seeds only permissions for the selected session", () => {
    seedPermissionState("workspace-a", "session-a", [
      permission("perm-a", "session-a"),
      permission("perm-b", "session-b"),
    ]);

    expect(getReactQueryClient().getQueryData<PendingPermission[]>(permissionKey("workspace-a", "session-a"))).toMatchObject([
      { id: "perm-a", sessionID: "session-a", permission: "bash" },
    ]);
  });

  test("preserves received time when refreshing an existing permission", () => {
    seedPermissionState("workspace-a", "session-a", [permission("perm-a", "session-a")]);
    const first = getReactQueryClient().getQueryData<Array<{ id: string; receivedAt: number }>>(
      permissionKey("workspace-a", "session-a"),
    )!;

    seedPermissionState("workspace-a", "session-a", [permission("perm-a", "session-a")]);
    const second = getReactQueryClient().getQueryData<Array<{ id: string; receivedAt: number }>>(
      permissionKey("workspace-a", "session-a"),
    )!;

    expect(second[0]!.receivedAt).toBe(first[0]!.receivedAt);
  });

  test("keeps live permissions that arrive after a snapshot starts", () => {
    getReactQueryClient().setQueryData(permissionKey("workspace-a", "session-a"), [
      {
        ...permission("perm-live", "session-a"),
        receivedAt: 200,
      },
    ]);

    seedPermissionState("workspace-a", "session-a", [], { snapshotStartedAt: 100 });

    expect(getReactQueryClient().getQueryData<PendingPermission[]>(permissionKey("workspace-a", "session-a"))).toMatchObject([
      { id: "perm-live", sessionID: "session-a", permission: "bash" },
    ]);
  });

  test("drops stale permissions that predate a fresh snapshot", () => {
    getReactQueryClient().setQueryData(permissionKey("workspace-a", "session-a"), [
      {
        ...permission("perm-stale", "session-a"),
        receivedAt: 100,
      },
    ]);

    seedPermissionState("workspace-a", "session-a", [], { snapshotStartedAt: 200 });

    expect(getReactQueryClient().getQueryData<PendingPermission[]>(permissionKey("workspace-a", "session-a"))).toEqual([]);
  });
});

describe("session question sync", () => {
  test("seeds only questions for the selected session", () => {
    seedQuestionState("workspace-a", "session-a", [
      question("question-a", "session-a"),
      question("question-b", "session-b"),
    ]);

    expect(getReactQueryClient().getQueryData<PendingQuestion[]>(questionKey("workspace-a", "session-a"))).toMatchObject([
      { id: "question-a", sessionID: "session-a" },
    ]);
  });

  test("adds and removes live question events", () => {
    const syncInput = {
      workspaceId: "workspace-a",
      baseUrl: "http://127.0.0.1:1234",
      opencodeAuth: { token: "token", mode: "openwork" as const },
    };
    const cleanup = __createWorkspaceSessionSyncForTest(syncInput);
    const releaseSession = trackWorkspaceSessionSync(syncInput, "session-a");

    try {
      __applySessionSyncEventForTest(syncInput, {
        type: "question.asked",
        properties: question("question-live", "session-a"),
      } as any);

      expect(getReactQueryClient().getQueryData<PendingQuestion[]>(questionKey("workspace-a", "session-a"))).toMatchObject([
        { id: "question-live", sessionID: "session-a" },
      ]);

      __applySessionSyncEventForTest(syncInput, {
        type: "question.replied",
        properties: { sessionID: "session-a", requestID: "question-live", answers: [["Yes"]] },
      } as any);

      expect(getReactQueryClient().getQueryData<PendingQuestion[]>(questionKey("workspace-a", "session-a"))).toEqual([]);
    } finally {
      releaseSession();
      cleanup();
    }
  });
});

describe("session transcript sync", () => {
  test("coalesces token-sized deltas by transcript part", () => {
    const deltas = coalescePendingDeltas([
      { sessionId: "session-a", messageId: "msg-a", partId: "part-a", reasoning: false, delta: "hel" },
      { sessionId: "session-a", messageId: "msg-a", partId: "part-a", reasoning: false, delta: "lo" },
      { sessionId: "session-a", messageId: "msg-a", partId: "part-b", reasoning: true, delta: "think" },
      { sessionId: "session-b", messageId: "msg-b", partId: "part-a", reasoning: false, delta: "other" },
    ]);

    expect(deltas).toEqual([
      { sessionId: "session-a", messageId: "msg-a", partId: "part-a", reasoning: false, delta: "hello" },
      { sessionId: "session-a", messageId: "msg-a", partId: "part-b", reasoning: true, delta: "think" },
      { sessionId: "session-b", messageId: "msg-b", partId: "part-a", reasoning: false, delta: "other" },
    ]);
  });

  test("keeps live-only messages when an idle snapshot is stale", () => {
    getReactQueryClient().setQueryData(transcriptKey("workspace-a", "session-a"), [
      uiMessage("msg-user", "user", "hello"),
      uiMessage("msg-assistant", "assistant", "finished answer"),
    ]);

    seedSessionState("workspace-a", snapshotWithMessages([
      { id: "msg-user", role: "user", text: "hello" },
    ]));

    const transcript = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey("workspace-a", "session-a"));
    expect(transcript?.map((message) => message.id)).toEqual(["msg-user", "msg-assistant"]);
  });

  test("keeps longer live text when an idle snapshot lags the event stream", () => {
    getReactQueryClient().setQueryData(transcriptKey("workspace-a", "session-a"), [
      uiMessage("msg-user", "user", "hello"),
      uiMessage("msg-assistant", "assistant", "finished answer"),
    ]);

    seedSessionState("workspace-a", snapshotWithMessages([
      { id: "msg-user", role: "user", text: "hello" },
      { id: "msg-assistant", role: "assistant", text: "finished" },
    ]));

    const transcript = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey("workspace-a", "session-a"));
    expect(transcript?.[1]?.parts[0]).toMatchObject({ text: "finished answer" });
  });

  test("continues accepting stream deltas for a recently unselected session", async () => {
    const syncInput = {
      workspaceId: "workspace-a",
      baseUrl: "http://127.0.0.1:1234",
      opencodeAuth: { token: "token", mode: "openwork" as const },
    };
    const cleanup = __createWorkspaceSessionSyncForTest(syncInput);

    try {
      const releaseSessionA = trackWorkspaceSessionSync(syncInput, "session-a");
      releaseSessionA();
      const releaseSessionB = trackWorkspaceSessionSync(syncInput, "session-b");

      __applySessionSyncEventForTest(syncInput, {
        type: "message.updated",
        properties: { info: { id: "msg-assistant", role: "assistant", sessionID: "session-a" } },
      } as any);
      __applySessionSyncEventForTest(syncInput, {
        type: "message.part.updated",
        properties: {
          part: {
            id: "part-assistant",
            type: "text",
            text: "",
            sessionID: "session-a",
            messageID: "msg-assistant",
          },
        },
      } as any);
      __applySessionSyncEventForTest(syncInput, {
        type: "message.part.delta",
        properties: {
          sessionID: "session-a",
          messageID: "msg-assistant",
          partID: "part-assistant",
          delta: "still streaming after switch",
        },
      } as any);

      await Promise.resolve();

      const transcript = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey("workspace-a", "session-a"));
      expect(transcript?.[0]?.parts[0]).toMatchObject({ text: "still streaming after switch" });

      releaseSessionB();
    } finally {
      cleanup();
    }
  });

  test("keeps workspace stream alive while retained sessions remain after route unmount", async () => {
    const syncInput = {
      workspaceId: "workspace-a",
      baseUrl: "http://127.0.0.1:1234",
      opencodeAuth: { token: "token", mode: "openwork" as const },
    };
    const releaseWorkspace = ensureWorkspaceSessionSync(syncInput);
    const releaseSessionA = trackWorkspaceSessionSync(syncInput, "session-a");

    releaseSessionA();
    releaseWorkspace();

    try {
      expect(__hasWorkspaceSessionSyncForTest(syncInput)).toBe(true);

      __applySessionSyncEventForTest(syncInput, {
        type: "message.updated",
        properties: { info: { id: "msg-route-leave", role: "assistant", sessionID: "session-a" } },
      } as any);
      __applySessionSyncEventForTest(syncInput, {
        type: "message.part.updated",
        properties: {
          part: {
            id: "part-route-leave",
            type: "text",
            text: "",
            sessionID: "session-a",
            messageID: "msg-route-leave",
          },
        },
      } as any);
      __applySessionSyncEventForTest(syncInput, {
        type: "message.part.delta",
        properties: {
          sessionID: "session-a",
          messageID: "msg-route-leave",
          partID: "part-route-leave",
          delta: "stream survived settings route",
        },
      } as any);

      await Promise.resolve();

      const transcript = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey("workspace-a", "session-a"));
      expect(transcript?.[0]?.parts[0]).toMatchObject({ text: "stream survived settings route" });
    } finally {
      __disposeWorkspaceSessionSyncForTest(syncInput);
    }
  });
});
