import { describe, expect, test } from "bun:test";

import {
  BOOT_STEPS,
  BOOT_STEP_TRANSITIONS,
  INITIAL_BOOT_STATE,
  isExpectedBootStepTransition,
  reduceBootState,
  reportBootStepTransition,
  setBootTransitionLogger,
  type BootModelState,
  type BootStepId,
} from "./boot-state-model";

const readyState = (): BootModelState => ({
  ...INITIAL_BOOT_STATE,
  status: "ready",
  runtimeReady: true,
  routeReady: true,
});

describe("reduceBootState", () => {
  test("becomes ready only when runtime and route are both ready", () => {
    let state = reduceBootState(INITIAL_BOOT_STATE, { type: "runtime-ready" });
    expect(state.status).toBe("running");
    expect(state.activeStepId).toBe("connecting-workspace");
    state = reduceBootState(state, { type: "route-ready" });
    expect(state.status).toBe("ready");
  });

  test("ignores late non-blocking errors after ready (stale refresh closures)", () => {
    const state = reduceBootState(readyState(), {
      type: "error",
      title: "任务列表暂时无法加载",
      message: "timeout",
      actions: ["reload-tasks", "enter-app"],
      blocking: false,
    });
    expect(state.status).toBe("ready");
    expect(state.errorTitle).toBeNull();
  });

  test("still accepts blocking errors after ready", () => {
    const state = reduceBootState(readyState(), {
      type: "error",
      title: "无法连接工作区",
      message: "refused",
      actions: ["reconnect", "restart-engine"],
      blocking: true,
    });
    expect(state.status).toBe("error");
  });

  test("still accepts fatal errors after ready and locks the state until retry", () => {
    let state = reduceBootState(readyState(), {
      type: "error",
      title: "network gate",
      message: "offline",
      actions: ["retry"],
      blocking: true,
      fatal: true,
    });
    expect(state.status).toBe("error");
    state = reduceBootState(state, { type: "set-step", stepId: "loading-workspaces" });
    expect(state.status).toBe("error");
    state = reduceBootState(state, { type: "retry-step" });
    expect(state.status).toBe("running");
  });

  test("accepts non-blocking errors while still booting", () => {
    const state = reduceBootState(INITIAL_BOOT_STATE, {
      type: "error",
      title: "任务列表暂时无法加载",
      message: "timeout",
      actions: ["reload-tasks", "enter-app"],
      blocking: false,
    });
    expect(state.status).toBe("error");
  });
});

describe("BOOT_STEPS 注册表(双源合一)", () => {
  test("步骤 id 顺序即原 STARTUP_STEPS 顺序,文案键不变", () => {
    expect(BOOT_STEPS.map((step) => step.id)).toEqual([
      "loading-workspaces",
      "starting-engine",
      "connecting-workspace",
      "loading-task-index",
    ]);
    expect(BOOT_STEPS.map((step) => step.labelKey)).toEqual([
      "progress.startup.loading_workspaces",
      "progress.startup.starting_engine",
      "progress.startup.connecting_workspace",
      "progress.startup.loading_tasks",
    ]);
    expect(BOOT_STEPS[0]?.descriptionKey).toBe("progress.startup.loading_workspaces_detail");
    expect(BOOT_STEPS[3]?.descriptionKey).toBe("progress.startup.loading_tasks_detail");
  });
});

describe("BOOT_STEP_TRANSITIONS 转移表", () => {
  test("登记的迁移全部判定为预期", () => {
    for (const [from, targets] of Object.entries(BOOT_STEP_TRANSITIONS)) {
      for (const to of targets) {
        expect(isExpectedBootStepTransition(from as BootStepId, to)).toBe(true);
      }
    }
  });

  test("未登记的迁移判定为不预期(由调用方 warn-and-proceed)", () => {
    // 当前代码路径里不存在 starting-engine → loading-task-index(中间必经
    // connecting-workspace)等跳跃;登记表之外的一律 false。
    expect(isExpectedBootStepTransition("starting-engine", "loading-task-index")).toBe(false);
    expect(isExpectedBootStepTransition("starting-engine", "loading-workspaces")).toBe(false);
    expect(isExpectedBootStepTransition("loading-task-index", "starting-engine")).toBe(false);
  });

  test("reportBootStepTransition:登记迁移不告警,未登记迁移经注入 logger 告警", () => {
    const messages: string[] = [];
    setBootTransitionLogger((message) => messages.push(message));
    try {
      reportBootStepTransition("loading-workspaces", "starting-engine", "running");
      expect(messages).toEqual([]);
      reportBootStepTransition("starting-engine", "loading-task-index", "running");
      expect(messages).toEqual([
        "[boot] unregistered step transition: starting-engine -> loading-task-index (status=running)",
      ]);
    } finally {
      setBootTransitionLogger((message) => console.warn(message));
    }
  });

  test("reducer 对未登记步骤转移照样受理(warn-and-proceed 的 proceed 半边)", () => {
    // 告警与否不改变 reducer 结果:未登记转移的输出与登记转移一致。
    const state = reduceBootState(INITIAL_BOOT_STATE, {
      type: "set-step",
      stepId: "loading-task-index",
    });
    expect(state.activeStepId).toBe("loading-task-index");
    expect(state.status).toBe("running");
  });
});

