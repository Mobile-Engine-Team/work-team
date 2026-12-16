import { describe, expect, test } from "bun:test";
import { WorkspaceRegistry } from "./workspace-registry.js";

function gate() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

describe("工作区登记事务", () => {
  test("提交失败不发布候选，下一操作读取最近已提交状态", async () => {
    let state = { names: ["原空间"] };
    const registry = new WorkspaceRegistry({
      current: () => state, draft: (value) => ({ names: [...value.names] }),
      publish: (draft) => { state = draft; },
    });
    const waiting = gate();
    const failed = registry.run(async (draft) => {
      draft.names.push("失败空间");
      await waiting.promise;
      throw new Error("持久化失败");
    });
    const next = registry.run(async (draft) => { draft.names.push("成功空间"); });
    expect(state.names).toEqual(["原空间"]);
    waiting.release();
    await expect(failed).rejects.toThrow("持久化失败");
    await next;
    expect(state.names).toEqual(["原空间", "成功空间"]);
  });

  test("撤销拒绝尚未开始的登记，已开始文件组仍在原作用域收尾", async () => {
    let current = true;
    let state = 0;
    const waiting = gate();
    const started = gate();
    const registry = new WorkspaceRegistry({
      current: () => state, draft: (value) => ({ value }), publish: (draft) => { state = draft.value; },
      assertCurrent: () => { if (!current) throw new Error("旧身份"); },
    });
    const first = registry.run(async (draft) => { started.release(); await waiting.promise; draft.value++; });
    await started.promise;
    const second = registry.run(async (draft) => { draft.value += 100; });
    current = false;
    waiting.release();
    await first;
    await expect(second).rejects.toThrow("旧身份");
    expect(state).toBe(1);
  });

  test("停止等待提交后文件清理，失败保留归属供下次停止重试", async () => {
    const registry = new WorkspaceRegistry({ current: () => 0, draft: (value) => value, publish: () => {} });
    const waiting = gate();
    let attempts = 0;
    const cleanup = registry.trackCleanup(async () => {
      attempts++;
      await waiting.promise;
      if (attempts === 1) throw new Error("文件仍被占用");
    });
    const cleanupResult = cleanup.then(() => null, (error: unknown) => error);
    const closeResult = registry.close().then(() => null, (error: unknown) => error);
    waiting.release();
    const [cleanupFailure, closeFailure] = await Promise.all([cleanupResult, closeResult]);
    expect(cleanupFailure).toBeInstanceOf(Error);
    expect(closeFailure).toBeInstanceOf(AggregateError);
    await registry.close();
    expect(attempts).toBe(2);
    await expect(registry.run(async () => {})).rejects.toMatchObject({ status: 409, code: "execution_identity_stale" });
  });

  test("并发关闭共享清理失败，重试只继续尚未成功的归属", async () => {
    const registry = new WorkspaceRegistry({ current: () => 0, draft: (value) => value, publish: () => {} });
    const waiting = gate();
    let attempts = 0;
    registry.retainCleanup(async () => { attempts++; await waiting.promise; if (attempts === 1) throw new Error("仍被占用"); });
    const first = registry.close();
    const second = registry.close();
    expect(first).toBe(second);
    const failed = first.catch((error: unknown) => error);
    waiting.release();
    expect(await failed).toBeInstanceOf(AggregateError);
    expect(attempts).toBe(1);
    await registry.close();
    expect(attempts).toBe(2);
  });

  test("脱离已结束文件组的回调不能沿用旧写入资格", async () => {
    let current = true;
    const registry = new WorkspaceRegistry({ current: () => 0, draft: (value) => value, publish: () => {},
      assertCurrent: () => { if (!current) throw new Error("旧身份"); } });
    const waiting = gate();
    let delayed: Promise<unknown> | undefined;
    let writes = 0;
    await registry.files(async () => {
      delayed = waiting.promise.then(() => registry.files(async () => { writes++; })).catch((error: unknown) => error);
    });
    current = false;
    waiting.release();
    expect(await delayed).toMatchObject({ message: "旧身份" });
    expect(writes).toBe(0);
  });
});


describe("登记引用资格", () => {
  function fixture() {
    let state = new Map([["workspace", "directory-a"]]);
    let current = true;
    const registry = new WorkspaceRegistry({
      current: () => state, draft: value => new Map(value), publish: draft => { state = draft; },
      qualificationKeys: value => value,
      assertCurrent: () => { if (!current) throw new Error("旧身份"); },
    });
    const source = {};
    const derived = {};
    registry.qualify("workspace", source, derived);
    return { registry, source, derived, revoke: () => { current = false; } };
  }

  test("失败事务和等价发布保留原引用，关闭或身份撤销拒绝旧引用", async () => {
    const f = fixture();
    await expect(f.registry.run(async draft => { draft.set("workspace", "directory-b"); throw new Error("写盘失败"); })).rejects.toThrow("写盘失败");
    await f.registry.run(async () => {});
    expect(() => f.registry.qualify("workspace", f.derived)).not.toThrow();
    f.revoke();
    expect(() => f.registry.qualify("workspace", f.derived)).toThrow("旧身份");
    const second = fixture();
    await second.registry.close();
    expect(() => second.registry.qualify("workspace", second.derived)).toThrow("服务已停止");
  });

  for (const change of ["目录改回", "删除重建"] as const) {
    test(`${change}永久撤销原引用与派生副本，新引用取得新资格`, async () => {
      const f = fixture();
      await f.registry.run(async draft => {
        if (change === "目录改回") draft.set("workspace", "directory-b");
        else draft.delete("workspace");
      });
      await f.registry.run(async draft => { draft.set("workspace", "directory-a"); });
      expect(() => f.registry.qualify("workspace", f.source)).toThrow("工作区已变化");
      expect(() => f.registry.qualify("workspace", f.derived)).toThrow("工作区已变化");
      expect(() => f.registry.qualify("workspace", {})).not.toThrow();
    });
  }
});
