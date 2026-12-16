import { describe, expect, test } from "bun:test";

import { createInstancePreparation, describeError, type InstancePreparationTarget, type PreparedInstanceTarget } from "./instance-preparation.js";

/**
 * 单用户形态的实例准备协调器：同一连接 + 引擎代次 + 目录单飞、总并发与后台并发有界、
 * 执行优先于后台、取消不误伤同键其他使用者、初始化失败不自动重试（后台）、引擎代次
 * 变化即作废旧实例事实。
 */

type InitializeCall = { target: PreparedInstanceTarget; signal: AbortSignal; settled: boolean };

function setup(options?: { maxConcurrent?: number; maxBackground?: number; realpath?: (directory: string) => Promise<string>; now?: () => number }) {
  let generation = 1;
  const calls: InitializeCall[] = [];
  const pending: Array<{ call: InitializeCall; resolve(): void; reject(error: unknown): void }> = [];
  const preparation = createInstancePreparation({
    engineGeneration: () => generation,
    realpath: options?.realpath ?? (async (directory) => directory),
    initialize: (target, signal) =>
      new Promise<void>((resolve, reject) => {
        const call: InitializeCall = { target, signal, settled: false };
        calls.push(call);
        const finish = (settle: () => void) => {
          if (call.settled) return;
          call.settled = true;
          settle();
        };
        signal.addEventListener("abort", () => finish(() => reject(Object.assign(new Error("实例准备已取消"), { code: "instance_preparation_cancelled" }))), { once: true });
        pending.push({ call, resolve: () => finish(resolve), reject: (error) => finish(() => reject(error)) });
      }),
    ...(options?.maxConcurrent !== undefined ? { maxConcurrent: options.maxConcurrent } : {}),
    ...(options?.maxBackground !== undefined ? { maxBackground: options.maxBackground } : {}),
    ...(options?.now !== undefined ? { now: options.now } : {}),
  });
  return { preparation, calls, pending, setGeneration: (value: number) => { generation = value; } };
}

const target = (directory: string, connectionId = "http://127.0.0.1:9999"): InstancePreparationTarget => ({ connectionId, authHeader: null, directory });

test("排队工作区失效不发初始化，同目录的有效使用者仍能继续", async () => {
  const f = setup({ maxConcurrent: 1 });
  const blocking = await f.preparation.acquire(target("/blocking"), { priority: "execution" });
  let oldCurrent = true;
  const old = await f.preparation.acquire(target("/shared"), { priority: "execution", assertCurrent: () => {
    if (!oldCurrent) throw new Error("原工作区已删除");
  } });
  const rejected = old.ready.catch((error: unknown) => error);
  const valid = await f.preparation.acquire(target("/shared"), { priority: "execution" });
  oldCurrent = false;
  f.pending[0].resolve();
  await blocking.ready;
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(await rejected).toBeInstanceOf(Error);
  expect(f.calls).toHaveLength(2);
  expect(f.calls[1].target.directory).toBe("/shared");
  f.pending[1].resolve();
  await valid.ready;
  expect(() => old.assertCurrent()).toThrow("原工作区已删除");
  valid.assertCurrent();
  old.release(); valid.release(); blocking.release();
  await f.preparation.dispose();
});

test("队列内唯一使用者被撤销后，不再为旧目录初始化实例", async () => {
  const f = setup({ maxConcurrent: 1 });
  const blocking = await f.preparation.acquire(target("/blocking"), { priority: "execution" });
  let current = true;
  const old = await f.preparation.acquire(target("/deleted"), { priority: "execution", assertCurrent: () => {
    if (!current) throw new Error("工作区已删除");
  } });
  const rejected = old.ready.catch((error: unknown) => error);
  current = false;
  f.pending[0].resolve();
  await blocking.ready;
  expect(await rejected).toBeInstanceOf(Error);
  expect(f.calls).toHaveLength(1);
  expect(f.preparation.getDiagnostics().engineRequests.path).toBe(1);
  old.release(); blocking.release();
  await f.preparation.dispose();
});
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
/** 轮询等待受控时序下的条件成立（并发释放这类「必须等到两个 work 同时在飞」的断言）。 */
async function waitFor(predicate: () => boolean) {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if (predicate()) return;
    await flush();
  }
  throw new Error("等待条件超时");
}

