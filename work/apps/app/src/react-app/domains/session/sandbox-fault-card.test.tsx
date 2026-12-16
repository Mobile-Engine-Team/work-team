/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { installWindowMock } from "@/test/helpers/mock-window";
import { t } from "@/i18n";

const dom = new Window({ url: "http://localhost/" });
const descriptors = new Map<string, PropertyDescriptor | undefined>();
let restoreWindow: () => void;
let root: Root | undefined;
let Card: typeof import("./sandbox-fault-card").SandboxFaultCard;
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
  ({ SandboxFaultCard: Card } = await import("./sandbox-fault-card"));
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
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

async function mount(message: string) {
  const calls: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(<Card
    message={message}
    onDismiss={() => calls.push("dismiss")}
    onOpenFeedback={() => calls.push("feedback")}
    onReport={() => calls.push("report")}
    onDisable={() => calls.push("disable")}
  />));
  return calls;
}

function bodyText(): string {
  return dom.document.body.textContent ?? "";
}

async function clickText(label: string) {
  const button = [...dom.document.querySelectorAll("button")].find(item => item.textContent?.trim() === label);
  expect(button).toBeDefined();
  await act(async () => button?.click());
}

test("按高保渲染标题、正文与两个动作，关闭为可访问按钮", async () => {
  await mount("沙箱服务无响应，沙箱防护暂时无法生效。");
  const text = bodyText();
  expect(text).toContain(t("sandbox.fault.title"));
  expect(text).toContain("沙箱服务无响应，沙箱防护暂时无法生效。");
  for (const label of [t("sandbox.fault.report"), t("sandbox.fault.disable")]) {
    expect(text).toContain(label);
  }
  // 意见反馈云端本期不上线：设置页与沙箱异常卡共用同一个开关。
  expect(text).not.toContain(t("sandbox.fault.feedback"));
  const dismiss = dom.document.querySelector(`[aria-label="${t("session.failure.dismiss")}"]`);
  expect(dismiss).not.toBeNull();
  await act(async () => (dismiss as unknown as { click: () => void }).click());
});

test("两个动作各触发一次对应回调，关闭触发收起", async () => {
  const calls = await mount("沙箱服务无响应");
  await clickText(t("sandbox.fault.report"));
  await clickText(t("sandbox.fault.disable"));
  const dismiss = dom.document.querySelector(`[aria-label="${t("session.failure.dismiss")}"]`);
  await act(async () => (dismiss as unknown as { click: () => void }).click());
  expect(calls).toEqual(["report", "disable", "dismiss"]);
});
