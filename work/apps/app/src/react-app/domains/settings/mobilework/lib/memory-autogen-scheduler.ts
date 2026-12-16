/**
 * 「生成对话记忆」自动触发的调度器(纯逻辑,不依赖 React,便于单测)。
 *
 * 输入是 session 活动 store 的状态快照 diff,输出是「何时对哪个会话执行一次生成」。
 * 它把触发语义收敛为一条状态机,替代此前「idle 跳变即排 10s 定时器、触发时单飞丢弃」
 * 的实现 —— 那套实现有三个系统性问题:
 *
 * 1. **静默期不可取消**:排期后用户继续对话(或进入权限等待)不会取消定时器,记忆会
 *    在对话进行中基于半成品转写生成。现在:任何非 idle 跳变都会取消排期并移出队列。
 * 2. **HITL 暂停被误判为对话结束**:opencode 在权限/提问等待期也发 session.idle
 *    (waiting → idle)。只有 thinking/responding → idle 才算「一段真实对话结束」。
 * 3. **单飞直接丢弃**:生成期间其它会话的触发被静默丢掉,那次记忆更新就永远丢了。
 *    现在改为串行队列:同一时刻只跑一个生成,排队请求按会话去重、出队时再校验。
 *
 * 触发条件(全部满足才真正执行 run):
 * - thinking/responding → idle 跳变后排入静默期;
 * - 静默期内该会话没有任何非 idle 跳变(新消息、权限等待、压缩、报错都会取消);
 * - 到点时会话仍是 idle(且仍在活动 store 中,未被删除);
 * - 不是 isExcluded 的实现细节会话(记忆生成自己的临时会话)。
 */

import type { SessionActivityStatus } from "@/react-app/domains/session/status/session-activity-store";

/** 只有「真实产出过内容的 run」结束才视为一段对话结束。waiting/compacting/error → idle 不算。 */
const RUN_END_SOURCES: ReadonlySet<SessionActivityStatus> = new Set(["thinking", "responding"]);

export type MemoryAutogenSchedulerOptions = {
  /** 静默期:一段对话结束后安静这么久才触发,期间任何新活动都会取消排期。 */
  debounceMs: number;
  /** 会话当前状态;undefined 表示会话已不在活动 store 中(如已被删除)。 */
  getStatus: (sessionId: string) => SessionActivityStatus | undefined;
  /** 实现细节会话(记忆生成自己的临时会话等),永不调度、永不执行。 */
  isExcluded: (sessionId: string) => boolean;
  /**
   * 执行一次生成(开关校验 + 拉转写 + LLM 整合)。约定 best-effort、内部不抛出;
   * 调度器仍会兜一层 catch,保证单个失败不阻塞队列。
   */
  run: (sessionId: string) => Promise<void>;
  /** 定时器注入点(测试用);默认全局 setTimeout/clearTimeout。 */
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
};

export type MemoryAutogenScheduler = {
  /**
   * 喂入某工作区前后两份状态快照,驱动调度。只响应状态发生跳变的会话;
   * 首次出现(before === undefined)即 idle 的会话不触发(避免重挂载误触发)。
   */
  handleStatuses: (
    statuses: Record<string, SessionActivityStatus>,
    prevStatuses: Record<string, SessionActivityStatus>,
  ) => void;
  /** 清掉所有排期与队列(工作区切换 / 组件卸载)。 */
  dispose: () => void;
};

export function createMemoryAutogenScheduler(options: MemoryAutogenSchedulerOptions): MemoryAutogenScheduler {
  const setTimer = options.setTimeoutFn ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = options.clearTimeoutFn ?? ((handle: unknown) => clearTimeout(handle as Parameters<typeof clearTimeout>[0]));

  /** 静默期定时器:sessionId → timer handle。 */
  const timers = new Map<string, unknown>();
  /** 待执行队列(FIFO)+ 去重集合。 */
  const queue: string[] = [];
  const queued = new Set<string>();
  let draining = false;
  let disposed = false;

  const cancelScheduled = (sessionId: string) => {
    const timer = timers.get(sessionId);
    if (timer !== undefined) {
      clearTimer(timer);
      timers.delete(sessionId);
    }
  };

  const dequeue = (sessionId: string) => {
    if (!queued.delete(sessionId)) return;
    const index = queue.indexOf(sessionId);
    if (index >= 0) queue.splice(index, 1);
  };

  const schedule = (sessionId: string) => {
    if (disposed || options.isExcluded(sessionId)) return;
    // 同一会话连续多次 idle 跳变只保留最后一次,近似「整段对话结束」。
    cancelScheduled(sessionId);
    timers.set(
      sessionId,
      setTimer(() => fire(sessionId), options.debounceMs),
    );
  };

  const fire = (sessionId: string) => {
    timers.delete(sessionId);
    if (disposed || options.isExcluded(sessionId)) return;
    // 到点校验:静默期内状态又变了(正常会被跳变取消,这里是快照缺口/时序兜底)。
    if (options.getStatus(sessionId) !== "idle") return;
    if (queued.has(sessionId)) return;
    queued.add(sessionId);
    queue.push(sessionId);
    void drain();
  };

  const drain = async () => {
    if (draining) return;
    draining = true;
    try {
      while (queue.length > 0) {
        const sessionId = queue.shift() as string;
        queued.delete(sessionId);
        if (disposed) break;
        if (options.isExcluded(sessionId)) continue;
        // 出队再校验:排队期间用户可能又开始了新一轮 —— 放弃本次,
        // 这段对话结束后的 idle 会重新调度,不会丢。
        if (options.getStatus(sessionId) !== "idle") continue;
        try {
          await options.run(sessionId);
        } catch {
          /* run 约定 best-effort;兜一层保证队列继续 */
        }
      }
    } finally {
      draining = false;
    }
  };

  return {
    handleStatuses(statuses, prevStatuses) {
      if (disposed) return;
      for (const [sessionId, status] of Object.entries(statuses)) {
        const before = prevStatuses[sessionId];
        if (before === undefined || before === status) continue;
        // 状态前提已变,先清掉可能挂着的旧排期。
        cancelScheduled(sessionId);
        if (status === "idle") {
          if (RUN_END_SOURCES.has(before)) schedule(sessionId);
        } else {
          // 新一轮开始 / 进入权限等待 / 压缩 / 报错:取消排期,并从待执行队列移除
          // (正在执行中的生成无法中断,让它跑完;队列里的直接丢弃,等下次 idle 重排)。
          dequeue(sessionId);
        }
      }
    },
    dispose() {
      disposed = true;
      for (const timer of timers.values()) clearTimer(timer);
      timers.clear();
      queue.length = 0;
      queued.clear();
    },
  };
}
