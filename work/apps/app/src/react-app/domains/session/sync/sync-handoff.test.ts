import { afterEach, expect, test } from "bun:test";
import { createServer } from "node:http";
import {
  acceptIdentitySnapshot, acceptRuntimeConnectionSnapshot, getIdentitySnapshot, getRuntimeConnectionSnapshot,
} from "@/app/lib/execution-identity";
import { getReactQueryClient } from "../../../infra/query-client";
import { useSessionActivityStore } from "../status/session-activity-store";
import { acquireWorkspaceSync, clearTrackedSession, currentWorkspaceSync, disposeWorkspaceSync, syncClient, syncs, trackSessionOnEntry } from "./sync-registry";
import { ingestCanonicalSnapshot } from "./canonical-snapshot-ingestor";
import { outputLengthTerminationApplies } from "./output-length-terminal";
import { questionKey, type SyncEntry, type SyncOptions } from "./sync-types";

const input: SyncOptions = { workspaceId: "handoff", baseUrl: "http://remote.test/opencode", opencodeAuth: { mode: "openwork", token: "a" } };
const started: SyncEntry[] = [];
function start(entry: SyncEntry) {
  started.push(entry);
  return () => { entry.disposed = true; };
}
function current(): SyncEntry {
  const entry = currentWorkspaceSync(input.workspaceId);
  if (!entry) throw new Error("缺少当前同步连接");
  return entry;
}
afterEach(() => {
  for (const [key, entry] of syncs) {
    entry.refs = 0;
    disposeWorkspaceSync(key, entry, true);
  }
  started.length = 0;
  getReactQueryClient().clear();
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity: null, phase: "idle", operationId: null, error: null });
  acceptRuntimeConnectionSnapshot({ snapshotVersion: getRuntimeConnectionSnapshot().snapshotVersion + 1,
    serverConnectionRevision: 0, engineConnectionRevision: 0, running: false });
});

