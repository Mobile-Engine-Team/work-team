/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState, type ComponentProps } from "react";
import type { Root } from "react-dom/client";
import { installWindowMock } from "@/test/helpers/mock-window";
import type { WorkspaceModelReadinessSnapshot } from "@/react-app/domains/connections/workspace-model-readiness";

type Props = ComponentProps<typeof import("@/react-app/domains/session/surface/composer/composer").ReactSessionComposer>;
const dom = new Window({ url: "http://localhost/" });
const descriptors = new Map<string, PropertyDescriptor | undefined>();
let restoreWindow: () => void;
let root: Root | undefined;
let createRoot: typeof import("react-dom/client").createRoot;
let TooltipProvider: typeof import("@/components/ui/tooltip").TooltipProvider;
let MemoryRouter: typeof import("react-router-dom").MemoryRouter;
let QueryClient: typeof import("@tanstack/react-query").QueryClient;
let QueryClientProvider: typeof import("@tanstack/react-query").QueryClientProvider;
let Composer: typeof import("@/react-app/domains/session/surface/composer/composer").ReactSessionComposer;
let AuthProvider: typeof import("@/react-app/domains/auth/auth-provider").MobileWorkAuthProvider;
let update: (patch: Partial<Props>) => void;
let submissions = 0;
let queryClient: import("@tanstack/react-query").QueryClient;
const hint = "当前模型已下架，请重新选择模型";
const sendLabel = "运行任务";
const noop = () => {};

