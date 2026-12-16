import { afterEach, expect, test } from "bun:test";
import { createInstancePreparation, type InstanceIdlePolicy, type InstancePreparation } from "./instance-preparation.js";

const cleanups: InstancePreparation[] = [];
afterEach(async () => { for (const item of cleanups.splice(0)) await item.dispose(); });
const target = { connectionId: "http://localhost:9999", authHeader: null, directory: "/tasks/a" };
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
function gate() {
  let resolve = () => {};
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function fixture(overrides: Partial<InstanceIdlePolicy> = {}) {
  let now = 0, generation = 1, initialized = 0, inspections = 0, released = 0;
  const preparation = createInstancePreparation({
    now: () => now, engineGeneration: () => generation, realpath: async directory => directory,
    initialize: async () => { initialized++; },
    idle: { idleMs: 100, intervalMs: 60_000, isEligible: () => true,
      isIdle: async () => { inspections++; return true; }, dispose: async () => { released++; }, ...overrides },
  });
  cleanups.push(preparation);
  const acquire = () => preparation.acquire(target, { priority: "execution" });
  const warm = async () => { const lease = await acquire(); await lease.ready; lease.release(); };
  return { preparation, acquire, warm, clock: (value: number) => { now = value; },
    restart: () => { generation++; }, counts: () => ({ initialized, inspections, released }) };
}

test("真实使用结束后的空闲期限才回收，释放后下一次使用重新初始化", async () => {
  const f = fixture(); await f.warm(); f.clock(99); await f.preparation.reclaimIdle();
  expect(f.counts().released).toBe(0);
  f.clock(100); await f.preparation.reclaimIdle();
  expect(f.counts()).toEqual({ initialized: 1, inspections: 1, released: 1 });
  expect(f.preparation.getSnapshot()).toEqual([]);
  expect(await f.preparation.liveDirectories([target.directory])).toEqual(new Set());
  expect(f.preparation.getDiagnostics().counts.idleDisposed).toBe(1);
  await f.warm(); expect(f.counts().initialized).toBe(2);
});

test("租约和内部请求在途时不探测；普通请求结束重置空闲期限", async () => {
  const f = fixture(); const lease = await f.acquire(); await lease.ready;
  f.clock(100); await f.preparation.reclaimIdle(); expect(f.counts().inspections).toBe(0);
  lease.release(); f.clock(200);
  const pending = gate(), entered = gate();
  const request = f.preparation.runRequest(target, async () => { entered.resolve(); await pending.promise; });
  await entered.promise; await f.preparation.reclaimIdle(); expect(f.counts().inspections).toBe(0);
  pending.resolve(); await request; await f.preparation.reclaimIdle(); expect(f.counts().inspections).toBe(0);
  f.clock(300); await f.preparation.reclaimIdle(); expect(f.counts().released).toBe(1);
});

test("观察不续期，排队中的旧观察不会在回收后冷启目录", async () => {
  const barrier = gate(), entered = gate();
  const f = fixture({ isIdle: async () => { entered.resolve(); await barrier.promise; return true; } });
  await f.warm(); f.clock(100);
  await f.preparation.runRequest(target, async () => true, { onlyLive: true, touch: false });
  const sweep = f.preparation.reclaimIdle(); await entered.promise;
  let sends = 0;
  const observe = f.preparation.runRequest(target, async () => ++sends, { onlyLive: true, touch: false });
  barrier.resolve(); await sweep;
  expect(await observe).toBeUndefined(); expect(sends).toBe(0); expect(f.counts().released).toBe(1);
});

test("回收与新发送互斥，同一轮扫描单飞", async () => {
  const barrier = gate(), entered = gate();
  const f = fixture({ dispose: async () => { entered.resolve(); await barrier.promise; } });
  await f.warm(); f.clock(100);
  const sweep = f.preparation.reclaimIdle(); expect(f.preparation.reclaimIdle()).toBe(sweep);
  await entered.promise; let admitted = false;
  const request = f.acquire().then(async lease => { await lease.ready; admitted = true; lease.release(); });
  await tick(); expect(admitted).toBe(false);
  barrier.resolve(); await Promise.all([sweep, request]);
  expect(admitted).toBe(true); expect(f.counts().initialized).toBe(2);
});

test.each(["busy", "unknown", "ineligible", "uncoordinated"])("%s 保留实例且不发送释放", async reason => {
  const f = fixture({ isEligible: () => reason !== "ineligible", isIdle: async () => {
    if (reason === "unknown") throw new Error("无法读取状态");
    return reason !== "busy";
  } });
  await f.warm(); f.clock(100);
  if (reason === "uncoordinated") f.preparation.noteEngineContact(target.directory);
  await f.preparation.reclaimIdle();
  expect(f.counts().released).toBe(0); expect(f.preparation.getSnapshot()).toHaveLength(1);
});

test("释放确认失败保留事实并停用自动释放，避免冷启再销毁", async () => {
  let calls = 0;
  const f = fixture({ dispose: async () => { calls++; throw new Error("确认丢失"); } });
  await f.warm(); f.clock(100); await f.preparation.reclaimIdle();
  f.clock(1000); await f.preparation.reclaimIdle();
  expect(calls).toBe(1); expect(f.preparation.getSnapshot()[0]).toMatchObject({ state: "ready", idleReleaseUncertain: true });
});

test.each(["generation", "shutdown"])("检查期间 %s 不得继续释放，旧事实最终清除", async mode => {
  const barrier = gate(), entered = gate();
  const f = fixture({ isIdle: async () => { entered.resolve(); await barrier.promise; return true; } });
  await f.warm(); f.clock(100); const sweep = f.preparation.reclaimIdle(); await entered.promise;
  const shutdown = mode === "shutdown" ? f.preparation.dispose() : undefined;
  if (mode === "generation") f.restart();
  barrier.resolve(); await sweep; await shutdown;
  await f.preparation.reclaimIdle();
  expect(f.counts().released).toBe(0); expect(f.preparation.getSnapshot()).toEqual([]);
});

test("三个并发显式重载仍逐个进入，不因共享前驱同时释放", async () => {
  const f = fixture(); await f.warm(); const barrier = gate(), entered = gate();
  let active = 0, peak = 0;
  const work = async () => { active++; peak = Math.max(peak, active); entered.resolve(); await barrier.promise; await tick(); active--; };
  const first = f.preparation.runReload(target, work); await entered.promise;
  const rest = [f.preparation.runReload(target, work), f.preparation.runReload(target, work)];
  barrier.resolve(); await Promise.all([first, ...rest]); expect(peak).toBe(1);
});

test("等待释放门期间取消的内部请求不能在之后补发", async () => {
  const f = fixture(); await f.warm(); const barrier = gate(), entered = gate();
  const release = f.preparation.runReload(target, async () => { entered.resolve(); await barrier.promise; });
  await entered.promise;
  const controller = new AbortController(); let sent = false;
  const request = f.preparation.runRequest(target, async () => { sent = true; }, { signal: controller.signal });
  controller.abort(); await expect(request).rejects.toThrow();
  barrier.resolve(); await release; expect(sent).toBe(false);
});

test("取消排队释放不能移走仍在进行的前驱屏障", async () => {
  const f = fixture(); await f.warm(); const barrier = gate(), entered = gate();
  const first = f.preparation.runReload(target, async () => { entered.resolve(); await barrier.promise; });
  await entered.promise;
  const controller = new AbortController(); let released = false, admitted = false;
  const second = f.preparation.runReload(target, async () => { released = true; }, { signal: controller.signal });
  await tick(); controller.abort(); await expect(second).rejects.toThrow();
  const request = f.acquire().then(async lease => { await lease.ready; admitted = true; lease.release(); });
  await tick(); expect(admitted).toBe(false); expect(released).toBe(false);
  barrier.resolve(); await first; await request; expect(admitted).toBe(true); expect(released).toBe(false);
});

test("销毁期间初始化收尾后不能再执行排队释放", async () => {
  const started = gate(); let released = false;
  const preparation = createInstancePreparation({
    engineGeneration: () => 1, realpath: async value => value,
    initialize: async (_target, signal) => { started.resolve(); await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true })); },
  });
  cleanups.push(preparation);
  const lease = await preparation.acquire(target, { priority: "execution" });
  const failedReady = lease.ready.catch(error => error);
  await started.promise;
  const release = preparation.runReload(target, async () => { released = true; });
  const failedRelease = release.catch(error => error);
  await tick(); await preparation.dispose();
  expect(await failedReady).toBeInstanceOf(Error); expect(await failedRelease).toBeInstanceOf(Error);
  expect(released).toBe(false);
});
