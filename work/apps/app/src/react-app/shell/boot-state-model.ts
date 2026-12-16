// 启动步骤注册表(BootStepId 与 loading-overlay 的 STARTUP_STEPS 原先是双源,
// 报告 B8)。id 顺序即遮罩上的步骤顺序;文案键在这里登记一次,loading-overlay
// 统一经 t() 消费。新增步骤只改这里。
export const BOOT_STEPS = [
  {
    id: "loading-workspaces",
    labelKey: "progress.startup.loading_workspaces",
    descriptionKey: "progress.startup.loading_workspaces_detail",
  },
  {
    id: "starting-engine",
    labelKey: "progress.startup.starting_engine",
    descriptionKey: "progress.startup.starting_engine_detail",
  },
  {
    id: "connecting-workspace",
    labelKey: "progress.startup.connecting_workspace",
    descriptionKey: "progress.startup.connecting_workspace_detail",
  },
  {
    id: "loading-task-index",
    labelKey: "progress.startup.loading_tasks",
    descriptionKey: "progress.startup.loading_tasks_detail",
  },
] as const;

export type BootStepId = (typeof BOOT_STEPS)[number]["id"];

// 步骤转移表(如实登记当前代码真实发生的转移,审查报告 P3)。来源:
// desktop-runtime-boot.ts、session-route.tsx(refreshRouteState)、
// use-model-readiness-wiring.ts(boot 门控)、use-auto-create-default-workspace.ts。
//   - loading-workspaces → starting-engine / connecting-workspace:boot 主序列;
//     自迁移是 boot-started 重置后的幂等重发(desktop-runtime-boot 起手 setStep)。
//   - starting-engine → starting-engine:withBootRetry 的重试 detail 刷新;
//     → connecting-workspace:引擎就绪进入连接阶段。
//   - connecting-workspace → loading-task-index:refreshRouteState 连接成功;
//     → loading-workspaces:首启 0 工作区时 auto-create 在连接完成后补建默认
//     工作区,把步骤拉回第一步;自迁移是并发 refresh 的重复 setStep。
//   - loading-task-index → loading-task-index:boot 门控的 detail 刷新;
//     → loading-workspaces:auto-create 在任务索引阶段之后触发(0 工作区时
//     refresh 也会推进到任务索引步);→ connecting-workspace:auto-create 完成后的
//     二次 refresh 在 boot 未 ready 时重新连接(乱序真实存在)。
// 未登记转移:setStep 包装层(boot-state.tsx)warn-and-proceed —— 原 reducer 对
// set-step 无条件受理,告警只暴露、不改变结果。收紧(如 ready 后拒绝回退)是
// 后续 Phase 的事,跟进条件:warn 观察一个发版周期无真实命中。
export const BOOT_STEP_TRANSITIONS: Readonly<Record<BootStepId, readonly BootStepId[]>> = {
  "loading-workspaces": ["loading-workspaces", "starting-engine", "connecting-workspace"],
  "starting-engine": ["starting-engine", "connecting-workspace"],
  "connecting-workspace": ["connecting-workspace", "loading-task-index", "loading-workspaces"],
  "loading-task-index": ["loading-task-index", "loading-workspaces", "connecting-workspace"],
};

export function isExpectedBootStepTransition(from: BootStepId, to: BootStepId): boolean {
  return BOOT_STEP_TRANSITIONS[from].includes(to);
}

// 未登记转移的告警通道:默认 console.warn(渲染层无 fileLog),测试经
// setBootTransitionLogger 注入 spy。fatal 锁定期 reducer 会吞掉 set-step,
// 调用方(boot-state.tsx)在 fatal 时不调用本函数 —— 告警只针对真实发生的迁移。
type BootTransitionLogger = (message: string) => void;
let transitionLogger: BootTransitionLogger = (message) => console.warn(message);
export function setBootTransitionLogger(logger: BootTransitionLogger): void {
  transitionLogger = logger;
}
export function reportBootStepTransition(
  from: BootStepId,
  to: BootStepId,
  status: BootModelState["status"],
): void {
  // ready 后 set-step 一律告警(reducer 忽略它,见 reduceBootState 的收紧);
  // running/error 下只报未登记的步骤迁移。
  if (status === "ready") {
    transitionLogger(`[boot] set-step after ready ignored: ${from} -> ${to}`);
    return;
  }
  if (isExpectedBootStepTransition(from, to)) return;
  transitionLogger(`[boot] unregistered step transition: ${from} -> ${to} (status=${status})`);
}

export type BootRecoveryActionId =
  | "retry"
  | "restart-app"
  | "restart-engine"
  | "reconnect"
  | "reload-tasks"
  | "enter-app";

export type BootModelState = {
  status: "running" | "error" | "ready";
  activeStepId: BootStepId;
  detail: string | null;
  runtimeReady: boolean;
  routeReady: boolean;
  blocking: boolean;
  // 首启补建默认工作区等「boot 后仍需遮罩」的窗口标记(见
  // use-auto-create-default-workspace)。收编进 reducer 前是 boot-state.tsx 里
  // 游离的 useState;它与 boot 事件流正交,故 fatal 锁定不拦截 set-bootstrapping,
  // boot-started 重置也保留其当前值(与收编前语义一致)。
  bootstrapping: boolean;
  // bootstrapping 窗口的进度文案(首启补建默认工作区等):经 set-bootstrapping
  // 的 detail 载荷携带,不占用步骤轴(P3 遗留——不再用 set-step 拉回 running)。
  bootstrappingDetail: string | null;
  errorTitle: string | null;
  errorMessage: string | null;
  actions: BootRecoveryActionId[];
  // 终态标记:网络校验等「一票否决」型网关失败后置为 true。一旦为 true,除
  // 用户主动 retry(会整页重载)外,任何后续事件都不再改动 boot 状态——避免
  // 并行路径(如 session-route 的工作区连接轮询)覆盖掉网关失败态。
  fatal: boolean;
};

