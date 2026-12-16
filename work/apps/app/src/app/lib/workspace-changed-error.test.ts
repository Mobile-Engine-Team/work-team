import { afterEach, expect, test } from "bun:test";
import { acceptIdentitySnapshot, acceptRuntimeConnectionSnapshot, getIdentitySnapshot, getRuntimeConnectionSnapshot } from "./execution-identity";
import { createExecutionRequestScope } from "./execution-request";
import { createOpenworkServerClient } from "./openwork-server";
import { captureWorkspaceRegistrationById, publishWorkspaceRegistrations } from "./workspace-registration";

const url = "http://127.0.0.1:19556";
function setup() {
  const identity = { accountId: "connection-errors", authSessionId: "connection-errors", identityGeneration: getIdentitySnapshot().snapshotVersion + 1 };
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity, phase: "idle", operationId: null, error: null });
  const publish = (server: number, engine: number) => acceptRuntimeConnectionSnapshot({
    snapshotVersion: getRuntimeConnectionSnapshot().snapshotVersion + 1, identity,
    serverInstanceId: `server-${server}`, serverConnectionRevision: server, engineConnectionRevision: engine,
    running: true, baseUrl: url, clientToken: "test", engineAvailability: "ready",
  });
  publish(1, 1);
  return { identity, publish };
}
afterEach(() => {
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity: null, phase: "idle", operationId: null, error: null });
});

test("服务连接换代在公共客户端边界返回可分类 workspace_changed", async () => {
  const { identity, publish } = setup();
  const client = createOpenworkServerClient({ baseUrl: url, expectedIdentity: identity });
  publish(2, 1);
  await expect(client.listWorkspaces()).rejects.toMatchObject({ status: 409, causeCode: "workspace_changed" });
});

test("仅引擎换代不撤销服务请求，但引擎错误保持相同语义", () => {
  const { identity, publish } = setup();
  const server = createExecutionRequestScope(url, identity);
  const engine = createExecutionRequestScope(`${url}/workspace/ws/opencode`, identity, "engine");
  publish(1, 2);
  expect(() => server?.assertCurrent()).not.toThrow();
  try { engine?.assertCurrent(); throw new Error("预期资格失效"); }
  catch (error) { expect(error).toMatchObject({ status: 409, causeCode: "workspace_changed" }); }
});

test("登记失效复用同一语义，身份撤销仍优先返回身份错误", () => {
  const { identity } = setup();
  publishWorkspaceRegistrations([{ id: "ws", workspaceType: "local", path: "/test/ws" }]);
  const guard = captureWorkspaceRegistrationById("ws");
  const scope = createExecutionRequestScope(url, identity);
  publishWorkspaceRegistrations([]);
  try { guard(); throw new Error("预期登记失效"); }
  catch (error) { expect(error).toMatchObject({ status: 409, causeCode: "workspace_changed" }); }
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity: null, phase: "idle", operationId: null, error: null });
  try { scope?.assertCurrent(); throw new Error("预期身份失效"); }
  catch (error) { expect(error).toMatchObject({ causeCode: "execution_identity_stale" }); }
});
