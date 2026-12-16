/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { createOpenworkServerClient } from "../src/app/lib/openwork-server";
import { installWindowMock } from "../src/test/helpers/mock-window";
import { fileTargetFromCatalogPath } from "../src/react-app/domains/session/artifacts/open-target";
import { OPEN_WORKBENCH_EVENT, useWorkbenchStore } from "../src/react-app/domains/session/panel/workbench-store";
import { t } from "../src/i18n";

const fileA = fileTargetFromCatalogPath("demo-a.md");
const fileB = fileTargetFromCatalogPath("demo-b.md");
// 真实组件集成测试按 JSX 执行；生产模块由源码类型检查覆盖，测试不扩展其浏览器依赖的编译范围。
const reads = [];
const client = {
  ...createOpenworkServerClient({ baseUrl: "http://localhost:1", token: "test" }),
  readWorkspaceFile: async (workspaceId, path, sessionId) => {
    reads.push({ workspaceId, sessionId, path });
    return { path, content: `${sessionId} 的产物正文`, bytes: 24, updatedAt: 1 };
  },
};

let WorkbenchPanel;
let createRoot;
let root;
let host;
let queryClient;
let dom;
let restoreWindow;
const descriptors = new Map();

beforeAll(async () => {
  dom = new Window({ url: "http://localhost/" });
  dom.document.write("<!doctype html><html><head></head><body></body></html>");
  restoreWindow = installWindowMock(dom).restore;
  const globals = {
    document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement,
    Element: dom.Element, Node: dom.Node, DocumentFragment: dom.DocumentFragment,
    CustomEvent: dom.CustomEvent,
    MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
  ({ WorkbenchPanel } = await import("../src/react-app/domains/session/panel/workbench-panel"));
});

beforeEach(() => {
  useWorkbenchStore.setState({ sessions: {} });
  reads.length = 0;
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  queryClient.clear();
  useWorkbenchStore.setState({ sessions: {} });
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
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

async function renderSession(sessionId, fileTargets, workspaceId = "workspace", props = {}) {
  await act(async () => root.render(
    <QueryClientProvider client={queryClient}>
      <WorkbenchPanel sessionId={sessionId} workspaceId={workspaceId} workspaceRoot="C:/workspace"
        todos={[]} fileTargets={fileTargets} client={client} isRemoteWorkspace={false}
        onClose={() => {}}
        onOpenTarget={(target) => useWorkbenchStore.getState().openArtifact(sessionId, target)} {...props} />
    </QueryClientProvider>,
  ));
  await flush();
}

async function openArtifact(sessionId, target) {
  await act(async () => useWorkbenchStore.getState().openArtifact(sessionId, target));
  await flush();
}

function closeTabButton(target) {
  const label = t("workbench.close_file_tab", undefined, { name: target.name });
  return Array.from(host.querySelectorAll("button")).find((button) => button.getAttribute("aria-label") === label);
}

describe("浏览器顶栏操作", () => {
  beforeEach(() => {
    const state = {
      windowId: "browser-session", instanceId: "browser-instance", revision: 1,
      controlPhase: "idle", connectionCount: 0,
      inputBlocked: false, takeoverButtonVisible: false, transitionId: null,
    };
    dom.electronAPIBrower = {
      onDisplayStateChanged: () => () => {},
      createInnerBrowser: async () => ({ state }),
      deleteView: mock(async () => {}),
    };
    useWorkbenchStore.getState().setMode(state.windowId, "inner-browser");
  });

  afterEach(() => {
    Reflect.deleteProperty(dom, "electronAPIBrower");
  });

  function button(key) {
    return Array.from(host.querySelectorAll("button")).find((element) => element.getAttribute("aria-label") === t(key));
  }

  it("浏览器操作集中在收起按钮前，放大与恢复继续发送当前会话事件", async () => {
    const events = [];
    const onExpand = (event) => events.push(event.detail);
    dom.addEventListener(OPEN_WORKBENCH_EVENT, onExpand);
    try {
      await renderSession("browser-session", []);
      const expand = button("workbench.toggle_panel_width");
      const close = button("workbench.close_inner_browser");
      const rail = button("session.hide_right_rail");
      expect(close.parentElement).toBe(expand.parentElement);
      expect(expand.parentElement.parentElement).toBe(rail.parentElement);
      expect(rail.parentElement.lastElementChild).toBe(rail);
      expect(expand.getAttribute("aria-pressed")).toBe("false");
      await act(async () => expand.click());
      await renderSession("browser-session", [], "workspace", { expanded: true });
      expect(button("workbench.toggle_panel_width").getAttribute("aria-pressed")).toBe("true");
      await act(async () => button("workbench.toggle_panel_width").click());
      expect(events).toEqual([
        { sessionId: "browser-session", toggleExpand: true },
        { sessionId: "browser-session", toggleExpand: true },
      ]);
    } finally {
      dom.removeEventListener(OPEN_WORKBENCH_EVENT, onExpand);
    }
  });

  it("原生浏览器直接运行，不再提供模式切换和视频镜像", async () => {
    await renderSession("browser-session", []);
    expect(host.querySelector('[aria-label="浏览器模式"], [aria-label="Browser mode"]')).toBeNull();
    expect(host.querySelector('video, canvas')).toBeNull();
    expect(button("workbench.toggle_panel_width")).toBeDefined();
    expect(button("workbench.close_inner_browser")).toBeDefined();
  });

  it("收起按钮提示不拦截鼠标，提示显示时仍可收起侧栏", async () => {
    const onClose = mock(() => {});
    await renderSession("browser-session", [], "workspace", { onClose });
    const rail = button("session.hide_right_rail");
    await act(async () => rail.focus());
    await flush();
    const tooltip = document.querySelector('[data-slot="tooltip-content"]');
    expect(tooltip).not.toBeNull();
    expect(tooltip.textContent).toBe(t("session.hide_right_rail"));
    expect(tooltip.parentElement.style.pointerEvents).toBe("none");
    await act(async () => rail.click());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dom.electronAPIBrower.deleteView).not.toHaveBeenCalled();
  });

  it("收起侧栏不关闭浏览器，关闭浏览器等待完成且禁止重复点击", async () => {
    const onClose = mock(() => {});
    let finishClose;
    dom.electronAPIBrower.deleteView = mock(() => new Promise((resolve) => { finishClose = resolve; }));
    await renderSession("browser-session", [], "workspace", { onClose });
    await act(async () => button("session.hide_right_rail").click());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dom.electronAPIBrower.deleteView).not.toHaveBeenCalled();
    const close = button("workbench.close_inner_browser");
    await act(async () => close.click());
    expect(close.disabled).toBe(true);
    await act(async () => close.click());
    expect(dom.electronAPIBrower.deleteView).toHaveBeenCalledTimes(1);
    expect(dom.electronAPIBrower.deleteView).toHaveBeenCalledWith("browser-session");
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => finishClose());
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(close.disabled).toBe(false);
  });
});

