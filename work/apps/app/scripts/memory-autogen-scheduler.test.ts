import { describe, expect, it } from "bun:test";

import { createMemoryAutogenScheduler } from "../src/react-app/domains/settings/mobilework/lib/memory-autogen-scheduler";

/**
 * 「生成对话记忆」自动触发调度器的单元测试。定时器手动推进,run 用可控 Promise,
 * 完整覆盖触发状态机:静默期取消、HITL 暂停不误判、串行队列、出队再校验。
 */

type Status = "idle" | "thinking" | "responding" | "error" | "compacting" | "waiting";

function createHarness(options?: { excluded?: string[] }) {
  const excluded = new Set(options?.excluded ?? []);
  const statuses: Record<string, Status> = {};
  const timers = new Map<number, () => void>();
  let nextHandle = 1;
  const runs: string[] = [];
  let runImpl: (sessionId: string) => Promise<void> = async (sessionId) => {
    runs.push(sessionId);
  };

  const scheduler = createMemoryAutogenScheduler({
    debounceMs: 10_000,
    getStatus: (sessionId) => statuses[sessionId],
    isExcluded: (sessionId) => excluded.has(sessionId),
    run: (sessionId) => runImpl(sessionId),
    setTimeoutFn: (fn) => {
      const handle = nextHandle++;
      timers.set(handle, fn);
      return handle;
    },
    clearTimeoutFn: (handle) => {
      timers.delete(handle as number);
    },
  });

  /** 推进一次状态跳变并通知调度器(等价于活动 store 的 subscribe 回调)。 */
  const transition = (sessionId: string, to: Status) => {
    const prev = { ...statuses };
    statuses[sessionId] = to;
    scheduler.handleStatuses({ ...statuses }, prev);
  };
  /** 触发所有已排期的定时器(等价于静默期到期)。 */
  const fireTimers = () => {
    const fns = [...timers.values()];
    timers.clear();
    for (const fn of fns) fn();
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  return {
    scheduler,
    statuses,
    timers,
    runs,
    transition,
    fireTimers,
    flush,
    setRunImpl: (impl: (sessionId: string) => Promise<void>) => {
      runImpl = impl;
    },
  };
}

describe("memory-autogen-scheduler", () => {
  it("thinking → idle 后静默期到点,执行一次生成", async () => {
    const h = createHarness();
    h.transition("s1", "thinking");
    h.transition("s1", "idle");
    expect(h.timers.size).toBe(1);

    h.fireTimers();
    await h.flush();
    expect(h.runs).toEqual(["s1"]);
  });

  it("静默期内用户继续对话(idle → thinking),排期被取消,不生成", async () => {
    const h = createHarness();
    h.transition("s1", "thinking");
    h.transition("s1", "idle");
    expect(h.timers.size).toBe(1);

    h.transition("s1", "thinking");
    expect(h.timers.size).toBe(0);

    h.fireTimers();
    await h.flush();
    expect(h.runs).toEqual([]);
  });

  it("权限/提问等待(thinking → waiting → idle)不算对话结束,不触发", async () => {
    const h = createHarness();
    h.transition("s1", "thinking");
    h.transition("s1", "waiting");
    h.transition("s1", "idle");
    expect(h.timers.size).toBe(0);

    h.fireTimers();
    await h.flush();
    expect(h.runs).toEqual([]);
  });

  it("compacting → idle 不算对话结束,不触发", async () => {
    const h = createHarness();
    h.transition("s1", "thinking");
    h.transition("s1", "compacting");
    h.transition("s1", "idle");
    expect(h.timers.size).toBe(0);

    h.fireTimers();
    await h.flush();
    expect(h.runs).toEqual([]);
  });

  it("首次出现即 idle 的会话不触发(避免重挂载误触发)", async () => {
    const h = createHarness();
    h.transition("s1", "idle");
    expect(h.timers.size).toBe(0);

    h.fireTimers();
    await h.flush();
    expect(h.runs).toEqual([]);
  });

  it("被排除的实现细节会话(记忆临时会话)永不调度", async () => {
    const h = createHarness({ excluded: ["mem-1"] });
    h.transition("mem-1", "thinking");
    h.transition("mem-1", "idle");
    expect(h.timers.size).toBe(0);

    h.fireTimers();
    await h.flush();
    expect(h.runs).toEqual([]);
  });

  it("到点时会话已不在活动 store(被删除),不执行", async () => {
    const h = createHarness();
    h.transition("s1", "thinking");
    h.transition("s1", "idle");
    // 模拟会话被删除:从状态表移除,但定时器还挂着(removeSession 不产生跳变回调)。
    delete h.statuses["s1"];

    h.fireTimers();
    await h.flush();
    expect(h.runs).toEqual([]);
  });

  it("到点时会话已非 idle(快照缺口兜底),不执行", async () => {
    const h = createHarness();
    h.transition("s1", "thinking");
    h.transition("s1", "idle");
    // 模拟跳变通知丢失:状态已变,但调度器没收到。
    h.statuses["s1"] = "thinking";

    h.fireTimers();
    await h.flush();
    expect(h.runs).toEqual([]);
  });

  it("同一会话反复结束对话,静默期重置,只保留最后一次排期", async () => {
    const h = createHarness();
    h.transition("s1", "thinking");
    h.transition("s1", "idle");
    h.transition("s1", "thinking");
    h.transition("s1", "idle");
    expect(h.timers.size).toBe(1);

    h.fireTimers();
    await h.flush();
    expect(h.runs).toEqual(["s1"]);
  });

  it("生成串行执行:第二个会话等第一个完成后才开始", async () => {
    const h = createHarness();
    let resolveA: (() => void) | null = null;
    h.setRunImpl((sessionId) => {
      h.runs.push(sessionId);
      if (sessionId === "a") {
        return new Promise<void>((resolve) => {
          resolveA = resolve;
        });
      }
      return Promise.resolve();
    });

    h.transition("a", "thinking");
    h.transition("a", "idle");
    h.transition("b", "thinking");
    h.transition("b", "idle");
    h.fireTimers();
    await h.flush();
    // a 在跑、b 排队:不会并发。
    expect(h.runs).toEqual(["a"]);

    resolveA!();
    await h.flush();
    await h.flush();
    expect(h.runs).toEqual(["a", "b"]);
  });

  it("排队期间会话又开始了新一轮,出队时丢弃(等它下次 idle 重排)", async () => {
    const h = createHarness();
    let resolveA: (() => void) | null = null;
    h.setRunImpl((sessionId) => {
      h.runs.push(sessionId);
      if (sessionId === "a") {
        return new Promise<void>((resolve) => {
          resolveA = resolve;
        });
      }
      return Promise.resolve();
    });

    h.transition("a", "thinking");
    h.transition("a", "idle");
    h.transition("b", "thinking");
    h.transition("b", "idle");
    h.fireTimers();
    await h.flush();
    expect(h.runs).toEqual(["a"]);

    // a 生成进行中,b 的用户又开始了新一轮:b 从队列移除。
    h.transition("b", "thinking");
    resolveA!();
    await h.flush();
    await h.flush();
    expect(h.runs).toEqual(["a"]);

    // b 这段对话结束后重新调度,记忆不丢。
    h.transition("b", "idle");
    h.fireTimers();
    await h.flush();
    expect(h.runs).toEqual(["a", "b"]);
  });

  it("单次生成失败不阻塞后续队列", async () => {
    const h = createHarness();
    h.setRunImpl((sessionId) => {
      h.runs.push(sessionId);
      if (sessionId === "a") return Promise.reject(new Error("boom"));
      return Promise.resolve();
    });

    h.transition("a", "thinking");
    h.transition("a", "idle");
    h.transition("b", "thinking");
    h.transition("b", "idle");
    h.fireTimers();
    await h.flush();
    await h.flush();
    expect(h.runs).toEqual(["a", "b"]);
  });

  it("生成完成后同一会话再次结束对话,会再触发一轮(更新不丢)", async () => {
    const h = createHarness();
    h.transition("s1", "thinking");
    h.transition("s1", "idle");
    h.fireTimers();
    await h.flush();
    expect(h.runs).toEqual(["s1"]);

    h.transition("s1", "thinking");
    h.transition("s1", "idle");
    h.fireTimers();
    await h.flush();
    expect(h.runs).toEqual(["s1", "s1"]);
  });

  it("dispose 清掉所有排期与队列", async () => {
    const h = createHarness();
    h.transition("s1", "thinking");
    h.transition("s1", "idle");
    expect(h.timers.size).toBe(1);

    h.scheduler.dispose();
    expect(h.timers.size).toBe(0);

    h.fireTimers();
    await h.flush();
    expect(h.runs).toEqual([]);
  });
});