test("本机连接首次获取及凭据轮换后，实际权限应答都携带所有者凭据", async () => {
  const identity = { accountId: "approval-owner", authSessionId: "approval-owner", identityGeneration: 1 };
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity,
    phase: "idle", operationId: null, error: null });
  let expectedToken = "owner-first";
  const authorizations: Array<string | null> = [];
  const server = createServer((request, response) => {
    const authorization = request.headers.authorization ?? null;
    authorizations.push(authorization);
    const allowed = authorization === `Bearer ${expectedToken}`;
    response.writeHead(allowed ? 200 : 403, { "Content-Type": "application/json" });
    response.end(JSON.stringify(allowed ? true : { message: "仅所有者可以审批" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("测试 HTTP 服务未监听");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const publish = () => acceptRuntimeConnectionSnapshot({
    snapshotVersion: getRuntimeConnectionSnapshot().snapshotVersion + 1, identity,
    serverInstanceId: "approval-server", serverConnectionRevision: getRuntimeConnectionSnapshot().serverRevision + 1,
    engineConnectionRevision: 1, engineAvailability: "ready",
    openworkServer: { running: true, baseUrl, ownerToken: expectedToken, clientToken: "collaborator-token" },
  });
  try {
    publish();
    acquireWorkspaceSync({ ...input, baseUrl: `${baseUrl}/workspace/handoff/opencode` }, start);
    const first = await syncClient(current().input).permission.reply({ requestID: "permission-1", reply: "once" });
    expect(first.response.status).toBe(200);
    expectedToken = "owner-rotated";
    publish();
    const second = await syncClient(current().input).permission.reply({ requestID: "permission-2", reply: "once" });
    expect(second.response.status).toBe(200);
    expect(authorizations).toEqual(["Bearer owner-first", "Bearer owner-rotated"]);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
  }
});

test("换 token 后旧页面和会话释放各自幂等，不扣新页面仍持有的引用", () => {
  const oldOwner = acquireWorkspaceSync(input, start);
  const old = current();
  const oldSession = trackSessionOnEntry(input, old, "session");
  const nextInput = { ...input, opencodeAuth: { mode: "openwork", token: "b" } satisfies SyncOptions["opencodeAuth"] };
  const newOwner = acquireWorkspaceSync(nextInput, start);
  const next = current();
  const newSession = trackSessionOnEntry(next.input, next, "session");
  expect(old.disposed).toBe(true);
  expect(next).not.toBe(old);
  expect(syncs.size).toBe(1);
  oldOwner(); oldOwner(); oldSession(); oldSession();
  expect(next.refs).toBe(1);
  expect(next.trackedSessionRefs.get("session")).toBe(1);
  expect(next.retainedSessionTimers.size).toBe(0);
  expect(next.disposed).toBe(false);
  newSession(); newOwner();
  expect(next.refs).toBe(0);
  expect(next.retainedSessionTimers.has("session")).toBe(true);
});

test("保留期、审批卡、终态封口和恢复计时随业务引用交接，旧缓冲永久失效", () => {
  acquireWorkspaceSync(input, start);
  const old = current();
  const release = trackSessionOnEntry(input, old, "session");
  release();
  const timer = old.retainedSessionTimers.get("session");
  const scope = { generation: "msg_1", active: true, phase: "draining" as const };
  old.streamScopes.set("session", scope);
  old.outputLengthTerminations.set("session", { generation: "msg_1", assistantMessageId: "msg_2" });
  old.desktopOffline.offlineConfirmed = true;
  old.business.recovery.failedAttempts = 4;
  old.business.recovery.retryDeadline.nextAt = 123456;
  getReactQueryClient().setQueryData(questionKey(input.workspaceId, "session"), [{ id: "q", sessionID: "session", receivedAt: 5 }]);
  acquireWorkspaceSync({ ...input, baseUrl: "http://remote-2.test/opencode" }, start);
  const next = current();
  expect(next.retainedSessionTimers.get("session")).toBe(timer);
  expect(next.outputLengthTerminations.get("session")?.assistantMessageId).toBe("msg_2");
  expect(next.desktopOffline.offlineConfirmed).toBe(true);
  expect(next.business.recovery.failedAttempts).toBe(4);
  expect(next.business.recovery.retryDeadline.nextAt).toBe(123456);
  expect(scope.active).toBe(false);
  expect(next.streamScopes.get("session")).toEqual({ generation: "msg_1", active: true, phase: "draining" });
  expect(next.needsReconnectReconcile).toBe(true);
  clearTrackedSession(input, old, "session");
  expect(next.retainedSessionTimers.get("session")).toBe(timer);
  expect(getReactQueryClient().getQueryData(questionKey(input.workspaceId, "session"))).toHaveLength(1);
});

test("本地服务换代暂停传输，原租约继续存在，新版本就绪后自动恢复保留会话", () => {
  const identity = { accountId: "account", authSessionId: "login", identityGeneration: 1 };
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity, phase: "idle", operationId: null, error: null });
  const publish = (ready: boolean, port: number, revision: number) => acceptRuntimeConnectionSnapshot({
    snapshotVersion: getRuntimeConnectionSnapshot().snapshotVersion + 1, identity,
    serverInstanceId: `server-${revision}`, serverConnectionRevision: revision, engineConnectionRevision: revision,
    engineAvailability: ready ? "ready" : "restarting",
    openworkServer: { running: ready, baseUrl: `http://127.0.0.1:${port}`, clientToken: `token-${revision}`, ownerToken: `owner-${revision}` },
  });
  publish(true, 5001, 1);
  const local = { ...input, baseUrl: "http://127.0.0.1:5001/workspace/handoff/opencode" };
  const owner = acquireWorkspaceSync(local, start);
  const old = current();
  expect(old.input.opencodeAuth).toEqual({ mode: "openwork", token: "owner-1" });
  const session = trackSessionOnEntry(old.input, old, "session");
  publish(false, 5001, 2);
  expect(old.disposed).toBe(true);
  expect(currentWorkspaceSync(input.workspaceId)).toBeNull();
  session(); owner();
  expect(old.business.disposed).toBe(false);
  const timer = old.retainedSessionTimers.get("session");
  publish(true, 5002, 3);
  const next = current();
  expect(next.input.baseUrl).toBe("http://127.0.0.1:5002/workspace/handoff/opencode");
  expect(next.input.opencodeAuth).toEqual({ mode: "openwork", token: "owner-3" });
  expect(next.retainedSessionTimers.get("session")).toBe(timer);
  expect(next.refs).toBe(0);
  expect(started).toHaveLength(2);
  const staleOwner = acquireWorkspaceSync(local, start);
  expect(current()).toBe(next);
  expect(next.disposed).toBe(false);
  expect(started).toHaveLength(2);
  staleOwner();
});

test("同账号重新登录也撤销旧业务引用，旧释放不能影响新登录", () => {
  const login = (authSessionId: string, identityGeneration: number) => acceptIdentitySnapshot({
    snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity: { accountId: "account", authSessionId, identityGeneration },
    phase: "idle", operationId: null, error: null,
  });
  login("first", 1);
  const releaseOld = acquireWorkspaceSync(input, start);
  const old = current();
  const session = trackSessionOnEntry(old.input, old, "session");
  login("second", 2);
  acquireWorkspaceSync(input, start);
  const next = current();
  session(); releaseOld();
  expect(old.business.disposed).toBe(true);
  expect(next.refs).toBe(1);
  expect(next.trackedSessionRefs.size).toBe(0);
});

test("没有页面 owner 时，一条会话到期不能释放另一条仍被订阅的会话", () => {
  const owner = acquireWorkspaceSync(input, start);
  const entry = current();
  const releaseA = trackSessionOnEntry(input, entry, "A");
  const releaseB = trackSessionOnEntry(input, entry, "B");
  releaseA(); owner();
  clearTrackedSession(input, entry, "A");
  expect(entry.business.disposed).toBe(false);
  expect(current()).toBe(entry);
  expect(entry.trackedSessionRefs.get("B")).toBe(1);
  releaseB();
});

test("空 generation 的迟到 busy 快照不能越过超长终态，真正新一轮可以", () => {
  acquireWorkspaceSync(input, start);
  const entry = current();
  entry.outputLengthTerminations.set("session", { generation: null, assistantMessageId: "msg_2" });
  const result = ingestCanonicalSnapshot({ queryClient: getReactQueryClient(), workspaceId: input.workspaceId, sessionId: "session",
    rawMessages: [], status: { type: "busy" }, mafController: null, mafGateRequired: false, runGenerationAtReadStart: null });
  expect(result.lifecycleSnapshotIsCurrent).toBe(false);
  expect(result.statusSeeded).toBe(false);
  useSessionActivityStore.getState().beginRun(input.workspaceId, "session", "msg_3");
  expect(outputLengthTerminationApplies(entry, "session")).toBe(false);
});