describe("工作台产物会话隔离", () => {
  it("保持面板挂载切换 A → B → A，仅展示当前会话标签并使用当前会话读取", async () => {
    useWorkbenchStore.getState().openArtifact("A", fileA);
    useWorkbenchStore.getState().openArtifact("B", fileB);
    await renderSession("A", [fileA]);
    expect(Boolean(closeTabButton(fileA))).toBe(true);
    expect(host.textContent).toContain("A 的产物正文");

    await renderSession("B", [fileB]);
    expect(Boolean(closeTabButton(fileA))).toBe(false);
    expect(Boolean(closeTabButton(fileB))).toBe(true);
    expect(host.textContent).not.toContain("A 的产物正文");
    expect(host.textContent).toContain("B 的产物正文");

    await renderSession("A", [fileA]);
    expect(Boolean(closeTabButton(fileB))).toBe(false);
    expect(Boolean(closeTabButton(fileA))).toBe(true);
    expect(reads.every((read) => read.path === (read.sessionId === "A" ? fileA.value : fileB.value))).toBe(true);
  });

  it("切到无产物会话不残留标签，后台旧会话更新也不带入产物", async () => {
    useWorkbenchStore.getState().openArtifact("A", fileA);
    await renderSession("A", [fileA]);
    await renderSession("B", []);
    expect(Boolean(closeTabButton(fileA))).toBe(false);
    expect(host.textContent).not.toContain(fileA.name);

    await openArtifact("A", fileTargetFromCatalogPath("late-a.md"));
    expect(host.textContent).not.toContain("late-a.md");
    expect(reads.every((read) => read.sessionId === "A")).toBe(true);
  });

  it("同名文件切换会话后读取各自正文", async () => {
    const sameName = fileTargetFromCatalogPath("report.md");
    useWorkbenchStore.getState().openArtifact("A", sameName);
    useWorkbenchStore.getState().openArtifact("B", sameName);
    await renderSession("A", [sameName]);
    await renderSession("B", [sameName]);
    expect(host.textContent).toContain("B 的产物正文");
    expect(host.textContent).not.toContain("A 的产物正文");
    expect(reads.map((read) => read.sessionId)).toEqual(["A", "B"]);
  });

  it("远端文件的 URL 预览标签也随会话隔离", async () => {
    useWorkbenchStore.getState().openFilePreview("case-A", { url: "about:blank", name: fileA.name, asWebpage: true });
    useWorkbenchStore.getState().openFilePreview("case-B", { url: "about:blank", name: fileB.name, asWebpage: true });
    await renderSession("case-A", [fileA]);
    expect(Boolean(closeTabButton(fileA))).toBe(true);
    await renderSession("case-B", [fileB]);
    expect(Boolean(closeTabButton(fileA))).toBe(false);
    expect(Boolean(closeTabButton(fileB))).toBe(true);
    expect(reads).toHaveLength(0);
  });

  it("关闭 B 的最后一个标签不会回退打开 A 的产物", async () => {
    useWorkbenchStore.getState().openArtifact("A", fileA);
    useWorkbenchStore.getState().openArtifact("B", fileB);
    await renderSession("A", [fileA]);
    await renderSession("B", [fileB]);
    const close = closeTabButton(fileB);
    expect(Boolean(close)).toBe(true);
    await act(async () => close?.click());
    await flush();
    expect(useWorkbenchStore.getState().sessions.B.mode).toBe("files");
    expect(host.textContent).not.toContain(fileA.name);
    expect(reads.some((read) => read.sessionId === "B" && read.path === fileA.value)).toBe(false);
  });

  it("同会话可打开多个标签，关闭当前标签只回退到本会话文件", async () => {
    useWorkbenchStore.getState().openArtifact("A", fileA);
    await renderSession("A", [fileA, fileB]);
    await openArtifact("A", fileB);
    expect(Boolean(closeTabButton(fileA))).toBe(true);
    expect(Boolean(closeTabButton(fileB))).toBe(true);
    await act(async () => closeTabButton(fileB)?.click());
    await flush();
    expect(useWorkbenchStore.getState().sessions.A.artifactTarget?.id).toBe(fileA.id);
    expect(Boolean(closeTabButton(fileB))).toBe(false);
  });

  it("工作区变化时也重置标签，即使会话标识相同", async () => {
    useWorkbenchStore.getState().openArtifact("same-session", fileA);
    await renderSession("same-session", [fileA], "workspace-A");
    await act(async () => useWorkbenchStore.getState().setMode("same-session", "files"));
    await renderSession("same-session", [], "workspace-B");
    expect(Boolean(closeTabButton(fileA))).toBe(false);
    expect(host.textContent).not.toContain(fileA.name);
  });

  it("本地工作区产物预览显示「在文件夹中显示」；blob/data 预览不显示", async () => {
    const revealLabel = t("workbench.reveal_in_folder");
    useWorkbenchStore.getState().openArtifact("A", fileA);
    await renderSession("A", [fileA]);
    expect(
      Array.from(host.querySelectorAll("button")).some(
        (button) => button.getAttribute("aria-label") === revealLabel,
      ),
    ).toBe(true);

    // 粘贴截图等：消息里是 data: → 工作台走 filePreview（blob），没有本机路径。
    useWorkbenchStore.getState().openFilePreview("paste", {
      url: "blob:http://localhost/paste-image",
      name: "image.png",
    });
    await renderSession("paste", []);
    expect(host.textContent).toContain("image.png");
    expect(
      Array.from(host.querySelectorAll("button, a")).some(
        (el) => el.getAttribute("aria-label") === revealLabel || el.getAttribute("aria-label") === "在浏览器打开",
      ),
    ).toBe(false);
  });
});
