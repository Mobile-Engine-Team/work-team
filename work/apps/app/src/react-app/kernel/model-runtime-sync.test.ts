import { afterEach, expect, test } from "bun:test";
import { deferred } from "../../test/helpers/deferred";
import { installLocalStorageMock } from "../../test/helpers/mock-window";
import { acceptIdentitySnapshot, getIdentitySnapshot, getRuntimeConnectionSnapshot } from "../../app/lib/execution-identity";
import { publishWorkspaceRegistrations, type WorkspaceRegistration } from "../../app/lib/workspace-registration";
import { syncDefaultRuntimeModel, syncWorkspaceRuntimeModel } from "./model-runtime-sync";

const model = { providerID: "test-provider", modelID: "test-model" };
const workspace: WorkspaceRegistration = { id: "model-workspace", workspaceType: "local", path: "/test/model-workspace" };
const originalFetch = globalThis.fetch;
const originalWarn = console.warn;
let restoreWindow = () => {};

afterEach(() => {
  globalThis.fetch = originalFetch;
  console.warn = originalWarn;
  restoreWindow();
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1,
    identity: null, phase: "idle", operationId: null, error: null });
});

function setup() {
  const identity = { accountId: "model-sync", authSessionId: "model-sync",
    identityGeneration: getIdentitySnapshot().snapshotVersion + 2 };
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1,
    identity, phase: "idle", operationId: null, error: null });
  publishWorkspaceRegistrations([workspace]);
  const entered = deferred<void>();
  const info = deferred<unknown>();
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const warnings: unknown[][] = [];
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  restoreWindow = installLocalStorageMock({ __MOBILEWORK_ELECTRON__: {
    invokeDesktop: async (method: string) => {
      if (method !== "openworkServerInfo") throw new Error(`意外 IPC：${method}`);
      entered.resolve();
      return info.promise;
    },
  } }).restore;
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), init });
    return Response.json({});
  };
  const releaseConnection = () => info.resolve({ running: true,
    baseUrl: "http://127.0.0.1:15123", clientToken: "test-token", ownerToken: "", hostToken: "test-host",
    identity, serverInstanceId: "model-server", snapshotVersion: getRuntimeConnectionSnapshot().snapshotVersion + 1,
    serverConnectionRevision: getRuntimeConnectionSnapshot().serverRevision + 1,
    engineConnectionRevision: getRuntimeConnectionSnapshot().engineRevision + 1, engineAvailability: "ready" });
  // 公共同步入口有意是 fire-and-forget；下一个事件循环前排空已释放的 Promise 链。
  const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
  return { entered, requests, warnings, releaseConnection, settle };
}

test("有效工作区模型同步保持原路径、模型内容和鉴权", async () => {
  const s = setup();
  syncWorkspaceRuntimeModel(workspace.id, model);
  await s.entered.promise;
  s.releaseConnection();
  await s.settle();
  expect(s.requests).toHaveLength(1);
  expect(s.requests[0]?.url).toBe("http://127.0.0.1:15123/workspace/model-workspace/runtime-model");
  expect(s.requests[0]?.init?.body).toBe(JSON.stringify({ model: "test-provider/test-model" }));
  expect(new Headers(s.requests[0]?.init?.headers).get("Authorization")).toBe("Bearer test-token");
  expect(s.warnings).toEqual([]);
});

test("等待连接期间删除登记，旧模型同步不发送", async () => {
  const s = setup();
  syncWorkspaceRuntimeModel(workspace.id, model);
  await s.entered.promise;
  publishWorkspaceRegistrations([]);
  s.releaseConnection();
  await s.settle();
  expect(s.requests).toEqual([]);
  expect(s.warnings[0]?.[1]).toMatchObject({ causeCode: "workspace_changed" });
});

test("删除后同编号同目录重新登记，旧模型同步不能获得新资格", async () => {
  const s = setup();
  syncWorkspaceRuntimeModel(workspace.id, model);
  await s.entered.promise;
  publishWorkspaceRegistrations([]);
  publishWorkspaceRegistrations([workspace]);
  s.releaseConnection();
  await s.settle();
  expect(s.requests).toEqual([]);
  expect(s.warnings[0]?.[1]).toMatchObject({ causeCode: "workspace_changed" });
});

test("同配置列表重新发布仍允许原模型同步", async () => {
  const s = setup();
  syncWorkspaceRuntimeModel(workspace.id, model);
  await s.entered.promise;
  publishWorkspaceRegistrations([{ ...workspace }]);
  s.releaseConnection();
  await s.settle();
  expect(s.requests).toHaveLength(1);
  expect(s.warnings).toEqual([]);
});

test("等待连接期间工作区目录改变，旧模型同步不发送", async () => {
  const s = setup();
  syncWorkspaceRuntimeModel(workspace.id, model);
  await s.entered.promise;
  publishWorkspaceRegistrations([{ ...workspace, path: "/test/new-directory" }]);
  s.releaseConnection();
  await s.settle();
  expect(s.requests).toEqual([]);
  expect(s.warnings[0]?.[1]).toMatchObject({ causeCode: "workspace_changed" });
});

test("全局默认模型不附加工作区登记资格", async () => {
  const s = setup();
  syncDefaultRuntimeModel(model);
  await s.entered.promise;
  publishWorkspaceRegistrations([]);
  s.releaseConnection();
  await s.settle();
  expect(s.requests.map(request => request.url)).toEqual(["http://127.0.0.1:15123/runtime-model/default"]);
  expect(s.warnings).toEqual([]);
});
