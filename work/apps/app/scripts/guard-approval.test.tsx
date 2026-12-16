/** @jsxImportSource react */
import { beforeAll, afterAll, test, expect, spyOn } from "bun:test";
import { Window } from "happy-dom";
import type { GuardApproval, GuardApprovalEvent } from "@openwork/types/venusguard-approval";
import { isGuardApprovalEvent } from "@openwork/types/venusguard-approval";
import { readApprovalStream } from "../src/react-app/domains/session/guard-approval/transport";

const approval: GuardApproval = { approvalId: "one", sessionId: "session", callId: "call", tool: "bash",
  operation: "execute", preview: "echo 中文", expiresAt: Date.now() + 60_000,
  rules: [{ ruleId: "R001", nameZh: "命令执行", categoryZh: "命令", severity: "high" }] };
const dom = new Window({ url: "http://localhost" });
const saved = new Map<string, PropertyDescriptor | undefined>();
beforeAll(() => {
  for (const [key, value] of Object.entries({ window: dom, document: dom.document, navigator: dom.navigator,
    PointerEvent: dom.PointerEvent, MouseEvent: dom.MouseEvent, KeyboardEvent: dom.KeyboardEvent,
    HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, DocumentFragment: dom.DocumentFragment,
    MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom), requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom), IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
});
afterAll(async () => {
  await dom.happyDOM.close();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
  }
});

test("SSE 分字节中文、CRLF、多行数据与事件顺序", async () => {
  const events: GuardApprovalEvent[] = [];
  const content = `event: hello\r\ndata: {}\r\n\r\nevent: approval.requested\r\ndata: ${JSON.stringify(approval)}\r\n\r\nevent: approval.resolved\ndata: {\ndata: "approvalId":"one","sessionId":"session","decision":"deny"}\n\n`;
  const bytes = new TextEncoder().encode(content);
  const stream = new ReadableStream<Uint8Array>({ start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close(); } });
  await expect(readApprovalStream(new Response(stream, { headers: { "Content-Type": "text/event-stream" } }), event => events.push(event))).rejects.toThrow("closed");
  expect(events.map(event => event.type)).toEqual(["approval.requested", "approval.resolved"]);
  expect(events[0]).toEqual({ type: "approval.requested", data: approval });
});

test("畸形审批不能打开弹窗，正常快照与终结通过契约检查", () => {
  expect(isGuardApprovalEvent({ type: "approval.requested", data: { ...approval, rules: [] } })).toBe(false);
  expect(isGuardApprovalEvent({ type: "approval.snapshot", data: [approval] })).toBe(true);
  expect(isGuardApprovalEvent({ type: "approval.resolved", data: { approvalId: "one", sessionId: "session", decision: "always" } })).toBe(false);
});

