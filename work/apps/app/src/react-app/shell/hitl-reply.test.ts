import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { useSessionActivityStore } from "../domains/session/status/session-activity-store";
import {
  registerSessionDirectory,
  resetSessionDirectoryRegistry,
} from "../../app/lib/session-directory-registry";
import { replyPermissionSessionless, replyQuestionSessionless } from "./hitl-reply";

const WS = "ws_hitl";
const SES = "ses_hitl";

type RecordedRequest = {
  method: string | undefined;
  url: string | undefined;
  directoryHeader: string | null;
  body: string;
};

let server: Server;
let baseUrl = "";
let recorded: RecordedRequest[] = [];
let nextStatus = 200;
let nextBody = "{}";

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const headerValue = req.headers["x-opencode-directory"];
      recorded.push({
        method: req.method,
        url: req.url,
        directoryHeader: Array.isArray(headerValue) ? (headerValue[0] ?? null) : (headerValue ?? null),
        body: Buffer.concat(chunks).toString("utf8"),
      });
      res.writeHead(nextStatus, { "Content-Type": "application/json" });
      res.end(nextBody);
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address: string | AddressInfo | null = server.address();
  if (!address || typeof address === "string") {
    throw new Error("test server did not bind a TCP port");
  }
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(() => {
  server.close();
});

beforeEach(() => {
  recorded = [];
  nextStatus = 200;
  nextBody = "{}";
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  resetSessionDirectoryRegistry();
});

const seedWaitingMirror = (kind: "permission" | "question", requestId: string) => {
  useSessionActivityStore.getState().setWaitingRequest(WS, SES, kind, requestId, true);
};

const waitingIds = (kind: "permission" | "question") => {
  const record = useSessionActivityStore.getState().recordsByWorkspaceId[WS]?.[SES];
  return kind === "permission" ? record?.waitingPermissionIds : record?.waitingQuestionIds;
};

describe("hitl-reply 无目录单一出口", () => {
  test("permission reply:线上无任何 directory(query 与 header 均无),成功即清卡", async () => {
    let dropped = 0;
    let stale = 0;
    await replyPermissionSessionless({
      baseUrl,
      requestID: "req-1",
      workspaceId: WS,
      reply: "once",
      drop: () => {
        dropped += 1;
      },
      onStale: () => {
        stale += 1;
      },
    });
    expect(recorded).toHaveLength(1);
    const request = recorded[0];
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe("/permission/req-1/reply");
    expect(request?.url ?? "").not.toContain("directory=");
    expect(request?.directoryHeader).toBeNull();
    expect(JSON.parse(request?.body ?? "{}")).toEqual({ reply: "once" });
    expect(dropped).toBe(1);
    expect(stale).toBe(0);
  });

  test("permission reply:404 PermissionNotFoundError → 清卡 + stale 提示,不抛错", async () => {
    nextStatus = 404;
    nextBody = JSON.stringify({
      _tag: "PermissionNotFoundError",
      message: "Permission request not found",
    });
    let dropped = 0;
    let stale = 0;
    await replyPermissionSessionless({
      baseUrl,
      requestID: "req-2",
      workspaceId: WS,
      reply: "reject",
      drop: () => {
        dropped += 1;
      },
      onStale: () => {
        stale += 1;
      },
    });
    expect(dropped).toBe(1);
    expect(stale).toBe(1);
  });

  test("permission reply:其它错误 → 抛出,不清卡、不提示 stale", async () => {
    nextStatus = 500;
    nextBody = JSON.stringify({ message: "engine exploded" });
    let dropped = 0;
    let stale = 0;
    await expect(
      replyPermissionSessionless({
        baseUrl,
        requestID: "req-3",
        workspaceId: WS,
        reply: "always",
        drop: () => {
          dropped += 1;
        },
        onStale: () => {
          stale += 1;
        },
      }),
    ).rejects.toThrow();
    expect(dropped).toBe(0);
    expect(stale).toBe(0);
  });

  test("question reply:线上无任何 directory,answers 原样透传,成功即清卡", async () => {
    let dropped = 0;
    let stale = 0;
    await replyQuestionSessionless({
      baseUrl,
      requestID: "req-9",
      workspaceId: WS,
      answers: [["答案A"], ["答案B-1", "答案B-2"]],
      drop: () => {
        dropped += 1;
      },
      onStale: () => {
        stale += 1;
      },
    });
    expect(recorded).toHaveLength(1);
    const request = recorded[0];
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe("/question/req-9/reply");
    expect(request?.url ?? "").not.toContain("directory=");
    expect(request?.directoryHeader).toBeNull();
    expect(JSON.parse(request?.body ?? "{}")).toEqual({
      answers: [["答案A"], ["答案B-1", "答案B-2"]],
    });
    expect(dropped).toBe(1);
    expect(stale).toBe(0);
  });

  test("question reply:404 Question request not found → 清卡 + stale 提示,不抛错", async () => {
    nextStatus = 404;
    nextBody = JSON.stringify({ name: "QuestionNotFoundError", message: "Question request not found" });
    let dropped = 0;
    let stale = 0;
    await replyQuestionSessionless({
      baseUrl,
      requestID: "req-10",
      workspaceId: WS,
      answers: [["x"]],
      drop: () => {
        dropped += 1;
      },
      onStale: () => {
        stale += 1;
      },
    });
    expect(dropped).toBe(1);
    expect(stale).toBe(1);
  });
});

