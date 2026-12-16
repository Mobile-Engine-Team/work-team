import { describe, expect, it } from "bun:test";

import { INITIAL_BOOT_STATE, reduceBootState } from "../src/react-app/shell/boot-state-model";

describe("boot state model", () => {
  it("does not become ready until runtime and route are both ready", () => {
    const runtimeReady = reduceBootState(INITIAL_BOOT_STATE, { type: "runtime-ready" });
    expect(runtimeReady.status).toBe("running");
    expect(runtimeReady.activeStepId).toBe("connecting-workspace");

    const fullyReady = reduceBootState(runtimeReady, { type: "route-ready" });
    expect(fullyReady.status).toBe("ready");
  });

  it("preserves the failed step and actions", () => {
    const starting = reduceBootState(INITIAL_BOOT_STATE, {
      type: "set-step",
      stepId: "starting-engine",
      detail: "正在启动引擎",
    });
    const failed = reduceBootState(starting, {
      type: "error",
      title: "引擎未能启动",
      message: "请重试",
      actions: ["retry", "restart-app"],
      blocking: true,
    });
    expect(failed.activeStepId).toBe("starting-engine");
    expect(failed.actions).toEqual(["retry", "restart-app"]);
    expect(failed.blocking).toBe(true);
  });

  it("does not replace a blocking startup diagnosis with a nonblocking connection timeout", () => {
    const failed = reduceBootState(INITIAL_BOOT_STATE, {
      type: "error",
      title: "内存不足，引擎未能启动",
      message: "JavaScript heap out of memory",
      actions: ["retry", "restart-app"],
      blocking: true,
    });
    const timedOut = reduceBootState(failed, {
      type: "error",
      title: "无法连接工作区",
      message: "local server did not become reachable in time",
      actions: ["reconnect", "enter-app"],
      blocking: false,
    });
    expect(timedOut).toBe(failed);
  });

  it("allows a task-index error to be dismissed without pretending it succeeded", () => {
    const taskError = reduceBootState(
      {
        ...INITIAL_BOOT_STATE,
        runtimeReady: true,
        activeStepId: "loading-task-index",
      },
      {
        type: "error",
        title: "任务列表暂时无法加载",
        message: "可以稍后重试",
        actions: ["reload-tasks", "enter-app"],
        blocking: false,
      },
    );
    const dismissed = reduceBootState(taskError, { type: "dismiss-nonblocking-error" });
    expect(dismissed.status).toBe("ready");
    expect(dismissed.routeReady).toBe(false);
  });
});
