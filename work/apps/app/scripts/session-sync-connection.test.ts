/**
 * SseConnection 的单活跃连接不变量测试。
 *
 * 这些断言锁的是 commit 25be4ab8a 那类回归:两条 SSE 流并存 → 同一事件被应用两次 →
 * 渲染层逐 token 重复。过去这些守卫散在 startSync 闭包里、无法从测试口注入,
 * 只能靠人工验证;收进 SseConnection 后可用 fake stream 精确覆盖。
 */
import { describe, expect, test } from "bun:test";

import {
  SseConnection,
  type SseConnectionCloseInput,
} from "../src/react-app/domains/session/sync/connection";

/** 让挂起的异步生成器有机会恢复并 yield(单纯 microtask 不够)。 */
const flush = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

/** 可手动投喂事件、可手动结束的假事件流。 */
function makeControllableStream() {
  const queue: unknown[] = [];
  const waiters: Array<() => void> = [];
  let ended = false;
  const wake = () => {
    while (waiters.length) waiters.shift()!();
  };
  return {
    push(value: unknown) {
      queue.push(value);
      wake();
    },
    end() {
      ended = true;
      wake();
    },
    stream: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          while (queue.length) yield queue.shift()!;
          if (ended) return;
          await new Promise<void>((resolve) => waiters.push(resolve));
        }
      },
    } as AsyncIterable<unknown>,
  };
}

describe("SseConnection 单活跃连接不变量", () => {
  test("新连接启动前会 abort 旧连接", async () => {
    const abortedSignals: boolean[] = [];
    const streams = [makeControllableStream(), makeControllableStream()];
    let index = 0;
    const connection = new SseConnection({
      subscribe: async (signal) => {
        const current = streams[index++]!;
        signal.addEventListener("abort", () => abortedSignals.push(true));
        return { stream: current.stream };
      },
      onOpen: async () => {},
      onEvent: () => {},
      onClose: () => {},
      isDisposed: () => false,
    });

    void connection.open(0);
    await Promise.resolve();
    void connection.open(1);
    await Promise.resolve();

    expect(abortedSignals.length).toBeGreaterThanOrEqual(1);
    streams.forEach((s) => s.end());
  });

  test("握手期间被更新的连接取代 → 旧连接自杀,不消费事件也不触发 onOpen", async () => {
    const first = makeControllableStream();
    const second = makeControllableStream();
    const opens: number[] = [];
    const events: unknown[] = [];
    let releaseFirstHandshake: () => void = () => {};
    let call = 0;

    const connection = new SseConnection({
      subscribe: async () => {
        call += 1;
        if (call === 1) {
          // 第一次握手挂起,期间启动第二次连接。
          await new Promise<void>((resolve) => { releaseFirstHandshake = resolve; });
          return { stream: first.stream };
        }
        return { stream: second.stream };
      },
      onOpen: async (attempt) => { opens.push(attempt); },
      onEvent: (raw) => { events.push(raw); },
      onClose: () => {},
      isDisposed: () => false,
    });

    const firstOpen = connection.open(0);
    await Promise.resolve();
    const secondOpen = connection.open(1);
    await Promise.resolve();
    releaseFirstHandshake();
    await firstOpen;

    // 只有后启动的连接可以 onOpen;先启动的那条在握手返回后发现已被取代 → 自杀。
    expect(opens).not.toContain(0);
    first.push({ type: "should-be-ignored" });
    await Promise.resolve();
    expect(events).toHaveLength(0);

    second.end();
    await secondOpen;
  });

  test("被取代的连接以 superseded=true 上报(调用方据此不做故障重试)", async () => {
    const first = makeControllableStream();
    const second = makeControllableStream();
    const closes: SseConnectionCloseInput[] = [];
    let call = 0;

    const connection = new SseConnection({
      subscribe: async () => {
        call += 1;
        return { stream: call === 1 ? first.stream : second.stream };
      },
      onOpen: async () => {},
      onEvent: () => {},
      onClose: (input) => { closes.push(input); },
      isDisposed: () => false,
    });

    const firstOpen = connection.open(0);
    await Promise.resolve();
    await Promise.resolve();
    const secondOpen = connection.open(1);
    await Promise.resolve();

    // 旧流结束:上报但必须标记 superseded —— 调用方据此跳过故障分类与重试调度,
    // 同时仍能做与连接实例无关的清理(如 offline 重试在途标志)。
    first.end();
    await firstOpen;
    expect(closes).toHaveLength(1);
    expect(closes[0]!.superseded).toBe(true);

    second.end();
    await secondOpen;
    // 活跃连接自然 EOF:superseded=false,调用方才会真正走重试。
    expect(closes).toHaveLength(2);
    expect(closes[1]!.eof).toBe(true);
    expect(closes[1]!.superseded).toBe(false);
  });

  test("isDisposed 为 true 时立即停止消费事件", async () => {
    const stream = makeControllableStream();
    const events: unknown[] = [];
    let disposed = false;
    const connection = new SseConnection({
      subscribe: async () => ({ stream: stream.stream }),
      onOpen: async () => {},
      onEvent: (raw) => { events.push(raw); },
      onClose: () => {},
      isDisposed: () => disposed,
    });

    const open = connection.open(0);
    await flush();
    stream.push({ n: 1 });
    await flush();
    expect(events).toHaveLength(1);

    disposed = true;
    stream.push({ n: 2 });
    stream.end();
    await open;
    // dispose 之后的事件不得再被应用。
    expect(events).toHaveLength(1);
  });

  test("握手抛错 → onClose 上报且 eof=false", async () => {
    const closes: SseConnectionCloseInput[] = [];
    const connection = new SseConnection({
      subscribe: async () => { throw new Error("boom"); },
      onOpen: async () => {},
      onEvent: () => {},
      onClose: (input) => { closes.push(input); },
      isDisposed: () => false,
    });

    await connection.open(2);
    expect(closes).toHaveLength(1);
    expect(closes[0]!.eof).toBe(false);
    expect(closes[0]!.attempt).toBe(2);
    expect((closes[0]!.error as Error).message).toBe("boom");
  });

  test("isHealthy 反映握手成功与 abort 状态", async () => {
    const stream = makeControllableStream();
    const connection = new SseConnection({
      subscribe: async () => ({ stream: stream.stream }),
      onOpen: async () => {},
      onEvent: () => {},
      onClose: () => {},
      isDisposed: () => false,
    });

    expect(connection.isHealthy()).toBe(false);
    const open = connection.open(0);
    await Promise.resolve();
    await Promise.resolve();
    expect(connection.isHealthy()).toBe(true);

    connection.abort();
    expect(connection.isHealthy()).toBe(false);
    stream.end();
    await open;
  });

  test("事件按序透传给 onEvent", async () => {
    const stream = makeControllableStream();
    const events: unknown[] = [];
    const connection = new SseConnection({
      subscribe: async () => ({ stream: stream.stream }),
      onOpen: async () => {},
      onEvent: (raw) => { events.push(raw); },
      onClose: () => {},
      isDisposed: () => false,
    });

    const open = connection.open(0);
    await Promise.resolve();
    await Promise.resolve();
    stream.push({ n: 1 });
    stream.push({ n: 2 });
    await Promise.resolve();
    await Promise.resolve();
    stream.end();
    await open;

    expect(events).toEqual([{ n: 1 }, { n: 2 }]);
  });
});
