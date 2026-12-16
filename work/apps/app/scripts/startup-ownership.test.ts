import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import ts from "typescript";
import { resolveOpenworkConnection } from "../src/react-app/shell/openwork-connection";
import { StartupCoordinator } from "../src/react-app/shell/startup-coordinator";
import { runtimeBootstrap } from "../src/app/lib/desktop";
import { readOpenworkServerSettings, writeOpenworkServerSettings } from "../src/app/lib/openwork-server";
import { acceptIdentitySnapshot, getIdentitySnapshot, getRuntimeConnectionSnapshot, currentLocalRuntimeAuthority } from "../src/app/lib/execution-identity";
import { installLocalStorageMock } from "../src/test/helpers/mock-window";
import { deferred } from "../src/test/helpers/deferred";

function login(accountId: string) {
  const identity = { accountId, authSessionId: accountId, identityGeneration: getIdentitySnapshot().snapshotVersion + 2 };
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity,
    phase: "idle", operationId: null, error: null });
  return identity;
}
afterEach(() => acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1,
  identity: null, phase: "idle", operationId: null, error: null }));

test("会话路由没有第二条启动或连接凭据写盘入口", () => {
  const shell = new URL("../src/react-app/shell/", import.meta.url);
  const route = readFileSync(new URL("session-route.tsx", shell), "utf8");
  expect(existsSync(new URL("desktop-local-openwork.ts", shell))).toBe(false);
  // 按词法单元检查真实标识符，注释里解释旧链路不算入口。
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.JSX, route);
  const forbidden = new Set(["ensureDesktopLocalOpenworkConnection", "engineStart", "runtimeBootstrap",
    "writeOpenworkServerSettings", "warmedWorkspaceIdRef", "reconnectAttemptedWorkspaceIdRef"]);
  const bypasses: string[] = [];
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (token === ts.SyntaxKind.Identifier && forbidden.has(scanner.getTokenText())) bypasses.push(scanner.getTokenText());
  }
  expect(bypasses).toEqual([]);
});

test("当前本机连接只发布内存快照，不覆盖用户保存的远程连接", async () => {
  const calls: string[] = [];
  const identity = login("A");
  const revision = getRuntimeConnectionSnapshot().serverRevision + 1;
  const info = { identity, snapshotVersion: getRuntimeConnectionSnapshot().snapshotVersion + 1,
    serverConnectionRevision: revision, engineConnectionRevision: revision, serverInstanceId: "runtime-A",
    engineAvailability: "ready", running: true, baseUrl: "http://127.0.0.1:43110", clientToken: "A-runtime-token" };
  const mock = installLocalStorageMock({ __MOBILEWORK_ELECTRON__: { invokeDesktop: async (action: string) => {
    calls.push(action); return info;
  } } });
  try {
    writeOpenworkServerSettings({ urlOverride: "https://saved.invalid", token: "saved-remote-token" });
    const before = readOpenworkServerSettings();
    const result = await resolveOpenworkConnection({ expectedIdentity: identity });
    expect(result.source).toBe("desktop-runtime");
    expect(result.resolvedToken).toBe("A-runtime-token");
    expect(currentLocalRuntimeAuthority()?.token).toBe("A-runtime-token");
    expect(readOpenworkServerSettings()).toEqual(before);
    expect(calls).toEqual(["openworkServerInfo"]);
  } finally { mock.restore(); }
});

test("本机连接读取跨账号晚返回时不能启动旧目录或写入旧凭据", async () => {
  const began = deferred<void>();
  const result = deferred<unknown>();
  const calls: string[] = [];
  const mock = installLocalStorageMock({ __MOBILEWORK_ELECTRON__: { invokeDesktop: async (action: string) => {
    calls.push(action); began.resolve(); return result.promise;
  } } });
  try {
    const identity = login("A");
    const reading = resolveOpenworkConnection({ expectedIdentity: identity }).then(
      value => ({ value }), (error: unknown) => ({ error }));
    await began.promise;
    login("B");
    result.resolve({ running: true, baseUrl: "http://127.0.0.1:43110", ownerToken: "A-owner-token" });
    expect(await reading).toMatchObject({ error: { causeCode: "execution_identity_stale" } });
    expect(calls).toEqual(["openworkServerInfo"]);
    expect(readOpenworkServerSettings().token).toBeUndefined();
    expect(readOpenworkServerSettings().urlOverride).toBeUndefined();
  } finally { result.resolve({}); mock.restore(); }
});

test("启动失败保留在单一协调器，连接通知不绕过错误，显式重试才再次启动", async () => {
  const commands: string[] = [];
  let shouldFail = true;
  const mock = installLocalStorageMock({ __MOBILEWORK_ELECTRON__: { invokeDesktop: async (action: string, envelope: unknown) => {
    if (action !== "__executionScoped" || !envelope || typeof envelope !== "object") throw new Error("启动未固定执行身份");
    commands.push(String(Reflect.get(envelope, "command")));
    if (shouldFail) throw new Error("启动失败");
    return {};
  } } });
  const coordinator = new StartupCoordinator();
  let detach = () => {};
  try {
    login("A");
    let errors = 0;
    let reads = 0;
    coordinator.configure("A", async () => { await runtimeBootstrap(); }, () => { errors++; });
    const read = async () => { reads++; };
    detach = coordinator.attach(read);
    await coordinator.requestRefresh(read);
    expect(commands).toEqual(["runtimeBootstrap"]);
    expect(errors).toBe(1);
    expect(reads).toBe(0);
    shouldFail = false;
    await coordinator.notifyConnectionChanged();
    await coordinator.requestRefresh(read);
    expect(commands).toEqual(["runtimeBootstrap"]);
    expect(reads).toBe(0);
    await coordinator.retry();
    expect(commands).toEqual(["runtimeBootstrap", "runtimeBootstrap"]);
    expect(reads).toBe(1);
    expect(coordinator.isPrepared()).toBe(true);
  } finally { detach(); mock.restore(); }
});