describe("createInstancePreparation", () => {
  test("同一目录并发受理合并为一次初始化（单飞）", async () => {
    const f = setup();
    const first = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    const second = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    expect(f.calls.length).toBe(1);
    f.pending[0].resolve();
    expect(await first.ready).toBe("/ws/a");
    expect(await second.ready).toBe("/ws/a");
    first.release();
    second.release();
    await f.preparation.dispose();
  });

  test("已就绪的目录再次受理不再调用引擎", async () => {
    const f = setup();
    const first = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    f.pending[0].resolve();
    await first.ready;
    first.release();
    const second = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    expect(f.calls.length).toBe(1);
    expect(await second.ready).toBe("/ws/a");
    second.release();
    await f.preparation.dispose();
  });

  test("总并发上限 2、后台并发上限 1，且执行候选优先于后台", async () => {
    const f = setup({ maxConcurrent: 2, maxBackground: 1 });
    const background = await f.preparation.acquire(target("/ws/bg"), { priority: "background" });
    const background2 = await f.preparation.acquire(target("/ws/bg2"), { priority: "background" });
    const execution = await f.preparation.acquire(target("/ws/ex"), { priority: "execution" });
    await flush();
    // 后台先入队占 1 个名额；执行候选优先补上第二个名额；第二个后台必须等。
    expect(f.calls.map((call) => call.target.directory)).toEqual(["/ws/bg", "/ws/ex"]);
    f.pending[0].resolve();
    await background.ready;
    background.release();
    await flush();
    expect(f.calls.map((call) => call.target.directory)).toEqual(["/ws/bg", "/ws/ex", "/ws/bg2"]);
    f.pending[1].resolve();
    f.pending[2].resolve();
    await execution.ready;
    await background2.ready;
    execution.release();
    background2.release();
    await f.preparation.dispose();
  });

  test("同一个调用者释放自己的租约不影响同键其他使用者", async () => {
    const f = setup();
    const first = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    const second = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    first.release();
    await expect(first.ready).rejects.toMatchObject({ code: "instance_preparation_cancelled" });
    f.pending[0].resolve();
    expect(await second.ready).toBe("/ws/a");
    second.release();
    await f.preparation.dispose();
  });

  test("最后一个使用者离开：共享初始化被取消（stale），不误报完成", async () => {
    const f = setup();
    const lease = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    lease.release();
    await expect(lease.ready).rejects.toMatchObject({ code: "instance_preparation_cancelled" });
    await flush();
    expect(f.calls[0].signal.aborted).toBe(true);
    await f.preparation.dispose();
  });

  test("初始化失败保存失败事实：后台候选不重试，新的执行受理可重试", async () => {
    const f = setup();
    const failing = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    f.pending[0].reject(new Error("引擎炸了"));
    await expect(failing.ready).rejects.toThrow("引擎炸了");
    failing.release();
    await flush();

    await expect(f.preparation.acquire(target("/ws/a"), { priority: "background" })).rejects.toThrow("引擎炸了");
    expect(f.calls.length).toBe(1);

    const retry = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    expect(f.calls.length).toBe(2);
    f.pending[1].resolve();
    expect(await retry.ready).toBe("/ws/a");
    retry.release();
    await f.preparation.dispose();
  });

  test("引擎代次变化即作废旧实例事实，并重新初始化", async () => {
    const f = setup();
    const first = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    f.pending[0].resolve();
    await first.ready;
    first.release();

    f.setGeneration(2);
    const second = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    expect(f.calls.length).toBe(2);
    expect(f.preparation.getSnapshot().map((entry) => entry.engineGeneration)).toEqual([2]);
    f.pending[1].resolve();
    expect(await second.ready).toBe("/ws/a");
    second.release();
    await f.preparation.dispose();
  });

  test("不同连接标识不共享实例事实", async () => {
    const f = setup();
    const first = await f.preparation.acquire(target("/ws/a", "http://engine-a:1"), { priority: "execution" });
    const second = await f.preparation.acquire(target("/ws/a", "http://engine-b:1"), { priority: "execution" });
    await flush();
    expect(f.calls.length).toBe(2);
    f.pending[0].resolve();
    f.pending[1].resolve();
    await first.ready;
    await second.ready;
    first.release();
    second.release();
    await f.preparation.dispose();
  });

  test("assertCurrent 在释放后、代次变化后失效", async () => {
    const f = setup();
    const lease = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    f.pending[0].resolve();
    await lease.ready;
    lease.assertCurrent();
    f.setGeneration(7);
    expect(() => lease.assertCurrent()).toThrow();
    lease.release();
    await f.preparation.dispose();
  });

  test("realpath 失败时回退到规范化原路径，不新增失败面", async () => {
    const f = setup({ realpath: async () => { throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); } });
    const lease = await f.preparation.acquire(target("/ws/new-dir/"), { priority: "execution" });
    await flush();
    expect(f.calls[0].target.directory).toBe("/ws/new-dir");
    f.pending[0].resolve();
    expect(await lease.ready).toBe("/ws/new-dir");
    lease.release();
    await f.preparation.dispose();
  });

  test("非法目标立即拒绝，不调用引擎", async () => {
    const f = setup();
    await expect(f.preparation.acquire(target("relative/dir"), { priority: "execution" })).rejects.toMatchObject({
      code: "instance_preparation_target_invalid",
    });
    await expect(f.preparation.acquire({ connectionId: "  ", authHeader: null, directory: "/ws/a" }, { priority: "execution" })).rejects.toMatchObject({
      code: "instance_preparation_target_invalid",
    });
    await expect(f.preparation.acquire(target("/ws/a"), { priority: "nonsense" as "execution" })).rejects.toMatchObject({
      code: "instance_preparation_target_invalid",
    });
    expect(f.calls).toEqual([]);
    await f.preparation.dispose();
  });

  test("dispose 封闭新入口并等在途初始化收尾", async () => {
    const f = setup();
    const lease = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    const disposing = f.preparation.dispose();
    await expect(lease.ready).rejects.toMatchObject({ code: "instance_preparation_cancelled" });
    await disposing;
    expect(f.calls[0].signal.aborted).toBe(true);
    await expect(f.preparation.acquire(target("/ws/b"), { priority: "execution" })).rejects.toMatchObject({
      code: "instance_preparation_cancelled",
    });
    expect(f.preparation.getSnapshot()).toEqual([]);
  });
});

