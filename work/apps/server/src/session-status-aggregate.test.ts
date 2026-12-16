import { describe, expect, test } from "bun:test";

import { ApiError } from "./errors.js";
import {
  aggregateSessionStatus,
  isOpencodeSessionStatusRequest,
  mergeSessionStatusMaps,
  parseSessionStatusMap,
  resolveSessionStatusDirectories,
} from "./session-status-aggregate.js";

const touchAll = () => true;

function jsonOk(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

async function readJson(response: Response): Promise<unknown> {
  return JSON.parse(await response.text());
}

describe("isOpencodeSessionStatusRequest", () => {
  test("matches the bare status read", () => {
    expect(isOpencodeSessionStatusRequest("GET", "/session/status")).toBe(true);
    expect(isOpencodeSessionStatusRequest("get", "/session/status")).toBe(true);
  });

  test("tolerates a query string and a trailing slash", () => {
    expect(isOpencodeSessionStatusRequest("GET", "/session/status?directory=%2Fws")).toBe(true);
    expect(isOpencodeSessionStatusRequest("GET", "/session/status/")).toBe(true);
  });

  test("ignores writes and every neighbouring route", () => {
    // 收窄口径:自带 session id 的路由已由 classifyOpencodeSessionRequest 正确
    // 路由,对它们扇出只是白费上游请求。
    expect(isOpencodeSessionStatusRequest("POST", "/session/status")).toBe(false);
    expect(isOpencodeSessionStatusRequest("GET", "/session")).toBe(false);
    expect(isOpencodeSessionStatusRequest("GET", "/session/ses_1/status")).toBe(false);
    expect(isOpencodeSessionStatusRequest("GET", "/session/status/extra")).toBe(false);
  });
});

describe("resolveSessionStatusDirectories", () => {
  test("与 reply 扇出同一口径:root 优先,子目录只取 touched", () => {
    expect(
      resolveSessionStatusDirectories({
        rootDirectory: "/ws",
        sessionSubdirectories: ["/ws/live", "/ws/cold"],
        isTouched: (dir) => dir !== "/ws/cold",
      }),
    ).toEqual(["/ws", "/ws/live"]);
  });

  test("非默认工作区退化为单查 root(与今天行为一致)", () => {
    expect(
      resolveSessionStatusDirectories({
        rootDirectory: "/repo",
        sessionSubdirectories: [],
        isTouched: touchAll,
      }),
    ).toEqual(["/repo"]);
  });

  test("重复目录按归一化路径去重", () => {
    expect(
      resolveSessionStatusDirectories({
        rootDirectory: "/ws",
        sessionSubdirectories: ["/ws", "/ws/aaa"],
        isTouched: touchAll,
      }),
    ).toEqual(["/ws", "/ws/aaa"]);
  });
});

describe("parseSessionStatusMap", () => {
  test("原样保留 status 的全部字段(retry 的 attempt/next 不能被吃掉)", () => {
    expect(parseSessionStatusMap('{"ses_1":{"type":"retry","attempt":2,"next":17}}')).toEqual({
      ses_1: { type: "retry", attempt: 2, next: 17 },
    });
  });

  test("空表是合法应答", () => {
    expect(parseSessionStatusMap("{}")).toEqual({});
  });

  test("形状不符一律 null,由调用方转成显式失败", () => {
    expect(parseSessionStatusMap("not json")).toBeNull();
    expect(parseSessionStatusMap("[]")).toBeNull();
    expect(parseSessionStatusMap("null")).toBeNull();
    expect(parseSessionStatusMap('{"ses_1":"busy"}')).toBeNull();
  });
});

describe("mergeSessionStatusMaps", () => {
  test("跨实例的键互斥,合并即并集", () => {
    expect(
      mergeSessionStatusMaps([
        { ses_root: { type: "idle" } },
        { ses_sub: { type: "busy" } },
      ]),
    ).toEqual({ ses_root: { type: "idle" }, ses_sub: { type: "busy" } });
  });

  test("键碰撞时活跃态压过 idle(不得把运行中说成空闲)", () => {
    expect(mergeSessionStatusMaps([{ ses_1: { type: "busy" } }, { ses_1: { type: "idle" } }])).toEqual({
      ses_1: { type: "busy" },
    });
    expect(mergeSessionStatusMaps([{ ses_1: { type: "idle" } }, { ses_1: { type: "busy" } }])).toEqual({
      ses_1: { type: "busy" },
    });
  });

  test("两条都非 idle 时后者生效", () => {
    expect(mergeSessionStatusMaps([{ ses_1: { type: "busy" } }, { ses_1: { type: "retry" } }])).toEqual({
      ses_1: { type: "retry" },
    });
  });

  test("空扇出结果是空表", () => {
    expect(mergeSessionStatusMaps([])).toEqual({});
  });
});

describe("aggregateSessionStatus", () => {
  test("会话跑在子目录实例上时,聚合后 busy 出现在合并表里", async () => {
    // 本次修复的核心回归:默认实例回 {},会话真正的 busy 只存在于其 session 子目录。
    const asked: string[] = [];
    const response = await aggregateSessionStatus({
      directories: ["/ws", "/ws/dir_live"],
      send: (directory) => {
        asked.push(directory);
        return Promise.resolve(
          directory === "/ws" ? jsonOk({}) : jsonOk({ ses_1: { type: "busy" } }),
        );
      },
    });
    expect(asked).toEqual(["/ws", "/ws/dir_live"]);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await readJson(response)).toEqual({ ses_1: { type: "busy" } });
  });

  test("单目录扇出保持原样透传的语义", async () => {
    const response = await aggregateSessionStatus({
      directories: ["/repo"],
      send: () => Promise.resolve(jsonOk({ ses_9: { type: "busy" } })),
    });
    expect(await readJson(response)).toEqual({ ses_9: { type: "busy" } });
  });

  test("Phase 0 可观测性:失败目录经 log 回调记录(ok:false),快路径不刷日志", async () => {
    const lines: string[] = [];
    const error = await aggregateSessionStatus({
      directories: ["/ws", "/ws/dir_live"],
      send: (directory) =>
        Promise.resolve(directory === "/ws" ? jsonOk({}) : new Response("boom", { status: 500 })),
      log: (line) => lines.push(line),
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    const entries = lines.map((line) => JSON.parse(line.slice("[status-fanout] ".length)));
    expect(entries).toEqual([
      expect.objectContaining({ directory: "/ws/dir_live", ok: false }),
    ]);
  });

  test("Phase 0 可观测性：慢目录（≥1000ms）记 ok:true 慢日志，总耗时超阈值再记一条汇总", async () => {
    // 注入时钟：慢路径阈值 1000ms 不能用真实等待触发（测试会又慢又 flaky）。
    const realNow = Date.now;
    let tick = 0;
    Date.now = () => (tick += 1000);
    try {
      const lines: string[] = [];
      const response = await aggregateSessionStatus({
        directories: ["/ws"],
        send: () => Promise.resolve(jsonOk({ ses_1: { type: "busy" } })),
        log: (line) => lines.push(line),
      });
      expect(response.status).toBe(200);
      const entries = lines.map((line) => JSON.parse(line.slice("[status-fanout] ".length)));
      expect(entries).toEqual([
        expect.objectContaining({ directory: "/ws", ms: 1000, ok: true }),
        expect.objectContaining({ dirs: 1, ok: true }),
      ]);
      expect(entries[1]!.totalMs).toBeGreaterThanOrEqual(1000);
    } finally {
      Date.now = realNow;
    }
  });

  test("Phase 0 可观测性：快路径（<1000ms）一条日志都不记", async () => {
    const lines: string[] = [];
    await aggregateSessionStatus({
      directories: ["/ws"],
      send: () => Promise.resolve(jsonOk({})),
      log: (line) => lines.push(line),
    });
    expect(lines).toEqual([]);
  });

  test("任一上游非 2xx → 整体 502,不返回残缺的部分表", async () => {
    const attempt = aggregateSessionStatus({
      directories: ["/ws", "/ws/dir_live"],
      send: (directory) =>
        Promise.resolve(
          directory === "/ws"
            ? jsonOk({})
            : new Response("boom", { status: 500 }),
        ),
    });
    await expect(attempt).rejects.toThrow(ApiError);
    const error = await attempt.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    if (error instanceof ApiError) {
      expect(error.status).toBe(502);
      expect(error.code).toBe("opencode_request_failed");
      expect(error.details).toMatchObject({ directory: "/ws/dir_live", status: 500 });
    }
  });

  test("上游应答形状不可读 → 整体 502,绝不静默当成空表", async () => {
    const error = await aggregateSessionStatus({
      directories: ["/ws"],
      send: () => Promise.resolve(new Response("<html>proxy error</html>", { status: 200 })),
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    if (error instanceof ApiError) expect(error.status).toBe(502);
  });

  test("传输层裸错包成 502 opencode_request_failed", async () => {
    const error = await aggregateSessionStatus({
      directories: ["/ws"],
      send: () => Promise.reject(new TypeError("fetch failed")),
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    if (error instanceof ApiError) {
      expect(error.status).toBe(502);
      expect(error.code).toBe("opencode_request_failed");
    }
  });

  test("守卫已经给出的 ApiError(超时 504)原样保留", async () => {
    const error = await aggregateSessionStatus({
      directories: ["/ws"],
      send: () =>
        Promise.reject(new ApiError(504, "opencode_upstream_timeout", "OpenCode 上游响应超时")),
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    if (error instanceof ApiError) {
      expect(error.status).toBe(504);
      expect(error.code).toBe("opencode_upstream_timeout");
    }
  });
});
