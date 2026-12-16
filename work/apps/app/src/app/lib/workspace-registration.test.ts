import { afterEach, expect, test } from "bun:test";
import { deferred } from "../../test/helpers/deferred";
import { installWindowMock } from "../../test/helpers/mock-window";
import { acceptIdentitySnapshot, acceptRuntimeConnectionSnapshot, getIdentitySnapshot, getRuntimeConnectionSnapshot } from "./execution-identity";
import { createClient } from "./opencode";
import { resolveWorkspaceEndpoint } from "./workspace-endpoint";
import { captureWorkspaceRegistration, publishWorkspaceRegistrations, type WorkspaceRegistration } from "./workspace-registration";
import { acquireWorkspaceSync, currentWorkspaceSync, disposeWorkspaceSync, syncs } from "../../react-app/domains/session/sync/sync-registry";
import type { SyncEntry, SyncOptions } from "../../react-app/domains/session/sync/sync-types";
import { getReactQueryClient } from "../../react-app/infra/query-client";

const localServer = { baseUrl: "http://127.0.0.1:5001", token: "local-token" };
function login() {
  const identity = { accountId: "registration-review", authSessionId: "registration-review", identityGeneration: getIdentitySnapshot().snapshotVersion + 1 };
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity, phase: "idle", operationId: null, error: null });
  return identity;
}
function remote(token: string): WorkspaceRegistration {
  return { id: "rem_shared", workspaceType: "remote", remoteType: "openwork", path: "/remote/project",
    baseUrl: "https://registration-review.invalid", openworkToken: token, openworkWorkspaceId: "shared" };
}
function endpoint(workspace: WorkspaceRegistration) {
  const value = resolveWorkspaceEndpoint(workspace, localServer);
  if (!value) throw new Error("缺少测试端点");
  return value;
}
function syncInput(workspace: WorkspaceRegistration): SyncOptions {
  const value = endpoint(workspace);
  return { workspaceId: value.localWorkspaceId, serverWorkspaceId: value.workspaceId,
    baseUrl: value.opencodeBaseUrl, opencodeAuth: value.opencodeAuth, assertCurrent: value.assertCurrent };
}
const started: SyncEntry[] = [];
function start(entry: SyncEntry) {
  started.push(entry);
  return () => { entry.disposed = true; };
}
function response() {
  return { status: 200, statusText: "OK", headers: [["Content-Type", "application/json"]], body: "{}" };
}
afterEach(() => {
  for (const [key, entry] of syncs) disposeWorkspaceSync(key, entry, true);
  started.length = 0;
  getReactQueryClient().clear();
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity: null, phase: "idle", operationId: null, error: null });
  acceptRuntimeConnectionSnapshot({ snapshotVersion: getRuntimeConnectionSnapshot().snapshotVersion + 1,
    serverConnectionRevision: 0, engineConnectionRevision: 0, running: false });
});

test("同配置重新发布及仅显示信息变化不会撤销现有登记资格", () => {
  login();
  const workspace = remote("original");
  publishWorkspaceRegistrations([workspace]);
  const assertCurrent = captureWorkspaceRegistration(workspace);
  const renamed = { ...workspace, name: "新名称", isDefault: true };
  publishWorkspaceRegistrations([renamed]);
  expect(assertCurrent).not.toThrow();
});

test("凭据改为 B 后再改回 A，最初 A 的登记资格仍永久失效", () => {
  login();
  const original = remote("A");
  publishWorkspaceRegistrations([original]);
  const old = endpoint(original);
  publishWorkspaceRegistrations([remote("B")]);
  expect(old.assertCurrent).toThrow();
  publishWorkspaceRegistrations([original]);
  expect(old.assertCurrent).toThrow();
  expect(endpoint(original).assertCurrent).not.toThrow();
});

test("删除后重新登记同编号同配置，不得恢复删除前端点资格", () => {
  login();
  const workspace = remote("A");
  publishWorkspaceRegistrations([workspace]);
  const old = endpoint(workspace);
  publishWorkspaceRegistrations([]);
  publishWorkspaceRegistrations([workspace]);
  expect(old.assertCurrent).toThrow();
  expect(endpoint(workspace).assertCurrent).not.toThrow();
});