describe("runReload（初始化与释放互斥）", () => {
  test("等该目录正在进行的初始化收尾后才释放", async () => {
    const f = setup();
    const lease = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    const order: string[] = [];
    const reload = f.preparation.runReload(target("/ws/a"), async () => { order.push("dispose"); });
    await flush();
    expect(order).toEqual([]);
    f.pending[0].resolve();
    await lease.ready;
    await reload;
    expect(order).toEqual(["dispose"]);
    lease.release();
    await f.preparation.dispose();
  });

  test("重载期间的新受理在门外等待，重载结束后重新初始化（不复用旧实例事实）", async () => {
    const f = setup();
    const first = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    f.pending[0].resolve();
    await first.ready;
    first.release();

    let releaseWork = () => {};
    const workGate = new Promise<void>((resolve) => { releaseWork = resolve; });
    const reload = f.preparation.runReload(target("/ws/a"), async () => { await workGate; });
    await flush();

    const pendingLease = f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    // 门禁内：既不返回旧 ready，也不发起新的初始化。
    expect(f.calls.length).toBe(1);

    releaseWork();
    await reload;
    const second = await pendingLease;
    await flush();
    expect(f.calls.length).toBe(2);
    f.pending[1].resolve();
    expect(await second.ready).toBe("/ws/a");
    second.release();
    await f.preparation.dispose();
  });

  test("协调器明确知道该目录从未请求过引擎时跳过释放（不发会唤醒冷目录的 dispose）", async () => {
    // 名额被占满 → 目标候选仍在排队（协调器知道它，但从未向引擎发过请求）→ 应跳过释放。
    const f = setup({ maxConcurrent: 1, maxBackground: 1 });
    const busy = await f.preparation.acquire(target("/ws/busy"), { priority: "execution" });
    await flush();
    expect(f.calls.length).toBe(1);
    const queued = await f.preparation.acquire(target("/ws/cold"), { priority: "execution" });
    await flush();
    expect(f.calls.length).toBe(1);

    let called = false;
    const result = await f.preparation.runReload(target("/ws/cold"), async () => { called = true; });
    expect(result.disposed).toBe(false);
    expect(called).toBe(false);

    f.pending[0].resolve();
    await busy.ready;
    busy.release();
    await expect(queued.ready).rejects.toMatchObject({ code: "instance_preparation_cancelled" });
    await f.preparation.dispose();
  });

  test("协调器不认识的目标照旧释放（内部引擎客户端建立的实例不能被跳过）", async () => {
    const f = setup();
    let called = false;
    const result = await f.preparation.runReload(target("/ws/unknown"), async () => { called = true; });
    expect(result.disposed).toBe(true);
    expect(called).toBe(true);
    await f.preparation.dispose();
  });

  test("同键并发重载串行：只释放一次，后一次看到事实已删除即跳过", async () => {
    const f = setup();
    const lease = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    f.pending[0].resolve();
    await lease.ready;
    lease.release();

    const order: string[] = [];
    let releaseFirst = () => {};
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const first = f.preparation.runReload(target("/ws/a"), async () => { order.push("first-start"); await gate; order.push("first-end"); });
    await flush();
    const second = f.preparation.runReload(target("/ws/a"), async () => { order.push("second"); });
    await flush();
    // 第二次重载在门禁外等待，不会与第一次并发释放。
    expect(order).toEqual(["first-start"]);
    releaseFirst();
    expect(await first).toEqual({ disposed: true });
    // 第一次成功释放后协调器删掉了该目录的 ready 事实 → 第二次变成「不认识的目标」，
    // 按旧行为照旧释放（单测里没有 touched 集合，所以不会像生产那样被 unmark 过滤掉）。
    expect(await second).toEqual({ disposed: true });
    expect(order).toEqual(["first-start", "first-end", "second"]);
    await f.preparation.dispose();
  });

  test("释放失败：错误上抛、门禁释放、旧实例事实保留", async () => {
    const f = setup();
    const lease = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    f.pending[0].resolve();
    await lease.ready;
    lease.release();

    await expect(f.preparation.runReload(target("/ws/a"), async () => { throw new Error("dispose 炸了"); })).rejects.toThrow("dispose 炸了");
    // 实例可能仍存活：保留 ready 事实，后续受理不重新初始化（与引入协调器前的行为一致）。
    const after = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    expect(f.calls.length).toBe(1);
    expect(await after.ready).toBe("/ws/a");
    after.release();
    await f.preparation.dispose();
  });
});

