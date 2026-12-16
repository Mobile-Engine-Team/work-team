/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { UIMessage } from "ai";
import { createOpenworkServerClient } from "@/app/lib/openwork-server";
import { opencodeMessageMetadata } from "../sync/opencode-message-metadata";
import type { Root } from "react-dom/client";
import { installWindowMock } from "@/test/helpers/mock-window";
import { t } from "@/i18n";
import type { ContextUsage } from "../../auth/mobilework-client";

const dom = new Window({ url: "http://localhost/" });
const descriptors = new Map<string, PropertyDescriptor | undefined>();
let restoreWindow: () => void;
let root: Root | undefined;
let createRoot: typeof import("react-dom/client").createRoot;
let ContextUsageView: typeof import("./context-usage-indicator").ContextUsageView;
let ContextUsageIndicator: typeof import("./context-usage-indicator").ContextUsageIndicator;
const usage: ContextUsage = { used: 270000, capacity: 262144, source: "usage", messageId: "previous", breakdown: [{ source: "messages", chars: 100, percent: 100 }] };

beforeAll(async () => {
  restoreWindow = installWindowMock(dom as unknown as Record<string, unknown>).restore;
  for (const [name, value] of Object.entries({
    document: dom.document, navigator: dom.navigator,
    HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node,
    DocumentFragment: dom.DocumentFragment, MutationObserver: dom.MutationObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
  ({ ContextUsageView, ContextUsageIndicator } = await import("./context-usage-indicator"));
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  dom.document.body.innerHTML = "";
});

afterAll(() => {
  restoreWindow();
  for (const [name, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

async function mount(node: ReactNode) {
  if (!root) {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  await act(async () => root?.render(node));
}

async function render(compacting: boolean, current: ContextUsage | null = usage) {
  await mount(<ContextUsageView usage={current} compacting={compacting} />);
}

async function openPanel() {
  const trigger = document.querySelector<HTMLButtonElement>("button");
  if (!trigger) throw new Error("上下文入口未渲染");
  await act(async () => trigger.click());
}

test("压缩开始时已打开的面板隐藏总量、比例和分类，只显示状态并转圈", async () => {
  await render(false);
  await openPanel();
  expect(document.body.textContent).toContain("263.7K");
  await render(true);
  expect(document.body.textContent).toContain(t("context_usage.compacting"));
  expect(document.body.innerHTML).toContain("animate-spin");
  for (const hidden of ["263.7K", "256.0K", "%", t("context_usage.source_messages"), t("context_usage.no_breakdown")]) {
    expect(document.body.textContent).not.toContain(hidden);
  }
});

test("无历史用量时压缩入口仍转圈，不编造 0 用量", async () => {
  await render(true, null);
  await openPanel();
  expect(document.body.textContent).toContain(t("context_usage.compacting"));
  expect(document.body.innerHTML).toContain("animate-spin");
  expect(document.body.textContent).not.toContain("0.0");
  expect(document.body.textContent).not.toContain("%");
  await render(false, null);
  expect(document.querySelector("button")).toBeNull();
  expect(document.body.textContent).not.toContain("0.0");
});

test("压缩成功后显示新估算，下一次实报更新；再次压缩失败后恢复已有读数", async () => {
  await render(true);
  await openPanel();
  const compacted: ContextUsage = { ...usage, used: 18432, source: "compaction", messageId: "summary" };
  await render(false, compacted);
  expect(document.body.textContent).toContain("18.0K");
  expect(document.body.textContent).toContain(t("context_usage.compacted"));
  expect(document.body.textContent).not.toContain(t("context_usage.compacting"));
  const real: ContextUsage = { ...usage, used: 20480, messageId: "next" };
  await render(false, real);
  expect(document.body.textContent).toContain("20.0K");
  await render(true, real);
  expect(document.body.textContent).not.toContain("20.0K");
  await render(false, real);
  expect(document.body.textContent).toContain("20.0K");
  expect(document.body.innerHTML).not.toContain("animate-spin");
});

test("缺少开始事件时从运行中的摘要显示转圈，停止或摘要失败后恢复读数", async () => {
  const client = new QueryClient();
  client.setQueryData(["session-context-usage", "w-fallback", "s-fallback", "previous"], usage);
  const server = createOpenworkServerClient({ baseUrl: "http://127.0.0.1:1" });
  const previous: UIMessage = { id: "previous", role: "assistant", parts: [], metadata: opencodeMessageMetadata({ role: "assistant", time: { created: 1, completed: 2 }, tokens: { input: 100 } }) };
  const pending: UIMessage = { id: "summary", role: "assistant", parts: [], metadata: opencodeMessageMetadata({ role: "assistant", summary: true, time: { created: 3 } }) };
  const show = (streaming: boolean, summary = pending) => mount(
    <QueryClientProvider client={client}>
      <ContextUsageIndicator workspaceId="w-fallback" serverWorkspaceId="server-w-fallback" sessionId="s-fallback" client={server} messages={[previous, summary]} compacting={false} streaming={streaming} />
    </QueryClientProvider>,
  );
  try {
    await show(true);
    expect(document.querySelector('button[aria-busy="true"]')).not.toBeNull();
    await openPanel();
    expect(document.body.textContent).toContain(t("context_usage.compacting"));
    expect(document.body.textContent).not.toContain("263.7K");
    await show(false);
    expect(document.body.textContent).toContain("263.7K");
    expect(document.body.innerHTML).not.toContain("animate-spin");
    const failed: UIMessage = { ...pending, metadata: opencodeMessageMetadata({ role: "assistant", summary: true, time: { created: 3, completed: 4 }, error: { name: "failed" } }) };
    await show(true, failed);
    expect(document.body.innerHTML).not.toContain("animate-spin");
    expect(document.body.textContent).toContain("263.7K");
  } finally {
    await act(async () => root?.unmount());
    root = undefined;
    client.clear();
  }
});
