/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import type { DynamicToolUIPart, UIMessage } from "ai";

import { createOpenworkServerClient, type OpenworkWorkspaceFileContent } from "../src/app/lib/openwork-server";
import { installWindowMock } from "../src/test/helpers/mock-window";
import { artifactMutationState, artifactPanelKey, invalidateWorkspacePreviews } from "../src/react-app/domains/session/artifacts/artifact-refresh";
import { useArtifactTextDraft } from "../src/react-app/domains/session/artifacts/artifact-text-draft";
import { fileTargetFromCatalogPath } from "../src/react-app/domains/session/artifacts/open-target";
import { transcriptKey } from "../src/react-app/domains/session/sync/sync-types";
import { useSessionActivityStore } from "../src/react-app/domains/session/status/session-activity-store";
import { t } from "../src/i18n";

const target = fileTargetFromCatalogPath("input.txt");
const workspaceId = "ws_preview";
const sessionId = "ses_preview";
const queryKey = artifactPanelKey(workspaceId, sessionId, target.id);
let root: Root;
let host: HTMLDivElement;
let queryClient: QueryClient;
let file: OpenworkWorkspaceFileContent;
let reads: number;
let nextRead: (() => Promise<OpenworkWorkspaceFileContent>) | undefined;
let renderPanel: () => ReactNode;
let createRoot: typeof import("react-dom/client").createRoot;
let restoreWindow: () => void;
const descriptors = new Map<string, PropertyDescriptor | undefined>();
let dom: Window;

beforeAll(async () => {
  dom = new Window({ url: "http://localhost/" });
  // happy-dom's Window implements the browser surface, but is not a string-indexed record.
  restoreWindow = installWindowMock(dom as unknown as Record<string, unknown>).restore;
  const globals = {
    document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement,
    Element: dom.Element, Node: dom.Node, DocumentFragment: dom.DocumentFragment,
    MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
  const { ArtifactPanelView } = await import("../src/react-app/domains/session/artifacts/artifact-panel");
  const client = {
    ...createOpenworkServerClient({ baseUrl: "http://localhost:1", token: "test" }),
    readWorkspaceFile: async () => {
      reads++;
      const read = nextRead;
      nextRead = undefined;
      return read ? read() : { ...file };
    },
  };
  renderPanel = () => <ArtifactPanelView client={client} workspaceId={workspaceId} workspaceRoot="C:/workspace"
    sessionId={sessionId} target={target} onClose={() => {}} hideChrome previewOnly />;
});

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  file = { path: "input.txt", content: "原始内容", bytes: 12, updatedAt: 1 };
  reads = 0;
  nextRead = undefined;
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  queryClient.clear();
  useSessionActivityStore.getState().removeSession(workspaceId, sessionId);
  focusManager.setFocused(undefined);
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
  // Drain React Query's notification task and the resulting passive effects.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

async function mount(node: ReactNode = renderPanel()) {
  await act(async () => root.render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>));
  await flush();
}

function tool(id: string, done: boolean, path = "C:\\workspace\\input.txt"): DynamicToolUIPart {
  const base = { type: "dynamic-tool" as const, toolName: "edit", toolCallId: id, input: { filePath: path } };
  return done ? { ...base, state: "output-available", output: "ok" } : { ...base, state: "input-streaming" };
}

async function toolsChanged(parts: DynamicToolUIPart[]) {
  await act(async () => {
    queryClient.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), [
      { id: "user", role: "user", parts: [{ type: "text", text: "修改文件" }] },
      { id: "assistant", role: "assistant", parts },
    ]);
  });
  await flush();
}