describe("getDiagnostics（验收与排障快照）", () => {
  test("计数只反映已发生的决策，dispose 后代次为 null", async () => {
    const f = setup();
    expect(f.preparation.getDiagnostics()).toMatchObject({
      engineGeneration: 1,
      maxConcurrent: 2,
      maxBackground: 1,
      counts: { initialized: 0, failed: 0, disposed: 0, skippedDispose: 0, entries: 0, warming: 0 },
    });

    const lease = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    expect(f.preparation.getDiagnostics().counts.warming).toBe(1);
    f.pending[0].resolve();
    await lease.ready;
    lease.release();
    // warming 统计在飞的初始化 IO：ready 先 settle，运行的 finally 还要一个微任务才扣减。
    await flush();
    expect(f.preparation.getDiagnostics()).toMatchObject({ counts: { initialized: 1, entries: 1, warming: 0 } });
    expect(f.preparation.getDiagnostics().entries[0]).toMatchObject({ directory: "/ws/a", state: "ready", attempted: true });

    f.setGeneration(5);
    expect(f.preparation.getDiagnostics().engineGeneration).toBe(5);
    await f.preparation.dispose();
    expect(f.preparation.getDiagnostics()).toMatchObject({ engineGeneration: null, counts: { entries: 0 } });
  });

  test("释放与跳过释放分别计数", async () => {
    const f = setup({ maxConcurrent: 1, maxBackground: 1 });
    const busy = await f.preparation.acquire(target("/ws/busy"), { priority: "execution" });
    await flush();
    const queued = await f.preparation.acquire(target("/ws/cold"), { priority: "execution" });
    await flush();
    await f.preparation.runReload(target("/ws/cold"), async () => { throw new Error("不该走到这里"); });
    expect(f.preparation.getDiagnostics().counts.skippedDispose).toBe(1);

    f.pending[0].resolve();
    await busy.ready;
    busy.release();
    await queued.ready.catch(() => undefined);
    const lease = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    f.pending[1].resolve();
    await lease.ready;
    lease.release();
    await f.preparation.runReload(target("/ws/a"), async () => {});
    expect(f.preparation.getDiagnostics().counts).toMatchObject({ disposed: 1, skippedDispose: 1 });
    await f.preparation.dispose();
  });
});

describe("结构化日志消息名（对齐上游 Instance preparation 口径）", () => {
  /**
   * 消息名是运维/验收的 grep 口径：上游用 `Instance preparation <动作> <结果>` 的英文命名，
   * 本分支原来只有中文的 init start/ok/failed 与 skipped 四条，**缺 dispose start/ok/failed**。
   * 本用例把四条关键路径（初始化成功 / 初始化失败 / 释放成功 / 未初始化跳过）的日志名钉住，
   * 顺带断言属性里带上了 durationMs / error / reason。
   */
  type LogRecord = { level: string; message: string; attributes: Record<string, unknown> };

  function loggedPreparation(options?: { maxConcurrent?: number }) {
    const records: LogRecord[] = [];
    const pending: Array<{ resolve(): void; reject(error: unknown): void }> = [];
    let generation = 1;
    const preparation = createInstancePreparation({
      engineGeneration: () => generation,
      realpath: async (directory) => directory,
      initialize: () =>
        new Promise<void>((resolve, reject) => {
          pending.push({
            resolve: () => resolve(),
            reject: (error) => reject(error),
          });
        }),
      log: (level, message, attributes) => {
        records.push({ level, message, attributes: attributes ?? {} });
      },
      ...(options?.maxConcurrent !== undefined ? { maxConcurrent: options.maxConcurrent } : {}),
    });
    return { preparation, pending, records };
  }

  test("初始化成功：start + ok（带 durationMs）", async () => {
    const f = loggedPreparation();
    const lease = await f.preparation.acquire(target("/ws/log-ok"), { priority: "execution" });
    await flush();
    f.pending[0].resolve();
    await lease.ready;
    lease.release();
    await f.preparation.dispose();

    const messages = f.records.map((record) => record.message);
    expect(messages).toContain("Instance preparation initialize start");
    expect(messages).toContain("Instance preparation initialize ok");
    const ok = f.records.find((record) => record.message === "Instance preparation initialize ok");
    expect(ok?.attributes.priority).toBe("execution");
    expect(typeof ok?.attributes.durationMs).toBe("number");
    // 中文消息名必须已全部退役（grep 口径统一到英文）。
    expect(messages.every((message) => !message.includes("实例准备"))).toBe(true);
  });

  test("初始化失败：warn + failed（带 error）", async () => {
    const f = loggedPreparation();
    const lease = await f.preparation.acquire(target("/ws/log-fail"), { priority: "execution" });
    await flush();
    f.pending[0].reject(new Error("boom"));
    await lease.ready.catch(() => undefined);
    await f.preparation.dispose();

    const failed = f.records.find((record) => record.message === "Instance preparation initialize failed");
    expect(failed?.level).toBe("warn");
    expect(String(failed?.attributes.error)).toContain("boom");
  });

  test("释放：dispose start + ok（带 durationMs）；排队中被取消的目录是 dispose skipped", async () => {
    const f = loggedPreparation({ maxConcurrent: 1 });
    const busy = await f.preparation.acquire(target("/ws/log-dispose"), { priority: "execution" });
    await flush();
    // 第二个目标只能排队：`attempted` 仍为 false，重载时属于「协调器知道但从未请求过引擎」。
    const queued = await f.preparation.acquire(target("/ws/log-queued"), { priority: "execution" });
    await flush();
    await f.preparation.runReload(target("/ws/log-queued"), async () => {
      throw new Error("排队未开始的目录不该真的释放");
    });

    f.pending[0].resolve();
    await busy.ready;
    busy.release();
    await f.preparation.runReload(target("/ws/log-dispose"), async () => {});
    await queued.ready.catch(() => undefined);
    await f.preparation.dispose();

    const messages = f.records.map((record) => record.message);
    expect(messages).toContain("Instance preparation dispose start");
    expect(messages).toContain("Instance preparation dispose ok");
    const ok = f.records.find((record) => record.message === "Instance preparation dispose ok");
    expect(typeof ok?.attributes.durationMs).toBe("number");
    const skipped = f.records.find((record) => record.message === "Instance preparation dispose skipped");
    expect(skipped?.attributes.reason).toBe("not_initialized");
    expect(skipped?.attributes.directory).toBe("/ws/log-queued");
  });
});

