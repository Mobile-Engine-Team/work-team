/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { StrictMode, act } from "react";
import type { Root } from "react-dom/client";

import type { UIMessage } from "ai";

import { installWindowMock } from "@/test/helpers/mock-window";
import type { OpenworkServerClient, OpenworkSessionMessage } from "@/app/lib/openwork-server";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { useSessionActivityStore } from "../status/session-activity-store";
import { transcriptKey } from "../sync/sync-types";
import { deriveRenderedSessionMessages } from "./session-render-state";
import { HISTORY_AUTO_WINDOW, HISTORY_HARD_WINDOW } from "./transcript-history-backfill";
import { useTranscriptHistoryBackfill } from "./use-transcript-history-backfill";

type HookInput = Parameters<typeof useTranscriptHistoryBackfill>[0];
type HookApi = ReturnType<typeof useTranscriptHistoryBackfill>;

const dom = new Window({ url: "http://localhost/" });
const descriptors = new Map<string, PropertyDescriptor | undefined>();
let restoreWindow: () => void;
let root: Root | undefined;
let createRoot: typeof import("react-dom/client").createRoot;
let latest: HookApi | null = null;

beforeAll(async () => {
  restoreWindow = installWindowMock(dom as unknown as Record<string, unknown>).restore;
  for (const [key, value] of Object.entries({
    document: dom.document,
    navigator: dom.navigator,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    DocumentFragment: dom.DocumentFragment,
    localStorage: dom.localStorage,
    sessionStorage: dom.sessionStorage,
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
});

beforeEach(() => {
  getReactQueryClient().clear();
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  latest = null;
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  dom.document.body.innerHTML = "";
});

afterAll(() => {
  restoreWindow();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

function rawMessage(id: string, created: number, text?: string): OpenworkSessionMessage {
  const info = { id, role: "assistant", parentID: "parent", sessionID: "session", time: { created } };
  const parts = text === undefined
    ? []
    : [{ id: `prt-${id}`, sessionID: "session", messageID: id, type: "text", text }];
  return { info, parts } as unknown as OpenworkSessionMessage;
}

/** 首屏窗口：140 条无部件的空壳消息（可展示过滤后为空）。 */
function snapshotWindow(): OpenworkSessionMessage[] {
  return Array.from({ length: 140 }, (_, index) => rawMessage(`msg-shell-${index}`, 1000 + index));
}

function olderContent(): OpenworkSessionMessage[] {
  return [
    rawMessage("msg-content-1", 100, "第一条真实回答"),
    rawMessage("msg-content-2", 101, "第二条真实回答"),
    rawMessage("msg-content-3", 102, "第三条真实回答"),
  ];
}

function fallbackItems(): OpenworkSessionMessage[] {
  return [...olderContent(), ...snapshotWindow()];
}

type Page = { items: OpenworkSessionMessage[] };
type Call = { sessionId: string; limit: number };

function createClient(
  handler: (sessionId: string, limit: number) => Promise<Page> | Page,
): { client: OpenworkServerClient; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    getSessionMessages: (_workspaceId: string, sessionId: string, options?: { limit?: number }) => {
      const limit = options?.limit ?? 0;
      calls.push({ sessionId, limit });
      return Promise.resolve(handler(sessionId, limit));
    },
  } as unknown as OpenworkServerClient;
  return { client, calls };
}

function buildInput(overrides: Partial<HookInput> = {}): HookInput {
  const { client } = createClient(() => ({ items: fallbackItems() }));
  return {
    client,
    workspaceId: "ws-test",
    serverWorkspaceId: "ws-test-server",
    sessionId: "ses-a",
    snapshotMessages: snapshotWindow(),
    initialWindowSize: 140,
    revertMessageId: null,
    autoEligible: true,
    ...overrides,
  };
}

function Probe({ input }: { input: HookInput }) {
  latest = useTranscriptHistoryBackfill(input);
  return null;
}

async function flush(times = 8) {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function render(input: HookInput, options: { strict?: boolean } = {}) {
  if (!root) {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  await act(async () => {
    root!.render(
      options.strict
        ? <StrictMode><Probe input={input} /></StrictMode>
        : <Probe input={input} />,
    );
    await flush();
  });
}

function renderedMessageIds(workspaceId: string, sessionId: string): string[] {
  const transcript = getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId));
  return deriveRenderedSessionMessages({ transcriptState: transcript }).map((message) => message.id);
}

test("最新一窗被过滤为空时自动扩窗一次，补出真实内容并判定穷尽", async () => {
  const { client, calls } = createClient(() => ({ items: fallbackItems() }));
  await render(buildInput({ client }));

  expect(calls).toHaveLength(1);
  expect(calls[0]?.limit).toBe(HISTORY_AUTO_WINDOW);
  expect(latest?.state.loading).toBe(false);
  expect(latest?.state.exhaustion).toBe("exhausted");
  expect(latest?.state.capped).toBe(false);
  expect(latest?.state.failure).toBe("none");
  expect(renderedMessageIds("ws-test", "ses-a")).toEqual(["msg-content-1", "msg-content-2", "msg-content-3"]);
});

test("满页仍无可展示内容时进入 capped（可能还有更早历史），不伪装成穷尽", async () => {
  const fullPage = Array.from({ length: HISTORY_AUTO_WINDOW }, (_, index) => rawMessage(`msg-full-${index}`, 2000 + index));
  const { client, calls } = createClient(() => ({ items: fullPage }));
  await render(buildInput({ client }));

  expect(calls).toHaveLength(1);
  expect(latest?.state.capped).toBe(true);
  expect(latest?.state.exhaustion).toBe("has-more");
  expect(latest?.state.failure).toBe("none");
  expect(renderedMessageIds("ws-test", "ses-a")).toEqual([]);
});

test("自动补全与手动滚顶共享 single-flight，不重复请求", async () => {
  let resolvePage: ((page: Page) => void) | null = null;
  const { client, calls } = createClient(() => new Promise<Page>((resolve) => { resolvePage = resolve; }));
  await render(buildInput({ client }));
  expect(calls).toHaveLength(1);
  expect(latest?.state.loading).toBe(true);

  let manual: Promise<boolean> | null = null;
  await act(async () => {
    manual = latest!.loadOlder();
    await flush(2);
  });
  expect(calls).toHaveLength(1);

  await act(async () => {
    resolvePage?.({ items: fallbackItems() });
    await manual;
    await flush();
  });
  expect(calls).toHaveLength(1);
  expect(renderedMessageIds("ws-test", "ses-a")).toHaveLength(3);
});

test("补全失败可重试，重试成功后补出内容", async () => {
  let attempt = 0;
  const { client, calls } = createClient(() => {
    attempt += 1;
    if (attempt === 1) {
      return Promise.reject(Object.assign(new Error("server error"), { status: 500 }));
    }
    return { items: fallbackItems() };
  });
  await render(buildInput({ client }));
  expect(latest?.state.failure).toBe("retryable");
  // 失败不能被写成历史穷尽或达到上限（SES-79/80 的核心守卫）
  expect(latest?.state.exhaustion).toBe("has-more");
  expect(latest?.state.capped).toBe(false);

  await act(async () => {
    await latest!.retry();
    await flush();
  });
  expect(calls).toHaveLength(2);
  expect(latest?.state.failure).toBe("none");
  expect(latest?.state.exhaustion).toBe("exhausted");
  expect(renderedMessageIds("ws-test", "ses-a")).toHaveLength(3);
});

test("404 视为当前环境不具备补全能力，不伪装空任务", async () => {
  const { client } = createClient(() => Promise.reject(Object.assign(new Error("not found"), { status: 404 })));
  await render(buildInput({ client }));

  expect(latest?.state.failure).toBe("unsupported");
  expect(latest?.state.exhaustion).toBe("unsupported");
  expect(latest?.state.capped).toBe(false);
});

test("StrictMode 双挂载只发起一次自动补全请求，且补全结果正常落地", async () => {
  const { client, calls } = createClient(() => ({ items: fallbackItems() }));
  await render(buildInput({ client }), { strict: true });
  expect(calls).toHaveLength(1);
  expect(latest?.state.loading).toBe(false);
  expect(latest?.state.exhaustion).toBe("exhausted");
  expect(renderedMessageIds("ws-test", "ses-a")).toHaveLength(3);
});

test("A→B 切换后 A 的迟到响应不写入 B", async () => {
  let resolveA: ((page: Page) => void) | null = null;
  const client = {
    getSessionMessages: (_workspaceId: string, sessionId: string) => {
      if (sessionId === "ses-a") return new Promise<Page>((resolve) => { resolveA = resolve; });
      return Promise.resolve({ items: snapshotWindow() });
    },
  } as unknown as OpenworkServerClient;

  await render(buildInput({ client, sessionId: "ses-a" }));
  await render(buildInput({ client, sessionId: "ses-b", autoEligible: false }));
  expect(latest?.state.loading).toBe(false);
  expect(latest?.state.exhaustion).toBe("has-more");

  await act(async () => {
    resolveA?.({ items: fallbackItems() });
    await flush();
  });
  expect(renderedMessageIds("ws-test", "ses-b")).toEqual([]);
  expect(latest?.state.loading).toBe(false);
});

test("卸载后的迟到响应不再写入缓存", async () => {
  let resolvePage: ((page: Page) => void) | null = null;
  const { client } = createClient(() => new Promise<Page>((resolve) => { resolvePage = resolve; }));
  await render(buildInput({ client }));
  await act(async () => {
    root?.unmount();
    root = undefined;
    resolvePage?.({ items: fallbackItems() });
    await flush();
  });
  expect(renderedMessageIds("ws-test", "ses-a")).toEqual([]);
});

test("capped 后继续查找请求 16384 窗口；满页仍无内容时到硬上限且不再可继续", async () => {
  const fullPage = (limit: number) =>
    Array.from({ length: limit }, (_, index) => rawMessage(`msg-full-${limit}-${index}`, 2000 + index));
  const { client, calls } = createClient((_sessionId, limit) => ({ items: fullPage(limit) }));
  await render(buildInput({ client }));
  expect(latest?.state.capped).toBe(true);
  expect(latest?.state.loadedWindow).toBe(HISTORY_AUTO_WINDOW);
  expect(latest?.canContinueSearch).toBe(true);

  await act(async () => {
    await latest!.continueSearch();
    await flush();
  });
  expect(calls.map((call) => call.limit)).toEqual([HISTORY_AUTO_WINDOW, HISTORY_HARD_WINDOW]);
  expect(latest?.state.capped).toBe(true);
  expect(latest?.state.loadedWindow).toBe(HISTORY_HARD_WINDOW);
  expect(latest?.canContinueSearch).toBe(false);
  expect(latest?.reachedHardLimit).toBe(true);
  expect(renderedMessageIds("ws-test", "ses-a")).toEqual([]);
});

test("快照本身不足首屏窗口时直接视为穷尽，不再做自动窗口探测", async () => {
  const { client, calls } = createClient(() => ({ items: [] }));
  await render(buildInput({
    client,
    snapshotMessages: Array.from({ length: 3 }, (_, index) => rawMessage(`msg-tiny-${index}`, 10 + index)),
  }));
  expect(calls).toEqual([]);
  expect(latest?.state.exhaustion).toBe("exhausted");
  expect(latest?.state.failure).toBe("none");
});

test("满页合并了更旧空壳后仍无可展示内容时进入 capped（真实合并路径）", async () => {
  const olderEmptyCount = HISTORY_AUTO_WINDOW - 140;
  const items = [
    ...Array.from({ length: olderEmptyCount }, (_, index) => rawMessage(`msg-older-empty-${index}`, 100 + index)),
    ...snapshotWindow(),
  ];
  const { client, calls } = createClient(() => ({ items }));
  await render(buildInput({ client }));
  expect(calls).toHaveLength(1);
  expect(latest?.state.capped).toBe(true);
  expect(latest?.state.exhaustion).toBe("has-more");
  expect(renderedMessageIds("ws-test", "ses-a")).toEqual([]);
});

test("手动 16384 失败后重试仍请求 16384（不退回自动窗口）", async () => {
  let hardAttempts = 0;
  const fullPage = (limit: number) =>
    Array.from({ length: limit }, (_, index) => rawMessage(`msg-full-${limit}-${index}`, 2000 + index));
  const { client, calls } = createClient((_sessionId, limit) => {
    if (limit === HISTORY_HARD_WINDOW) {
      hardAttempts += 1;
      if (hardAttempts === 1) throw Object.assign(new Error("timeout"), { status: 504 });
      return { items: snapshotWindow() };
    }
    return { items: fullPage(limit) };
  });
  await render(buildInput({ client }));
  expect(latest?.state.capped).toBe(true);
  await act(async () => {
    await latest!.continueSearch();
    await flush();
  });
  expect(latest?.state.failure).toBe("retryable");
  expect(calls.filter((call) => call.limit === HISTORY_HARD_WINDOW)).toHaveLength(1);
  await act(async () => {
    await latest!.retry();
    await flush();
  });
  expect(calls.filter((call) => call.limit === HISTORY_HARD_WINDOW)).toHaveLength(2);
});
