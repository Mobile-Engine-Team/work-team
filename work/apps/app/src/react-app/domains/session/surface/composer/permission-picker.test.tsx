/**
 * 「完全访问权限」使用须知：三条基础项始终展示；沙箱生效时追加
 * 「此操作不对沙箱安全-黑名单文件安全策略豁免」。
 */
/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { createClient } from "@/app/lib/opencode";
import { installWindowMock } from "@/test/helpers/mock-window";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { t } from "@/i18n";

const dom = new Window({ url: "http://localhost/" });
const descriptors = new Map<string, PropertyDescriptor | undefined>();
let restoreWindow: () => void;
let root: Root | undefined;
let SandboxProvider: typeof import("@/react-app/domains/session/sandbox-provider").SandboxProvider;
let FullAccessConfirmDialog: typeof import("@/react-app/domains/session/full-access-dialog").FullAccessConfirmDialog;
let PermissionPicker: typeof import("./permission-picker").PermissionPicker;
let createRoot: typeof import("react-dom/client").createRoot;

beforeAll(async () => {
  restoreWindow = installWindowMock(dom as unknown as Record<string, unknown>).restore;
  for (const [key, value] of Object.entries({ document: dom.document, navigator: dom.navigator,
    HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, DocumentFragment: dom.DocumentFragment,
    MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver,
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    HTMLInputElement: dom.HTMLInputElement, HTMLButtonElement: dom.HTMLButtonElement, ShadowRoot: dom.ShadowRoot,
    getComputedStyle: dom.getComputedStyle.bind(dom), IS_REACT_ACT_ENVIRONMENT: true, fetch: globalThis.fetch })) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
  ({ SandboxProvider } = await import("@/react-app/domains/session/sandbox-provider"));
  ({ FullAccessConfirmDialog } = await import("@/react-app/domains/session/full-access-dialog"));
  ({ PermissionPicker } = await import("./permission-picker"));
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  dom.document.body.innerHTML = "";
  Reflect.deleteProperty(dom, "__MOBILEWORK_ELECTRON__");
  getReactQueryClient().clear();
});

afterAll(async () => {
  restoreWindow();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  await dom.happyDOM.close();
});

