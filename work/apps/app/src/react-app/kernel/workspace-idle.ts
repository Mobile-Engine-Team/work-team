import { useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store";
import { isWorkspaceBusy } from "./engine-reload";

/**
 * busy→idle 一次性通知：在观测到工作区 busy 时调用，挂到 session-activity store
 * （与 engine-reload 的 startDeferredReloadRunner 同一订阅源、同一 busy 判据
 * isWorkspaceBusy），首次观测到该工作区不再 busy 时触发 callback 一次并自动解除
 * 订阅。返回取消函数；取消后即使之后跳变到 idle 也不再触发。
 *
 * 只响应订阅之后发生的 activity 变化，不做订阅时的即时检查：调用方应先自行判定
 * busy 再挂起（busy 判定与挂起之间同步无让出，不会错过跳变）。「busy 期间触发、
 * idle 后补做」的调用方在 callback 里仍需自行复查条件——跳变后工作区随时可以
 * 再次 busy。
 */
export function onWorkspaceIdle(workspaceId: string, callback: () => void): () => void {
  const unsubscribe = useSessionActivityStore.subscribe(() => {
    if (isWorkspaceBusy(workspaceId)) return;
    unsubscribe();
    callback();
  });
  return unsubscribe;
}