describe("计数、耗时与引擎请求埋点（counts / timing / engineRequests）", () => {
  /**
   * 埋点全部 O(1)、默认常开、不参与任何判定（不改变 acquire/runReload 的行为）。`engineRequests`
   * 的 +1 点在协调器内部**调用装配方注入回调**处（initialize / runReload 的 work）——这正是
   * 「真正发往引擎的请求」的唯一可靠边界：embedded.ts 里唯一的 dispose 是协调器自身的关闭
   * （不发引擎请求），在那里计数会恒为 0，属噪声（与不加 reloadSkippedAlreadyApplied 同理）。
   */
  test("requested 只统计被受理的请求；engineRequests 只在真正初始化/真正释放时 +1", async () => {
    const f = setup();
    expect(f.preparation.getDiagnostics().counts.requested).toBe(0);
    expect(f.preparation.getDiagnostics().engineRequests).toEqual({ path: 0, dispose: 0 });

    const first = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    const second = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    const other = await f.preparation.acquire(target("/ws/b"), { priority: "execution" });
    await flush();
    // 同键合并成一个候选，但两次受理都要计数；引擎请求按候选数（2）而不是请求数。
    expect(f.calls.length).toBe(2);
    expect(f.preparation.getDiagnostics()).toMatchObject({
      counts: { requested: 3, initialized: 0, failed: 0 },
      engineRequests: { path: 2, dispose: 0 },
    });

    // 被拒的请求（非法目标）不进入受理路径，因此不计入 requested / engineRequests。
    await expect(f.preparation.acquire(target("relative/dir"), { priority: "execution" })).rejects.toMatchObject({
      code: "instance_preparation_target_invalid",
    });
    expect(f.preparation.getDiagnostics().counts.requested).toBe(3);

    f.pending[0].resolve();
    f.pending[1].resolve();
    expect(await first.ready).toBe("/ws/a");
    expect(await second.ready).toBe("/ws/a");
    expect(await other.ready).toBe("/ws/b");
    first.release();
    second.release();
    other.release();
    await flush();
    expect(f.preparation.getDiagnostics()).toMatchObject({
      counts: { requested: 3, initialized: 2 },
      engineRequests: { path: 2, dispose: 0 },
    });
    await f.preparation.dispose();

    // 跳过释放（协调器知道但从未请求过引擎）不是一次引擎释放请求；真实释放（成功或失败）才是。
    const g = setup({ maxConcurrent: 1, maxBackground: 1 });
    const busy = await g.preparation.acquire(target("/ws/busy"), { priority: "execution" });
    await flush();
    const queued = await g.preparation.acquire(target("/ws/cold"), { priority: "execution" });
    await flush();
    expect(await g.preparation.runReload(target("/ws/cold"), async () => { throw new Error("冷目录不得释放"); })).toEqual({ disposed: false });
    g.pending[0].resolve();
    await busy.ready;
    busy.release();
    await queued.ready.catch(() => undefined);
    expect(g.preparation.getDiagnostics()).toMatchObject({
      counts: { requested: 2, skippedDispose: 1, disposed: 0, failedDispose: 0 },
      engineRequests: { path: 1, dispose: 0 },
    });

    await g.preparation.runReload(target("/ws/busy"), async () => {});
    await expect(g.preparation.runReload(target("/ws/busy"), async () => { throw new Error("dispose 炸了"); })).rejects.toThrow("dispose 炸了");
    expect(g.preparation.getDiagnostics()).toMatchObject({
      counts: { requested: 2, skippedDispose: 1, disposed: 1, failedDispose: 1 },
      // 一次成功释放 + 一次失败释放 = 两次真实发出的释放请求。
      engineRequests: { path: 1, dispose: 2 },
    });
    await g.preparation.dispose();
  });

  test("峰值：warming / queue / dispose 在受控时序下取到预期值，且只增不减", async () => {
    const f = setup({ maxConcurrent: 2, maxBackground: 1 });
    const first = await f.preparation.acquire(target("/ws/1"), { priority: "execution" });
    const second = await f.preparation.acquire(target("/ws/2"), { priority: "execution" });
    const third = await f.preparation.acquire(target("/ws/3"), { priority: "execution" });
    const fourth = await f.preparation.acquire(target("/ws/4"), { priority: "execution" });
    await flush();
    // 2 个在飞 + 2 个排队。
    expect(f.calls.map((call) => call.target.directory)).toEqual(["/ws/1", "/ws/2"]);
    expect(f.preparation.getDiagnostics().counts).toMatchObject({ warming: 2, peakWarming: 2, peakQueue: 2, peakDispose: 0 });

    // 不同键的重载并发进入 work：在飞释放数峰值 = 2（同一键才会串行）。
    let openWork = () => {};
    const gate = new Promise<void>((resolve) => { openWork = resolve; });
    const reloadA = f.preparation.runReload(target("/ws/rel-a"), async () => { await gate; });
    const reloadB = f.preparation.runReload(target("/ws/rel-b"), async () => { await gate; });
    await waitFor(() => f.preparation.getDiagnostics().counts.peakDispose === 2);
    openWork();
    expect(await reloadA).toEqual({ disposed: true });
    expect(await reloadB).toEqual({ disposed: true });

    f.pending[0].resolve();
    f.pending[1].resolve();
    await first.ready;
    await second.ready;
    await flush();
    f.pending[2].resolve();
    f.pending[3].resolve();
    await third.ready;
    await fourth.ready;
    first.release();
    second.release();
    third.release();
    fourth.release();
    await flush();
    // 峰值是历史高水位：全部结束后也不回落（当前值 warming 归零）。
    expect(f.preparation.getDiagnostics().counts).toMatchObject({
      warming: 0,
      peakWarming: 2,
      peakQueue: 2,
      peakDispose: 2,
      disposed: 2,
      initialized: 4,
    });
    await f.preparation.dispose();
  });

  test("timing：初始化/释放的最近值与最大值（max 单调不减，只统计成功路径）", async () => {
    let clock = 10_000;
    const f = setup({ now: () => clock });
    expect(f.preparation.getDiagnostics().timing).toEqual({
      lastInitMs: 0,
      maxInitMs: 0,
      lastDisposeMs: 0,
      maxDisposeMs: 0,
      sumLeaseWaitMs: 0,
      maxLeaseWaitMs: 0,
    });

    const first = await f.preparation.acquire(target("/ws/t1"), { priority: "execution" });
    await flush();
    clock += 25;
    f.pending[0].resolve();
    await first.ready;
    first.release();
    await flush();
    expect(f.preparation.getDiagnostics().timing).toMatchObject({ lastInitMs: 25, maxInitMs: 25 });

    const second = await f.preparation.acquire(target("/ws/t2"), { priority: "execution" });
    await flush();
    clock += 40;
    f.pending[1].resolve();
    await second.ready;
    second.release();
    await flush();
    expect(f.preparation.getDiagnostics().timing).toMatchObject({ lastInitMs: 40, maxInitMs: 40 });

    // 第三次更快：last 反映最近一次，max 保持历史最大（单调不减）。
    const third = await f.preparation.acquire(target("/ws/t3"), { priority: "execution" });
    await flush();
    clock += 5;
    f.pending[2].resolve();
    await third.ready;
    third.release();
    await flush();
    expect(f.preparation.getDiagnostics().timing).toMatchObject({ lastInitMs: 5, maxInitMs: 40 });

    await f.preparation.runReload(target("/ws/t1"), async () => { clock += 7; });
    expect(f.preparation.getDiagnostics().timing).toMatchObject({ lastDisposeMs: 7, maxDisposeMs: 7 });
    await f.preparation.runReload(target("/ws/t1"), async () => { clock += 3; });
    expect(f.preparation.getDiagnostics().timing).toMatchObject({ lastDisposeMs: 3, maxDisposeMs: 7 });
    await f.preparation.dispose();
  });

  test("租约等待：同键多 waiter 各自累计，严格 >1s 才计入 leaseWaitOver1s", async () => {
    let clock = 1_000;
    const f = setup({ now: () => clock });

    // 同键并发两个 waiter 等同一次初始化：各记一次等待时长。
    const first = await f.preparation.acquire(target("/ws/w"), { priority: "execution" });
    const second = await f.preparation.acquire(target("/ws/w"), { priority: "execution" });
    await flush();
    expect(f.calls.length).toBe(1);
    clock += 900;
    f.pending[0].resolve();
    expect(await first.ready).toBe("/ws/w");
    expect(await second.ready).toBe("/ws/w");
    expect(f.preparation.getDiagnostics().timing).toMatchObject({ lastInitMs: 900, sumLeaseWaitMs: 1_800, maxLeaseWaitMs: 900 });
    expect(f.preparation.getDiagnostics().counts.leaseWaitOver1s).toBe(0);
    first.release();
    second.release();

    // 边界：正好 1000ms 不计（阈值是严格大于）。
    const boundary = await f.preparation.acquire(target("/ws/w2"), { priority: "execution" });
    await flush();
    clock += 1_000;
    f.pending[1].resolve();
    await boundary.ready;
    expect(f.preparation.getDiagnostics().counts.leaseWaitOver1s).toBe(0);
    boundary.release();

    // 1.5s：两个 waiter 都超阈值。
    const slow = await f.preparation.acquire(target("/ws/w3"), { priority: "execution" });
    const slowSecond = await f.preparation.acquire(target("/ws/w3"), { priority: "execution" });
    await flush();
    clock += 1_500;
    f.pending[2].resolve();
    await slow.ready;
    await slowSecond.ready;
    const diagnostics = f.preparation.getDiagnostics();
    expect(diagnostics.counts.leaseWaitOver1s).toBe(2);
    expect(diagnostics.timing.maxLeaseWaitMs).toBeGreaterThanOrEqual(0);
    expect(diagnostics.timing).toMatchObject({ lastInitMs: 1_500, maxInitMs: 1_500, maxLeaseWaitMs: 1_500, sumLeaseWaitMs: 5_800 });
    slow.release();
    slowSecond.release();
    await f.preparation.dispose();
  });
});

