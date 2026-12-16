import { describe, expect, test } from "bun:test";
import { symlinkSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  disposeOpencodeInstanceAndWait,
  disposeOpencodeInstanceBatch,
  ENGINE_INSTANCE_DISPOSE_BUDGET_MS,
  ENGINE_INSTANCE_DISPOSE_CONCURRENCY,
  EngineInstanceDisposeError,
} from "./opencode-instance-dispose.js";
import { closeEngineEventHubsForTests } from "./engine-event-hub.js";
import { withEngineInstanceDisposeEvents, type EngineInstanceEventsOptions } from "./test-engine-instance-events.js";

/**
 * 释放完成语义：POST /instance/dispose 的响应**不是**完成，必须等到确切目录的
 * server.instance.disposed 事件。模拟引擎（固定 1.16.2 行为）在响应后延迟发事件，
 * 因此「等到事件才返回」与「响应即返回」在耗时与结果上可区分。
 */

type Fake = { baseUrl: string; disposeCalls: Array<string | null>; stop: () => void };

function startFakeEngine(options: EngineInstanceEventsOptions = {}): Fake {
  const disposeCalls: Array<string | null> = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: withEngineInstanceDisposeEvents(async (request) => {
      const url = new URL(request.url);
      if (request.method === "POST" && url.pathname === "/instance/dispose") {
        disposeCalls.push(url.searchParams.get("directory"));
        return Response.json({ ok: true });
      }
      return new Response("not found", { status: 404 });
    }, options),
  });
  return {
    baseUrl: `http://127.0.0.1:${server.port}`,
    disposeCalls,
    stop: () => server.stop(true),
  };
}

