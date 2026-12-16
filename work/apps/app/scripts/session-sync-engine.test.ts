import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { SessionStatus } from "@opencode-ai/sdk/v2/client";

import { getReactQueryClient } from "../src/react-app/infra/query-client";
import {
  __applySessionSyncEventForTest,
  __createWorkspaceSessionSyncForTest,
  permissionKey,
  recoveryRetryDelayForCategoryMs,
  statusKey,
  trackWorkspaceSessionSync,
  transcriptKey,
} from "../src/react-app/domains/session/sync/session-sync";
import {
  classifySessionRecoveryError,
  isSessionStreamStale,
  planReconnectReconcile,
  recoveryRetryDelayMs,
  SESSION_STREAM_IDLE_WATCHDOG_MS,
  SESSION_STREAM_LIVE_WATCHDOG_MS,
} from "../src/react-app/domains/session/sync/retry-policy";
import {
  getSessionRecovery,
  useSessionRecoveryStore,
} from "../src/react-app/domains/session/status/session-recovery-store";
import { useSessionActivityStore } from "../src/react-app/domains/session/status/session-activity-store";
import type { OpencodeEvent, PendingPermission } from "../src/app/types";
import type { UIMessage } from "ai";

/**
 * 阶段 0 特征测试：锁定 session-sync 现有行为，为拆分与对账语义修改兜底。
 *
 * 注意「重连只对 recoveringSessions 对账」这一现状（permission 等待期丢事件的
 * 根因）在当前闭包结构下无法从公开测试口注入——它将在阶段 1/3 把对账集合的
 * 计算抽成纯函数后补断言并反转。
 */

const workspaceId = "ws-sync-char";
const sessionId = "ses_char_1";
const trackedSessionId = "ses_char_2";
const messageId = "msg_018bcfe568001234567890ABCD";
const input = { workspaceId, baseUrl: "http://127.0.0.1:1" };

function permissionAskedEvent(requestId: string, targetSessionId: string): OpencodeEvent {
  return {
    type: "permission.asked",
    properties: {
      id: requestId,
      sessionID: targetSessionId,
      permission: "bash",
      patterns: ["*"],
      metadata: {},
      always: [],
      tool: { messageID: messageId, callID: "call_1" },
    },
  };
}

beforeEach(() => {
  useSessionRecoveryStore.getState().reset();
  useSessionActivityStore.getState().removeSession(workspaceId, sessionId);
  useSessionActivityStore.getState().removeSession(workspaceId, trackedSessionId);
});

let disposeSync: (() => void) | null = null;
let releaseTracked: (() => void) | null = null;

afterEach(() => {
  releaseTracked?.();
  releaseTracked = null;
  disposeSync?.();
  disposeSync = null;
  const queryClient = getReactQueryClient();
  for (const ses of [sessionId, trackedSessionId]) {
    queryClient.removeQueries({ queryKey: transcriptKey(workspaceId, ses), exact: true });
    queryClient.removeQueries({ queryKey: statusKey(workspaceId, ses), exact: true });
    queryClient.removeQueries({ queryKey: permissionKey(workspaceId, ses), exact: true });
  }
  useSessionRecoveryStore.getState().reset();
});

function setupSync() {
  disposeSync = __createWorkspaceSessionSyncForTest(input);
  releaseTracked = trackWorkspaceSessionSync(input, trackedSessionId);
}

