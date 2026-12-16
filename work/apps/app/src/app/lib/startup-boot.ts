// 启动阶段标记类型。classifyStartupBranch / pushStartupTraceEvent 及其配套类型
// 全仓无调用方(死代码),已随 P2「首启判定单口径」删除(2026-08)。
export type BootPhase =
  | "nativeInit"
  | "workspaceBootstrap"
  | "engineProbe"
  | "engineStartOrConnect"
  | "sessionIndexReady"
  | "firstSessionReady"
  | "ready"
  | "error";
