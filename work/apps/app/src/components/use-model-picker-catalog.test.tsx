/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { installWindowMock } from "@/test/helpers/mock-window";
import { readModelPickerCatalog, useModelPickerCatalog } from "./use-model-picker-catalog";
import { ModelPickerPanel, ModelPickerCatalogStatus } from "./model-picker-panel";
import { WithTimeoutError } from "@/app/lib/with-timeout";
import { resolveMobileWorkError } from "@/react-app/domains/shared/errors/mobilework-error";
import { workspaceModelsInvalidatedEvent } from "@/app/lib/provider-events";
import { composerToolbarPanelClassName } from "@/react-app/design-system/composer-icons";
import { t } from "@/i18n";

const dom = new Window({ url: "http://localhost/" });
const descriptors = new Map<string, PropertyDescriptor | undefined>();
let restoreWindow: () => void;
let createRoot: typeof import("react-dom/client").createRoot;
let root: Root | undefined;
let host: HTMLDivElement;
let read: () => Promise<unknown>;
let reads = 0;
let refreshes = 0;
const snapshot = {
  models: [{ id: "custom", modelId: "glm-5.3-flash", name: "GLM", enabled: true, baseUrl: "https://example.test", apiKey: "" }],
  revision: "one", customModelEntryEnabled: true,
};

