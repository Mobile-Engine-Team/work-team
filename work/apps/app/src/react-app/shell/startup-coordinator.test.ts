import { describe, expect, test } from "bun:test";
import { StartupCoordinator } from "./startup-coordinator";

function gate() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("应用启动协调", () => {
  test("首次读取等运行时与默认准备结束，重复通知只合并下一次读取", async () => {
    const start = gate();
    const read = gate();
    const coordinator = new StartupCoordinator();
    let preparations = 0;
    let reads = 0;
    let concurrent = 0;
    let maxConcurrent = 0;
    coordinator.configure("A", async () => { preparations++; await start.promise; }, () => {});
    const operation = async () => {
      reads++;
      maxConcurrent = Math.max(maxConcurrent, ++concurrent);
      if (reads === 1) await read.promise;
      concurrent--;
    };
    const first = coordinator.requestRefresh(operation);
    coordinator.requestRefresh(operation);
    await flush();
    expect(preparations).toBe(1);
    expect(reads).toBe(0);
    start.release();
    await flush();
    for (let index = 0; index < 8; index++) coordinator.requestRefresh(operation);
    expect(reads).toBe(1);
    read.release();
    await first;
    expect(reads).toBe(2);
    expect(maxConcurrent).toBe(1);
  });

  test("旧准备晚失败不能覆盖新身份成功，也不能清新一轮的在途所有权", async () => {
    const oldStart = gate();
    const newRead = gate();
    const coordinator = new StartupCoordinator();
    const failures: unknown[] = [];
    coordinator.configure("A", async () => { await oldStart.promise; throw new Error("旧失败"); }, (error) => failures.push(error));
    const old = coordinator.requestRefresh(async () => { throw new Error("不应读取旧账号"); });
    await flush();
    coordinator.configure("B", async () => {}, (error) => failures.push(error));
    let reads = 0;
    const operation = async () => { reads++; if (reads === 1) await newRead.promise; };
    const current = coordinator.requestRefresh(operation);
    await flush();
    oldStart.release();
    await old;
    expect(coordinator.requestRefresh(operation)).toBe(current);
    expect(reads).toBe(1);
    newRead.release();
    await current;
    expect(reads).toBe(2);
    expect(failures).toEqual([]);
  });

  test("默认准备失败保留错误，通知不会悄悄重开，显式重试可恢复", async () => {
    const coordinator = new StartupCoordinator();
    let attempts = 0;
    let reads = 0;
    const failures: unknown[] = [];
    coordinator.configure("A", async () => { if (++attempts === 1) throw new Error("目录不可写"); }, (error) => failures.push(error));
    const release = coordinator.attach(async () => { reads++; });
    await coordinator.notifyConnectionChanged();
    await coordinator.notifyConnectionChanged();
    expect(attempts).toBe(1);
    expect(reads).toBe(0);
    expect(failures).toHaveLength(1);
    await coordinator.retry();
    expect(attempts).toBe(2);
    expect(reads).toBe(1);
    release();
  });

  test("路由卸载使在途票据失效，重新挂载保留已准备的运行时", async () => {
    const read = gate();
    const coordinator = new StartupCoordinator();
    let preparations = 0;
    let published = 0;
    coordinator.configure("A", async () => { preparations++; }, () => {});
    const detach = coordinator.attach(async (ticket) => {
      await read.promise;
      if (ticket.isCurrent()) published++;
    });
    await flush();
    detach();
    coordinator.attach(async (ticket) => { if (ticket.isCurrent()) published++; });
    read.release();
    await coordinator.notifyConnectionChanged();
    expect(preparations).toBe(1);
    expect(published).toBe(1);
  });
});