describe("boot 关键序列", () => {
  test("完整启动:boot-started → 逐步推进 → runtime/route ready → ready", () => {
    let state = reduceBootState(INITIAL_BOOT_STATE, { type: "boot-started" });
    expect(state.activeStepId).toBe("loading-workspaces");
    state = reduceBootState(state, { type: "set-step", stepId: "starting-engine" });
    state = reduceBootState(state, { type: "set-step", stepId: "connecting-workspace" });
    state = reduceBootState(state, { type: "runtime-ready" });
    expect(state.status).toBe("running");
    state = reduceBootState(state, { type: "set-step", stepId: "loading-task-index" });
    state = reduceBootState(state, { type: "route-ready" });
    expect(state.status).toBe("ready");
  });

  test("routeReady 先于 runtimeReady 的乱序:先不 ready,runtime-ready 后补票成功", () => {
    let state = reduceBootState(INITIAL_BOOT_STATE, { type: "boot-started" });
    state = reduceBootState(state, { type: "route-ready" });
    expect(state.status).toBe("running");
    expect(state.routeReady).toBe(true);
    state = reduceBootState(state, { type: "runtime-ready" });
    expect(state.status).toBe("ready");
  });

  test("首启 auto-create:ready 后由 bootstrapping(+detail)驱动遮罩,set-step 被忽略", () => {
    // 收紧后的真实序列:遮罩已 ready,0 工作区补建时只迁 set-bootstrapping
    // (detail 携带「正在创建默认工作空间…」),不再发 set-step;
    // 即便有 set-step 到达,status 也保持 ready、步骤轴不动。
    let state = reduceBootState(readyState(), {
      type: "set-bootstrapping",
      value: true,
      detail: "正在创建默认工作空间…",
    });
    expect(state.bootstrapping).toBe(true);
    expect(state.bootstrappingDetail).toBe("正在创建默认工作空间…");
    expect(state.status).toBe("ready");
    state = reduceBootState(state, { type: "set-step", stepId: "loading-workspaces" });
    expect(state.status).toBe("ready");
    expect(state.activeStepId).toBe(INITIAL_BOOT_STATE.activeStepId);
    state = reduceBootState(state, { type: "set-bootstrapping", value: false });
    expect(state.bootstrapping).toBe(false);
    expect(state.bootstrappingDetail).toBeNull();
  });

  test("ready 后 set-step 被忽略并经 reportBootStepTransition 告警(warn-and-ignore)", () => {
    const messages: string[] = [];
    setBootTransitionLogger((message) => messages.push(message));
    try {
      reportBootStepTransition("loading-task-index", "loading-workspaces", "ready");
      expect(messages).toEqual(["[boot] set-step after ready ignored: loading-task-index -> loading-workspaces"]);
      // running 下的未登记迁移仍走原通道,不受 ready 分支影响。
      reportBootStepTransition("starting-engine", "loading-task-index", "running");
      expect(messages[1]).toBe(
        "[boot] unregistered step transition: starting-engine -> loading-task-index (status=running)",
      );
    } finally {
      setBootTransitionLogger((message) => console.warn(message));
    }
    const state = reduceBootState(readyState(), { type: "set-step", stepId: "starting-engine" });
    expect(state.status).toBe("ready");
    expect(state).toEqual(readyState());
  });
});

describe("bootstrapping 收编进 reducer", () => {
  test("set-bootstrapping 往返", () => {
    let state = reduceBootState(INITIAL_BOOT_STATE, { type: "set-bootstrapping", value: true });
    expect(state.bootstrapping).toBe(true);
    state = reduceBootState(state, { type: "set-bootstrapping", value: false });
    expect(state.bootstrapping).toBe(false);
  });

  test("boot-started 重置保留 bootstrapping 与 detail(与收编前独立 useState 语义一致)", () => {
    let state = reduceBootState(INITIAL_BOOT_STATE, {
      type: "set-bootstrapping",
      value: true,
      detail: "正在创建默认工作空间…",
    });
    state = reduceBootState(state, { type: "boot-started" });
    expect(state.bootstrapping).toBe(true);
    expect(state.bootstrappingDetail).toBe("正在创建默认工作空间…");
    expect(state.routeReady).toBe(false);
    expect(state.activeStepId).toBe("loading-workspaces");
  });

  test("boot-started 重置 routeReady(保留的重跑语义:登录成功后遮罩从第一步重走)", () => {
    // 登录页 markRouteReady 的「假 ready」已拆除(login-page.tsx),
    // 该路径不再是本重置的存在理由;重置保留,服务登出再登录的 boot 重跑。
    const state = reduceBootState(
      { ...INITIAL_BOOT_STATE, routeReady: true },
      { type: "boot-started" },
    );
    expect(state.routeReady).toBe(false);
    expect(state.activeStepId).toBe("loading-workspaces");
  });

  test("fatal 锁定不拦截 set-bootstrapping(它与 boot 事件流正交)", () => {
    let state = reduceBootState(INITIAL_BOOT_STATE, {
      type: "error",
      title: "network gate",
      message: "offline",
      actions: ["retry"],
      blocking: true,
      fatal: true,
    });
    state = reduceBootState(state, { type: "set-bootstrapping", value: true });
    expect(state.bootstrapping).toBe(true);
    expect(state.status).toBe("error");
    expect(state.fatal).toBe(true);
  });
});