test("直连引擎的相同 URL 和凭据不会把 A 的资格错绑到目录 B", async () => {
  login();
  let requests = 0;
  const mock = installWindowMock({ __MOBILEWORK_ELECTRON__: {
    invokeDesktop: async () => { requests++; return response(); },
  } });
  try {
    const a: WorkspaceRegistration = { id: "direct-A", workspaceType: "remote", remoteType: "opencode",
      path: "/a", baseUrl: "https://direct-review.invalid", opencode: { baseUrl: "https://direct-review.invalid", username: "u", password: "p", directory: "/a" } };
    const b: WorkspaceRegistration = { ...a, id: "direct-B", path: "/b", opencode: { ...a.opencode, directory: "/b" } };
    publishWorkspaceRegistrations([a, b]);
    const first = endpoint(a);
    const second = endpoint(b);
    const sdkA = createClient(first.opencodeBaseUrl, first.opencodeDirectory, first.opencodeAuth, { assertCurrent: first.assertCurrent });
    const sdkB = createClient(second.opencodeBaseUrl, second.opencodeDirectory, second.opencodeAuth, { assertCurrent: second.assertCurrent });
    publishWorkspaceRegistrations([b]);
    await expect(Promise.resolve().then(() => sdkA.session.status())).rejects.toMatchObject({ causeCode: "workspace_changed" });
    expect(requests).toBe(0);
    await sdkB.session.status();
    expect(requests).toBe(1);
  } finally { mock.restore(); }
});

test("已发 SDK 请求的迟到回包不能穿过登记凭据变更", async () => {
  login();
  const began = deferred<void>();
  const result = deferred<ReturnType<typeof response>>();
  const mock = installWindowMock({ __MOBILEWORK_ELECTRON__: {
    invokeDesktop: async () => { began.resolve(); return result.promise; },
  } });
  try {
    const workspace = remote("A");
    publishWorkspaceRegistrations([workspace]);
    const value = endpoint(workspace);
    const sdk = createClient(value.opencodeBaseUrl, value.opencodeDirectory, value.opencodeAuth, { assertCurrent: value.assertCurrent });
    const pending = sdk.session.status().then(value => ({ value }), (error: unknown) => ({ error }));
    await began.promise;
    publishWorkspaceRegistrations([remote("B")]);
    result.resolve(response());
    expect(await pending).toMatchObject({ error: { causeCode: "workspace_changed" } });
  } finally { result.resolve(response()); mock.restore(); }
});

test("旧端点再次 acquire 不能覆盖同登记的新凭据同步连接", () => {
  login();
  const oldWorkspace = remote("A");
  publishWorkspaceRegistrations([oldWorkspace]);
  const oldInput = syncInput(oldWorkspace);
  acquireWorkspaceSync(oldInput, start);
  const oldEntry = currentWorkspaceSync(oldInput.workspaceId);
  const newWorkspace = remote("B");
  publishWorkspaceRegistrations([newWorkspace]);
  acquireWorkspaceSync(syncInput(newWorkspace), start);
  const next = currentWorkspaceSync(oldInput.workspaceId);
  expect(next).not.toBeNull();
  expect(next).not.toBe(oldEntry);
  expect(() => acquireWorkspaceSync(oldInput, start)).toThrow();
  expect(currentWorkspaceSync(oldInput.workspaceId)).toBe(next);
  expect(started).toHaveLength(2);
});

test("本地和远端相同 API 编号仍各自持有业务连接与会话引用", () => {
  login();
  const local: WorkspaceRegistration = { id: "shared", workspaceType: "local", path: "/local/project" };
  const distant = remote("A");
  publishWorkspaceRegistrations([local, distant]);
  const localInput = syncInput(local);
  const remoteInput = syncInput(distant);
  expect(localInput.serverWorkspaceId).toBe(remoteInput.serverWorkspaceId);
  expect(localInput.workspaceId).not.toBe(remoteInput.workspaceId);
  const releaseLocal = acquireWorkspaceSync(localInput, start);
  const releaseRemote = acquireWorkspaceSync(remoteInput, start);
  const remoteEntry = currentWorkspaceSync(remoteInput.workspaceId);
  expect(syncs.size).toBe(2);
  expect(currentWorkspaceSync(localInput.workspaceId)).not.toBe(remoteEntry);
  releaseLocal();
  expect(currentWorkspaceSync(remoteInput.workspaceId)).toBe(remoteEntry);
  expect(remoteEntry?.refs).toBe(1);
  releaseRemote();
});

test("登记已删除时，后续本机引擎就绪通知不得复活原同步传输", () => {
  const identity = login();
  const publishRuntime = (revision: number) => acceptRuntimeConnectionSnapshot({
    snapshotVersion: getRuntimeConnectionSnapshot().snapshotVersion + 1, identity,
    serverInstanceId: `server-${revision}`, serverConnectionRevision: revision, engineConnectionRevision: revision,
    engineAvailability: "ready", openworkServer: { running: true, baseUrl: `http://127.0.0.1:${5000 + revision}`, clientToken: `token-${revision}` },
  });
  publishRuntime(1);
  const workspace: WorkspaceRegistration = { id: "deleted-local", workspaceType: "local", path: "/local/deleted" };
  publishWorkspaceRegistrations([workspace]);
  acquireWorkspaceSync(syncInput(workspace), start);
  publishWorkspaceRegistrations([]);
  expect(currentWorkspaceSync(workspace.id)).toBeNull();
  expect(started).toHaveLength(1);
  publishRuntime(2);
  expect(currentWorkspaceSync(workspace.id)).toBeNull();
  expect(started).toHaveLength(1);
});
