import { beforeEach, describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import type { SessionStatus } from "@opencode-ai/sdk/v2/client";
import type { UIMessage } from "ai";

import { getReactQueryClient } from "@/react-app/infra/query-client";
import { statusKey, transcriptKey } from "../sync/sync-types";
import { useSessionActivityStore } from "../status/session-activity-store";
import { applySeedanceEvent } from "./seedance-transcript";

/**
 * Slice 5.1 回归封口：seedance busy 展示态走 run 状态机（合成 run）。
 * 前科：seedance-transcript 的 setBusy 直接伪造 statusKey 缓存的引擎 busy/idle，
 * 与 run 生命周期脱钩——终端事件只复位缓存、不结算状态机，run 已结束但
 * 「正在思考…」残留；非选中工作区的轮询对账又会在任务进行中提前清掉忙碌态。
 */

const WS = "ws_1";
const SID = "ses_1";
const TASK_A = "seedance-task-a";
const TASK_B = "seedance-task-b";

function installQueryClient(): QueryClient {
  const client = new QueryClient();
  (globalThis as { __owReactQueryClient?: QueryClient }).__owReactQueryClient = client;
  return client;
}

const activity = () => useSessionActivityStore.getState();
const runGeneration = () => activity().getRun(WS, SID).generation;
const activityStatus = () => activity().getStatus(WS, SID);
const cachedStatus = () => getReactQueryClient().getQueryData<SessionStatus>(statusKey(WS, SID));
const transcriptIds = () =>
  (getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(WS, SID)) ?? []).map((m) => m.id);

beforeEach(() => {
  installQueryClient();
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
});

describe("seedance 合成 run —— busy 进入/退出走 run 状态机", () => {
  test("result 终局：run 结算回 idle，乐观 busy 缓存一并回收，状态卡换成结果卡", () => {
    // 进入侧与 seedance-driver.sendSeedanceDraft 同序：乐观 user 消息把缓存点亮，
    // 随后 beginRun(taskId) 登记合成 run。
    getReactQueryClient().setQueryData(statusKey(WS, SID), { type: "busy" });
    activity().beginRun(WS, SID, TASK_A);
    expect(activityStatus()).toBe("thinking");

    // 进行中的 status 事件不是终局：run 保持忙碌。
    const terminal = applySeedanceEvent(WS, SID, TASK_A, { kind: "status", state: "working" });
    expect(terminal).toBe(false);
    expect(activityStatus()).toBe("thinking");
    expect(transcriptIds()).toContain(`seedance:${TASK_A}:status`);

    const done = applySeedanceEvent(WS, SID, TASK_A, {
      kind: "seedance_result",
      result: { title: "成片" },
      finalVideoUrl: "https://example.com/v.mp4",
    });
    expect(done).toBe(true);
    expect(runGeneration()).toBeNull();
    expect(activityStatus()).toBe("idle");
    expect(cachedStatus()).toEqual({ type: "idle" });
    expect(transcriptIds()).not.toContain(`seedance:${TASK_A}:status`);
    expect(transcriptIds()).toContain(`seedance:${TASK_A}:result`);
  });

  test("failed 终局：同样经状态机结算并复位缓存", () => {
    getReactQueryClient().setQueryData(statusKey(WS, SID), { type: "busy" });
    activity().beginRun(WS, SID, TASK_A);
    applySeedanceEvent(WS, SID, TASK_A, { kind: "status", state: "submitted" });

    const done = applySeedanceEvent(WS, SID, TASK_A, {
      kind: "seedance_failed",
      error: { message: "生成失败" },
    });
    expect(done).toBe(true);
    expect(runGeneration()).toBeNull();
    expect(activityStatus()).toBe("idle");
    expect(cachedStatus()).toEqual({ type: "idle" });
    expect(transcriptIds()).toContain(`seedance:${TASK_A}:failed`);
  });

  test("过期终端事件不得熄灭新一轮 run（generation 守卫）", () => {
    getReactQueryClient().setQueryData(statusKey(WS, SID), { type: "busy" });
    activity().beginRun(WS, SID, TASK_A);
    // 同一会话又发起新任务（新 seedance 任务或切回引擎发送后的新 run）。
    activity().beginRun(WS, SID, TASK_B);

    const done = applySeedanceEvent(WS, SID, TASK_A, {
      kind: "seedance_result",
      result: {},
      finalVideoUrl: "https://example.com/a.mp4",
    });
    // 事件本身仍是终局（调用方据此退订），但新 run 的忙碌态与缓存都不被动。
    expect(done).toBe(true);
    expect(runGeneration()).toBe(TASK_B);
    expect(activityStatus()).toBe("thinking");
    expect(cachedStatus()).toEqual({ type: "busy" });
  });

  test("无登记 run 时终端事件安全 no-op（不伪造 idle、不动缓存）", () => {
    getReactQueryClient().setQueryData(statusKey(WS, SID), { type: "busy" });

    const done = applySeedanceEvent(WS, SID, TASK_A, {
      kind: "seedance_failed",
      error: { message: "迟到事件" },
    });
    expect(done).toBe(true);
    expect(runGeneration()).toBeNull();
    expect(activityStatus()).toBe("idle");
    // 缓存的乐观 busy 由结算方（如停止按钮的 finalizer）负责，这里不得越权复位。
    expect(cachedStatus()).toEqual({ type: "busy" });
  });
});