/**
 * `readyDirectories` 是观察口径的协调器事实：只回答「这些候选里哪些确实有就绪实例」，
 * 不做探测、不初始化、不改判定。调用方（无目录应答、侧栏活动轮询）据此替换 touched 近似。
 */
describe("readyDirectories", () => {
  const asArray = (set: ReadonlySet<string>) => [...set].sort();

  test("只回就绪目录，并保留候选原拼写（符号链接别名/尾分隔符都按同一归一命中）", async () => {
    const f = setup({
      realpath: async (directory) => (directory === "/ws/link" ? "/ws/real" : directory),
    });
    // 让 /ws/real 就绪：初始化完成 = 协调器持有 ready 事实。
    const lease = await f.preparation.acquire(target("/ws/real"), { priority: "execution" });
    await flush();
    f.pending[0].resolve();
    await lease.ready;
    lease.release();

    // 候选用别名 /ws/link 与带尾分隔符 /ws/real/ 拼写，命中后返回的仍是这两个原拼写
    // （调用方可以直接 has(candidate)，不必自己再归一一次）。
    expect(
      asArray(await f.preparation.readyDirectories(["/ws/link", "/ws/real/", "/ws/other"])),
    ).toEqual(["/ws/link", "/ws/real/"]);
    expect(f.calls.length).toBe(1);
    await f.preparation.dispose();
  });

  test("queued/warming/failed/未知目录都不算就绪，且不触发任何初始化", async () => {
    const f = setup({ maxConcurrent: 1 });
    const ready = await f.preparation.acquire(target("/ws/ready"), { priority: "execution" });
    await flush();
    f.pending[0].resolve();
    await ready.ready;
    ready.release();

    const failed = await f.preparation.acquire(target("/ws/failed"), { priority: "execution" });
    await flush();
    f.pending[1].reject(new Error("初始化失败"));
    await failed.ready.catch(() => undefined);
    failed.release();

    // maxConcurrent = 1：/ws/warming 在飞，/ws/queued 排队。
    const warming = await f.preparation.acquire(target("/ws/warming"), { priority: "execution" });
    const queued = await f.preparation.acquire(target("/ws/queued"), { priority: "execution" });
    await flush();

    expect(
      asArray(await f.preparation.readyDirectories([
        "/ws/ready",
        "/ws/failed",
        "/ws/warming",
        "/ws/queued",
        "/ws/unknown",
      ])),
    ).toEqual(["/ws/ready"]);
    // 观察本身零副作用：没有新增初始化请求（ready 1 + failed 1 + warming 1 = 3）。
    expect(f.calls.length).toBe(3);

    // 引擎代次变化即作废旧实例事实：上一代的 ready 不再算就绪。
    f.setGeneration(2);
    expect(asArray(await f.preparation.readyDirectories(["/ws/ready"]))).toEqual([]);

    // 释放仍在飞/排队的租约会取消它们（reject ready），先挂 catch 避免未处理拒绝。
    warming.ready.catch(() => undefined);
    queued.ready.catch(() => undefined);
    warming.release();
    queued.release();
    await f.preparation.dispose();
  });

  test("空候选或空快照返回空集，且不调用 realpath", async () => {
    let realpathCalls = 0;
    const f = setup({
      realpath: async (directory) => {
        realpathCalls += 1;
        return directory;
      },
    });

    // 空快照：直接返回空集，不做任何 realpath IO（侧栏轮询每 20s 一次，空结果不值得探测）。
    expect(await f.preparation.readyDirectories(["/ws/a"])).toEqual(new Set());
    expect(realpathCalls).toBe(0);

    const lease = await f.preparation.acquire(target("/ws/a"), { priority: "execution" });
    await flush();
    f.pending[0].resolve();
    await lease.ready;
    lease.release();
    realpathCalls = 0;

    // 空候选：即便有就绪事实也不做 IO。
    expect(await f.preparation.readyDirectories([])).toEqual(new Set());
    expect(realpathCalls).toBe(0);
    await f.preparation.dispose();
  });
});