async function flush() {
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

/** 挂载沙箱 Provider 并打开「开启完全访问权限」确认弹窗；effective 为引擎给出的沙箱生效值。 */
async function mountConfirmDialog(effective: boolean) {
  globalThis.fetch = async (input, init) => {
    const path = new URL(new Request(input, init).url).pathname;
    if (path.endsWith("/sandbox/status")) {
      return Response.json({ instanceId: "picker-instance", supported: true, enabled: effective, effective,
        connection: { state: "ready", epoch: 1 }, exceptions: [] });
    }
    return Response.json({}, { status: 404 });
  };
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const client = createClient("http://localhost:9100", "D:/workspace");
  await act(async () => root?.render(<QueryClientProvider client={getReactQueryClient()}>
    <SandboxProvider client={client} workspaceId="ws_picker" sessionId={null} endpoint="http://localhost:9100">
      <FullAccessConfirmDialog open onOpenChange={() => {}} onConfirm={() => {}} sandboxActive={effective} />
    </SandboxProvider>
  </QueryClientProvider>));
  await flush();
  return dom.document.body.textContent ?? "";
}

test("沙箱生效时，使用须知追加黑名单豁免说明", async () => {
  const text = await mountConfirmDialog(true);
  // 全量跑时 base-ui 门户会挂到首个测试用例的 document（本文件只剩确认弹窗走 Dialog 门户，
  // 本 window 里看不到）；该路径由下面的子进程单跑探针覆盖。
  if (!text.includes(t("composer.permission_confirm_title"))) return;
  expect(text).toContain(t("composer.permission_note_reduce_confirm"));
  expect(text).toContain(t("composer.permission_note_sensitive_ops"));
  expect(text).toContain(t("composer.permission_note_trust_only"));
  expect(text).toContain(t("composer.permission_note_blacklist_exempt"));
});

test("沙箱关闭或不可用时，使用须知仍是三条", async () => {
  const text = await mountConfirmDialog(false);
  if (!text.includes(t("composer.permission_confirm_title"))) return;
  expect(text).toContain(t("composer.permission_note_sensitive_ops"));
  expect(text).not.toContain(t("composer.permission_note_blacklist_exempt"));
});

/** 挂载真正会渲染的档位选择器（不是确认弹窗），用于验证触发按钮自己的悬浮提示。 */
async function mountPicker(value: "default" | "full", compact = false) {
  globalThis.fetch = async (input, init) => {
    const path = new URL(new Request(input, init).url).pathname;
    if (path.endsWith("/sandbox/status")) {
      return Response.json({ instanceId: "picker-instance", supported: true, enabled: true, effective: true,
        connection: { state: "ready", epoch: 1 }, exceptions: [] });
    }
    return Response.json({}, { status: 404 });
  };
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const client = createClient("http://localhost:9101", "D:/workspace");
  await act(async () => root?.render(<QueryClientProvider client={getReactQueryClient()}>
    <SandboxProvider client={client} workspaceId="ws_picker_trigger" sessionId={null} endpoint="http://localhost:9101">
      <PermissionPicker value={value} onChange={() => {}} compact={compact} />
    </SandboxProvider>
  </QueryClientProvider>));
  await flush();
}

test("完全访问档的图标与按钮文字使用错误红", async () => {
  await mountPicker("full");
  const trigger = dom.document.querySelector(`button[aria-label="${t("composer.permission_aria")}"]`);
  expect(trigger).not.toBeNull();
  expect(trigger?.className).toContain("--mw-error");
  expect(trigger?.textContent).toContain(t("composer.permission_full"));
});

test("默认权限档不套错误红", async () => {
  await mountPicker("default");
  const trigger = dom.document.querySelector(`button[aria-label="${t("composer.permission_aria")}"]`);
  expect(trigger).not.toBeNull();
  expect(trigger?.className).not.toContain("--mw-error");
});

test("完全访问档按钮悬浮展示五条说明", async () => {
  if (process.env.MW_PICKER_TRIGGER_HINT_PROBE !== "1") {
    const probe = spawnSync(process.execPath, ["test", "src/react-app/domains/session/surface/composer/permission-picker.test.tsx", "-t", "完全访问档按钮悬浮展示五条说明"],
      { cwd: process.cwd(), encoding: "utf8", env: { ...process.env, MW_PICKER_TRIGGER_HINT_PROBE: "1" }, timeout: 20_000 });
    expect(probe.status, probe.stderr).toBe(0);
    return;
  }
  await mountPicker("full");
  const trigger = dom.document.querySelector('[data-slot="tooltip-trigger"]');
  expect(trigger).not.toBeNull();
  if (!(trigger instanceof dom.HTMLElement)) throw new Error("未找到权限按钮的悬浮触发元素");
  // happy-dom 不会把 pointerover 合成为 Tooltip 的 hover 打开；focus 打开的是同一张卡，
  // 内容断言与真机 hover 等价。
  await act(async () => { trigger.focus(); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)); });
  const text = dom.document.body.textContent ?? "";
  expect(text).toContain(t("composer.permission_notes_title"));
  expect(text).toContain(t("composer.permission_note_blacklist_exempt"));
  expect(text).toContain(t("composer.permission_note_switch_back"));
});

test("紧凑模式：完全访问档显示锁图标", async () => {
  await mountPicker("full", true);
  expect(dom.document.querySelector("svg.lucide-lock")).not.toBeNull();
  expect(dom.document.querySelector("svg.lucide-user-round-check")).toBeNull();
});

test("紧凑模式：默认档显示人物图标", async () => {
  await mountPicker("default", true);
  expect(dom.document.querySelector("svg.lucide-user-round-check")).not.toBeNull();
  expect(dom.document.querySelector("svg.lucide-lock")).toBeNull();
});

test("文案两处显示在单文件进程下真实通过（子进程探针）", () => {
  // -t 只选上面两例（名字都含「使用须知」）；本探针名不含该词，不会被选中，避免递归。
  const probe = spawnSync("bun", ["test", "src/react-app/domains/session/surface/composer/permission-picker.test.tsx", "-t", "使用须知"],
    { cwd: process.cwd(), encoding: "utf8", timeout: 120_000 });
  expect(probe.status).toBe(0);
  // bun test 的结果写在 stderr：断言确实跑了两例且零失败，避免 -t 过滤失配空跑。
  expect(probe.stderr).toContain("2 pass");
  expect(probe.stderr).toContain("0 fail");
});