describe("hitl-reply 收口成对清理 store 等待镜像(侧栏「待确认」事实源)", () => {
  test("permission 成功:清卡的同时清掉镜像,徽章不再残留", async () => {
    seedWaitingMirror("permission", "req-1");
    expect(useSessionActivityStore.getState().getStatus(WS, SES)).toBe("waiting");

    await replyPermissionSessionless({
      baseUrl,
      requestID: "req-1",
      workspaceId: WS,
      reply: "once",
      drop: () => {},
      onStale: () => {},
    });

    expect(waitingIds("permission")).toEqual([]);
    expect(useSessionActivityStore.getState().getStatus(WS, SES)).toBe("idle");
  });

  test("permission stale(404):引擎绝不会再发 replied 事件,镜像仍被收口清掉", async () => {
    nextStatus = 404;
    nextBody = JSON.stringify({
      _tag: "PermissionNotFoundError",
      message: "Permission request not found",
    });
    seedWaitingMirror("permission", "req-2");

    await replyPermissionSessionless({
      baseUrl,
      requestID: "req-2",
      workspaceId: WS,
      reply: "once",
      drop: () => {},
      onStale: () => {},
    });

    expect(waitingIds("permission")).toEqual([]);
    expect(useSessionActivityStore.getState().getStatus(WS, SES)).toBe("idle");
  });

  test("permission 真失败(500):抛出且镜像保留 —— 请求仍未应答,徽章不能清", async () => {
    nextStatus = 500;
    nextBody = JSON.stringify({ message: "engine exploded" });
    seedWaitingMirror("permission", "req-3");

    await expect(
      replyPermissionSessionless({
        baseUrl,
        requestID: "req-3",
        workspaceId: WS,
        reply: "once",
        drop: () => {},
        onStale: () => {},
      }),
    ).rejects.toThrow();

    expect(waitingIds("permission")).toEqual(["req-3"]);
    expect(useSessionActivityStore.getState().getStatus(WS, SES)).toBe("waiting");
  });

  test("question 成功:清卡的同时清掉 question 镜像", async () => {
    seedWaitingMirror("question", "req-9");
    expect(useSessionActivityStore.getState().getStatus(WS, SES)).toBe("waiting");

    await replyQuestionSessionless({
      baseUrl,
      requestID: "req-9",
      workspaceId: WS,
      answers: [["x"]],
      drop: () => {},
      onStale: () => {},
    });

    expect(waitingIds("question")).toEqual([]);
    expect(useSessionActivityStore.getState().getStatus(WS, SES)).toBe("idle");
  });
});

describe("hitl-reply 带会话真实目录（服务端以它为首选候选）", () => {
  const DIR = "/ws/2026-09-21-10-00-00";

  test("permission reply:注册表有该会话 → query 带 directory", async () => {
    registerSessionDirectory(WS, SES, DIR);
    let dropped = 0;

    await replyPermissionSessionless({
      baseUrl,
      requestID: "req-dir-1",
      workspaceId: WS,
      sessionId: SES,
      reply: "once",
      drop: () => {
        dropped += 1;
      },
      onStale: () => {},
    });

    expect(recorded).toHaveLength(1);
    const url = new URL(recorded[0]!.url!, "http://placeholder");
    expect(url.pathname).toBe("/permission/req-dir-1/reply");
    expect(url.searchParams.get("directory")).toBe(DIR);
    expect(dropped).toBe(1);
  });

  test("question reply:同口径带上会话真实目录", async () => {
    registerSessionDirectory(WS, SES, DIR);

    await replyQuestionSessionless({
      baseUrl,
      requestID: "req-dir-2",
      workspaceId: WS,
      sessionId: SES,
      answers: [["x"]],
      drop: () => {},
      onStale: () => {},
    });

    expect(recorded).toHaveLength(1);
    const url = new URL(recorded[0]!.url!, "http://placeholder");
    expect(url.pathname).toBe("/question/req-dir-2/reply");
    expect(url.searchParams.get("directory")).toBe(DIR);
  });

  test("注册表没有该会话 → 退回无目录，交由服务端扇出", async () => {
    await replyPermissionSessionless({
      baseUrl,
      requestID: "req-dir-3",
      workspaceId: WS,
      sessionId: "ses_unknown",
      reply: "once",
      drop: () => {},
      onStale: () => {},
    });

    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.url).toBe("/permission/req-dir-3/reply");
  });
});
