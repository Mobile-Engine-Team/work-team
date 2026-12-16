/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { installWindowMock } from "@/test/helpers/mock-window";

import { t } from "@/i18n";
import { resolveMobileWorkError } from "../../shared/errors/mobilework-error";
import { presentationFailureRecord } from "../errors/session-failure";
import {
  selectSessionFailureCardDismissed,
  SESSION_FAILURE_CARD_SESSION_KEY,
  useSessionFailureCardDismissalStore,
} from "../status/session-failure-card-dismissal-store";

const dom = new Window({ url: "http://localhost/" });
const descriptors = new Map<string, PropertyDescriptor | undefined>();
let restoreWindow: () => void;
let root: Root | undefined;
let createRoot: typeof import("react-dom/client").createRoot;
let SessionFailureCard: typeof import("./session-failure-card").SessionFailureCard;

beforeAll(async () => {
  restoreWindow = installWindowMock(dom as unknown as Record<string, unknown>).restore;
  for (const [key, value] of Object.entries({
    document: dom.document,
    navigator: dom.navigator,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    DocumentFragment: dom.DocumentFragment,
    MutationObserver: dom.MutationObserver,
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
  ({ SessionFailureCard } = await import("./session-failure-card"));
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

function renderCard(props: Parameters<typeof SessionFailureCard>[0]) {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(<SessionFailureCard {...props} />));
  return container;
}

function clickButton(container: HTMLElement, label: string) {
  const button = Array.from(container.querySelectorAll("button"))
    .find((candidate) => candidate.textContent === label);
  if (!button) throw new Error(`找不到按钮：${label}`);
  act(() => button.click());
}

const dismissed = (workspaceId: string, sessionId: string, turnKey: string) =>
  selectSessionFailureCardDismissed(
    useSessionFailureCardDismissalStore.getState(),
    workspaceId,
    sessionId,
    turnKey,
  );

test("点「重新发送」：先写已处理标记，再照常转发动作与这条失败的键", () => {
  const workspaceId = "dismiss-ws-resend";
  const sessionId = "dismiss-s1";
  const actions: string[] = [];
  const cardKeys: (string | undefined)[] = [];
  const container = renderCard({
    record: presentationFailureRecord(resolveMobileWorkError("networkDns")),
    session: { workspaceId, sessionId },
    turnKey: "msg-1",
    onAction: (action, _anchor, cardKey) => {
      actions.push(action);
      cardKeys.push(cardKey);
    },
  });

  expect(dismissed(workspaceId, sessionId, "msg-1")).toBe(false);
  clickButton(container, "重新发送");

  expect(dismissed(workspaceId, sessionId, "msg-1")).toBe(true);
  expect(actions).toEqual(["resend"]);
  // 宿主（切换模型选中后）按同一个键收起卡片，不能笼统收整页。
  expect(cardKeys).toEqual(["turn:msg-1"]);
});

test("没有转录位置的会话级错误把会话键交给宿主", () => {
  const workspaceId = "dismiss-ws-session-key";
  const sessionId = "dismiss-s3";
  const cardKeys: (string | undefined)[] = [];
  const container = renderCard({
    record: presentationFailureRecord(resolveMobileWorkError("sessionFailed")),
    session: { workspaceId, sessionId },
    onAction: (_action, _anchor, cardKey) => cardKeys.push(cardKey),
  });

  clickButton(container, "重新发送");
  expect(cardKeys).toEqual([SESSION_FAILURE_CARD_SESSION_KEY]);
});

test("点「切换模型」不收起（只是打开浮层），动作照常转发", () => {
  const workspaceId = "dismiss-ws-more";
  const sessionId = "dismiss-s2";
  const actions: string[] = [];
  const container = renderCard({
    record: presentationFailureRecord(resolveMobileWorkError("networkDns")),
    session: { workspaceId, sessionId },
    turnKey: "msg-2",
    onAction: (action) => actions.push(action),
  });

  clickButton(container, "切换模型");
  // 用户放弃选择时这条失败没有被处理：卡片留着，用户可以接着重发。
  expect(dismissed(workspaceId, sessionId, "msg-2")).toBe(false);
  expect(actions).toEqual(["change-model"]);
});

test("没有会话上下文时不写标记（按钮仍然转发动作）", () => {
  const actions: string[] = [];
  const container = renderCard({
    record: presentationFailureRecord(resolveMobileWorkError("networkDns")),
    turnKey: "msg-3",
    onAction: (action) => actions.push(action),
  });

  clickButton(container, "重新发送");
  expect(actions).toEqual(["resend"]);
});

test("右上角关闭：高保 basic/close 图标，点下只触发宿主收起、不碰动作", () => {
  const workspaceId = "dismiss-ws-close";
  const sessionId = "dismiss-s4";
  let dismissedCalls = 0;
  const container = renderCard({
    record: presentationFailureRecord(resolveMobileWorkError("networkDns")),
    session: { workspaceId, sessionId },
    turnKey: "msg-close",
    onDismiss: () => { dismissedCalls += 1; },
  });

  const close = container.querySelector(`[aria-label="${t("session.failure.dismiss")}"]`);
  expect(close).not.toBeNull();
  // 高保 basic/close：16 图标盒、填充叉形（不是 lucide X 的描边十字）。
  expect(close?.innerHTML).toContain('viewBox="0 0 16 16"');
  expect(close?.innerHTML).toContain("M7.99998827734375,8.919226677343751");

  act(() => (close as unknown as { click: () => void }).click());
  expect(dismissedCalls).toBe(1);
  // 收起方式由宿主决定（单卡槽规则），卡片本身不擅自写「已处理」标记。
  expect(dismissed(workspaceId, sessionId, "msg-close")).toBe(false);
});