test("真实弹窗：默认拒绝焦点、遮罩不关闭、Enter 不放行、Esc 拒绝、点击允许回传一次", async () => {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { GuardApprovalDialog } = await import("../src/react-app/domains/session/guard-approval/dialog");
  const { t } = await import("../src/i18n");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); const decisions: string[] = [];
  try {
    await act(async () => { root.render(<GuardApprovalDialog approval={approval} busy={false} onReply={decision => decisions.push(decision)} />); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    const popup = document.querySelector('[data-slot="dialog-content"]');
    const backdrop = document.querySelector('[data-slot="dialog-overlay"]');
    const buttons = Array.from(document.querySelectorAll("button"));
    const allow = buttons.find(button => button.textContent === t("guard_approval.allow"));
    const reject = buttons.find(button => button.textContent === t("guard_approval.deny"));
    expect(popup).not.toBeNull(); expect(document.activeElement === reject).toBe(true);
    if (!allow || !reject || !backdrop) throw new Error("缺少审批控件");
    await act(async () => { backdrop.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); backdrop.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(decisions).toEqual([]);
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    await act(async () => { allow.focus(); allow.dispatchEvent(enter); });
    expect(enter.defaultPrevented).toBe(true); expect(decisions).toEqual([]);
    await act(async () => { allow.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(decisions).toEqual(["deny"]);
    await act(async () => allow.click()); expect(decisions).toEqual(["deny", "allow"]);
  } finally { await act(async () => root.unmount()); host.remove(); }
});


test("坏事件和快照坏项不拆掉健康流，后续审批仍可接收", async () => {
  const warnings: string[] = []; const events: GuardApprovalEvent[] = [];
  const content = `event: approval.requested\ndata: {bad\n\nevent: approval.resolved\ndata: {}\n\nevent: approval.snapshot\ndata: ${JSON.stringify([approval, { broken: true }])}\n\nevent: approval.requested\ndata: ${JSON.stringify(approval)}\n\n`;
  const response = new Response(new TextEncoder().encode(content), { headers: { "Content-Type": "text/event-stream" } });
  await expect(readApprovalStream(response, event => events.push(event), reason => warnings.push(reason))).rejects.toThrow("closed");
  expect(warnings).toHaveLength(3);
  expect(events).toEqual([{ type: "approval.snapshot", data: [approval] }, { type: "approval.requested", data: approval }]);
});

test("持续重连超过原有 21 次预算，健康一分钟后重置退避，卸载终止", async () => {
  const { maintainApprovalConnection } = await import("../src/react-app/domains/session/guard-approval/connection");
  const controller = new AbortController(); const delays: number[] = []; let calls = 0; let now = 0;
  await maintainApprovalConnection({ signal: controller.signal, now: () => now,
    connect: async connected => { calls++; if (calls === 26) { connected(); now += 60_000; } if (calls === 27) controller.abort(); },
    disconnected: () => {}, wait: async delay => { delays.push(delay); },
  });
  expect(calls).toBe(27); expect(delays.slice(0, 6)).toEqual([1000, 2000, 4000, 8000, 16000, 30000]);
  expect(delays[24]).toBe(30000); expect(delays[25]).toBe(1000);
});

test("厂商 HTTP 回执无需 sessionId，必须对应本次编号和选择", async () => {
  const { replyGuardApproval } = await import("../src/react-app/domains/session/guard-approval/transport");
  let data = { approvalId: "one", decision: "allow" };
  const requests: RequestInit[] = [];
  const fetchMock = spyOn(globalThis, "fetch").mockImplementation(async (_url, options) => {
    if (options) requests.push(options);
    return Response.json({ ok: true, data });
  });
  try {
    const connection = { normalizedBaseUrl: "http://localhost/", resolvedToken: "client-token" };
    const send = () => replyGuardApproval(connection, "one", "allow", AbortSignal.timeout(1000));
    expect((await send()).decision).toBe("allow");
    expect(requests[0].headers).toMatchObject({ Authorization: "Bearer client-token" });
    expect(requests[0].body).toBe(JSON.stringify({ decision: "allow" }));
    data = { approvalId: "other", decision: "allow" }; await expect(send()).rejects.toThrow("Invalid approval reply");
    data = { approvalId: "one", decision: "deny" }; await expect(send()).rejects.toThrow("Invalid approval reply");
  } finally { fetchMock.mockRestore(); }
});

test("真实宿主：SSE 断开不取消已发出的回复，会话卸载会取消", async () => {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { GuardApprovalHost } = await import("../src/react-app/domains/session/guard-approval/host");
  const { t } = await import("../src/i18n");
  const connection = { normalizedBaseUrl: "http://localhost", resolvedToken: "client" };
  const resolveConnection = async () => connection;
  let closeStream: () => void = () => { throw new Error("stream not ready"); };
  let replySignal: AbortSignal | null | undefined;
  let replyStarted = false;
  const fetchMock = spyOn(globalThis, "fetch").mockImplementation(async (_url, options) => {
    if (options?.method === "POST") {
      replyStarted = true; replySignal = options.signal;
      return new Promise<Response>((_resolve, reject) => options.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    }
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new TextEncoder().encode(`event: approval.requested\ndata: ${JSON.stringify(approval)}\n\n`));
      closeStream = () => controller.close();
    } });
    return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
  });
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => { root.render(<GuardApprovalHost sessionId="session" resolveConnection={resolveConnection} />); });
    const allow = Array.from(document.querySelectorAll("button")).find(button => button.textContent === t("guard_approval.allow"));
    if (!allow) throw new Error("审批弹窗未打开");
    await act(async () => allow.click()); expect(replyStarted).toBe(true);
    await act(async () => closeStream()); expect(replySignal?.aborted).toBe(false);
    await act(async () => root.unmount()); expect(replySignal?.aborted).toBe(true);
  } finally { fetchMock.mockRestore(); host.remove(); }
});