beforeAll(async () => {
  // happy-dom 与浏览器 Window 类型不兼容，仅在测试环境适配边界转换。
  restoreWindow = installWindowMock(dom as unknown as Record<string, unknown>).restore;
  for (const key of ["document", "navigator", "HTMLElement", "Element", "Node", "Text", "HTMLButtonElement",
    "DocumentFragment", "MutationObserver", "ResizeObserver", "IntersectionObserver", "SVGElement", "Event", "CustomEvent", "PointerEvent", "KeyboardEvent",
    "localStorage"]) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: Reflect.get(dom, key) });
  }
  for (const [key, value] of Object.entries({
    getComputedStyle: dom.getComputedStyle.bind(dom), requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
  ({ MemoryRouter } = await import("react-router-dom"));
  ({ QueryClient, QueryClientProvider } = await import("@tanstack/react-query"));
  await import("lexical");
  ({ TooltipProvider } = await import("@/components/ui/tooltip"));
  ({ MobileWorkAuthProvider: AuthProvider } = await import("@/react-app/domains/auth/auth-provider"));
  ({ ReactSessionComposer: Composer } = await import("@/react-app/domains/session/surface/composer/composer"));
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  queryClient?.clear();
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
function readiness(status: WorkspaceModelReadinessSnapshot["status"]): WorkspaceModelReadinessSnapshot {
  return { workspaceId: "test", status, options: [], runtimeDefault: null, purpose: "catalog",
    attempt: 0, maxRetries: 5, nextRetryAt: null, error: null, failureReason: null };
}
async function mount(patch: Partial<Props> = {}) {
  submissions = 0;
  const initial: Props = {
    composerScope: "delisted-test", draft: "保留这段草稿", mentions: {}, onDraftChange: noop,
    onSend: () => { submissions++; }, onQueue: () => { submissions++; }, onStop: noop,
    busy: false, disabled: false, modelUnavailable: true, modelPreparing: false,
    modelReadiness: readiness("ready"), statusLabel: "", modelPickerOpen: false,
    selectedModel: { providerID: "removed", modelID: "removed" }, allowAutoModel: true,
    onModelPickerOpenChange: noop, onModelChange: noop, attachments: [], onAttachFiles: noop,
    onRemoveAttachment: noop,
    attachmentsEnabled: true, attachmentsDisabledReason: null, modelVariantLabel: "", modelVariant: null,
    onModelVariantChange: noop, permissionMode: "default", onPermissionModeChange: noop,
    agentLabel: "", selectedAgent: null, activeLeadWorkspaceId: null, activeLeadSessionId: null,
    listAgents: async () => [], listCommands: async () => [], onSelectAgent: noop,
    selectedToolIds: [], hasLinkedTools: false, onToggleTool: noop, onReconcileTools: noop,
    selectedKnowledgeBaseIds: [], onToggleKnowledgeBase: noop, recentFiles: [], searchFiles: async () => [],
    onInsertMention: noop, onPasteText: noop, onUnsupportedFileLinks: noop, pastedText: [],
    onExpandPastedText: noop, onRemovePastedText: noop, isRemoteWorkspace: false, isSandboxWorkspace: false,
    ...patch,
  };
  function Harness() {
    const [props, setProps] = useState(initial);
    update = (next) => setProps((current) => ({ ...current, ...next }));
    return <Composer {...props} onDraftChange={(draft) => update({ draft })} />;
  }
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root?.render(<QueryClientProvider client={queryClient}><TooltipProvider><MemoryRouter><AuthProvider prepareModels={async () => {}}><Harness /></AuthProvider></MemoryRouter></TooltipProvider></QueryClientProvider>));
}
function button(label: string) {
  const el = dom.document.querySelector('button[aria-label="' + label + '"]');
  if (!(el instanceof dom.HTMLButtonElement)) throw new Error("缺少按钮：" + label);
  return el;
}
function textbox() {
  const el = document.querySelector('[role="textbox"]');
  if (!(el instanceof HTMLElement)) throw new Error("缺少输入框");
  return el;
}
async function enter() {
  await act(async () => {
    textbox().focus();
    const lexical = await import("lexical");
    const editor = lexical.getNearestEditorFromDOMNode(textbox());
    editor?.update(() => lexical.$getRoot().selectEnd(), { discrete: true });
    textbox().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
}
test("下架时允许编辑、模型红框、发送置灰；快捷键只提示且保留草稿，重选恢复", async () => {
  await mount();
  expect(textbox().getAttribute("contenteditable")).toBe("true");
  const lexical = await import("lexical");
  const editor = lexical.getNearestEditorFromDOMNode(textbox());
  if (!editor) throw new Error("缺少编辑器实例");
  await act(async () => {
    editor.update(() => { lexical.$getRoot().selectEnd().insertText("，继续编辑"); }, { discrete: true });
  });
  expect(button("请选择模型").getAttribute("aria-invalid")).toBe("true");
  expect(button("请选择模型").style.borderColor).toBe("var(--mw-danger)");
  expect(button("请选择模型").textContent).toContain("请选择模型");
  expect(button(sendLabel).disabled).toBe(true);
  await enter();
  expect(submissions).toBe(0);
  expect(dom.document.querySelector('[data-slot="tooltip-content"]')?.textContent).toBe(hint);
  expect(textbox().textContent).toBe("保留这段草稿，继续编辑");
  await act(async () => update({ modelUnavailable: false, selectedModel: { providerID: "available", modelID: "available" } }));
  expect(dom.document.querySelector('[aria-invalid="true"]')).toBeNull();
  expect(button(sendLabel).disabled).toBe(false);
  expect(textbox().textContent).toBe("保留这段草稿，继续编辑");
  await enter();
  expect(submissions).toBe(1);
});
test("点击灰色发送区域只显示气泡，不发送或清空草稿", async () => {
  await mount();
  const trigger = button(sendLabel).parentElement;
  if (!(trigger instanceof dom.HTMLElement)) throw new Error("缺少发送提示触发区");
  expect(trigger.tabIndex).toBe(0);
  await act(async () => { trigger.click(); });
  expect(dom.document.querySelector('[data-slot="tooltip-content"]')?.textContent).toBe(hint);
  expect(submissions).toBe(0);
  expect(textbox().textContent).toBe("保留这段草稿");
});
test("运行中的任务同样禁止把下架模型草稿加入排队", async () => {
  await mount({ busy: true });
  expect(button("发送并加入排队").disabled).toBe(true);
  expect(button("发送并加入排队").querySelector("img")?.className).toContain("opacity-35");
  await enter();
  expect(submissions).toBe(0);
  expect(dom.document.querySelector('[data-slot="tooltip-content"]')?.textContent).toBe(hint);
});