describe("失败留痕（describeError）", () => {
  test("带 details 的初始化错误：message 之外带上原因（现场靠它区分「没发出去」/「引擎拒绝」/「超时」）", () => {
    const fetchFailure = Object.assign(new Error("OpenCode instance initialization failed"), {
      details: { directory: "/ws/x", cause: "Cannot convert argument to a ByteString" },
    });
    expect(describeError(fetchFailure)).toBe(
      "OpenCode instance initialization failed (cause=Cannot convert argument to a ByteString)",
    );

    const rejected = Object.assign(new Error("OpenCode instance initialization failed"), {
      details: { status: 500, body: "boom" },
    });
    expect(describeError(rejected)).toBe("OpenCode instance initialization failed (status=500 body=boom)");

    const timedOut = Object.assign(new Error("OpenCode instance initialization failed"), {
      details: { aborted: true, cause: "The operation was aborted" },
    });
    expect(describeError(timedOut)).toBe(
      "OpenCode instance initialization failed (cause=The operation was aborted aborted=true)",
    );
  });

  test("普通错误与超长响应体：不带 details 时只回 message，body 截断", () => {
    expect(describeError(new Error("boom"))).toBe("boom");
    expect(describeError("plain string")).toBe("plain string");
    const long = "x".repeat(400);
    const withLongBody = Object.assign(new Error("failed"), { details: { body: long } });
    const rendered = describeError(withLongBody);
    expect(rendered.startsWith("failed (body=")).toBe(true);
    expect(rendered.endsWith("…)")).toBe(true);
    expect(rendered.length).toBeLessThan(340);
  });
});