describe("disposeOpencodeInstanceAndWait", () => {
  test("等到确切目录的 disposed 事件才返回（响应早于清理）", async () => {
    const fake = startFakeEngine({ disposedDelayMs: 120 });
    try {
      const started = Date.now();
      await disposeOpencodeInstanceAndWait({ baseUrl: fake.baseUrl, directory: "/ws/root", headers: {} });
      const elapsed = Date.now() - started;
      expect(fake.disposeCalls).toEqual(["/ws/root"]);
      expect(elapsed).toBeGreaterThanOrEqual(100);
    } finally {
      fake.stop();
    }
  });

  test("directory 为 null：先读默认目录再匹配该目录的事件", async () => {
    const fake = startFakeEngine({ defaultDirectory: "/ws/default", disposedDelayMs: 10 });
    try {
      await disposeOpencodeInstanceAndWait({ baseUrl: fake.baseUrl, directory: null, headers: {} });
      // 释放请求本身仍不带 directory，匹配用的是 /path 读到的目录。
      expect(fake.disposeCalls).toEqual([null]);
    } finally {
      fake.stop();
    }
  });

  test("事件目录与请求目录**拼写不同**（符号链接别名）：realpath 归一后仍算同一次释放", async () => {
    // 真实引擎上报的是它解析后的实例目录（macOS 上 `/tmp/x` → `/private/tmp/x`；桌面端配置
    // 里的工作区路径是小写 `/users/...`，引擎上报 `/Users/...`）。这里用符号链接构造同构场景：
    // 请求走 `link`，引擎（mock 按真实行为上报 realpath）上报 `real`。
    const real = await mkdtemp(join(tmpdir(), "dispose-alias-"));
    const link = join(real, "link");
    try {
      symlinkSync(real, link, "dir");
    } catch {
      // 无符号链接权限的平台（部分 Windows 配置）跳过该场景。
      await rm(real, { recursive: true, force: true });
      return;
    }
    const fake = startFakeEngine({ disposedDelayMs: 10 });
    try {
      // 预算给足：拼写不一致在修复前会一直等到预算耗尽才失败。
      await disposeOpencodeInstanceAndWait({
        baseUrl: fake.baseUrl,
        directory: join(link, "child"),
        headers: {},
        budgetMs: 2_000,
      });
      expect(fake.disposeCalls).toEqual([join(link, "child")]);
    } finally {
      fake.stop();
      await rm(real, { recursive: true, force: true });
    }
  });

  test("事件目录与请求目录**只差大小写**：不区分大小写的平台上仍算同一次释放", async () => {
    // 2026-09-18 真机缺陷：桌面端登记的工作区路径是小写 `/users/noah/mobilework/mw-4`，引擎上报
    // 磁盘真实大小写 `/Users/noah/MobileWork/mw-4`；dev 桌面端跑在 Node 上，`fs.realpathSync`
    // **不改大小写**，于是键比不相等，每次释放都把 25s 预算耗尽（reload 失败 → 应用重试 →
    // 启动「准备工作区/正在发送」一直转圈）。
    // 目录取**不存在**的路径，理由是让大小写差异无法被 realpath 抹平：Bun 的 realpath 会把
    // 现存路径归一成磁盘真实大小写，用现存目录写的用例在 Bun 下恒真、测不出缺陷；不存在的
    // 尾部只接回已解析祖先，大小写按调用方保留，两种运行时下都能复现这个组合。
    const requested = join(tmpdir(), "dispose-Case-Ghost");
    const fake = startFakeEngine({
      disposedDelayMs: 10,
      reportedDirectorySpelling: (directory) => directory.toLowerCase(),
    });
    try {
      // 预算给足：拼写不一致在修复前会一直等到预算耗尽才失败。
      await disposeOpencodeInstanceAndWait({
        baseUrl: fake.baseUrl,
        directory: requested,
        headers: {},
        budgetMs: 2_000,
      });
      expect(fake.disposeCalls).toEqual([requested]);
    } finally {
      fake.stop();
    }
  });

  test("事件永不到达：在预算内以失败结束，不当作释放成功", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (request) => {
        const url = new URL(request.url);
        if (request.method === "GET" && url.pathname === "/global/event") {
          return new Response(new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ directory: "global", payload: { type: "server.connected", properties: {} } })}\n\n`));
            },
          }), { headers: { "content-type": "text/event-stream" } });
        }
        if (request.method === "POST" && url.pathname === "/instance/dispose") return Response.json({ ok: true });
        return new Response("not found", { status: 404 });
      },
    });
    try {
      await expect(disposeOpencodeInstanceAndWait({
        baseUrl: `http://127.0.0.1:${server.port}`,
        directory: "/ws/root",
        headers: {},
        budgetMs: 150,
      })).rejects.toBeInstanceOf(EngineInstanceDisposeError);
    } finally {
      server.stop(true);
    }
  });

  test("释放请求非 2xx：立刻失败并带上状态码", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (request) => {
        const url = new URL(request.url);
        if (request.method === "GET" && url.pathname === "/global/event") {
          return new Response(new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ directory: "global", payload: { type: "server.connected", properties: {} } })}\n\n`));
            },
          }), { headers: { "content-type": "text/event-stream" } });
        }
        if (request.method === "POST" && url.pathname === "/instance/dispose") {
          return new Response("boom", { status: 500 });
        }
        return new Response("not found", { status: 404 });
      },
    });
    try {
      const failure = disposeOpencodeInstanceAndWait({
        baseUrl: `http://127.0.0.1:${server.port}`,
        directory: "/ws/root",
        headers: {},
      });
      await expect(failure).rejects.toMatchObject({ details: { status: 500, body: "boom", directory: "/ws/root" } });
    } finally {
      server.stop(true);
    }
  });

  test("订阅在连接确认前断开：失败而不是静默成功（且不发释放请求）", async () => {
    let disposePosts = 0;
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (request) => {
        const url = new URL(request.url);
        if (request.method === "GET" && url.pathname === "/global/event") {
          return new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.close(); } }), {
            headers: { "content-type": "text/event-stream" },
          });
        }
        if (request.method === "POST" && url.pathname === "/instance/dispose") {
          disposePosts += 1;
          return Response.json({ ok: true });
        }
        return new Response("not found", { status: 404 });
      },
    });
    try {
      await expect(disposeOpencodeInstanceAndWait({
        baseUrl: `http://127.0.0.1:${server.port}`,
        directory: "/ws/root",
        headers: {},
        budgetMs: 3_000,
      })).rejects.toMatchObject({ details: { cause: "engine event stream closed" } });
      // 订阅没确认就不发释放：宁可失败让上层重试，也不能把「没等到事件」当成释放成功。
      expect(disposePosts).toBe(0);
    } finally {
      server.stop(true);
    }
  });

  test("多次释放共用一条 /global/event 订阅（片 27：不再每次现开）", async () => {
    let eventSubscriptions = 0;
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (() => {
        const engine = withEngineInstanceDisposeEvents(async (request) => {
          const url = new URL(request.url);
          if (request.method === "POST" && url.pathname === "/instance/dispose") return Response.json({ ok: true });
          return new Response("not found", { status: 404 });
        });
        return async (request: Request) => {
          const url = new URL(request.url);
          // 计数必须在包装器外面：包装器自己拦截 /global/event（不会走到内层 handler）。
          if (request.method === "GET" && url.pathname === "/global/event") eventSubscriptions += 1;
          return await engine(request);
        };
      })(),
    });
    const baseUrl = `http://127.0.0.1:${server.port}`;
    try {
      await disposeOpencodeInstanceAndWait({ baseUrl, directory: "/ws/a", headers: {} });
      await disposeOpencodeInstanceAndWait({ baseUrl, directory: "/ws/b", headers: {} });
      await disposeOpencodeInstanceAndWait({ baseUrl, directory: "/ws/a", headers: {} });
      expect(eventSubscriptions).toBe(1);
    } finally {
      server.stop(true);
      closeEngineEventHubsForTests();
    }
  });

  test("同一 baseUrl + 目录的并发释放串行：前一次等到事件后才发下一次", async () => {
    let active = 0;
    let disposeCount = 0;
    let maxActive = 0;
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: withEngineInstanceDisposeEvents(() => {
        active += 1;
        disposeCount += 1;
        maxActive = Math.max(maxActive, active);
        setTimeout(() => {
          active -= 1;
        }, 60);
        return Response.json({ ok: true });
      }, { disposedDelayMs: 60 }),
    });
    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;
      await Promise.all([
        disposeOpencodeInstanceAndWait({ baseUrl, directory: "/ws/root", headers: {} }),
        disposeOpencodeInstanceAndWait({ baseUrl, directory: "/ws/root", headers: {} }),
      ]);
      expect(disposeCount).toBe(2);
      // 并发释放同一目录会让引擎提前发出清理完成事件，因此必须一次只有一个在飞。
      expect(maxActive).toBe(1);
    } finally {
      server.stop(true);
    }
  });

  test("不同目录的释放不互相排队", async () => {
    const base = startFakeEngine({ disposedDelayMs: 80 });
    try {
      const started = Date.now();
      await Promise.all([
        disposeOpencodeInstanceAndWait({ baseUrl: base.baseUrl, directory: "/ws/a", headers: {} }),
        disposeOpencodeInstanceAndWait({ baseUrl: base.baseUrl, directory: "/ws/b", headers: {} }),
      ]);
      expect(base.disposeCalls.length).toBe(2);
      expect(Date.now() - started).toBeLessThan(160);
    } finally {
      base.stop();
    }
  });

  test("默认预算是有界值（不让重载无限等待）", () => {
    expect(ENGINE_INSTANCE_DISPOSE_BUDGET_MS).toBe(25_000);
  });
});

