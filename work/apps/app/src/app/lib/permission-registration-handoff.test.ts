import { afterEach, expect, test } from "bun:test";
import { deferred } from "../../test/helpers/deferred";
import { installWindowMock } from "../../test/helpers/mock-window";
import { acceptIdentitySnapshot, getIdentitySnapshot } from "./execution-identity";
import { publishWorkspaceRegistrations, type WorkspaceRegistration } from "./workspace-registration";
import { resolveWorkspaceEndpoint } from "./workspace-endpoint";
import { acquireWorkspaceSync, disposeWorkspaceSync, syncs } from "../../react-app/domains/session/sync/sync-registry";
import { permissionKey } from "../../react-app/domains/session/sync/sync-types";
import { getReactQueryClient } from "../../react-app/infra/query-client";
import { runPermissionAutoResolveForSession, isAutoResolvingPermission, autoResolveFailedPermissions, __clearPermissionAutoResolveStateForTest } from "../../react-app/domains/session/permission-auto-resolver";
import { useSessionActivityStore } from "../../react-app/domains/session/status/session-activity-store";

function workspace(token: string): WorkspaceRegistration { return { id: "r3-remote", workspaceType: "remote", remoteType: "openwork",
  path: "/remote", baseUrl: "https://r3-remote.invalid", openworkWorkspaceId: "api-r3", openworkToken: token }; }
afterEach(() => {
  for (const [key, entry] of syncs) disposeWorkspaceSync(key, entry, true);
  getReactQueryClient().clear();
  __clearPermissionAutoResolveStateForTest();
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity: null, phase: "idle", operationId: null, error: null });
});

for (const scenario of [
  { name: "正常成功成对清卡和等待徽章", status: 200, body: "true", change: false, keep: false },
  { name: "NotFound 沿原语义成对清卡", status: 404, body: JSON.stringify({ _tag: "PermissionNotFoundError", message: "Permission request not found" }), change: false, keep: false },
  { name: "真正失败保留人工入口", status: 500, body: JSON.stringify({ message: "engine exploded" }), change: false, keep: true },
  { name: "登记变更后的旧成功不修改卡或等待徽章", status: 200, body: "true", change: true, keep: true },
]) test(`自动权限应答：${scenario.name}`, async () => {
  const identity = { accountId: "r3", authSessionId: "r3", identityGeneration: getIdentitySnapshot().snapshotVersion + 1 };
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity, phase: "idle", operationId: null, error: null });
  const original = workspace("old-token");
  publishWorkspaceRegistrations([original]);
  const endpoint = resolveWorkspaceEndpoint(original, { baseUrl: null, token: null });
  if (!endpoint) throw new Error("缺少远端端点");
  acquireWorkspaceSync({ workspaceId: original.id, serverWorkspaceId: endpoint.workspaceId, baseUrl: endpoint.opencodeBaseUrl,
    opencodeAuth: endpoint.opencodeAuth, assertCurrent: endpoint.assertCurrent }, entry => () => { entry.disposed = true; });
  const sessionId = "r3-session";
  const requestId = "r3-permission";
  getReactQueryClient().setQueryData(permissionKey(original.id, sessionId), [{ id: requestId, sessionID: sessionId,
    permission: "bash", patterns: [], always: [], metadata: { command: "ls -la" }, receivedAt: 1 }]);
  useSessionActivityStore.getState().setWaitingRequest(original.id, sessionId, "permission", requestId, true);
  const began = deferred<void>();
  const reply = deferred<{ status: number; statusText: string; headers: string[][]; body: string }>();
  let requests = 0;
  const mock = installWindowMock({ __MOBILEWORK_ELECTRON__: { invokeDesktop: async () => { requests++; began.resolve(); return reply.promise; } } });
  try {
    runPermissionAutoResolveForSession(original.id, sessionId);
    await began.promise;
    if (scenario.change) {
      publishWorkspaceRegistrations([workspace("new-token")]);
      expect(endpoint.assertCurrent).toThrow();
    }
    reply.resolve({ status: scenario.status, statusText: "response", headers: [["Content-Type", "application/json"]], body: scenario.body });
    for (let n = 0; n < 100 && isAutoResolvingPermission(requestId); n++) await new Promise(resolve => setTimeout(resolve, 1));
    expect(isAutoResolvingPermission(requestId)).toBe(false);
    expect(getReactQueryClient().getQueryData(permissionKey(original.id, sessionId))).toHaveLength(scenario.keep ? 1 : 0);
    expect(useSessionActivityStore.getState().recordsByWorkspaceId[original.id]?.[sessionId]?.waitingPermissionIds).toEqual(scenario.keep ? [requestId] : []);
    expect(autoResolveFailedPermissions().has(requestId)).toBe(scenario.keep);
    // 旧请求失效只退回人工，不因新连接接管自动再次提交。
    if (scenario.change) {
      const next = resolveWorkspaceEndpoint(workspace("new-token"), { baseUrl: null, token: null });
      if (!next) throw new Error("缺少新端点");
      acquireWorkspaceSync({ workspaceId: original.id, serverWorkspaceId: next.workspaceId, baseUrl: next.opencodeBaseUrl,
        opencodeAuth: next.opencodeAuth, assertCurrent: next.assertCurrent }, entry => () => { entry.disposed = true; });
    }
    runPermissionAutoResolveForSession(original.id, sessionId);
    await Promise.resolve();
    expect(requests).toBe(1);
  } finally {
    reply.resolve({ status: 200, statusText: "OK", headers: [], body: "true" });
    mock.restore();
  }
});
