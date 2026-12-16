import { afterEach, describe, expect, test } from "bun:test";

import { useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store";
import { isWorkspaceBusy } from "./engine-reload";
import { onWorkspaceIdle } from "./workspace-idle";

const WORKSPACE_ID = "ws_eager";
const SESSION_ID = "ses_running";

afterEach(() => {
  useSessionActivityStore.setState({
    recordsByWorkspaceId: {},
    statusesByWorkspaceId: {},
  });
});

describe("onWorkspaceIdle —— busy→idle 一次性通知", () => {
  test("busy 期间的状态变化不触发，busy→idle 跳变时触发一次", () => {
    useSessionActivityStore.getState().beginRun(WORKSPACE_ID, SESSION_ID, "run:1");
    useSessionActivityStore.getState().markRunSubmitted(WORKSPACE_ID, SESSION_ID, "run:1");
    expect(isWorkspaceBusy(WORKSPACE_ID)).toBe(true);

    let fired = 0;
    const cancel = onWorkspaceIdle(WORKSPACE_ID, () => {
      fired += 1;
    });

    // 仍是 busy 的状态迁移（开始输出 → responding）不触发。
    useSessionActivityStore.getState().markAssistantOutput(WORKSPACE_ID, SESSION_ID);
    expect(isWorkspaceBusy(WORKSPACE_ID)).toBe(true);
    expect(fired).toBe(0);

    useSessionActivityStore.getState().completeRun(WORKSPACE_ID, SESSION_ID, "run:1");
    expect(isWorkspaceBusy(WORKSPACE_ID)).toBe(false);
    expect(fired).toBe(1);

    cancel();
  });

  test("触发后自动解除订阅，后续跳变不再触发", () => {
    useSessionActivityStore.getState().beginRun(WORKSPACE_ID, SESSION_ID, "run:1");

    let fired = 0;
    onWorkspaceIdle(WORKSPACE_ID, () => {
      fired += 1;
    });

    useSessionActivityStore.getState().completeRun(WORKSPACE_ID, SESSION_ID, "run:1");
    expect(fired).toBe(1);

    // 下一轮 busy→idle 不再触发（一次性语义）。
    useSessionActivityStore.getState().beginRun(WORKSPACE_ID, SESSION_ID, "run:2");
    useSessionActivityStore.getState().completeRun(WORKSPACE_ID, SESSION_ID, "run:2");
    expect(fired).toBe(1);
  });

  test("取消后 idle 跳变不再触发", () => {
    useSessionActivityStore.getState().beginRun(WORKSPACE_ID, SESSION_ID, "run:1");

    let fired = 0;
    const cancel = onWorkspaceIdle(WORKSPACE_ID, () => {
      fired += 1;
    });
    cancel();

    useSessionActivityStore.getState().completeRun(WORKSPACE_ID, SESSION_ID, "run:1");
    expect(isWorkspaceBusy(WORKSPACE_ID)).toBe(false);
    expect(fired).toBe(0);
  });

  test("其他工作区的跳变不影响本工作区的挂起", () => {
    useSessionActivityStore.getState().beginRun(WORKSPACE_ID, SESSION_ID, "run:1");

    let fired = 0;
    const cancel = onWorkspaceIdle(WORKSPACE_ID, () => {
      fired += 1;
    });

    // 另一个工作区完整走完 busy→idle，本工作区仍 busy，不应触发。
    useSessionActivityStore.getState().beginRun("ws_other", "ses_other", "run:x");
    useSessionActivityStore.getState().completeRun("ws_other", "ses_other", "run:x");
    expect(isWorkspaceBusy(WORKSPACE_ID)).toBe(true);
    expect(fired).toBe(0);

    useSessionActivityStore.getState().completeRun(WORKSPACE_ID, SESSION_ID, "run:1");
    expect(fired).toBe(1);

    cancel();
  });
});
