import { describe, expect, it } from "bun:test";

import {
  createTaskIndexLoader,
  orderTaskIndexLoads,
  type TaskIndexLoadResult,
} from "../src/react-app/shell/task-index-load";

function deferred<T>() {
  let resolve: (value: T) => void = () => { throw new Error("deferred 尚未初始化"); };
  let reject: (reason: unknown) => void = () => { throw new Error("deferred 尚未初始化"); };
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

describe("task index startup ordering", () => {
  it("returns the selected workspace separately and keeps the rest in background order", () => {
    const workspaces = [{ id: "alpha" }, { id: "beta" }, { id: "gamma" }];
    expect(orderTaskIndexLoads(workspaces, "beta")).toEqual({
      selected: { id: "beta" },
      background: [{ id: "alpha" }, { id: "gamma" }],
    });
  });

  it("uses the first workspace when the selected id is absent", () => {
    const workspaces = [{ id: "alpha" }, { id: "beta" }];
    expect(orderTaskIndexLoads(workspaces, "missing")).toEqual({
      selected: { id: "alpha" },
      background: [{ id: "beta" }],
    });
  });
});

describe("任务索引读取合并与失效", () => {
  it("普通并发请求共享实际 promise，所有等待者得到真实失败", async () => {
    const loader = createTaskIndexLoader();
    const started = deferred<void>();
    const response = deferred<TaskIndexLoadResult>();
    let readCount = 0;
    const first = loader.request("alpha", "source", () => {
      readCount += 1;
      started.resolve(undefined);
      return response.promise;
    });
    await started.promise;
    const second = loader.request("alpha", "source", async () => {
      throw new Error("普通并发请求不应另起读取");
    });
    expect(second).toBe(first);
    response.resolve({ ok: false, message: "真实列表加载失败" });

    expect(await first).toEqual({ ok: false, message: "真实列表加载失败" });
    expect(await second).toEqual({ ok: false, message: "真实列表加载失败" });
    expect(readCount).toBe(1);
  });

  it("在途多次 fresh 合并成最新的下一轮，旧快照不能提交且等待者等到补拉完成", async () => {
    const loader = createTaskIndexLoader();
    const firstStarted = deferred<void>();
    const nextStarted = deferred<void>();
    const oldSnapshot = deferred<string>();
    const nextSnapshot = deferred<string>();
    const commits: string[] = [];
    let supersededReadCount = 0;
    let nextReadCount = 0;
    let oldIsCurrent = () => false;
    const first = loader.request("alpha", "source", async (isCurrent) => {
      oldIsCurrent = isCurrent;
      firstStarted.resolve(undefined);
      const snapshot = await oldSnapshot.promise;
      if (isCurrent()) commits.push(snapshot);
      return { ok: true };
    });
    await firstStarted.promise;
    const second = loader.request("alpha", "source", async () => {
      supersededReadCount += 1;
      return { ok: true };
    }, true);
    const third = loader.request("alpha", "source", async (isCurrent) => {
      nextReadCount += 1;
      nextStarted.resolve(undefined);
      const snapshot = await nextSnapshot.promise;
      if (isCurrent()) commits.push(snapshot);
      return { ok: true };
    }, true);
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(oldIsCurrent()).toBe(false);
    let settled = false;
    void first.then(() => { settled = true; });
    oldSnapshot.resolve("旧列表");
    await nextStarted.promise;
    expect(commits).toEqual([]);
    expect(settled).toBe(false);
    expect(supersededReadCount).toBe(0);
    expect(nextReadCount).toBe(1);
    nextSnapshot.resolve("最新列表");

    expect(await Promise.all([first, second, third])).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(commits).toEqual(["最新列表"]);
    expect(nextReadCount).toBe(1);
  });

  it("创建后删除使在途快照失效，补拉空列表不会复活已删会话", async () => {
    const loader = createTaskIndexLoader();
    const firstStarted = deferred<void>();
    const nextStarted = deferred<void>();
    const oldSnapshot = deferred<string[]>();
    const nextSnapshot = deferred<string[]>();
    const commits: string[][] = [];
    let readCount = 0;
    const result = loader.request("alpha", "source", async (isCurrent) => {
      readCount += 1;
      const next = readCount === 1 ? oldSnapshot : nextSnapshot;
      (readCount === 1 ? firstStarted : nextStarted).resolve(undefined);
      const snapshot = await next.promise;
      if (isCurrent()) commits.push(snapshot);
      return { ok: true };
    });
    await firstStarted.promise;
    loader.invalidate("alpha");
    loader.invalidate("alpha");
    oldSnapshot.resolve(["session-deleted"]);
    await nextStarted.promise;
    expect(commits).toEqual([]);
    nextSnapshot.resolve([]);

    expect(await result).toEqual({ ok: true });
    expect(commits).toEqual([[]]);
    expect(readCount).toBe(2);
  });

  it("source 换代串行使用新读取函数并丢弃旧连接快照", async () => {
    const loader = createTaskIndexLoader();
    const oldStarted = deferred<void>();
    const newStarted = deferred<void>();
    const oldSnapshot = deferred<string>();
    const newSnapshot = deferred<string>();
    const commits: string[] = [];
    let oldIsCurrent = () => false;
    const first = loader.request("alpha", "old-connection", async (isCurrent) => {
      oldIsCurrent = isCurrent;
      oldStarted.resolve(undefined);
      const snapshot = await oldSnapshot.promise;
      if (isCurrent()) commits.push(snapshot);
      return { ok: false, message: "旧连接失败" };
    });
    await oldStarted.promise;
    const second = loader.request("alpha", "new-connection", async (isCurrent) => {
      newStarted.resolve(undefined);
      const snapshot = await newSnapshot.promise;
      if (isCurrent()) commits.push(snapshot);
      return { ok: true };
    });
    expect(second).toBe(first);
    expect(oldIsCurrent()).toBe(false);
    oldSnapshot.resolve("旧连接列表");
    await newStarted.promise;
    expect(commits).toEqual([]);
    newSnapshot.resolve("新连接列表");

    expect(await first).toEqual({ ok: true });
    expect(await second).toEqual({ ok: true });
    expect(commits).toEqual(["新连接列表"]);
  });

  it("不同工作区独立读取，慢工作区不会阻挡其它工作区", async () => {
    const loader = createTaskIndexLoader();
    const slowResponse = deferred<TaskIndexLoadResult>();
    const slowStarted = deferred<void>();
    const slow = loader.request("alpha", "source", () => {
      slowStarted.resolve(undefined);
      return slowResponse.promise;
    });
    await slowStarted.promise;
    const fast = loader.request("beta", "source", async () => ({ ok: true }));

    expect(fast).not.toBe(slow);
    expect(await fast).toEqual({ ok: true });
    slowResponse.resolve({ ok: false, message: "慢请求失败" });
    expect(await slow).toEqual({ ok: false, message: "慢请求失败" });
  });

  it("clear 立即让旧提交失效，新同键读取不等待旧请求且不被旧清槽删除", async () => {
    const loader = createTaskIndexLoader();
    const oldStarted = deferred<void>();
    const newStarted = deferred<void>();
    const oldResponse = deferred<string>();
    const newResponse = deferred<string>();
    const commits: string[] = [];
    let oldIsCurrent = () => false;
    const oldFlight = loader.request("alpha", "source", async (isCurrent) => {
      oldIsCurrent = isCurrent;
      oldStarted.resolve(undefined);
      const snapshot = await oldResponse.promise;
      if (isCurrent()) commits.push(snapshot);
      return { ok: true };
    });
    await oldStarted.promise;
    loader.clear();
    expect(oldIsCurrent()).toBe(false);
    const newFlight = loader.request("alpha", "source", async (isCurrent) => {
      newStarted.resolve(undefined);
      const snapshot = await newResponse.promise;
      if (isCurrent()) commits.push(snapshot);
      return { ok: true };
    });
    expect(newFlight).not.toBe(oldFlight);
    await newStarted.promise;
    oldResponse.resolve("旧列表");
    await oldFlight;
    expect(commits).toEqual([]);
    const sharedNewFlight = loader.request("alpha", "source", async () => {
      throw new Error("旧请求的 finally 不应删掉新 flight");
    });
    expect(sharedNewFlight).toBe(newFlight);
    newResponse.resolve("新列表");

    expect(await newFlight).toEqual({ ok: true });
    expect(commits).toEqual(["新列表"]);
  });

  it("结算前的微任务 fresh 不丢唤醒，所有原等待者等待新一轮", async () => {
    const loader = createTaskIndexLoader();
    const response = deferred<TaskIndexLoadResult>();
    const started = deferred<void>();
    const nextStarted = deferred<void>();
    const nextResponse = deferred<TaskIndexLoadResult>();
    const refreshRequested = deferred<Promise<TaskIndexLoadResult>>();
    void response.promise.then(() => {
      refreshRequested.resolve(loader.request("alpha", "source", () => {
        nextStarted.resolve(undefined);
        return nextResponse.promise;
      }, true));
    });
    const first = loader.request("alpha", "source", () => {
      started.resolve(undefined);
      return response.promise;
    });
    await started.promise;
    response.resolve({ ok: true });
    await nextStarted.promise;
    nextResponse.resolve({ ok: false, message: "最新轮失败" });

    expect(await first).toEqual({ ok: false, message: "最新轮失败" });
    expect(await refreshRequested.promise).toEqual({ ok: false, message: "最新轮失败" });
  });

  it("末轮清槽之后、外层 promise 结算之前的新请求仍实际读取", async () => {
    const loader = createTaskIndexLoader();
    const response = deferred<TaskIndexLoadResult>();
    const started = deferred<void>();
    const nextStarted = deferred<void>();
    const requested = deferred<void>();
    let nextFlight: Promise<TaskIndexLoadResult> | undefined;
    const first = loader.request("alpha", "source", () => {
      started.resolve(undefined);
      return response.promise;
    });
    await started.promise;
    // 本回调排在 loader 的 await continuation 后：finally 已清槽，外层 then 尚未结算。
    void response.promise.then(() => {
      nextFlight = loader.request("alpha", "source", async () => {
        nextStarted.resolve(undefined);
        return { ok: true };
      }, true);
      requested.resolve(undefined);
    });
    response.resolve({ ok: true });
    await requested.promise;
    expect(nextFlight).toBeDefined();
    expect(nextFlight).not.toBe(first);
    await nextStarted.promise;
    expect(await nextFlight).toEqual({ ok: true });
    expect(await first).toEqual({ ok: true });
  });

  it("没有 flight 时 invalidate 不创建请求，后续正常读取", async () => {
    const loader = createTaskIndexLoader();
    loader.invalidate("alpha");
    let readCount = 0;
    const result = loader.request("alpha", "source", async (isCurrent) => {
      readCount += 1;
      expect(isCurrent()).toBe(true);
      return { ok: true };
    });

    expect(await result).toEqual({ ok: true });
    expect(readCount).toBe(1);
  });

  it("读取异常透传给共享等待者，清槽后下一请求可重试", async () => {
    const loader = createTaskIndexLoader();
    const started = deferred<void>();
    const response = deferred<TaskIndexLoadResult>();
    const failure = new Error("读取异常");
    const first = loader.request("alpha", "source", () => {
      started.resolve(undefined);
      return response.promise;
    });
    await started.promise;
    const second = loader.request("alpha", "source", async () => ({ ok: true }));
    expect(second).toBe(first);
    const rejected = first.catch((error: unknown) => error);
    response.reject(failure);
    expect(await rejected).toBe(failure);
    const retry = loader.request("alpha", "source", async (isCurrent) => {
      expect(isCurrent()).toBe(true);
      return { ok: true };
    });

    expect(retry).not.toBe(first);
    expect(await retry).toEqual({ ok: true });
  });

  for (const mode of ["fresh", "source"]) {
    it(`${mode} 使旧读取失效后，旧读取抛错仍继续最新一轮`, async () => {
      const loader = createTaskIndexLoader();
      const started = deferred<void>();
      const oldResponse = deferred<TaskIndexLoadResult>();
      let oldIsCurrent = () => false;
      let latestReadCount = 0;
      const first = loader.request("alpha", "old-source", (isCurrent) => {
        oldIsCurrent = isCurrent;
        started.resolve(undefined);
        return oldResponse.promise;
      });
      await started.promise;
      const latest = loader.request(
        "alpha",
        mode === "source" ? "new-source" : "old-source",
        async (isCurrent) => {
          latestReadCount += 1;
          expect(isCurrent()).toBe(true);
          return { ok: true };
        },
        mode === "fresh",
      );
      expect(latest).toBe(first);
      expect(oldIsCurrent()).toBe(false);
      oldResponse.reject(new Error("已失效的旧读取异常"));

      expect(await first).toEqual({ ok: true });
      expect(await latest).toEqual({ ok: true });
      expect(latestReadCount).toBe(1);
    });
  }

  it("读取完成后的 guard 仍允许 React 延后提交同一权威快照", async () => {
    const loader = createTaskIndexLoader();
    let mayCommit = () => false;
    const delayedCommits: string[] = [];
    const result = await loader.request("alpha", "source", async (isCurrent) => {
      mayCommit = isCurrent;
      return { ok: true };
    });

    expect(result).toEqual({ ok: true });
    expect(mayCommit()).toBe(true);
    if (mayCommit()) delayedCommits.push("权威快照");
    expect(delayedCommits).toEqual(["权威快照"]);
  });

  it("完成后新读取、invalidate 或 clear 均撤销旧快照的延期提交资格", async () => {
    for (const action of ["request", "invalidate", "clear"]) {
      const loader = createTaskIndexLoader();
      let oldMayCommit = () => false;
      await loader.request("alpha", "source", async (isCurrent) => {
        oldMayCommit = isCurrent;
        return { ok: true };
      });
      expect(oldMayCommit()).toBe(true);

      if (action === "request") {
        const next = loader.request("alpha", "source", async () => ({ ok: true }));
        expect(oldMayCommit()).toBe(false);
        await next;
      } else if (action === "invalidate") {
        loader.invalidate("alpha");
      } else {
        loader.clear();
      }

      expect(oldMayCommit()).toBe(false);
    }
  });
});