describe("liveDirectories（reply 候选事实：就绪 ∪ 引擎联系登记）", () => {
  const asArray = (set: ReadonlySet<string>) => [...set].sort();

  test("就绪目录与登记过引擎联系的目录都算，未登记的未知目录不算", async () => {
    const f = setup();
    const lease = await f.preparation.acquire(target("/ws/ready"), { priority: "execution" });
    await flush();
    f.pending[0].resolve();
    await lease.ready;
    lease.release();

    // 协调器之外的实例（fail-open 转发 / 内部客户端）由调用方登记。
    f.preparation.noteEngineContact("/ws/contacted");

    expect(
      asArray(await f.preparation.liveDirectories(["/ws/ready", "/ws/contacted", "/ws/cold"])),
    ).toEqual(["/ws/contacted", "/ws/ready"]);
    // 只读：不新建初始化。
    expect(f.calls.length).toBe(1);
    await f.preparation.dispose();
  });

  test("登记保留候选原拼写（别名/尾分隔符按同一归一命中）", async () => {
    const f = setup({
      realpath: async (directory) => (directory === "/ws/link" ? "/ws/real" : directory),
    });
    f.preparation.noteEngineContact("/ws/real");
    expect(asArray(await f.preparation.liveDirectories(["/ws/link", "/ws/real/"]))).toEqual(["/ws/link", "/ws/real/"]);
    await f.preparation.dispose();
  });

  test("引擎代次变化即作废旧登记（新引擎上没有那个实例）", async () => {
    const f = setup();
    f.preparation.noteEngineContact("/ws/contacted");
    expect(asArray(await f.preparation.liveDirectories(["/ws/contacted"]))).toEqual(["/ws/contacted"]);
    f.setGeneration(2);
    expect(asArray(await f.preparation.liveDirectories(["/ws/contacted"]))).toEqual([]);
    await f.preparation.dispose();
  });

  test("目录被释放（runReload）后不再算有实例；dispose 清空全部登记", async () => {
    const f = setup();
    f.preparation.noteEngineContact("/ws/a");
    await f.preparation.runReload(target("/ws/a"), async () => undefined);
    expect(asArray(await f.preparation.liveDirectories(["/ws/a"]))).toEqual([]);

    f.preparation.noteEngineContact("/ws/b");
    await f.preparation.dispose();
    expect(asArray(await f.preparation.liveDirectories(["/ws/b"]))).toEqual([]);
  });
});


describe("空目录的条件释放", () => {
  test("租约或宿主请求仍在途时不验证、不释放；使用结束后才释放", async () => {
    const f = setup();
    const t = target("/ws/empty");
    const lease = await f.preparation.acquire(t, { priority: "execution" });
    await flush(); f.pending[0].resolve(); await lease.ready;
    let inspections = 0, released = 0;
    const release = () => f.preparation.runReload(t, async () => { released++; }, { canDispose: async () => { inspections++; return true; } });
    expect(await release()).toEqual({ disposed: false });
    lease.assertCurrent(); lease.release();
    let finish = () => {};
    const blocked = new Promise<void>(resolve => { finish = resolve; });
    let entered = false;
    const request = f.preparation.runRequest(t, async () => { entered = true; await blocked; });
    await waitFor(() => entered);
    expect(await release()).toEqual({ disposed: false });
    expect(inspections).toBe(0);
    finish(); await request;
    expect(await release()).toEqual({ disposed: true });
    expect(inspections).toBe(1); expect(released).toBe(1);
    expect(f.preparation.getSnapshot()).toEqual([]);
    await f.preparation.dispose();
  });

  test("条件检查期间新使用等待门禁，放弃回收不作废既有就绪事实", async () => {
    const f = setup(); const t = target("/ws/empty");
    const lease = await f.preparation.acquire(t, { priority: "execution" });
    await flush(); f.pending[0].resolve(); await lease.ready; lease.release();
    let finish = () => {};
    const blocked = new Promise<void>(resolve => { finish = resolve; });
    let checking = false, acquired = false, released = false;
    const disposal = f.preparation.runReload(t, async () => { released = true; }, { canDispose: async () => { checking = true; await blocked; return false; } });
    await waitFor(() => checking);
    const next = f.preparation.acquire(t, { priority: "execution" }).then(value => { acquired = true; return value; });
    await flush(); expect(acquired).toBe(false);
    finish(); expect(await disposal).toEqual({ disposed: false });
    const resumed = await next; await resumed.ready; resumed.assertCurrent(); resumed.release();
    expect(released).toBe(false); expect(f.calls).toHaveLength(1);
    await f.preparation.dispose();
  });

  test("条件检查期间引擎换代，不把旧空闲证明用于新引擎", async () => {
    const f = setup(); let released = false;
    await expect(f.preparation.runReload(target("/ws/unknown"), async () => { released = true; }, {
      canDispose: async () => { f.setGeneration(2); return true; },
    })).rejects.toThrow("实例准备已取消");
    expect(released).toBe(false);
    await f.preparation.dispose();
  });
});
