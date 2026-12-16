/**
 * RetryScheduler 的 fake-timer 单测。
 *
 * 锁的是「陈旧重试定时器在重连成功后仍触发 → 健康连接之上再起一条 SSE 流 →
 * 事件应用两次」这一类回归(25be4ab8a)。原先这套时序埋在 startSync 闭包里,
 * 无法从测试口注入,只能靠人工验证。
 */
import { describe, expect, test } from "bun:test";

import { RetryScheduler } from "../src/react-app/domains/session/sync/retry-scheduler";

/** 极简 fake timer:手动推进时间并触发到期回调。 */
function makeFakeClock(start = 1_000) {
  let current = start;
  let seq = 0;
  const timers = new Map<number, { at: number; handler: () => void }>();
  return {
    now: () => current,
    setTimeout: ((handler: () => void, delay: number) => {
      const id = ++seq;
      timers.set(id, { at: current + delay, handler });
      return id as unknown as ReturnType<typeof setTimeout>;
    }),
    clearTimeout: ((handle: ReturnType<typeof setTimeout>) => {
      timers.delete(handle as unknown as number);
    }),
    /** 推进到指定时刻并触发所有到期回调。 */
    advance(ms: number) {
      current += ms;
      for (const [id, timer] of Array.from(timers)) {
        if (timer.at <= current) {
          timers.delete(id);
          timer.handler();
        }
      }
    },
    get活跃数() {
      return timers.size;
    },
  };
}

function makeScheduler() {
  const clock = makeFakeClock();
  const scheduler = new RetryScheduler({
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
  });
  return { clock, scheduler };
}

describe("RetryScheduler", () => {
  test("到期触发一次重试", () => {
    const { clock, scheduler } = makeScheduler();
    let fired = 0;
    scheduler.schedule(500, () => { fired += 1; });
    expect(scheduler.pending).toBe(true);
    expect(scheduler.nextRetryAt).toBe(1_500);

    clock.advance(499);
    expect(fired).toBe(0);
    clock.advance(1);
    expect(fired).toBe(1);
  });

  test("已有待触发定时器时 schedule 直接跳过(多信号不重排)", () => {
    const { clock, scheduler } = makeScheduler();
    let fired = 0;
    scheduler.schedule(500, () => { fired += 1; });
    scheduler.schedule(10, () => { fired += 100; });

    clock.advance(500);
    // 只应触发首次排期,第二次被跳过。
    expect(fired).toBe(1);
  });

  test("clearOnConnected 之后陈旧回调不得触发(令牌作废)", () => {
    const { clock, scheduler } = makeScheduler();
    let fired = 0;
    scheduler.schedule(500, () => { fired += 1; });
    scheduler.clearOnConnected();
    expect(scheduler.pending).toBe(false);
    expect(scheduler.nextRetryAt).toBeNull();

    clock.advance(1_000);
    expect(fired).toBe(0);
  });

  test("clearOnConnected 在无定时器时也会 bump 令牌", () => {
    const { clock, scheduler } = makeScheduler();
    let fired = 0;
    // 先排一次并让它「正在触发」——用 advance 触发后回调已执行完毕,
    // 这里模拟的是「没有活跃定时器但仍需作废令牌」的场景。
    scheduler.schedule(100, () => { fired += 1; });
    clock.advance(100);
    expect(fired).toBe(1);

    scheduler.clearOnConnected();
    // 再排一次,确认令牌递增没有破坏后续排期。
    scheduler.schedule(100, () => { fired += 1; });
    clock.advance(100);
    expect(fired).toBe(2);
  });

  test("cancelKeepingDeadline 清定时器但保留 nextRetryAt", () => {
    const { clock, scheduler } = makeScheduler();
    let fired = 0;
    scheduler.schedule(500, () => { fired += 1; });
    const deadline = scheduler.nextRetryAt;

    scheduler.cancelKeepingDeadline();
    expect(scheduler.pending).toBe(false);
    // 与原 retryNow 一致:nextRetryAt 不清空。
    expect(scheduler.nextRetryAt).toBe(deadline);

    clock.advance(1_000);
    expect(fired).toBe(0);
  });

  test("consumeForFire 把排期归零", () => {
    const { scheduler } = makeScheduler();
    scheduler.schedule(500, () => {});
    scheduler.consumeForFire();
    expect(scheduler.pending).toBe(false);
    expect(scheduler.nextRetryAt).toBeNull();
  });

  test("takeIfDue:未到期返回 false 且保留原排期", () => {
    const { clock, scheduler } = makeScheduler();
    let fired = 0;
    scheduler.schedule(500, () => { fired += 1; });

    clock.advance(100);
    expect(scheduler.takeIfDue()).toBe(false);
    expect(scheduler.pending).toBe(true);

    // 原排期仍会按时触发。
    clock.advance(400);
    expect(fired).toBe(1);
  });

  test("takeIfDue:已到期返回 true 并作废定时器", () => {
    const { clock, scheduler } = makeScheduler();
    let fired = 0;
    scheduler.schedule(500, () => { fired += 1; });

    // 时间已过但回调尚未被调度执行(模拟窗口后台化后恢复前台)。
    clock.advance(0);
    (scheduler as unknown as { nextAt: number }).nextAt = 900; // 已过期
    expect(scheduler.takeIfDue()).toBe(true);
    expect(scheduler.pending).toBe(false);

    clock.advance(1_000);
    // 定时器已被作废,不得再触发。
    expect(fired).toBe(0);
  });

  test("takeIfDue:无定时器时返回 false", () => {
    const { scheduler } = makeScheduler();
    expect(scheduler.takeIfDue()).toBe(false);
  });

  test("dispose 后陈旧回调不触发", () => {
    const { clock, scheduler } = makeScheduler();
    let fired = 0;
    scheduler.schedule(500, () => { fired += 1; });
    scheduler.dispose();
    clock.advance(1_000);
    expect(fired).toBe(0);
  });
});
