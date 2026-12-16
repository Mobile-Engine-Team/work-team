import { afterEach, expect, spyOn, test } from "bun:test";
import { createOpenworkServerClient, isOpenworkRequestTimeoutError, OpenworkServerError } from "./openwork-server";
import { StartupCoordinator } from "@/react-app/shell/startup-coordinator";
import { installWindowMock } from "@/test/helpers/mock-window";
import { acceptIdentitySnapshot, getIdentitySnapshot } from "./execution-identity";

const originalFetch = globalThis.fetch;
const originalSetTimeout = globalThis.setTimeout;
const encoder = new TextEncoder();
let restoreWindow = () => {};
let restoreTimers = () => {};
let finishBody = () => {};

function login(accountId: string) {
  const identity = { accountId, authSessionId: `${accountId}-session`, identityGeneration: getIdentitySnapshot().snapshotVersion + 2 };
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity, phase: "idle", operationId: null, error: null });
  return identity;
}

function clientForTest() {
  restoreWindow = installWindowMock({ __MOBILEWORK_ELECTRON__: {} }).restore;
  return createOpenworkServerClient({ baseUrl: "http://127.0.0.1:43199", token: "test", expectedIdentity: login("body-budget") });
}

function pendingResponse(options: { status?: number; partial?: string; rest?: string; neverFinishCancel?: boolean } = {}) {
  let signal: AbortSignal | null | undefined;
  let cancelCount = 0;
  let cancelReason: unknown;
  let closed = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(options.partial ?? '{"items":['));
      finishBody = () => {
        if (closed) return;
        closed = true;
        controller.enqueue(encoder.encode(options.rest ?? "]}"));
        controller.close();
      };
    },
    cancel(reason) {
      closed = true;
      cancelCount++;
      cancelReason = reason;
      if (options.neverFinishCancel) return new Promise<void>(() => {});
    },
  });
  globalThis.fetch = async (_url, init) => {
    signal = init?.signal;
    return new Response(body, { status: options.status ?? 200, headers: { "content-type": "application/json" } });
  };
  return { get signal() { return signal; }, get cancelCount() { return cancelCount; }, get cancelReason() { return cancelReason; } };
}

