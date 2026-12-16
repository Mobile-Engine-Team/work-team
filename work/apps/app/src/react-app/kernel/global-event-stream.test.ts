import { describe, expect, test } from "bun:test";

import {
  startGlobalEventStream,
  type GlobalEventSubscription,
} from "./global-event-stream";

type TimerHandle = ReturnType<typeof setTimeout>;

/** 假时钟:advance 触发所有到期定时器(重连回调可能再排新定时器,循环到无到期为止)。 */
function createFakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<TimerHandle, { at: number; handler: () => void }>();
  return {
    now: () => now,
    setTimeout: (handler: () => void, timeoutMs: number): TimerHandle => {
      // 定时器句柄对模块不透明,只需可辨识;伪造一个带 id 的对象冒充句柄。
      const handle = { fakeTimerId: nextId++ } as unknown as TimerHandle;
      timers.set(handle, { at: now + timeoutMs, handler });
      return handle;
    },
    clearTimeout: (handle: TimerHandle) => {
      timers.delete(handle);
    },
    advance: (ms: number) => {
      now += ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= now)
          .sort((a, b) => a[1].at - b[1].at);
        if (!due.length) return;
        for (const [handle, t] of due) {
          if (!timers.delete(handle)) continue;
          t.handler();
        }
      }
    },
    pendingCount: () => timers.size,
  };
}

/** 受控事件流:测试侧用 push/fail/end 驱动 for-await 的产出、抛错与自然结束。 */
function createControllableStream() {
  type Step =
    | { kind: "value"; value: unknown }
    | { kind: "error"; error: unknown }
    | { kind: "end" };
  const steps: Step[] = [];
  const waiters: Array<() => void> = [];
  const wake = () => {
    for (const resolve of waiters.splice(0)) resolve();
  };
  const stream: AsyncIterable<unknown> = {
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        async next(): Promise<IteratorResult<unknown>> {
          while (index >= steps.length) {
            await new Promise<void>((resolve) => waiters.push(resolve));
          }
          const step = steps[index++];
          if (step.kind === "end") return { done: true, value: undefined };
          if (step.kind === "error") throw step.error;
          return { done: false, value: step.value };
        },
      };
    },
  };
  return {
    stream,
    push: (value: unknown) => {
      steps.push({ kind: "value", value });
      wake();
    },
    fail: (error: unknown) => {
      steps.push({ kind: "error", error });
      wake();
    },
    end: () => {
      steps.push({ kind: "end" });
      wake();
    },
  };
}

/** subscribe 假实现:记录每次调用的 signal,顺次交出受控流。 */
function createSubscriber() {
  const signals: AbortSignal[] = [];
  const streams: Array<ReturnType<typeof createControllableStream>> = [];
  const subscribe = (signal: AbortSignal): Promise<GlobalEventSubscription> => {
    signals.push(signal);
    const controlled = createControllableStream();
    streams.push(controlled);
    return Promise.resolve({ stream: controlled.stream });
  };
  return { subscribe, signals, streams };
}

/** 等真实事件循环一拍,让模块内的 for-await/finally 微任务落地。 */
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function startStream(subscribe: (signal: AbortSignal) => Promise<GlobalEventSubscription>) {
  const clock = createFakeClock();
  const received: Array<{ directory: string; type: string }> = [];
  const handle = startGlobalEventStream(
    {
      subscribe,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      now: clock.now,
    },
    (directory, payload) => received.push({ directory, type: payload.type }),
  );
  return { clock, received, handle };
}

const LSP_EVENT = { type: "lsp.updated" };

