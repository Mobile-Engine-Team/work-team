import { describe, expect, test } from "bun:test";

import { ApiError } from "./errors.js";
import {
  aggregatePendingHitlList,
  isOpencodePendingHitlListRequest,
  mergePendingHitlLists,
  parsePendingHitlList,
} from "./pending-hitl-aggregate.js";

function jsonOk(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

async function readJson(response: Response): Promise<unknown> {
  return JSON.parse(await response.text());
}

describe("isOpencodePendingHitlListRequest", () => {
  test("matches the two bare pending lists", () => {
    expect(isOpencodePendingHitlListRequest("GET", "/permission")).toBe(true);
    expect(isOpencodePendingHitlListRequest("GET", "/question")).toBe(true);
    expect(isOpencodePendingHitlListRequest("get", "/permission")).toBe(true);
  });

  test("tolerates a query string and a trailing slash", () => {
    expect(isOpencodePendingHitlListRequest("GET", "/permission?directory=%2Fws")).toBe(true);
    expect(isOpencodePendingHitlListRequest("GET", "/question/")).toBe(true);
  });

  test("ignores writes and every neighbouring route", () => {
    expect(isOpencodePendingHitlListRequest("POST", "/permission")).toBe(false);
    expect(isOpencodePendingHitlListRequest("GET", "/permissions")).toBe(false);
    expect(isOpencodePendingHitlListRequest("GET", "/permission/prm_1")).toBe(false);
    expect(isOpencodePendingHitlListRequest("GET", "/question/qst_1/reply")).toBe(false);
    expect(isOpencodePendingHitlListRequest("GET", "/question/qst_1/reject")).toBe(false);
    expect(isOpencodePendingHitlListRequest("GET", "/session/status")).toBe(false);
    expect(isOpencodePendingHitlListRequest("GET", "/session")).toBe(false);
  });
});

describe("parsePendingHitlList", () => {
  test("parses a list of request objects verbatim", () => {
    const payload = [{ id: "que_1", sessionID: "ses_1", questions: [{ question: "在吗" }] }];
    expect(parsePendingHitlList(JSON.stringify(payload))).toEqual(payload);
  });

  test("an empty list is a valid answer", () => {
    expect(parsePendingHitlList("[]")).toEqual([]);
  });

  test("shape mismatches are null, never a silent empty list", () => {
    expect(parsePendingHitlList("not json")).toBeNull();
    expect(parsePendingHitlList("{}")).toBeNull();
    expect(parsePendingHitlList("null")).toBeNull();
    expect(parsePendingHitlList('["que_1"]')).toBeNull();
    expect(parsePendingHitlList("[null]")).toBeNull();
  });
});

describe("mergePendingHitlLists", () => {
  test("跨实例的请求互斥,合并即拼接", () => {
    expect(
      mergePendingHitlLists([
        [{ id: "per_root", sessionID: "ses_root" }],
        [{ id: "que_sub", sessionID: "ses_sub" }],
      ]),
    ).toEqual([
      { id: "per_root", sessionID: "ses_root" },
      { id: "que_sub", sessionID: "ses_sub" },
    ]);
  });

  test("id 重复时首见优先(不把同一张卡下发两次)", () => {
    expect(
      mergePendingHitlLists([
        [{ id: "que_1", sessionID: "ses_1", marker: "first" }],
        [{ id: "que_1", sessionID: "ses_1", marker: "second" }],
      ]),
    ).toEqual([{ id: "que_1", sessionID: "ses_1", marker: "first" }]);
  });

  test("无 id 的条目原样保留", () => {
    expect(mergePendingHitlLists([[{ sessionID: "ses_1" }]])).toEqual([{ sessionID: "ses_1" }]);
  });

  test("空扇出结果是空列表", () => {
    expect(mergePendingHitlLists([])).toEqual([]);
  });
});

describe("aggregatePendingHitlList", () => {
  test("会话跑在子目录实例上时,聚合后子目录的待应答出现在列表里", async () => {
    // 本次修复的核心回归:root 实例回 [],真正的 pending 只存在于其 session 子目录。
    const asked: string[] = [];
    const response = await aggregatePendingHitlList({
      path: "/question",
      directories: ["/ws", "/ws/dir_live"],
      send: (directory) => {
        asked.push(directory);
        return Promise.resolve(
          directory === "/ws" ? jsonOk([]) : jsonOk([{ id: "que_sub", sessionID: "ses_sub" }]),
        );
      },
    });
    expect(asked).toEqual(["/ws", "/ws/dir_live"]);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await readJson(response)).toEqual([{ id: "que_sub", sessionID: "ses_sub" }]);
  });

  test("单目录扇出保持原样透传的语义", async () => {
    const response = await aggregatePendingHitlList({
      path: "/permission",
      directories: ["/repo"],
      send: () => Promise.resolve(jsonOk([{ id: "per_1" }])),
    });
    expect(await readJson(response)).toEqual([{ id: "per_1" }]);
  });

  test("任一上游非 2xx → 整体 502,不返回残缺的部分列表", async () => {
    const error = await aggregatePendingHitlList({
      path: "/question",
      directories: ["/ws", "/ws/dir_live"],
      send: (directory) =>
        Promise.resolve(directory === "/ws" ? jsonOk([]) : new Response("boom", { status: 500 })),
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    if (error instanceof ApiError) {
      expect(error.status).toBe(502);
      expect(error.code).toBe("opencode_request_failed");
      expect(error.details).toMatchObject({ directory: "/ws/dir_live", status: 500, path: "/question" });
    }
  });

  test("上游应答形状不可读 → 整体 502,绝不静默当成空列表", async () => {
    const error = await aggregatePendingHitlList({
      path: "/permission",
      directories: ["/ws"],
      send: () => Promise.resolve(new Response("<html>proxy error</html>", { status: 200 })),
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    if (error instanceof ApiError) expect(error.status).toBe(502);
  });

  test("传输层裸错包成 502 opencode_request_failed", async () => {
    const error = await aggregatePendingHitlList({
      path: "/permission",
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
    const error = await aggregatePendingHitlList({
      path: "/question",
      directories: ["/ws"],
      send: () => Promise.reject(new ApiError(504, "opencode_upstream_timeout", "OpenCode 上游响应超时")),
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    if (error instanceof ApiError) {
      expect(error.status).toBe(504);
      expect(error.code).toBe("opencode_upstream_timeout");
    }
  });
});
