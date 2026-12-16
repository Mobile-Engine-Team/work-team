import { describe, expect, it } from "bun:test";

import type { SessionActivityStatus } from "@/react-app/domains/session/status/session-activity-store";

import { createMemoryAutogenAdmission } from "./memory-autogen-admission";
import { createMemoryAutogenScheduler } from "./memory-autogen-scheduler";
import { createMemoryGenerationQueue } from "./memory-generation-queue";

/**
 * 「本端 run 代次」门禁(H4-01d(a))的单元测试。
 *
 * 这里按 hook 的真实接线顺序复刻一条最小链路:活动 store 状态跳变 → admission.observe
 * → scheduler.handleStatuses → 静默期到点 → 队列 → 带闸门的 runFor。被复刻的只有
 * 「接线」，判定与调度都走真实模块(createMemoryAutogenAdmission /
 * createMemoryAutogenScheduler / createMemoryGenerationQueue)——hook 本体依赖 React
 * 渲染与引擎 Provider,仓库没有 react 渲染器测试设施,故不在此挂载。
 */

type Status = SessionActivityStatus;

/** 与 use-conversation-memory-autogen 的 runFor 同构：闸门在最前，未受理直接返回。 */
function createHarness() {
  const statuses: Record<string, Status> = {};
  /** 本端 run 代次;null = 本端没有受理过这一轮(与 store.getRun().generation 同义)。 */
  const generations: Record<string, string | null> = {};
  const timers = new Map<unknown, () => void>();
  let nextHandle = 1;
  /** 调度器/队列真正执行到 run 的会话(证明出队没被闸门卡住)。 */
  const attempted: string[] = [];
  /** 真正落到 generateConversationMemory 的会话。 */
  const generated: string[] = [];

  const admission = createMemoryAutogenAdmission({
    getRunGeneration: (sessionId) => generations[sessionId] ?? null,
  });

  const queue = createMemoryGenerationQueue();

  const runFor = async (sessionId: string) => {
    attempted.push(sessionId);
    if (!admission.has(sessionId)) return;
    generated.push(sessionId);
  };

  const scheduler = createMemoryAutogenScheduler({
    debounceMs: 10_000,
    getStatus: (sessionId) => statuses[sessionId],
    isExcluded: () => false,
    run: (sessionId) => queue.enqueue(() => runFor(sessionId)),
    setTimeoutFn: (fn) => {
      const handle = nextHandle++;
      timers.set(handle, fn);
      return handle;
    },
    clearTimeoutFn: (handle) => {
      timers.delete(handle);
    },
  });

  /** 一次状态跳变:先记受理,再把快照交给调度器(与 hook 订阅回调同序)。 */
  const transition = (sessionId: string, to: Status) => {
    const before = { ...statuses };
    statuses[sessionId] = to;
    const current = { ...statuses };
    admission.observe(current, before);
    scheduler.handleStatuses(current, before);
  };
  /** 静默期到点。 */
  const fireTimers = () => {
    const fns = [...timers.values()];
    timers.clear();
    for (const fn of fns) fn();
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  return {
    admission,
    attempted,
    generated,
    timers,
    transition,
    fireTimers,
    flush,
    beginLocalRun: (sessionId: string, generation: string) => {
      generations[sessionId] = generation;
    },
    completeLocalRun: (sessionId: string) => {
      generations[sessionId] = null;
    },
  };
}

describe("memory-autogen-admission", () => {
  it("无本端 run 代次的 thinking → idle 不触发后台生成（冷会话 / 其他连接驱动的运行）", async () => {
    const h = createHarness();
    h.transition("s1", "thinking");
    h.transition("s1", "idle");
    expect(h.timers.size).toBe(1);

    h.fireTimers();
    await h.flush();
    // 调度器照常出队到 run，但闸门拒绝 ⇒ 不生成。
    expect(h.attempted).toEqual(["s1"]);
    expect(h.generated).toEqual([]);
  });

  it("有本端 run 代次：进入 thinking 即受理，→ idle 后触发一次生成", async () => {
    const h = createHarness();
    h.beginLocalRun("s1", "msg_1");
    h.transition("s1", "thinking");
    h.transition("s1", "idle");

    h.fireTimers();
    await h.flush();
    expect(h.generated).toEqual(["s1"]);
  });

  it("受理在进入时刻记录：run 结束清空代次后，本次 idle 仍触发", async () => {
    const h = createHarness();
    h.beginLocalRun("s1", "msg_1");
    h.transition("s1", "thinking");
    // 真实时序:completeRun 先把代次清空，活动 store 才落到 idle(见 completeSessionRun)。
    h.completeLocalRun("s1");
    h.transition("s1", "idle");

    h.fireTimers();
    await h.flush();
    // 触发时回查代次必然为 null；能触发只能是因为在进入 thinking 的那一刻已受理。
    expect(h.generated).toEqual(["s1"]);
  });

  it("run 结束清空代次后，另一会话的非本端运行仍不触发（受理按会话、按进入时刻）", async () => {
    const h = createHarness();
    // s1 是本端跑过的会话：受理并生成一次。
    h.beginLocalRun("s1", "msg_1");
    h.transition("s1", "thinking");
    h.transition("s1", "idle");
    h.fireTimers();
    await h.flush();
    h.completeLocalRun("s1");
    expect(h.generated).toEqual(["s1"]);

    // s2 是本端没跑过的会话（冷会话 / 其他连接驱动）：代次为 null，不得生成。
    h.transition("s2", "thinking");
    h.transition("s2", "idle");
    h.fireTimers();
    await h.flush();
    expect(h.attempted).toEqual(["s1", "s2"]);
    expect(h.generated).toEqual(["s1"]);
  });

  it("闸门拒绝时调度器与队列照常出队，后续受理会话照常生成", async () => {
    const h = createHarness();
    // 未受理的 s1 先排期，已受理的 s2 紧随其后 —— 闸门拒绝不得卡住 s2。
    h.transition("s1", "thinking");
    h.transition("s1", "idle");
    h.beginLocalRun("s2", "msg_2");
    h.transition("s2", "thinking");
    h.transition("s2", "idle");
    expect(h.timers.size).toBe(2);

    h.fireTimers();
    await h.flush();
    expect(h.attempted).toEqual(["s1", "s2"]);
    expect(h.generated).toEqual(["s2"]);
  });

  it("未发生状态跳变、或未进入运行态，都不受理", () => {
    const admission = createMemoryAutogenAdmission({ getRunGeneration: () => "msg_1" });
    // thinking → thinking（无跳变）、以及 waiting/compacting/error 这类进入点都不记受理。
    const current: Record<string, Status> = { s1: "thinking", s2: "waiting" };
    const before: Record<string, Status> = { s1: "thinking", s2: "idle" };
    admission.observe(current, before);
    expect(admission.has("s1")).toBe(false);
    expect(admission.has("s2")).toBe(false);

    const responding: Record<string, Status> = { s1: "responding" };
    const thinking: Record<string, Status> = { s1: "thinking" };
    admission.observe(responding, thinking);
    expect(admission.has("s1")).toBe(true);
  });

  it("clear 清空本次挂载的受理", () => {
    const admission = createMemoryAutogenAdmission({ getRunGeneration: () => "msg_1" });
    admission.observe({ s1: "thinking" }, { s1: "idle" });
    expect(admission.has("s1")).toBe(true);
    admission.clear();
    expect(admission.has("s1")).toBe(false);
  });
});