async function hostFixture() {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { GuardApprovalHost } = await import("../src/react-app/domains/session/guard-approval/host");
  const { t } = await import("../src/i18n");
  const { toast } = await import("../src/components/ui/sonner");
  const warnings: string[] = [];
  const toastMock = spyOn(toast, "error").mockImplementation(message => { warnings.push(String(message)); return "fixture"; });
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  let acknowledge: (response: Response) => void = () => {};
  let fail: (error: Error) => void = () => {};
  let posts = 0;
  const signals: (AbortSignal | null | undefined)[] = [];
  const fetchMock = spyOn(globalThis, "fetch").mockImplementation(async (_url, options) => {
    if (options?.method === "POST") {
      posts++;
      return new Promise<Response>((resolve, reject) => {
        acknowledge = resolve; fail = reject;
        options.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    }
    signals.push(options?.signal);
    return new Response(new ReadableStream<Uint8Array>({ start(controller) {
      stream = controller;
      controller.enqueue(new TextEncoder().encode(`event: approval.snapshot\ndata: ${JSON.stringify([approval])}\n\n`));
    } }), { headers: { "Content-Type": "text/event-stream" } });
  });
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container);
  const resolveConnection = async () => ({ normalizedBaseUrl: "http://localhost", resolvedToken: "fixture" });
  const render = async (account: string) => act(async () => root.render(<GuardApprovalHost key={`${account}:session`} sessionId="session" resolveConnection={resolveConnection} />));
  await render("first");
  return { act, warnings, signals, render, posts: () => posts,
    dialog: () => document.querySelector('[data-slot="dialog-content"]'),
    async allow() { const button = Array.from(document.querySelectorAll("button")).find(button => button.textContent === t("guard_approval.allow")); if (!button) throw new Error("缺少允许按钮"); await act(async () => button.click()); return button; },
    async ack() { await act(async () => acknowledge(Response.json({ ok: true, data: { approvalId: "one", decision: "allow" } }))); },
    async networkError() { await act(async () => fail(new Error("response lost"))); },
    async resolved(decision: "allow" | "deny" | "timeout" | "unavailable") { await act(async () => stream?.enqueue(new TextEncoder().encode(`event: approval.resolved\ndata: ${JSON.stringify({approvalId: "one", sessionId: "session", decision})}\n\n`))); },
    async close() { await act(async () => root.unmount()); fetchMock.mockRestore(); toastMock.mockRestore(); container.remove(); },
  };
}

test("HTTP 回执先到只锁定按钮，SSE 终态到达才移除弹窗", async () => {
  const fixture = await hostFixture();
  try {
    const button = await fixture.allow(); await fixture.ack();
    expect(fixture.dialog()).not.toBeNull(); expect(button.disabled).toBe(true);
    expect(fixture.posts()).toBe(1); expect(fixture.warnings).toEqual([]);
    await fixture.resolved("allow"); expect(fixture.dialog()).toBeNull(); expect(fixture.warnings).toEqual([]);
  } finally { await fixture.close(); }
});

const terminalDecisions: ("allow" | "deny" | "timeout" | "unavailable")[] = ["allow", "deny", "timeout", "unavailable"];
for (const decision of terminalDecisions) {
  test(`SSE ${decision} 先到、HTTP 回执丢失时不误报提交失败或再次回复`, async () => {
    const fixture = await hostFixture();
    try {
      await fixture.allow(); await fixture.resolved(decision); await fixture.networkError();
      expect(fixture.dialog()).toBeNull(); expect(fixture.posts()).toBe(1);
      expect(fixture.warnings).toHaveLength(decision === "unavailable" ? 1 : 0);
    } finally { await fixture.close(); }
  });
}

test("回复结果未知时不自动重发，也不宣称已允许或已拒绝", async () => {
  const fixture = await hostFixture();
  try {
    const button = await fixture.allow(); await fixture.networkError();
    expect(fixture.posts()).toBe(1); expect(button.disabled).toBe(true);
    expect(fixture.warnings).toHaveLength(1); expect(fixture.dialog()).not.toBeNull();
    await fixture.resolved("deny"); expect(fixture.dialog()).toBeNull();
  } finally { await fixture.close(); }
});

test("账号变化重新挂载订阅，终止旧账号连接及等待中的回复", async () => {
  const fixture = await hostFixture();
  try {
    await fixture.allow(); await fixture.render("second");
    expect(fixture.signals).toHaveLength(2); expect(fixture.signals[0]?.aborted).toBe(true);
    expect(fixture.signals[1]?.aborted).toBe(false); expect(fixture.warnings).toEqual([]);
  } finally { await fixture.close(); }
});


test("网络上线重建连接会结束旧等待，旧回调不清理新快照", async () => {
  const fixture = await hostFixture();
  try {
    await fixture.allow(); await fixture.ack();
    await fixture.act(async () => { window.dispatchEvent(new window.Event("online")); });
    expect(fixture.signals).toHaveLength(2); expect(fixture.signals[0]?.aborted).toBe(true);
    expect(fixture.dialog()).not.toBeNull(); expect(fixture.posts()).toBe(1);
    expect(fixture.warnings).toHaveLength(1);
  } finally { await fixture.close(); }
});