describe("permission events", () => {
  test("permission.asked 对未 track 的会话同样写缓存", () => {
    // 这条曾断言相反的行为（「只为 tracked 会话写缓存」）。那个行为是致命的：
    // 权限等待期 opencode 会发 session.idle，涉事会话因此不在路由的「活跃会话」列表里、
    // 不被 track —— 于是请求被丢弃、审批卡永不出现，而引擎侧的 Deferred 没有超时，
    // 任务静默死锁（实机：并发 7 个子智能体全部卡死，界面显示「待确认」却没有弹框）。
    // HITL 是服务端权威的阻塞态，缓存里那条记录就是用户要点的卡片，不能按可见性过滤。
    setupSync();
    __applySessionSyncEventForTest(input, permissionAskedEvent("perm_tracked", trackedSessionId));
    __applySessionSyncEventForTest(input, permissionAskedEvent("perm_untracked", sessionId));

    const tracked = getReactQueryClient().getQueryData<PendingPermission[]>(
      permissionKey(workspaceId, trackedSessionId),
    );
    const untracked = getReactQueryClient().getQueryData<PendingPermission[]>(
      permissionKey(workspaceId, sessionId),
    );
    expect(tracked?.map((item) => item.id)).toEqual(["perm_tracked"]);
    expect(untracked?.map((item) => item.id)).toEqual(["perm_untracked"]);
  });

  test("permission.replied removes the pending request", () => {
    setupSync();
    __applySessionSyncEventForTest(input, permissionAskedEvent("perm_tracked", trackedSessionId));
    __applySessionSyncEventForTest(input, {
      type: "permission.replied",
      properties: { sessionID: trackedSessionId, requestID: "perm_tracked" },
    });
    const remaining = getReactQueryClient().getQueryData<PendingPermission[]>(
      permissionKey(workspaceId, trackedSessionId),
    );
    expect(remaining ?? []).toEqual([]);
  });
});

describe("transcript events", () => {
  test("message.updated writes an empty shell, message.part.updated fills it", () => {
    setupSync();
    __applySessionSyncEventForTest(input, {
      type: "message.updated",
      properties: {
        info: {
          id: messageId,
          role: "assistant",
          sessionID: trackedSessionId,
          time: { created: 1000 },
        },
      },
    });
    const shell = getReactQueryClient().getQueryData<UIMessage[]>(
      transcriptKey(workspaceId, trackedSessionId),
    );
    expect(shell).toHaveLength(1);
    expect(shell?.[0]?.parts).toEqual([]);

    __applySessionSyncEventForTest(input, {
      type: "message.part.updated",
      properties: {
        part: {
          id: "part_1",
          sessionID: trackedSessionId,
          messageID: messageId,
          type: "text",
          text: "hello",
        },
      },
    });
    const filled = getReactQueryClient().getQueryData<UIMessage[]>(
      transcriptKey(workspaceId, trackedSessionId),
    );
    expect(filled?.[0]?.parts).toHaveLength(1);
    const part = filled?.[0]?.parts[0];
    expect(part && "text" in part ? part.text : null).toBe("hello");
  });
});

describe("session deletion events", () => {
  test("cleans local activity immediately without browser IPC", () => {
    setupSync();
    useSessionActivityStore.getState().beginRun(workspaceId, sessionId, messageId);
    expect(
      useSessionActivityStore.getState().statusesByWorkspaceId[workspaceId]?.[sessionId],
    ).toBeDefined();

    __applySessionSyncEventForTest(input, {
      type: "session.deleted",
      properties: {
        sessionID: sessionId,
        directory: "D:/deleted-workspace",
      },
    });

    expect(
      useSessionActivityStore.getState().statusesByWorkspaceId[workspaceId]?.[sessionId],
    ).toBeUndefined();
  });
});

describe("session.idle", () => {
  test("clears a healthy recovery record through the completion barrier and marks status idle", async () => {
    setupSync();
    useSessionRecoveryStore.getState().registerRun(workspaceId, trackedSessionId, messageId);
    expect(getSessionRecovery(workspaceId, trackedSessionId)).not.toBeNull();

    __applySessionSyncEventForTest(input, {
      type: "session.idle",
      properties: { sessionID: trackedSessionId },
    });
    // idle 处理自 7f5c0f8ed 起经 queueMicrotask 延迟到批末（让同批 HITL asked 先落地），
    // 完成屏障本身也是异步的——单刻度微任务冲刷不够，连续冲刷若干刻度后再断言。
    for (let i = 0; i < 5; i += 1) await Promise.resolve();

    // 外部/旧版 run 没有可关联的 generation；idle 仍会收尾，但 recovery
    // 清理由统一的异步完成屏障负责，而不是 session.idle 分支直接修改。
    expect(getSessionRecovery(workspaceId, trackedSessionId)).toBeNull();
    expect(getReactQueryClient().getQueryData<SessionStatus>(statusKey(workspaceId, trackedSessionId))).toEqual({ type: "idle" });
  });
});

