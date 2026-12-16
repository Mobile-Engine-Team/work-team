/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { installWindowMock } from "@/test/helpers/mock-window";
import { t } from "@/i18n";

const WORKSPACE_ID = "ws_permission_notice";
const SESSION_ID = "ses_permission_notice";

const dom = new Window({ url: "http://localhost/" });
const descriptors = new Map<string, PropertyDescriptor | undefined>();
let restoreWindow: () => void;
let root: Root | undefined;
let Row: typeof import("./permission-notice-row").PermissionNoticeRow;
let Provider: typeof import("@/components/chat/message-list-provider").MessageListProvider;
let decisionLog: typeof import("./permission-decision-log");
let createRoot: typeof import("react-dom/client").createRoot;
beforeAll(async () => {
  restoreWindow = installWindowMock(dom as unknown as Record<string, unknown>).restore;
  for (const [key, value] of Object.entries({ document: dom.document, navigator: dom.navigator,
    HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, DocumentFragment: dom.DocumentFragment,
    MutationObserver: dom.MutationObserver, requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom), IS_REACT_ACT_ENVIRONMENT: true })) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
  ({ PermissionNoticeRow: Row } = await import("./permission-notice-row"));
  ({ MessageListProvider: Provider } = await import("@/components/chat/message-list-provider"));
  decisionLog = await import("./permission-decision-log");
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  dom.document.body.innerHTML = "";
  decisionLog.__resetPermissionDecisionLogForTest();
});
afterAll(async () => {
  restoreWindow();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  await dom.happyDOM.close();
});

function recordShellDecision(
  callId: string,
  level: "L0" | "L1",
  impactText: string,
): ReturnType<typeof decisionLog.recordPermissionDecision> {
  return decisionLog.recordPermissionDecision({
    workspaceId: WORKSPACE_ID,
    sessionId: SESSION_ID,
    callId,
    permission: "bash",
    decision: {
      level,
      reason: level === "L0" ? "read_only" : "workspace_create",
      source: "bash",
      impactKind: "path",
      impactText,
      location: "workspace",
      recoverable: "yes",
      categoryKey: `bash|${level}|path|workspace`,
      command: "mkdir dist",
      targetPaths: ["dist"],
    },
    disposition: "auto",
    autoReason: "level",
    mode: "default",
  });
}

async function mount(callId: string) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(
    <Provider
      workspaceId={WORKSPACE_ID}
      sessionId={SESSION_ID}
      showThinking={false}
      developerMode={false}
      providerConnectedCount={0}
      dispatchAction={() => {}}
      setPrompt={() => {}}
      onRevertToUserMessage={() => {}}
      onForkAtMessage={() => {}}
      skillDisplayNames={{}}
    >
      <Row callId={callId} />
    </Provider>,
  ));
}

function bodyText(): string {
  return dom.document.body.textContent ?? "";
}

/** 提示条里的等级徽章：文本恰为 L0–L3 的独立标签。 */
function levelBadgeLabels(): string[] {
  return [...dom.document.querySelectorAll("span")]
    .map((node) => node.textContent?.trim() ?? "")
    .filter((text) => /^L[0-3]$/.test(text));
}

test("L0 留痕只给「自动放行」与影响，不渲染等级徽章", async () => {
  recordShellDecision("call_l0", "L0", "读取当前空间的文件。");
  await mount("call_l0");

  expect(bodyText()).toContain(t("session.permission_notice_auto"));
  expect(bodyText()).toContain("读取当前空间的文件。");
  expect(levelBadgeLabels()).toEqual([]);
});

test("L1 留痕只给「自动放行 · 已执行」与影响，不渲染等级徽章", async () => {
  recordShellDecision("call_l1", "L1", "在当前空间新建文件夹。");
  await mount("call_l1");

  expect(bodyText()).toContain(t("session.permission_notice_auto"));
  expect(bodyText()).toContain(t("session.permission_notice_executed"));
  expect(bodyText()).toContain("在当前空间新建文件夹。");
  expect(levelBadgeLabels()).toEqual([]);
});

test("展开详情仍能看到命令原文与时间", async () => {
  const record = recordShellDecision("call_detail", "L1", "在当前空间新建文件夹。");
  await mount("call_detail");

  const trigger = [...dom.document.querySelectorAll("button")]
    .find(item => item.textContent?.includes(t("session.permission_notice_auto")));
  expect(trigger).toBeDefined();
  await act(async () => trigger?.click());

  expect(bodyText()).toContain("mkdir dist");
  expect(bodyText()).toContain(new Date(record.ts).toLocaleTimeString());
});