beforeAll(async () => {
  restoreWindow = installWindowMock(dom as unknown as Record<string, unknown>).restore;
  Reflect.set(dom, "__MOBILEWORK__", { invoke: async (action: string) => {
    if (action === "models:list") { reads++; return read(); }
    if (action === "models:refreshOfficial") { refreshes++; return { ok: false }; }
    throw new Error(`未预期的调用：${action}`);
  } });
  for (const [key, value] of Object.entries({
    document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement,
    Element: dom.Element, Node: dom.Node, IS_REACT_ACT_ENVIRONMENT: true,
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
  reads = 0;
  refreshes = 0;
});
afterAll(() => {
  restoreWindow();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

function Probe({ open, defer }: { open: boolean; defer: boolean }) {
  const { state, error, retry } = useModelPickerCatalog(open, "workspace");
  return <div>
    <output>{state ? JSON.stringify(state) : error ? "failed" : "pending"}</output>
    <ModelPickerPanel open={open} pending={!state && !error} deferUntilReady={defer} className="model-menu">
      <ModelPickerCatalogStatus pending={!state && !error} error={error} onRetry={retry} />
      {state?.models.map(model => <span key={model.id}>{model.modelId}</span>)}
    </ModelPickerPanel>
  </div>;
}
async function render(open: boolean, defer = true) {
  if (!root) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  await act(async () => root?.render(<Probe open={open} defer={defer} />));
}

test("未点击即预读；打开、关闭、再次打开及刷新失败都保留完整快照", async () => {
  read = async () => snapshot;
  await render(false);
  expect(reads).toBe(1);
  expect(refreshes).toBe(0);
  const ready = host.querySelector("output")?.textContent;
  expect(ready).toContain("glm-5.3-flash");
  expect(ready).toContain('"customModelEntryEnabled":true');
  read = async () => { throw new Error("离线"); };
  await render(true);
  expect(host.querySelector("output")?.textContent).toBe(ready);
  expect(refreshes).toBe(1);
  const readsBeforeClose = reads;
  await render(false);
  expect(reads).toBe(readsBeforeClose);
  expect(refreshes).toBe(1);
  expect(host.querySelector(".model-menu")).toBeNull();
  await render(true);
  expect(refreshes).toBe(2);
  expect(host.querySelector("output")?.textContent).toBe(ready);
});

test("首次读取慢时不编造局部列表，返回后一次发布完整快照", async () => {
  const pending = Promise.withResolvers<unknown>();
  read = () => pending.promise;
  await render(false);
  expect(host.querySelector("output")?.textContent).toBe("pending");
  await render(true);
  expect(host.querySelector("output")?.textContent).toBe("pending");
  expect(host.querySelector("[role=status]")).not.toBeNull();
  expect(host.querySelector("[role=status]")?.textContent).toBe(t("model_select.catalog_loading"));
  expect(host.querySelector("[role=status]")?.parentElement?.className).toBe(`${composerToolbarPanelClassName("right")} whitespace-nowrap`);
  expect(host.querySelector(".model-menu")).toBeNull();
  await act(async () => pending.resolve(snapshot));
  expect(host.querySelector("output")?.textContent).toContain("glm-5.3-flash");
  expect(host.querySelector("output")?.textContent).toContain('"customModelEntryEnabled":true');
  expect(host.querySelector(".model-menu")?.textContent).toContain("glm-5.3-flash");
  expect(host.querySelector("[role=status]")).toBeNull();
});

test("首次读取失败可显式重试恢复", async () => {
  read = async () => ({ ok: false, ipcError: { id: "modelConfigReadbackFailed", code: "MW104050015" } });
  await render(true);
  expect(host.querySelector("output")?.textContent).toBe("failed");
  expect(host.querySelector("[role=alert]")?.textContent).toContain(resolveMobileWorkError("modelConfigReadbackFailed").title);
  const refreshesBeforeRetry = refreshes;
  read = async () => snapshot;
  await act(async () => host.querySelector("button")?.click());
  expect(host.querySelector("output")?.textContent).toContain("glm-5.3-flash");
  expect(refreshes).toBe(refreshesBeforeRetry);
});

test("非预加载入口首次读取慢时保留面板并显示加载状态", async () => {
  const pending = Promise.withResolvers<unknown>();
  read = () => pending.promise;
  await render(true, false);
  expect(host.querySelector(".model-menu [role=status]")).not.toBeNull();
  await act(async () => pending.resolve(snapshot));
  expect(host.querySelector(".model-menu")?.textContent).toContain("glm-5.3-flash");
});

test("IPC 无响应有等待上限，不需要等到原请求返回才能结束等待", async () => {
  const pending = Promise.withResolvers<unknown>();
  read = () => pending.promise;
  await expect(readModelPickerCatalog(1)).rejects.toBeInstanceOf(WithTimeoutError);
  pending.resolve(snapshot);
});

test("目录失效后的新读取先完成时，旧响应不能覆盖新快照", async () => {
  const first = Promise.withResolvers<unknown>();
  read = () => first.promise;
  await render(false);
  read = async () => ({ ...snapshot, revision: "latest" });
  await act(async () => { dom.dispatchEvent(new dom.Event(workspaceModelsInvalidatedEvent)); });
  expect(host.querySelector("output")?.textContent).toContain('"revision":"latest"');
  await act(async () => first.resolve(snapshot));
  expect(host.querySelector("output")?.textContent).toContain('"revision":"latest"');
});

test("无自有外框时保留模型面板为直接子元素，让自动化浮层的收缩约束生效", async () => {
  read = async () => snapshot;
  await render(false);
  let configured = false;
  await act(async () => root?.render(
    <div data-testid="automation-panel" className="flex max-h-[325px] flex-col overflow-hidden [&>*]:min-h-0 [&>*]:flex-1 [&>*]:overflow-hidden">
      <ModelPickerPanel open pending={false}>
        <div data-testid="model-frame" className="flex max-h-[450px] min-h-0 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-y-auto">
            {Array.from({ length: 30 }, (_, index) => <div key={index}>模型 {index}</div>)}
          </div>
          <button className="shrink-0" onClick={() => { configured = true; }}>配置自定义模型</button>
        </div>
      </ModelPickerPanel>
    </div>,
  ));
  const outer = host.querySelector<HTMLElement>('[data-testid="automation-panel"]');
  const frame = host.querySelector<HTMLElement>('[data-testid="model-frame"]');
  expect(outer?.firstElementChild).toBe(frame);
  expect(frame?.parentElement).toBe(outer);
  await act(async () => host.querySelector("button")?.click());
  expect(configured).toBe(true);
});

test("输入框传入自有外框时保留定位容器", async () => {
  read = async () => snapshot;
  await render(false);
  const chrome = composerToolbarPanelClassName("right");
  await act(async () => root?.render(
    <ModelPickerPanel open pending={false} className={chrome}>
      <div data-testid="model-frame">模型列表</div>
    </ModelPickerPanel>,
  ));
  expect(host.firstElementChild?.className).toBe(chrome);
  expect(host.firstElementChild).toBe(host.querySelector<HTMLElement>('[data-testid="model-frame"]')?.parentElement ?? null);
});