describe("retry backoff policy", () => {
  test("produces the fixed backoff sequence then stops", () => {
    expect(recoveryRetryDelayMs(0, null)).toBe(1_000);
    expect(recoveryRetryDelayMs(1, null)).toBe(2_000);
    expect(recoveryRetryDelayMs(2, null)).toBe(4_000);
    expect(recoveryRetryDelayMs(3, null)).toBe(8_000);
    expect(recoveryRetryDelayMs(4, null)).toBe(16_000);
    expect(recoveryRetryDelayMs(5, null)).toBeNull();
    expect(recoveryRetryDelayMs(2, 30_000)).toBe(30_000);
  });

  test("desktop offline pins the retry cadence", () => {
    expect(recoveryRetryDelayForCategoryMs("offline", 2, null, true)).toBe(10_000);
    expect(recoveryRetryDelayForCategoryMs("network", 2, null, true)).toBe(4_000);
  });

  test("classifies connection failures", () => {
    expect(classifySessionRecoveryError({ status: 401 })).toMatchObject({ category: "auth", retryable: false });
    expect(classifySessionRecoveryError({ status: 500 })).toMatchObject({ category: "network", retryable: true });
    expect(classifySessionRecoveryError(new Error("stream EOF"))).toMatchObject({ category: "stream-eof", retryable: true });
    expect(classifySessionRecoveryError(new Error("x"), { online: false })).toMatchObject({ category: "offline", retryable: true });
  });
});

describe("stream staleness watchdog thresholds", () => {
  const now = 1_000_000_000;
  test("idle ceiling applies without a live run", () => {
    expect(isSessionStreamStale({ lastEventAt: now - SESSION_STREAM_IDLE_WATCHDOG_MS + 1, now, hasLiveRun: false })).toBe(false);
    expect(isSessionStreamStale({ lastEventAt: now - SESSION_STREAM_IDLE_WATCHDOG_MS, now, hasLiveRun: false })).toBe(true);
  });
  test("live ceiling applies with a live run", () => {
    expect(isSessionStreamStale({ lastEventAt: now - SESSION_STREAM_LIVE_WATCHDOG_MS + 1, now, hasLiveRun: true })).toBe(false);
    expect(isSessionStreamStale({ lastEventAt: now - SESSION_STREAM_LIVE_WATCHDOG_MS, now, hasLiveRun: true })).toBe(true);
  });
});

describe("reconnect reconcile plan", () => {

  test("sessions with a recovery record get full recovery reconcile", () => {
    const plan = planReconnectReconcile({
      trackedSessionIds: ["ses_a", "ses_b"],
      recoveringSessions: new Map([["ses_a", messageId]]),
    });
    expect(plan.recoveries).toEqual([{ sessionId: "ses_a", messageId }]);
    expect(plan.snapshots).toEqual(["ses_b"]);
  });

  // 阶段 3 反转的核心断言：旧语义下没有 recovery 记录的 tracked 会话（典型：
  // 权限等待期 idle、记录已被 session.idle 清掉）在重连后完全不被对账，断流
  // 窗口丢的 permission.asked 永远补不回来——界面不刷新、要切任务才恢复。
  test("tracked sessions WITHOUT a recovery record still get a lightweight snapshot", () => {
    const plan = planReconnectReconcile({
      trackedSessionIds: ["ses_idle_waiting_permission"],
      recoveringSessions: new Map(),
    });
    expect(plan.recoveries).toEqual([]);
    expect(plan.snapshots).toEqual(["ses_idle_waiting_permission"]);
  });

  test("会话标识前缀不影响重连对账", () => {
    const plan = planReconnectReconcile({
      trackedSessionIds: ["ses_replay_case1", "ses_real"],
      recoveringSessions: new Map([["ses_replay_case1", messageId]]),
    });
    expect(plan.recoveries).toEqual([{ sessionId: "ses_replay_case1", messageId }]);
    expect(plan.snapshots).toEqual(["ses_real"]);
  });
});
