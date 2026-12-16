import { NOT_HANDLED } from "./not-handled.mjs";

// 引擎 / 运行时 / sandbox 簇 case,从 main.mjs 的
// handleDesktopInvoke 整块拆出(零行为变化的纯代码搬运)。
// runtimeManager 与启动编排(ensureRuntimeBootstrap / engineDoctor)仍归
// main.mjs 所有,经工厂参数注入。
export function createRuntimeCases({
  runtimeManager,
  ensureRuntimeBootstrap,
  engineDoctor,
}) {
  return async function handleRuntimeCases(_event, command, args) {
    switch (command) {
      case "engineStart": {
        const projectDir = String(args[0] ?? "").trim();
        const options = args[1] ?? {};
        return runtimeManager.engineStart(projectDir, options);
      }
      case "prepareFreshRuntime":
        return runtimeManager.prepareFreshRuntime();
      case "runtimeBootstrap":
        return ensureRuntimeBootstrap();
      case "runtimeStatus":
        return runtimeManager.runtimeStatus();
      case "engineStop":
        return runtimeManager.engineStop();
      case "engineRestart":
        return runtimeManager.engineRestart(args[0] ?? {});
      case "engineInfo":
        return runtimeManager.engineInfo();
      case "engineDoctor":
        return engineDoctor(args[0]);
      case "sandboxDoctor":
        return runtimeManager.sandboxDoctor();
      case "sandboxStop":
        return runtimeManager.sandboxStop(String(args[0] ?? "").trim());
      case "sandboxCleanupOpenworkContainers":
        return runtimeManager.sandboxCleanupOpenworkContainers();
      case "openworkServerInfo":
        return runtimeManager.openworkServerInfo();
      case "openworkServerRestart":
        return runtimeManager.openworkServerRestart(args[0] ?? {});
      default:
        return NOT_HANDLED;
    }
  };
}
