import { afterEach, expect, test } from "bun:test";
import { acceptIdentitySnapshot, acceptRuntimeConnectionSnapshot, getIdentitySnapshot, getRuntimeConnectionSnapshot } from "./execution-identity";
import { createExecutionRequestScope } from "./execution-request";
import { publishWorkspaceRegistrations, type WorkspaceRegistration } from "./workspace-registration";
import { resolveWorkspaceEndpoint } from "./workspace-endpoint";
import { acquireWorkspaceSync, currentWorkspaceSync, disposeWorkspaceSync, syncs, trackSessionOnEntry } from "../../react-app/domains/session/sync/sync-registry";
import { questionKey, type SyncEntry } from "../../react-app/domains/session/sync/sync-types";
import { getReactQueryClient } from "../../react-app/infra/query-client";

function setup() {
  const identity = { accountId: "r3-account", authSessionId: "r3-login", identityGeneration: getIdentitySnapshot().snapshotVersion + 1 };
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity, phase: "idle", operationId: null, error: null });
  const runtime = (revision: number, ready = true) => acceptRuntimeConnectionSnapshot({
    snapshotVersion: getRuntimeConnectionSnapshot().snapshotVersion + 1, identity,
    serverInstanceId: `r3-server-${revision}`, serverConnectionRevision: revision, engineConnectionRevision: revision,
    engineAvailability: ready ? "ready" : "restarting",
    openworkServer: { running: true, baseUrl: `http://127.0.0.1:${5100 + revision}`, clientToken: `token-${revision}` },
  });
  const workspace = (revision: number): WorkspaceRegistration => ({ id: "r3-local", workspaceType: "local", path: "/local/r3",
    baseUrl: `http://127.0.0.1:${6100 + revision}`, opencode: { baseUrl: `http://127.0.0.1:${6100 + revision}`,
      username: "engine", password: `engine-password-${revision}`, directory: "/local/r3" } });
  runtime(1);
  const first = workspace(1);
  publishWorkspaceRegistrations([first]);
  const endpoint = resolveWorkspaceEndpoint(first, { baseUrl: "http://127.0.0.1:5101", token: "token-1" });
  if (!endpoint) throw new Error("测试端点缺失");
  const started: SyncEntry[] = [];
  const releaseOwner = acquireWorkspaceSync({ workspaceId: endpoint.localWorkspaceId, serverWorkspaceId: endpoint.workspaceId,
    baseUrl: endpoint.opencodeBaseUrl, opencodeAuth: endpoint.opencodeAuth, assertCurrent: endpoint.assertCurrent }, entry => {
      started.push(entry); return () => { entry.disposed = true; };
    });
  const old = currentWorkspaceSync(first.id);
  if (!old) throw new Error("测试同步项缺失");
  getReactQueryClient().setQueryData(questionKey(first.id, "session"), [{ id: "q", sessionID: "session", receivedAt: 1 }]);
  old.business.recovery.failedAttempts = 4;
  trackSessionOnEntry(old.input, old, "session")();
  releaseOwner();
  return { identity, runtime, workspace, first, endpoint, started, old };
}

afterEach(() => {
  for (const [key, entry] of syncs) disposeWorkspaceSync(key, entry, true);
  getReactQueryClient().clear();
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity: null, phase: "idle", operationId: null, error: null });
  acceptRuntimeConnectionSnapshot({ snapshotVersion: getRuntimeConnectionSnapshot().snapshotVersion + 1,
    serverConnectionRevision: 0, engineConnectionRevision: 0, running: false });
});

for (const order of ["列表先到", "就绪先到"]) {
  test(`真实登记资格：${order}，后台审批租约自动接管且不重置恢复预算`, () => {
    const s = setup();
    const timer = s.old.retainedSessionTimers.get("session");
    s.runtime(2, false);
    if (order === "列表先到") publishWorkspaceRegistrations([s.workspace(3)]);
    s.runtime(3);
    if (order === "就绪先到") publishWorkspaceRegistrations([s.workspace(3)]);
    const current = currentWorkspaceSync(s.first.id);
    expect(current).not.toBeNull();
    expect(current?.business).toBe(s.old.business);
    expect(current?.retainedSessionTimers.get("session")).toBe(timer);
    expect(current?.business.recovery.failedAttempts).toBe(4);
    expect(current?.input.baseUrl).toBe("http://127.0.0.1:5103/workspace/r3-local/opencode");
    expect(current?.refs).toBe(0);
    expect(getReactQueryClient().getQueryData(questionKey(s.first.id, "session"))).toHaveLength(1);
    expect(s.started).toHaveLength(2);
    expect(s.endpoint.assertCurrent).not.toThrow();
  });
}

test("本地目录改变仍撤销旧登记，运行时就绪不得替旧目录续命", () => {
  const s = setup();
  publishWorkspaceRegistrations([{ ...s.workspace(2), path: "/different/root" }]);
  s.runtime(3);
  expect(s.endpoint.assertCurrent).toThrow();
  expect(currentWorkspaceSync(s.first.id)).toBeNull();
  expect(s.started).toHaveLength(1);
});

test("删除后重加同 id 和同目录不能复活删除前资格或后台租约", () => {
  const s = setup();
  publishWorkspaceRegistrations([]);
  publishWorkspaceRegistrations([s.workspace(2)]);
  s.runtime(3);
  expect(s.endpoint.assertCurrent).toThrow();
  expect(currentWorkspaceSync(s.first.id)).toBeNull();
  expect(s.started).toHaveLength(1);
});

test("登记保持但真实服务换代仍撤销旧请求，不能把旧请求变成新服务结果", () => {
  const s = setup();
  const request = createExecutionRequestScope(s.endpoint.opencodeBaseUrl, s.identity, "engine");
  if (!request) throw new Error("测试请求资格缺失");
  const init = request.request({});
  s.runtime(2);
  expect(init.signal?.aborted).toBe(true);
  expect(request.assertCurrent).toThrow();
});

test("同端口仅引擎换代撤销引擎请求，但保留服务读取资格", () => {
  const s = setup();
  const engine = createExecutionRequestScope(s.endpoint.opencodeBaseUrl, s.identity, "engine");
  const server = createExecutionRequestScope(s.endpoint.baseUrl, s.identity, "server");
  if (!engine || !server) throw new Error("测试请求资格缺失");
  const engineRequest = engine.request({});
  const serverRequest = server.request({});
  acceptRuntimeConnectionSnapshot({ snapshotVersion: getRuntimeConnectionSnapshot().snapshotVersion + 1, identity: s.identity,
    serverInstanceId: "r3-server-1", serverConnectionRevision: 1, engineConnectionRevision: 2, engineAvailability: "ready",
    openworkServer: { running: true, baseUrl: "http://127.0.0.1:5101", clientToken: "token-1" } });
  expect(engineRequest.signal?.aborted).toBe(true);
  expect(engine.assertCurrent).toThrow();
  expect(serverRequest.signal?.aborted).toBe(false);
  expect(server.assertCurrent).not.toThrow();
});
