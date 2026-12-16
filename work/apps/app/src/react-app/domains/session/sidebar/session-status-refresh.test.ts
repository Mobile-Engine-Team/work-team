import { afterEach, beforeEach, expect, test } from "bun:test";
import { deferred } from "../../../../test/helpers/deferred";
import { createTaskIndexLoader } from "@/react-app/shell/task-index-load";
import { subscribeWorkspaceActivitySettled, useSessionActivityStore } from "../status/session-activity-store";
import { resolveSidebarSessionState, type SidebarSessionDeliverable } from "./session-status-state";

const workspaceId = "ws-resume";
const sessionId = "ses-resume";
let unsubscribe = () => {};

beforeEach(() => {
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
});
afterEach(() => unsubscribe());

test("续跑结束刷新服务端汇总，迟到的旧失败快照不能把红标带回来", async () => {
  const activity = useSessionActivityStore.getState();
  const loader = createTaskIndexLoader();
  let summary: SidebarSessionDeliverable | undefined = { count: 0, lastAt: 0, errored: true };
  const oldResponse = deferred<void>();
  const oldReadStarted = deferred<void>();
  const pending = loader.request(workspaceId, "endpoint", async (isCurrent) => {
    oldReadStarted.resolve();
    await oldResponse.promise;
    if (isCurrent()) summary = { count: 0, lastAt: 0, errored: true };
    return { ok: true };
  });
  await oldReadStarted.promise;
  let reads = 0;
  unsubscribe = subscribeWorkspaceActivitySettled([workspaceId], () => {
    void loader.request(workspaceId, "endpoint", async (isCurrent) => {
      reads += 1;
      if (isCurrent()) summary = undefined; // 服务端不回传成功且无交付物的会话。
      return { ok: true };
    }, true);
  });
  const state = () => resolveSidebarSessionState({
    activityStatus: activity.getStatus(workspaceId, sessionId),
    deliverable: summary, viewedAt: 1, updatedAt: 2,
  }).kind;
  expect(state()).toBe("error");
  activity.beginRun(workspaceId, sessionId, "continue-message");
  expect(state()).toBe("running");
  activity.setRunStatus(workspaceId, sessionId, { type: "idle" });
  expect(reads).toBe(0); // 引擎中途 idle 不等于这一轮结算。
  activity.completeRun(workspaceId, sessionId, "continue-message");
  oldResponse.resolve();
  await pending;
  expect(reads).toBe(1);
  expect(state()).toBe("done_seen");
});

test("初始播种、切换活动阶段和其他工作区不触发结算刷新；真实新错误仍显示", () => {
  const activity = useSessionActivityStore.getState();
  let refreshes = 0;
  unsubscribe = subscribeWorkspaceActivitySettled([workspaceId], () => { refreshes += 1; });
  activity.seedWorkspaceSessions(workspaceId, [{ id: sessionId }]);
  activity.beginRun("other", sessionId, "other-message");
  activity.completeRun("other", sessionId, "other-message");
  activity.beginRun(workspaceId, sessionId, "next-message");
  activity.setWaitingRequest(workspaceId, sessionId, "permission", "permission", true);
  activity.setWaitingRequest(workspaceId, sessionId, "permission", "permission", false);
  expect(refreshes).toBe(0);
  activity.setError(workspaceId, sessionId, "new error");
  expect(refreshes).toBe(1);
  expect(resolveSidebarSessionState({
    activityStatus: activity.getStatus(workspaceId, sessionId),
    deliverable: undefined, viewedAt: 1, updatedAt: 2,
  }).kind).toBe("error");
  activity.clearError(workspaceId, sessionId);
  expect(refreshes).toBe(1);
  unsubscribe();
  activity.beginRun(workspaceId, sessionId, "after-unmount");
  activity.completeRun(workspaceId, sessionId, "after-unmount");
  expect(refreshes).toBe(1);
});
