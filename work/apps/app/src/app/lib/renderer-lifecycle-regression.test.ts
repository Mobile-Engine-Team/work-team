import { afterEach, expect, test } from "bun:test";
import { deferred } from "../../test/helpers/deferred";
import { installLocalStorageMock, installWindowMock } from "../../test/helpers/mock-window";
import { acceptIdentitySnapshot, getIdentitySnapshot } from "./execution-identity";
import { createOpenworkServerClient } from "./openwork-server";
import { resolveWorkspaceEndpoint } from "./workspace-endpoint";
import { ensureTokenBalanceAllowsSend } from "../../react-app/domains/session/status/token-quota-preflight";
import { useTokenQuotaStore } from "../../react-app/domains/session/status/token-quota-store";
import { reconnectWorkspaceMaf, disableMafForSession, __createWorkspaceSessionSyncForTest } from "../../react-app/domains/session/sync/session-sync";
import { useMafConnectionStore } from "../../react-app/domains/session/maf/maf-connection-store";
import { getReactQueryClient } from "../../react-app/infra/query-client";
import { transcriptKey } from "../../react-app/domains/session/sync/sync-types";

function login(authSessionId: string) {
  const identity = { accountId: authSessionId, authSessionId, identityGeneration: getIdentitySnapshot().snapshotVersion + 2 };
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity, phase: "idle", operationId: null, error: null });
  return identity;
}

function endpoint() {
  const resolved = resolveWorkspaceEndpoint({
    id: "local-registration", workspaceType: "remote", remoteType: "openwork",
    path: "/remote/project", baseUrl: "https://renderer-lifecycle.test",
    openworkToken: "old-credential", openworkWorkspaceId: "remote-workspace",
  }, { baseUrl: null, token: null });
  if (!resolved) throw new Error("缺少测试远程端点");
  return resolved;
}

function response() {
  return { status: 200, statusText: "OK", headers: [["Content-Type", "application/json"]],
    body: '{"items":[],"activeId":null}' };
}

afterEach(() => {
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity: null, phase: "idle", operationId: null, error: null });
});

test("我方远程端点的公共客户端在换号后不能继续用旧凭据发请求", async () => {
  let requests = 0;
  const mock = installWindowMock({ __MOBILEWORK_ELECTRON__: {
    invokeDesktop: async () => { requests++; return response(); },
  } });
  try {
    login("public-client-A");
    const client = endpoint().client;
    login("public-client-B");
    await expect(client.listWorkspaces()).rejects.toMatchObject({ causeCode: "execution_identity_stale" });
    expect(requests).toBe(0);
  } finally { mock.restore(); }
});

test("远程端点已发请求在换号后返回时，旧结果不能成功交付", async () => {
  const started = deferred<void>();
  const result = deferred<ReturnType<typeof response>>();
  const mock = installWindowMock({ __MOBILEWORK_ELECTRON__: {
    invokeDesktop: async () => { started.resolve(); return result.promise; },
  } });
  try {
    login("response-A");
    const pending = endpoint().client.listWorkspaces().then(
      value => ({ value }), (error: unknown) => ({ error }),
    );
    await started.promise;
    login("response-B");
    result.resolve(response());
    expect(await pending).toMatchObject({ error: { causeCode: "execution_identity_stale" } });
  } finally { result.resolve(response()); mock.restore(); }
});

test("远端保留原 Bearer 协议，绝不发送本机执行身份头", async () => {
  const calls: unknown[][] = [];
  const mock = installWindowMock({ __MOBILEWORK_ELECTRON__: {
    invokeDesktop: async (...args: unknown[]) => { calls.push(args); return response(); },
  } });
  try {
    login("remote-header");
    await endpoint().client.listWorkspaces();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toBe("__fetch");
    expect(calls[0]?.[1]).toBe("https://renderer-lifecycle.test/workspaces");
    expect(calls[0]?.[2]).toMatchObject({ headers: {
      authorization: "Bearer old-credential", "content-type": "application/json",
    } });
    const init = calls[0]?.[2];
    if (!init || typeof init !== "object") throw new Error("缺少请求参数");
    const headers = Reflect.get(init, "headers");
    expect(Object.keys(headers).some(key => key.toLowerCase() === "x-mobilework-execution-context")).toBe(false);
  } finally { mock.restore(); }
});

test("显式旧身份的公共客户端错误保持身份失效，不能改写成可重试网络失败", async () => {
  const identity = login("stale-error-A");
  const client = createOpenworkServerClient({ baseUrl: "https://renderer-lifecycle.test", expectedIdentity: identity });
  login("stale-error-B");
  await expect(client.health()).rejects.toMatchObject({ causeCode: "execution_identity_stale" });
});

test("旧账号余额为零的迟到结果不能重新阻塞新账号发送", async () => {
  login("quota-A");
  const started = deferred<void>();
  const balance = deferred<{ ok: true; balance: number; total: number }>();
  const pending = ensureTokenBalanceAllowsSend("old-session", {
    loadUserModelIds: async () => new Set<string>(),
    fetchBalance: () => { started.resolve(); return balance.promise; },
  }).catch(() => false);
  await started.promise;
  login("quota-B");
  balance.resolve({ ok: true, balance: 0, total: 100 });
  await pending;
  expect(useTokenQuotaStore.getState()).toMatchObject({
    exceeded: false, bannerVisible: false, sessionId: null,
  });
});

test("旧账号手动重连 MAF 的失败回包不能给新账号写暂停状态", async () => {
  const config = deferred<{ enabled: boolean; configured: boolean }>();
  const mock = installLocalStorageMock({ __MOBILEWORK__: {
    invoke: async (action: string) => action === "maf:config" ? config.promise : { ok: true },
  } });
  try {
    login("maf-reconnect-A");
    const pending = reconnectWorkspaceMaf("workspace-A", "session-A", () => {}).catch(() => undefined);
    login("maf-reconnect-B");
    config.resolve({ enabled: true, configured: true });
    await pending;
    expect(useMafConnectionStore.getState().phases).toEqual({});
  } finally { config.resolve({ enabled: false, configured: false }); mock.restore(); }
});

test("关闭校验的旧 revert 被撤销后不能把原提示词交给新账号重发", async () => {
  const mock = installLocalStorageMock({ __MOBILEWORK__: { invoke: async () => ({ ok: true }) } });
  const originalFetch = globalThis.fetch;
  const started = deferred<void>();
  const result = deferred<Response>();
  let cleanup = () => {};
  try {
    login("maf-resend-A");
    const input = { workspaceId: "workspace-A", baseUrl: "https://renderer-lifecycle.test/opencode" };
    cleanup = __createWorkspaceSessionSyncForTest(input);
    getReactQueryClient().setQueryData(transcriptKey(input.workspaceId, "session-A"), [{
      id: "user-A", role: "user", parts: [{ type: "text", text: "账号 A 的原始提示词" }],
    }]);
    globalThis.fetch = async () => { started.resolve(); return result.promise; };
    const resent: string[] = [];
    const pending = disableMafForSession(input.workspaceId, "session-A", text => resent.push(text)).catch(() => undefined);
    await started.promise;
    login("maf-resend-B");
    result.resolve(Response.json({ id: "session-A" }));
    await pending;
    expect(resent).toEqual([]);
  } finally {
    result.resolve(Response.json({ id: "session-A" }));
    globalThis.fetch = originalFetch;
    cleanup();
    getReactQueryClient().clear();
    mock.restore();
  }
});