async function settledWithin<T>(request: Promise<T>, limitMs: number) {
  const observed: Promise<{ kind: "resolved"; value: T } | { kind: "rejected"; error: unknown }> = request.then(
    value => ({ kind: "resolved", value }), (error: unknown) => ({ kind: "rejected", error }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([observed, new Promise<{ kind: "pending" }>(resolve => {
      timer = originalSetTimeout(() => resolve({ kind: "pending" }), limitMs);
    })]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function expectTimedOut(request: Promise<unknown>, limitMs = 400) {
  const result = await settledWithin(request, limitMs);
  expect(result.kind).toBe("rejected");
  if (result.kind !== "rejected") throw new Error("请求没有在预算内失败");
  expect(isOpenworkRequestTimeoutError(result.error)).toBe(true);
  return result.error;
}

function shortenBinaryBudget() {
  // 只加速公开文件端点既有的 60 秒预算；测试截止计时仍走真实时钟。
  const timer = spyOn(globalThis, "setTimeout").mockImplementation(new Proxy(originalSetTimeout, {
    apply(target, receiver, args) {
      const [handler, delay, ...rest] = args;
      return Reflect.apply(target, receiver, [handler, delay === 60_000 ? 25 : delay, ...rest]);
    },
  }));
  restoreTimers = () => timer.mockRestore();
}

afterEach(() => {
  finishBody();
  finishBody = () => {};
  restoreTimers();
  restoreTimers = () => {};
  globalThis.fetch = originalFetch;
  restoreWindow();
  restoreWindow = () => {};
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity: null, phase: "idle", operationId: null, error: null });
});

test("启动工作区读取的真实 8 秒预算覆盖正文，失败后可显式重试", async () => {
  const client = clientForTest();
  const response = pendingResponse({ rest: '],"activeId":null}' });
  const coordinator = new StartupCoordinator();
  let failure: unknown;
  let completedReads = 0;
  coordinator.configure("body-budget", async () => {}, error => { failure = error; });
  const reading = coordinator.requestRefresh(async () => { await client.listWorkspaces(); completedReads++; });
  const result = await settledWithin(reading, 8_350);
  expect(result.kind).toBe("resolved");
  expect(completedReads).toBe(0);
  expect(isOpenworkRequestTimeoutError(failure)).toBe(true);
  expect(response.signal?.aborted).toBe(true);
  expect(response.cancelCount).toBe(1);
  globalThis.fetch = async () => Response.json({ items: [], activeId: null });
  coordinator.retry();
  await coordinator.requestRefresh(async () => { await client.listWorkspaces(); completedReads++; });
  expect(completedReads).toBe(1);
}, 12_000);

test("JSON 正文超时会取消底层流并携带超时原因", async () => {
  const client = clientForTest();
  const response = pendingResponse();
  const error = await expectTimedOut(client.listSessions("workspace", { timeoutMs: 25 }));
  expect(response.signal?.aborted).toBe(true);
  expect(response.cancelCount).toBe(1);
  expect(response.cancelReason).toBe(error);
});

test("401 响应的错误正文也受同一预算限制", async () => {
  const client = clientForTest();
  const response = pendingResponse({ status: 401, partial: '{"message":"', rest: 'expired"}' });
  await expectTimedOut(client.listSessions("workspace", { timeoutMs: 25 }));
  expect(response.cancelCount).toBe(1);
});

test("文件下载的二进制正文受预算限制并被实际取消", async () => {
  const client = clientForTest();
  const response = pendingResponse({ partial: "binary" });
  shortenBinaryBudget();
  await expectTimedOut(client.downloadWorkspaceFile("workspace", "report.pdf"));
  expect(response.signal?.aborted).toBe(true);
  expect(response.cancelCount).toBe(1);
});

test("multipart 上传的响应正文受预算限制并被实际取消", async () => {
  const client = clientForTest();
  const response = pendingResponse({ partial: '{"path":"', rest: 'inbox/input.txt"}' });
  shortenBinaryBudget();
  await expectTimedOut(client.uploadInbox("workspace", new File(["input"], "input.txt")));
  expect(response.signal?.aborted).toBe(true);
  expect(response.cancelCount).toBe(1);
});

test("身份撤销立即取消正在读取的正文，不等待请求预算", async () => {
  const client = clientForTest();
  const response = pendingResponse({ neverFinishCancel: true });
  const request = client.listSessions("workspace", { timeoutMs: 5_000 });
  // 先让响应头和首块正文进入消费，再撤销身份。
  await new Promise(resolve => originalSetTimeout(resolve, 0));
  login("replacement");
  const result = await settledWithin(request, 400);
  expect(result.kind).toBe("rejected");
  if (result.kind !== "rejected") throw new Error("旧身份正文读取没有结束");
  expect(result.error).toMatchObject({ causeCode: "execution_identity_stale" });
  expect(response.signal?.aborted).toBe(true);
  expect(response.cancelCount).toBe(1);
});

test("底层 cancel 不结束时，超时仍释放上层请求", async () => {
  const client = clientForTest();
  const response = pendingResponse({ neverFinishCancel: true });
  await expectTimedOut(client.listSessions("workspace", { timeoutMs: 25 }));
  expect(response.cancelCount).toBe(1);
});

test("正常分块 JSON 保留跨块 UTF-8 字符", async () => {
  const client = clientForTest();
  const expected = { items: [{ id: "会话一", title: "中文正文", slug: "session-one",
    projectID: "project", directory: "/workspace", version: "1", time: { created: 1, updated: 1 } }] };
  const data = encoder.encode(JSON.stringify(expected));
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    for (const byte of data) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  } });
  globalThis.fetch = async () => new Response(body);
  expect(await client.listSessions("workspace", { timeoutMs: 100 })).toEqual(expected);
});

test("正常二进制响应保持字节与下载元数据", async () => {
  const client = clientForTest();
  const expected = Uint8Array.of(0, 255, 128, 34, 10);
  globalThis.fetch = async () => new Response(expected, { headers: {
    "content-type": "application/pdf", "content-disposition": "attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A.pdf",
  } });
  const result = await client.downloadWorkspaceFile("workspace", "report.pdf");
  expect(new Uint8Array(result.data)).toEqual(expected);
  expect(result.contentType).toBe("application/pdf");
  expect(result.filename).toBe("报告.pdf");
});

test("正常 multipart 上传和完整 401 错误保持既有返回语义", async () => {
  const client = clientForTest();
  globalThis.fetch = async (_url, init) => {
    expect(init?.body).toBeInstanceOf(FormData);
    return Response.json({ ok: true, path: "inbox/input.txt", bytes: 5 });
  };
  expect(await client.uploadInbox("workspace", new File(["input"], "input.txt")))
    .toEqual({ ok: true, path: "inbox/input.txt", bytes: 5 });
  globalThis.fetch = async () => Response.json({ code: "token_expired", message: "expired" }, { status: 401 });
  const result = await settledWithin(client.listSessions("workspace", { timeoutMs: 100 }), 400);
  expect(result.kind).toBe("rejected");
  if (result.kind !== "rejected") throw new Error("401 没有返回错误");
  expect(result.error).toBeInstanceOf(OpenworkServerError);
  expect(result.error).toMatchObject({ status: 401 });
  expect(isOpenworkRequestTimeoutError(result.error)).toBe(false);
});
