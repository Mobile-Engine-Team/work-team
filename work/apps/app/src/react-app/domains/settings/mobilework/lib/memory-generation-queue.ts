/**
 * 对话记忆生成的串行执行队列。
 *
 * 背景:一次完整生成 = 一次 LLM 调用 + 写回记忆文档(scoped store,last-write-wins)。
 * 触发源有两个 —— 自动生成(memory-autogen-scheduler,会话结束静默期后)与手动
 * 「从最近对话更新」(MemoryPage)。调度器只串行化自动路径,手动路径若直入,仍可能
 * 与一次进行中的自动生成并发写同一文档。两条路径统一经此队列提交后,同一时刻
 * 只有一个生成在执行,FIFO;单个任务失败仅 reject 自己的 Promise,不阻塞后续。
 *
 * 本模块是全局单例(enqueueMemoryGeneration),与 scheduler 的组合关系:
 * scheduler 串行 → 其 run 再提交到本队列 → 手动任务与自动任务在同一根队列上排布。
 */

import { captureIdentityGuard } from "@/app/lib/execution-identity";

export type MemoryGenerationQueue = {
  /** 提交一个生成任务,返回的 Promise 随任务完成而 settle(结果/异常原样透传)。 */
  enqueue: <T>(job: () => Promise<T>) => Promise<T>;
  /** 尚在排队(不含执行中)的任务数;测试与排查用。 */
  pendingCount: () => number;
};

export function createMemoryGenerationQueue(): MemoryGenerationQueue {
  type Job = {
    /** 包装后的任务:内部 resolve 调用方 Promise,只可能以异常失败。 */
    run: () => Promise<void>;
    reject: (error: unknown) => void;
  };
  const jobs: Job[] = [];
  let draining = false;

  const drain = async () => {
    if (draining) return;
    draining = true;
    try {
      while (jobs.length > 0) {
        const job = jobs.shift() as Job;
        try {
          await job.run();
        } catch (error) {
          job.reject(error);
        }
      }
    } finally {
      draining = false;
    }
  };

  return {
    enqueue<T>(job: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        jobs.push({
          run: async () => {
            resolve(await job());
          },
          reject,
        });
        void drain();
      });
    },
    pendingCount: () => jobs.length,
  };
}

/** 全局共享实例:自动生成与手动生成都经此提交。 */
const sharedQueue = createMemoryGenerationQueue();

export function enqueueMemoryGeneration<T>(job: () => Promise<T>): Promise<T> {
  const assertCurrent = captureIdentityGuard();
  return sharedQueue.enqueue(async () => {
    assertCurrent();
    const result = await job();
    assertCurrent();
    return result;
  });
}
