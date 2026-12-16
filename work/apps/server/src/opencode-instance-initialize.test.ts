import { describe, expect, test } from "bun:test";

import {
  EngineInstanceInitializationError,
  initializeOpencodeInstanceAndWait,
} from "./opencode-instance-initialize.js";

/**
 * 实例初始化 IO：固定 1.16.2 的 `/path?directory=` 会 `store.load` 并返回该目录的实际实例目录，
 * 响应到达即初始化结束。目录不一致、非 2xx、超时都算失败。
 */

function startEngine(handler: (url: URL) => Response | Promise<Response>) {
  const requests: Array<{ pathname: string; search: string; directoryHeader: string | null }> = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url);
      requests.push({
        pathname: url.pathname,
        search: url.search,
        directoryHeader: request.headers.get("x-opencode-directory"),
      });
      return handler(url);
    },
  });
  return {
    baseUrl: `http://127.0.0.1:${server.port}`,
    requests,
    stop: () => server.stop(true),
  };
}

describe("initializeOpencodeInstanceAndWait", () => {
  test("请求 /path?directory= 并带上目录头，返回目录一致才算成功", async () => {
    const engine = startEngine(() => Response.json({ directory: "/ws/a" }));
    try {
      await initializeOpencodeInstanceAndWait({ baseUrl: engine.baseUrl, directory: "/ws/a", headers: {} });
      expect(engine.requests.length).toBe(1);
      expect(engine.requests[0].pathname).toBe("/path");
      expect(engine.requests[0].search).toBe(`?directory=${encodeURIComponent("/ws/a")}`);
      expect(engine.requests[0].directoryHeader).toBe("/ws/a");
    } finally {
      engine.stop();
    }
  });

  test("引擎返回的目录与请求目录尾分隔符/大小写差异视为同一实例", async () => {
    const engine = startEngine(() => Response.json({ directory: "/ws/a/" }));
    try {
      await initializeOpencodeInstanceAndWait({ baseUrl: engine.baseUrl, directory: "/ws/a", headers: {} });
    } finally {
      engine.stop();
    }
  });

  test("非 ASCII 目录：头值走百分号编码（原样上头会让 fetch 构造 Headers 直接抛错）", async () => {
    // 回归（2026-09-28 现场）：Linux 工作区 `/media/Admin/数据盘1/2、mobilework/zidonghua`
    // 的中文与全角顿号原样进 header ⇒ `Cannot convert argument to a ByteString` ⇒ 请求根本
    // 发不出去 ⇒ 实例初始化永远失败。断言「引擎收到的是可解码的 ASCII 编码值」。
    const directory = "/media/Admin/数据盘1/2、mobilework/zidonghua";
    const engine = startEngine(url => Response.json({ directory: url.searchParams.get("directory") }));
    try {
      await initializeOpencodeInstanceAndWait({ baseUrl: engine.baseUrl, directory, headers: {} });
      expect(engine.requests.length).toBe(1);
      const header = engine.requests[0].directoryHeader ?? "";
      expect(header).toBe(encodeURIComponent(directory));
      expect(/^[\x20-\x7e]+$/.test(header)).toBe(true);
      expect(decodeURIComponent(header)).toBe(directory);
      expect(engine.requests[0].search).toBe(`?directory=${encodeURIComponent(directory)}`);
    } finally {
      engine.stop();
    }
  });

  test("Windows 目录：头值用正斜杠（反斜杠在 header 传输中会被剥掉）", async () => {
    const directory = "C:\\Users\\测试\\ws";
    const engine = startEngine(url => Response.json({ directory: url.searchParams.get("directory") }));
    try {
      await initializeOpencodeInstanceAndWait({
        baseUrl: engine.baseUrl,
        directory,
        headers: {},
      });
      expect(engine.requests[0].directoryHeader).toBe(encodeURIComponent("C:/Users/测试/ws"));
    } finally {
      engine.stop();
    }
  });

  test("引擎返回别的目录：失败，不当作已初始化", async () => {
    const engine = startEngine(() => Response.json({ directory: "/ws/other" }));
    try {
      await expect(initializeOpencodeInstanceAndWait({ baseUrl: engine.baseUrl, directory: "/ws/a", headers: {} }))
        .rejects.toMatchObject({ name: "EngineInstanceInitializationError", details: { directory: "/ws/a", cause: "引擎实例目录与请求目录不一致" } });
    } finally {
      engine.stop();
    }
  });

  test("非 2xx：带状态码与响应体失败", async () => {
    const engine = startEngine(() => new Response("boom", { status: 500 }));
    try {
      const failure = initializeOpencodeInstanceAndWait({ baseUrl: engine.baseUrl, directory: "/ws/a", headers: {} });
      await expect(failure).rejects.toBeInstanceOf(EngineInstanceInitializationError);
      await expect(failure).rejects.toMatchObject({ details: { status: 500, body: "boom" } });
    } finally {
      engine.stop();
    }
  });

  test("预算内没有响应：aborted 标记失败，不当成功", async () => {
    const engine = startEngine(() => new Promise<Response>(() => {}));
    try {
      await expect(initializeOpencodeInstanceAndWait({
        baseUrl: engine.baseUrl,
        directory: "/ws/a",
        headers: {},
        budgetMs: 80,
      })).rejects.toMatchObject({ details: { aborted: true } });
    } finally {
      engine.stop();
    }
  });

  test("默认预算是有界值", async () => {
    const module = await import("./opencode-instance-initialize.js");
    expect(module.ENGINE_INSTANCE_INITIALIZE_BUDGET_MS).toBe(180_000);
  });
});
