/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { UIMessage } from "ai";
import { Window } from "happy-dom";
import { act, useEffect } from "react";
import type { Root } from "react-dom/client";
import { installWindowMock } from "@/test/helpers/mock-window";
import { useHistoryQuestionsMessages } from "./history-questions-source";

const dom = new Window({ url: "http://localhost/" });
const descriptors = new Map<string, PropertyDescriptor | undefined>();
let restoreWindow: () => void;
let root: Root | undefined;
let createRoot: typeof import("react-dom/client").createRoot;

beforeAll(async () => {
  // happy-dom 与浏览器 DOM 类型不同，仅在测试环境边界转换。
  restoreWindow = installWindowMock(dom as unknown as Record<string, unknown>).restore;
  for (const [key, value] of Object.entries({
    document: dom.document, HTMLElement: dom.HTMLElement, Element: dom.Element,
    Node: dom.Node, Event: dom.Event, navigator: dom.navigator, IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  dom.document.body.innerHTML = "";
});

afterAll(async () => {
  restoreWindow();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  await dom.happyDOM.close();
});

const userMessage = (id: string, text: string): UIMessage => ({
  id,
  role: "user",
  parts: [{ type: "text", text }],
});

const textOf = (message: UIMessage): string =>
  message.parts.map((part) => (part.type === "text" ? part.text : "")).join("");

type HarnessProps = {
  workspaceId: string;
  sessionId: string;
  surfaceMessages: UIMessage[];
  autoReport: boolean;
};

/** 模拟 SessionSurface：挂载/切换后在 effect 里上报当前会话的 user 消息。 */
function SurfaceProbe({
  messages,
  report,
  autoReport,
}: {
  messages: UIMessage[];
  report: (messages: UIMessage[]) => void;
  autoReport: boolean;
}) {
  useEffect(() => {
    if (autoReport) report(messages);
  }, [autoReport, messages, report]);
  return null;
}

function Harness({ workspaceId, sessionId, surfaceMessages, autoReport }: HarnessProps) {
  const { messages, report } = useHistoryQuestionsMessages(workspaceId, sessionId);
  return (
    <>
      <SurfaceProbe messages={surfaceMessages} report={report} autoReport={autoReport} />
      <div data-testid="questions">
        {messages.map((message) => <span key={message.id}>{textOf(message)}</span>)}
      </div>
    </>
  );
}

async function render(props: HarnessProps) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(<Harness {...props} />));
}

async function rerender(props: HarnessProps) {
  await act(async () => root?.render(<Harness {...props} />));
}

function shown(): string {
  return document.querySelector("[data-testid='questions']")?.textContent ?? "";
}

const messageA = userMessage("m_a", "问题A");
const messageB = userMessage("m_b", "问题B");

test("首个会话上报后展示其提问", async () => {
  await render({ workspaceId: "ws1", sessionId: "A", surfaceMessages: [messageA], autoReport: true });
  expect(shown()).toBe("问题A");
});

test("切换会话后旧提问立即失效，新会话数据未到时不显示旧条目", async () => {
  await render({ workspaceId: "ws1", sessionId: "A", surfaceMessages: [messageA], autoReport: true });
  await rerender({ workspaceId: "ws1", sessionId: "B", surfaceMessages: [messageB], autoReport: false });
  expect(shown()).toBe("");
});

test("新会话在挂载 effect 中上报后只显示新会话提问", async () => {
  await render({ workspaceId: "ws1", sessionId: "A", surfaceMessages: [messageA], autoReport: true });
  await rerender({ workspaceId: "ws1", sessionId: "B", surfaceMessages: [messageB], autoReport: false });
  expect(shown()).toBe("");
  await rerender({ workspaceId: "ws1", sessionId: "B", surfaceMessages: [messageB], autoReport: true });
  expect(shown()).toBe("问题B");
});

test("切换工作空间后旧提问同样失效", async () => {
  await render({ workspaceId: "ws1", sessionId: "A", surfaceMessages: [messageA], autoReport: true });
  await rerender({ workspaceId: "ws2", sessionId: "A", surfaceMessages: [messageB], autoReport: false });
  expect(shown()).toBe("");
});

test("同一会话内再次上报会刷新列表", async () => {
  await render({ workspaceId: "ws1", sessionId: "A", surfaceMessages: [messageA], autoReport: true });
  const next = userMessage("m_a2", "问题A2");
  await rerender({ workspaceId: "ws1", sessionId: "A", surfaceMessages: [messageA, next], autoReport: true });
  expect(shown()).toBe("问题A问题A2");
});
