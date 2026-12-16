import { expect, test } from "bun:test";
import { ConfigurationReloadCoordinator } from "./configuration-reload.js";

test("发布确认合并跨工作区版本，但不吞掉释放期间的新写入", async () => {
  let revision = "v1";
  const coordinator = new ConfigurationReloadCoordinator({
    revision: async () => revision,
    release: async id => { revision = "v2"; return [id]; },
  });
  const released = await coordinator.release(["a", "b"], true);
  released.complete?.();
  expect(await coordinator.isApplied("a")).toBe(false);
  const next = await coordinator.release(["a", "b"], true);
  expect(await coordinator.isApplied("a")).toBe(false);
  next.complete?.();
  expect(await coordinator.isApplied("a")).toBe(true);
  expect(await coordinator.isApplied("b")).toBe(true);
});

test("未完成的发布与释放失败都撤销旧版本确认", async () => {
  let fail = false;
  const coordinator = new ConfigurationReloadCoordinator({
    revision: async () => "same",
    release: async id => { if (fail) throw new Error("dispose failed"); return [id]; },
  });
  (await coordinator.release(["a"], true)).complete?.();
  expect(await coordinator.isApplied("a")).toBe(true);
  await coordinator.release(["a"], true);
  expect(await coordinator.isApplied("a")).toBe(false);
  fail = true;
  await expect(coordinator.release(["a"], true)).rejects.toThrow("dispose failed");
  expect(await coordinator.isApplied("a")).toBe(false);
});

test("允许部分释放失败的恢复请求不能确认配置已全部生效", async () => {
  const coordinator = new ConfigurationReloadCoordinator({ revision: async () => "v1", release: async () => ["a"] });
  (await coordinator.release(["a"], false)).complete?.();
  expect(await coordinator.isApplied("a")).toBe(false);
});

test("普通查询保持并行，重载等待已受理查询，后到查询等重载完成", async () => {
  const coordinator = new ConfigurationReloadCoordinator({ revision: async () => "v1", release: async () => [] });
  const events: string[] = [];
  let finishRead = () => {};
  const readBarrier = new Promise<void>(resolve => { finishRead = resolve; });
  const first = coordinator.read(async () => { events.push("read-a"); await readBarrier; events.push("read-a-done"); });
  await coordinator.read(async () => { events.push("read-b"); });
  const reload = coordinator.coordinate(async () => { events.push("reload"); });
  const last = coordinator.read(async () => { events.push("read-c"); });
  expect(events).toEqual(["read-a", "read-b"]);
  finishRead();
  await Promise.all([first, reload, last]);
  expect(events).toEqual(["read-a", "read-b", "read-a-done", "reload", "read-c"]);
});

test("事务内的引擎状态检查不等待自己，事务结束后不泄漏旁路资格", async () => {
  const coordinator = new ConfigurationReloadCoordinator({ revision: async () => "v1", release: async () => [] });
  const events: string[] = [];
  let triggerLateRead = () => {};
  const late = new Promise<void>(resolve => { triggerLateRead = resolve; });
  let lateRead: Promise<void> | undefined;
  await coordinator.coordinate(async () => {
    await coordinator.read(async () => { events.push("inside"); });
    lateRead = late.then(() => coordinator.read(async () => { events.push("late"); }));
  });
  let finishReload = () => {};
  const barrier = new Promise<void>(resolve => { finishReload = resolve; });
  let started = () => {};
  const reached = new Promise<void>(resolve => { started = resolve; });
  const next = coordinator.coordinate(async () => { started(); await barrier; events.push("reload"); });
  await reached;
  triggerLateRead();
  await Promise.resolve();
  expect(events).toEqual(["inside"]);
  finishReload();
  await next;
  await lateRead;
  expect(events).toEqual(["inside", "reload", "late"]);
});

test("已受理查询的异步子查询可完成，不与等待它的重载互锁", async () => {
  const coordinator = new ConfigurationReloadCoordinator({ revision: async () => "v1", release: async () => [] });
  let resume = () => {};
  const barrier = new Promise<void>(resolve => { resume = resolve; });
  let started = () => {};
  const reached = new Promise<void>(resolve => { started = resolve; });
  const events: string[] = [];
  const read = coordinator.read(async () => {
    started();
    await barrier;
    await coordinator.read(async () => { events.push("nested"); });
  });
  await reached;
  const reload = coordinator.coordinate(async () => { events.push("reload"); });
  resume();
  await Promise.all([read, reload]);
  expect(events).toEqual(["nested", "reload"]);
});
