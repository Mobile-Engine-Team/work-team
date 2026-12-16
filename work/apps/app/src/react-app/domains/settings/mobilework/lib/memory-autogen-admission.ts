/**
 * 后台记忆整理的「本端 run 代次」门禁（`H4-01d(a)`，纯逻辑、不依赖 React，便于单测）。
 *
 * **为什么不能用事件流的 running 观察当判据**：活动 store 的状态来自引擎事件流，它
 * 只能证明「某处有一轮结束了」。其他连接驱动的运行、或重启后引擎仍在跑的运行会产生
 * 同样的 thinking/responding → idle 跳变；后台整理只看这个跳变，就会在用户没在用的
 * 工作区新建会话 + prompt，把一个冷目录唤醒——正是本片要消除的动作。
 *
 * 判据是 `useSessionActivityStore` 的**本端 run 代次**：代次只由本端发送路径写入
 * （`beginRun`，见 session-route-prompt / session-sync / automation-runner /
 * seedance-driver），所以「代次非 null」等价于「这一轮确实是本端提交的」。
 *
 * **必须在会话进入 thinking/responding 的那一刻记录**：代次在 run 结束时被清空
 * （`completeSessionRun` → `idleSessionRun()`；`setError` / `setRetryNetworkGate` /
 * 对账路径同），等到 idle 再回查永远拿不到，门禁会退化成「永不触发」。
 *
 * 取向是「宁可漏一次」：进入时刻拿不到代次（冷会话、其他连接的运行、重启前就在跑的
 * run）就整段不触发——漏掉一次后台整理只是记忆晚一轮更新，而误触发会凭空唤醒一个
 * 用户没在用的工作区。已受理的会话在本次挂载内保持受理（Set 只加不减，不随 run 结束
 * 回收），后续其它连接在同一会话上的运行仍可触发；这是刻意的过度包含，代价有限
 * （该会话本来就热）。
 */
import type { SessionActivityStatus } from "@/react-app/domains/session/status/session-activity-store";

export type MemoryAutogenAdmissionOptions = {
  /** 读该会话的本端 run 代次；null = 本端没有受理过这一轮。 */
  getRunGeneration: (sessionId: string) => string | null;
};

export type MemoryAutogenAdmission = {
  /** 喂入前后两份状态快照，在会话**进入** thinking/responding 时记录受理。 */
  observe: (
    statuses: Record<string, SessionActivityStatus>,
    prevStatuses: Record<string, SessionActivityStatus>,
  ) => void;
  /** 该会话（本次挂载内）是否由本端受理过一轮运行。 */
  has: (sessionId: string) => boolean;
  /** 卸载时清空，避免受理跨挂载残留。 */
  clear: () => void;
};

export function createMemoryAutogenAdmission(
  options: MemoryAutogenAdmissionOptions,
): MemoryAutogenAdmission {
  const admitted = new Set<string>();
  return {
    observe(statuses, prevStatuses) {
      for (const [sessionId, status] of Object.entries(statuses)) {
        if (status === prevStatuses[sessionId]) continue;
        // waiting / compacting / error / idle 都不是「本端这一轮真的跑起来了」的进入点。
        if (status !== "thinking" && status !== "responding") continue;
        if (options.getRunGeneration(sessionId) === null) continue;
        admitted.add(sessionId);
      }
    },
    has: (sessionId) => admitted.has(sessionId),
    clear: () => admitted.clear(),
  };
}