describe("startGlobalEventStream —— 全局第二条 SSE 断流重连", () => {
  test("事件经合并队列节流 flush 到 onEvent", async () => {
    const sub = createSubscriber();
    const { clock, received, handle } = startStream(sub.subscribe);
    await tick();

    sub.streams[0].push(LSP_EVENT);
    await tick();
    expect(received).toEqual([]);

    clock.advance(16);
    expect(received).toEqual([{ directory: "global", type: "lsp.updated" }]);
    handle.dispose();
  });

  test("断流(流抛错)后按首档 1000ms 重排重连", async () => {
    const sub = createSubscriber();
    const { clock, handle } = startStream(sub.subscribe);
    await tick();
    expect(sub.signals.length).toBe(1);

    sub.streams[0].fail(new Error("socket hang up"));
    await tick();
    expect(clock.pendingCount()).toBe(1);

    clock.advance(999);
    expect(sub.signals.length).toBe(1);
    clock.advance(1);
    expect(sub.signals.length).toBe(2);
    handle.dispose();
  });

  test("流自然结束(无错误)同样触发重连", async () => {
    const sub = createSubscriber();
    const { clock, handle } = startStream(sub.subscribe);
    await tick();

    sub.streams[0].end();
    await tick();
    expect(clock.pendingCount()).toBe(1);

    clock.advance(1000);
    expect(sub.signals.length).toBe(2);
    handle.dispose();
  });

  test("握手连续失败(subscribe reject)退避序列 1s/2s/4s/8s/16s,末档钳制", async () => {
    // 退避只在「连接始终没建立」时逐级升档;一旦握手成功即清零(与会话 SSE onOpen
    // 重置 failedAttempts 一致),因此逐级升档要用连续 reject 的 subscribe 驱动。
    const signals: AbortSignal[] = [];
    const subscribe = (signal: AbortSignal): Promise<GlobalEventSubscription> => {
      signals.push(signal);
      return Promise.reject(new Error("connect refused"));
    };
    const { clock, handle } = startStream(subscribe);
    await tick();

    const expected = [1000, 2000, 4000, 8000, 16000, 16000];
    for (let round = 0; round < expected.length; round += 1) {
      expect(signals.length).toBe(round + 1);
      clock.advance(expected[round] - 1);
      expect(signals.length).toBe(round + 1);
      clock.advance(1);
      expect(signals.length).toBe(round + 2);
      await tick();
    }
    handle.dispose();
  });

  test("重连成功(握手 resolve)清退避计数:再次断流回到首档", async () => {
    const sub = createSubscriber();
    const { clock, handle } = startStream(sub.subscribe);
    await tick();

    sub.streams[0].fail(new Error("cut"));
    await tick();
    clock.advance(1000);
    expect(sub.signals.length).toBe(2);
    await tick();

    // 第二次断流:若计数未清会排 2000ms;清掉则回到 1000ms。
    sub.streams[1].fail(new Error("cut again"));
    await tick();
    clock.advance(1000);
    expect(sub.signals.length).toBe(3);
    handle.dispose();
  });

  test("断流瞬间先排空队列里未 flush 的事件,再排重连", async () => {
    const sub = createSubscriber();
    const { clock, received, handle } = startStream(sub.subscribe);
    await tick();

    sub.streams[0].push(LSP_EVENT);
    await tick();
    expect(received).toEqual([]);

    sub.streams[0].fail(new Error("cut"));
    await tick();
    expect(received).toEqual([{ directory: "global", type: "lsp.updated" }]);
    expect(clock.pendingCount()).toBe(1);
    handle.dispose();
  });

  test("subscribe 握手本身 reject 也按退避重排", async () => {
    let calls = 0;
    const subscribe = (signal: AbortSignal): Promise<GlobalEventSubscription> => {
      void signal;
      calls += 1;
      return calls === 1
        ? Promise.reject(new Error("connect refused"))
        : Promise.resolve({ stream: createControllableStream().stream });
    };
    const { clock, handle } = startStream(subscribe);
    await tick();
    expect(calls).toBe(1);
    expect(clock.pendingCount()).toBe(1);

    clock.advance(1000);
    expect(calls).toBe(2);
    handle.dispose();
  });

  test("dispose 后不再重连、无泄漏定时器、在途订阅被 abort", async () => {
    const sub = createSubscriber();
    const { clock, handle } = startStream(sub.subscribe);
    await tick();

    sub.streams[0].fail(new Error("cut"));
    await tick();
    expect(clock.pendingCount()).toBe(1);

    handle.dispose();
    expect(clock.pendingCount()).toBe(0);
    expect(sub.signals[0].aborted).toBe(true);

    clock.advance(60_000);
    expect(sub.signals.length).toBe(1);
  });

  test("dispose 后再 start 是全新流(StrictMode 双挂载形态),不产生双订阅", async () => {
    const sub = createSubscriber();
    const first = startStream(sub.subscribe);
    await tick();
    first.handle.dispose();

    const second = startStream(sub.subscribe);
    await tick();
    expect(sub.signals.length).toBe(2);

    // 第一条流的延迟触达不得影响第二条:旧流抛错只走已 dispose 的分支。
    sub.streams[0].fail(new Error("stale cut"));
    await tick();
    second.clock.advance(1000);
    expect(sub.signals.length).toBe(2);
    second.handle.dispose();
  });
});
