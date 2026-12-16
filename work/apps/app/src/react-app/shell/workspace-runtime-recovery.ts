import type { WorkspaceAvailabilityTransition } from "@/react-app/kernel/workspace-availability";

/**
 * 「这次可用性跳变是否应当触发工作区运行时恢复动作」——`session-route` 的
 * 可用性自愈订阅用它当门闩（见 docs/designs/workspace-runtime-availability.md §3.2/§4）。
 *
 * 判据是「跳变**进入** reachable」，而不是「degraded→reachable」：
 *
 * - `degraded→reachable`：设计文档定义的恢复事件，必须重武装。
 * - `unknown→reachable`：**同样**必须重武装。引擎端点的可用性键是
 *   `baseUrl+directory`，**带端口**（见 `engineEndpointKey`）——server/引擎换代时
 *   baseUrl 变化会让订阅落到一个全新的键上，而新键从 `unknown` 起步。只认 degraded
 *   起点的话，换代后第一次成功请求不会触发恢复动作，readiness 的 `unreachable`
 *   终态就一直挂着：设计文档 §1.1 持有者1 要求的「终态可恢复」在换键路径上落空。
 * - `reachable→reachable`：状态未变，store 本身也不会发事件；这里显式排除以防
 *   将来 store 改变通知粒度时引入重复恢复（恢复动作会 invalidate + 重跑路由刷新）。
 *
 * `degraded→degraded` / `→unknown` 不构成恢复证据，不触发。
 */
export function shouldRecoverWorkspaceRuntime(
  transition: Pick<WorkspaceAvailabilityTransition, "previous" | "next">,
): boolean {
  if (transition.next !== "reachable") return false;
  return transition.previous !== "reachable";
}