describe("workspace preview refresh", () => {
  it("keeps the complete preview during writes and refreshes each completed edit before the turn ends", async () => {
    await mount();
    expect(reads).toBe(1);
    await toolsChanged([tool("edit-1", false)]);
    file = { ...file, content: "", updatedAt: 2 };
    await act(async () => { await invalidateWorkspacePreviews(queryClient, workspaceId); });
    expect(reads).toBe(1);
    expect(host.textContent).toContain("原始内容");
    expect(host.textContent).toContain(t("artifact.preview_updating"));
    file = { ...file, content: "原始内容\n越过长城走向世界", updatedAt: 3 };
    await toolsChanged([tool("edit-1", true)]);
    expect(host.textContent).toContain("越过长城走向世界");
    const afterEdit = reads;
    await toolsChanged([tool("edit-1", true)]);
    expect(reads).toBe(afterEdit);
    await toolsChanged([tool("edit-1", true), tool("edit-2", false), tool("edit-3", false)]);
    await toolsChanged([tool("edit-1", true), tool("edit-2", true), tool("edit-3", false)]);
    expect(reads).toBe(afterEdit);
    file = { ...file, content: "最终完整内容", updatedAt: 4 };
    await toolsChanged([tool("edit-1", true), tool("edit-2", true), tool("edit-3", true)]);
    expect(host.textContent).toContain("最终完整内容");
  });

  it("opening during a write waits, and other files do not trigger refresh", async () => {
    await toolsChanged([tool("write", false)]);
    await mount();
    expect(reads).toBe(0);
    await toolsChanged([tool("write", true)]);
    expect(reads).toBe(1);
    await toolsChanged([tool("write", true), tool("other", true, "C:\\workspace\\other.txt")]);
    expect(reads).toBe(1);
  });

  it("a cancelled pre-write request cannot overwrite the new preview", async () => {
    await mount();
    let finishOld: (value: OpenworkWorkspaceFileContent) => void = () => {};
    nextRead = () => new Promise((resolve) => { finishOld = resolve; });
    const pending = queryClient.invalidateQueries({ queryKey, exact: true });
    await flush();
    await toolsChanged([tool("edit", false)]);
    file = { ...file, content: "新版本", updatedAt: 2 };
    await toolsChanged([tool("edit", true)]);
    await act(async () => { finishOld({ ...file, content: "过期响应", updatedAt: 1 }); await pending; });
    await flush();
    expect(host.textContent).toContain("新版本");
    expect(host.textContent).not.toContain("过期响应");
  });

  it("failed refresh retains the last version and a later change can recover", async () => {
    await mount();
    nextRead = async () => { throw new Error("file changed during read"); };
    await toolsChanged([{ type: "dynamic-tool", toolName: "edit", toolCallId: "edit", input: { filePath: "input.txt" }, state: "output-error", errorText: "write failed" }]);
    expect(host.textContent).toContain("原始内容");
    expect(host.textContent).toContain(t("artifact.preview_refresh_failed"));
    file = { ...file, content: "恢复后的内容", updatedAt: 2 };
    await toolsChanged([tool("next", true)]);
    expect(host.textContent).toContain("恢复后的内容");
  });

  it("a settled cancellation releases a preview even if the tool's final event was lost", async () => {
    useSessionActivityStore.getState().beginRun(workspaceId, sessionId, "user");
    await mount();
    await toolsChanged([tool("interrupted", false)]);
    file = { ...file, content: "停止后磁盘内容", updatedAt: 2 };
    await act(async () => {
      const activity = useSessionActivityStore.getState();
      activity.markRunUserStopped(workspaceId, sessionId);
      activity.completeRun(workspaceId, sessionId, "user");
    });
    await flush();
    expect(host.textContent).toContain("停止后磁盘内容");
    expect(host.textContent).not.toContain(t("artifact.preview_updating"));
  });

  it("reopening a cached preview and returning from an external editor fetch current contents", async () => {
    await mount();
    await mount(null);
    file = { ...file, content: "重新打开的新内容", updatedAt: 2 };
    await mount();
    expect(host.textContent).toContain("重新打开的新内容");
    file = { ...file, content: "外部编辑内容", updatedAt: 3 };
    await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
    await flush();
    expect(host.textContent).toContain("外部编辑内容");
  });

  it("preserves unsaved text and its original concurrency version when the file refreshes", async () => {
    let api: ReturnType<typeof useArtifactTextDraft> | undefined;
    function DraftProbe({ identity, content, updatedAt }: { identity: string; content: string; updatedAt: number }) {
      api = useArtifactTextDraft(identity, { data: content, updatedAt });
      return <output>{api.value}</output>;
    }
    await mount(<DraftProbe identity="file-a" content="磁盘原文" updatedAt={1} />);
    await act(async () => api?.change("我的未保存修改"));
    await mount(<DraftProbe identity="file-a" content="磁盘新版本" updatedAt={2} />);
    expect(host.textContent).toBe("我的未保存修改");
    expect(api?.baseUpdatedAt).toBe(1);
    expect(api?.changedExternally).toBe(true);
    await act(async () => api?.reset());
    expect(host.textContent).toBe("磁盘新版本");
    await mount(<DraftProbe identity="file-b" content="另一个文件" updatedAt={3} />);
    expect(host.textContent).toBe("另一个文件");
  });

  it("shell writes refresh conservatively while reads and assistant messages do not", () => {
    const parts: DynamicToolUIPart[] = [{ type: "dynamic-tool", toolName: "bash", toolCallId: "bash", state: "input-streaming", input: { command: "..." } }];
    expect(artifactMutationState([{ id: "a", role: "assistant", parts }], target).writing).toBe(true);
    expect(artifactMutationState([{ id: "a", role: "assistant", parts: [{ ...parts[0], toolName: "read" }] }], target).writing).toBe(false);
  });
});