describe("disposeOpencodeInstanceBatch", () => {
  /** 记录并发峰值与每个目录的释放次数，并可指定哪些目录失败。 */
  function startBatchEngine(options: { delayMs: number; fail?: (directory: string) => boolean }) {
    const calls: string[] = [];
    let active = 0;
    let maxActive = 0;
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: withEngineInstanceDisposeEvents((request) => {
        const url = new URL(request.url);
        if (request.method !== "POST" || url.pathname !== "/instance/dispose") {
          return new Response("not found", { status: 404 });
        }
        const directory = url.searchParams.get("directory") ?? "";
        calls.push(directory);
        active += 1;
        maxActive = Math.max(maxActive, active);
        return new Promise<Response>((resolve) => {
          setTimeout(() => {
            active -= 1;
            resolve(options.fail?.(directory) ? new Response("boom", { status: 500 }) : Response.json({ ok: true }));
          }, options.delayMs);
        });
      }, { disposedDelayMs: options.delayMs }),
    });
    return {
      baseUrl: `http://127.0.0.1:${server.port}`,
      calls,
      maxActive: () => maxActive,
      stop: () => server.stop(true),
    };
  }

  test("不同目录并行释放，且并发不超过上限", async () => {
    const engine = startBatchEngine({ delayMs: 80 });
    try {
      const directories = ["/ws/a", "/ws/b", "/ws/c", "/ws/d", "/ws/e", "/ws/f"];
      const started = Date.now();
      const failures = await disposeOpencodeInstanceBatch({
        baseUrl: engine.baseUrl,
        directories,
        headers: {},
        concurrency: 3,
      });
      const elapsed = Date.now() - started;
      expect(failures).toEqual([]);
      expect([...engine.calls].sort()).toEqual([...directories].sort());
      expect(engine.maxActive()).toBeLessThanOrEqual(3);
      // 单目录 = 响应 80ms + 事件 80ms = 160ms；顺序累加 6×160 = 960ms，
      // 并发上限 3 时 2 批 ≈ 320ms。取 700ms 判定「没有线性累加」。
      expect(elapsed).toBeLessThan(700);
    } finally {
      engine.stop();
    }
  });

  test("失败明细按入参顺序返回，成功项不出现", async () => {
    const engine = startBatchEngine({ delayMs: 10, fail: (directory) => directory === "/ws/b" || directory === "/ws/d" });
    try {
      const failures = await disposeOpencodeInstanceBatch({
        baseUrl: engine.baseUrl,
        directories: ["/ws/a", "/ws/b", "/ws/c", "/ws/d"],
        headers: {},
        concurrency: 4,
      });
      expect(failures.map(({ directory }) => directory)).toEqual(["/ws/b", "/ws/d"]);
      expect(failures[0]?.error).toBeInstanceOf(EngineInstanceDisposeError);
    } finally {
      engine.stop();
    }
  });

  test("空列表不发请求；默认上限是有界值", async () => {
    const engine = startBatchEngine({ delayMs: 5 });
    try {
      expect(await disposeOpencodeInstanceBatch({ baseUrl: engine.baseUrl, directories: [], headers: {} })).toEqual([]);
      expect(engine.calls).toEqual([]);
      expect(ENGINE_INSTANCE_DISPOSE_CONCURRENCY).toBe(4);
    } finally {
      engine.stop();
    }
  });
});
