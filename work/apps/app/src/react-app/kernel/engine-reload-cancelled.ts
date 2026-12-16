/**
 * 引擎重载门禁弹窗「取消」的语义化错误。
 *
 * 单独成叶子模块(零依赖)而不是放进 `kernel/engine-reload.ts`：召唤链路的纯策略 /
 * 编排模块(`expert-summon-runtime*`)要在 bun 单测里 import 它，而 engine-reload.ts
 * 会拉起 SDK client、zustand store 与 preload 桥。
 *
 * 语义：用户明确要求「本次不重载」，因此发起方(安装 / 召唤 / 准备)必须**中止自己的
 * 流程**，而不是把它当成 `deferred`(门禁已接管、稍后自动生效)继续往下走。
 */
export class EngineReloadCancelledError extends Error {
  constructor(message = "已取消重新加载引擎。") {
    super(message);
    this.name = "EngineReloadCancelledError";
  }
}

/** 跨 bundle / 跨 realm 也能判定，故同时看 name。 */
export function isEngineReloadCancelledError(error: unknown): error is EngineReloadCancelledError {
  if (error instanceof EngineReloadCancelledError) return true;
  return typeof error === "object"
    && error !== null
    && (error as { name?: unknown }).name === "EngineReloadCancelledError";
}