export type BootModelEvent =
  | { type: "boot-started" }
  | { type: "set-step"; stepId: BootStepId; detail?: string | null }
  | { type: "set-bootstrapping"; value: boolean; detail?: string | null }
  | { type: "runtime-ready" }
  | { type: "route-ready" }
  | {
      type: "error";
      title: string;
      message: string;
      actions: BootRecoveryActionId[];
      blocking: boolean;
      // 终态网关错误。置 true 后锁定 boot 状态,后续非 fatal 事件一律忽略。
      fatal?: boolean;
    }
  | { type: "retry-step" }
  | { type: "dismiss-nonblocking-error" };

export const INITIAL_BOOT_STATE: BootModelState = {
  status: "running",
  activeStepId: "loading-workspaces",
  detail: null,
  runtimeReady: false,
  routeReady: false,
  blocking: true,
  bootstrapping: false,
  bootstrappingDetail: null,
  errorTitle: null,
  errorMessage: null,
  actions: [],
  fatal: false,
};

function finishWhenReady(state: BootModelState): BootModelState {
  return state.runtimeReady && state.routeReady ? { ...state, status: "ready" } : state;
}

export function reduceBootState(state: BootModelState, event: BootModelEvent): BootModelState {
  if (event.type === "boot-started") {
    // 登录成功后才开始桌面端 boot:重置整棵状态(尤其 routeReady),让遮罩从第一步
    // 重新走一遍,直到工作区连接与任务列表真正就绪。这是 boot 重跑的正当语义
    // (登出再登录时序列重放,见 desktop-runtime-boot 的 BOOT_STARTED latch)。
    // bootstrapping 保留:它与 boot 事件流正交(收编前是独立 useState,
    // boot-started 不会影响它)。
    return {
      ...INITIAL_BOOT_STATE,
      bootstrapping: state.bootstrapping,
      bootstrappingDetail: state.bootstrappingDetail,
    };
  }
  // set-bootstrapping 与 boot 状态机正交(首启补建默认工作区的遮罩保持标记),
  // 放在 fatal 锁定之前:fatal 锁保护的是 boot 步骤/错误态,不拦截它(收编前
  // 它是游离 useState,任何时刻都可写)。
  if (event.type === "set-bootstrapping") {
    return {
      ...state,
      bootstrapping: event.value,
      bootstrappingDetail: event.value ? event.detail ?? null : null,
    };
  }
  // 终态锁:网关已判失败后,只有用户主动 retry 能解锁(且 retry 会整页重载,
  // 重新走一遍启动+网络校验)。其余一切事件(set-step / ready / 非 fatal error)
  // 都被吞掉,确保网关失败态是最终态、不被后续启动逻辑覆盖。
  if (state.fatal && event.type !== "retry-step") {
    return state;
  }
  // ready 后兜底:迟到的非终态错误(典型场景:boot 期间启动的并发刷新带着
  // 过期闭包,在另一个调用已完成 boot 之后才走完失败路径)不得再把 status
  // 拉回 error —— 否则已隐藏的遮罩会带着旧步骤上下文重新弹出。阻塞型/终态
  // 错误仍然受理(它们代表用户必须处理的硬故障)。
  if (state.status === "ready" && event.type === "error" && !event.blocking && !event.fatal) {
    return state;
  }
  if (state.status === "error" && state.blocking && event.type === "error" && !event.blocking && !event.fatal) {
    return state;
  }
  if (event.type === "set-step") {
    // status 轴收紧(P3 遗留):ready 后忽略 set-step——遮罩的「boot 后窗口期」
    // 由 bootstrapping 驱动(auto-create 补建默认工作区),不再靠步骤回退重拉。
    // 告警走 reportBootStepTransition 同一通道(调用方 setStep 包装层)。
    if (state.status === "ready") return state;
    return {
      ...state,
      status: "running",
      activeStepId: event.stepId,
      detail: event.detail ?? null,
      errorTitle: null,
      errorMessage: null,
      actions: [],
    };
  }
  if (event.type === "runtime-ready") {
    return finishWhenReady({
      ...state,
      runtimeReady: true,
      // 兜底步骤保持「连接工作区」:route 侧等待可能发生在任务索引加载之前
      // (连接解析/工作区列表/会话加载任一环节),一律跳「第 4/4 步」是在撒谎;
      // 真正进入任务索引阶段时 refreshRouteState 会显式 set-step。
      activeStepId: state.routeReady ? state.activeStepId : "connecting-workspace",
    });
  }
  if (event.type === "route-ready") {
    return finishWhenReady({ ...state, routeReady: true });
  }
  if (event.type === "error") {
    return {
      ...state,
      status: "error",
      blocking: event.blocking,
      errorTitle: event.title,
      errorMessage: event.message,
      actions: event.actions,
      fatal: event.fatal === true,
    };
  }
  if (event.type === "retry-step") {
    return {
      ...state,
      status: "running",
      errorTitle: null,
      errorMessage: null,
      actions: [],
      fatal: false,
    };
  }
  return state.blocking
    ? state
    : { ...state, status: "ready", errorTitle: null, errorMessage: null, actions: [] };
}
