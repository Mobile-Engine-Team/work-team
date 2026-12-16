import { describe, expect, it } from "bun:test";

import { createMemoryGenerationQueue } from "../src/react-app/domains/settings/mobilework/lib/memory-generation-queue";

/**
 * 记忆生成串行执行队列的单元测试:自动/手动两条路径共用同一根队列,
 * 保证同一时刻只有一个生成在执行,失败不阻塞后续,结果/异常原样透传。
 */

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("memory-generation-queue", () => {
  it("任务串行执行:第二个等第一个完成后才开始", async () => {
    const queue = createMemoryGenerationQueue();
    const order: string[] = [];
    let resolveFirst: (() => void) | null = null;

    const first = queue.enqueue(async () => {
      order.push("first:start");
      await new Promise<void>((resolve) => {
        resolveFirst = resolve;
      });
      order.push("first:end");
      return "a";
    });
    const second = queue.enqueue(async () => {
      order.push("second:start");
      return "b";
    });

    await flush();
    expect(order).toEqual(["first:start"]);
    expect(queue.pendingCount()).toBe(1);

    resolveFirst!();
    expect(await first).toBe("a");
    expect(await second).toBe("b");
    expect(order).toEqual(["first:start", "first:end", "second:start"]);
    expect(queue.pendingCount()).toBe(0);
  });

  it("任务结果原样透传给调用方", async () => {
    const queue = createMemoryGenerationQueue();
    const value = await queue.enqueue(async () => ({ ok: true, n: 42 }));
    expect(value).toEqual({ ok: true, n: 42 });
  });

  it("任务异常 reject 自己的 Promise,不阻塞后续任务", async () => {
    const queue = createMemoryGenerationQueue();
    const order: string[] = [];

    const failing = queue.enqueue(async () => {
      order.push("failing");
      throw new Error("boom");
    });
    const next = queue.enqueue(async () => {
      order.push("next");
      return "ok";
    });

    await expect(failing).rejects.toThrow("boom");
    expect(await next).toBe("ok");
    expect(order).toEqual(["failing", "next"]);
  });

  it("执行中追加的任务排在队尾,不并发", async () => {
    const queue = createMemoryGenerationQueue();
    let concurrent = 0;
    let maxConcurrent = 0;

    const job = () =>
      queue.enqueue(async () => {
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        await flush();
        concurrent -= 1;
      });

    await Promise.all([job(), job(), job(), job()]);
    expect(maxConcurrent).toBe(1);
  });
});
