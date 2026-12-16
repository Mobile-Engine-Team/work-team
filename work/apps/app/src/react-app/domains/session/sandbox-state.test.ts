import { createServer } from "node:http";
import { createClient } from "@/app/lib/opencode";
import { seedPermissionState } from "./sync/hitl-snapshot";
import { useSessionActivityStore } from "./status/session-activity-store";
import { afterEach, expect, spyOn, test } from "bun:test";
import { registerSessionDirectory } from "@/app/lib/session-directory-registry";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { registerSessionParent } from "@/app/lib/session-parent-registry";
import { applySandboxSnapshot, reconcileSandboxStatus, refreshSandboxSessionTree, stopSandboxSessions, sandboxPendingKey, type SandboxPending } from "./sandbox-state";
import { hasUnansweredHitl } from "./sync/sync-registry";
import { parseDynamicToolUIPart } from "./sync/parse-tool-parts";
const approval = { approvalId: "approval-one", token: "token", path: "D:/fixture", operation: "write", process: { processId: 12, processName: "fixture", processPath: "D:/fixture.exe" }, timeout: { kind: "unknown" as const } };
const snapshot = { instanceId: "instance-one", sessionID: "ses_sandbox_child", revision: 2, state: "ready" as const, pending: [approval], submitted: 0 };
afterEach(() => getReactQueryClient().clear());
test("停止审批会话分别取消父子且携带各自目录，单次失败不遗漏其他会话", async () => {
  const workspaceId = "ws_stop_tree", root = "ses_stop_root";
  registerSessionParent(workspaceId, snapshot.sessionID, root);
  registerSessionDirectory(workspaceId, snapshot.sessionID, "D:/child");
  applySandboxSnapshot(workspaceId, snapshot);
  const requests: URL[] = [];
  const mock = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(new Request(input, init).url);
    requests.push(url);
    return Response.json(!url.pathname.includes(root));
  });
  try {
    await expect(stopSandboxSessions(createClient("http://localhost:9000"), workspaceId, root, "D:/root")).rejects.toThrow("会话停止未确认");
    expect(requests.map(url => [url.pathname, url.searchParams.get("directory")])).toEqual([
      [`/session/${root}/abort`, "D:/root"], [`/session/${snapshot.sessionID}/abort`, "D:/child"],
    ]);
    expect(getReactQueryClient().getQueryData(sandboxPendingKey(workspaceId, root))).toHaveLength(1);
  } finally { mock.mockRestore(); }
});
test("不支持沙箱的平台不接受残留开启值或迟到审批", () => {
  reconcileSandboxStatus("ws_unsupported", { instanceId: snapshot.instanceId, supported: false, enabled: true, effective: true,
    connection: { state: "unavailable", epoch: 0 }, exceptions: [] });
  applySandboxSnapshot("ws_unsupported", snapshot);
  expect(hasUnansweredHitl("ws_unsupported", snapshot.sessionID)).toBe(false);
  expect(getReactQueryClient().getQueryData(sandboxPendingKey("ws_unsupported", snapshot.sessionID))).toBeUndefined();
});
test("子会话审批上浮根会话但保留实际应答所属会话", () => {
  registerSessionParent("ws_sandbox", snapshot.sessionID, "ses_sandbox_root");
  applySandboxSnapshot("ws_sandbox", snapshot);
  const pending = getReactQueryClient().getQueryData<SandboxPending[]>(sandboxPendingKey("ws_sandbox", "ses_sandbox_root"));
  expect(pending?.[0]?.sessionID).toBe(snapshot.sessionID);
  expect(hasUnansweredHitl("ws_sandbox", "ses_sandbox_root")).toBe(true);
  applySandboxSnapshot("ws_sandbox", { ...snapshot, revision: 3, pending: [] });
  expect(hasUnansweredHitl("ws_sandbox", "ses_sandbox_root")).toBe(false);
});
test("旧revision不能清掉新的审批", () => {
  applySandboxSnapshot("ws_revision", snapshot);
  applySandboxSnapshot("ws_revision", { ...snapshot, revision: 1, pending: [] });
  expect(getReactQueryClient().getQueryData<SandboxPending[]>(sandboxPendingKey("ws_revision", snapshot.sessionID))).toHaveLength(1);
});

test("旧权限快照不能擦除沙箱等待标记", () => {
  applySandboxSnapshot("ws_waiting", snapshot);
  seedPermissionState("ws_waiting", snapshot.sessionID, []);
  expect(useSessionActivityStore.getState().recordsByWorkspaceId.ws_waiting?.[snapshot.sessionID]?.waitingPermissionIds).toContain("sandbox:approval-one");
});

test("重开根会话恢复子会话审批，不依赖事件重播", async () => {
  const server = createServer((req, res) => {
    const path = req.url?.split("?")[0] ?? "/";
    const send = (value: unknown) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
    if (path === "/session/ses_reopen/children") return send([{ id: snapshot.sessionID, directory: "D:/child" }]);
    if (path.endsWith("/children")) return send([]);
    if (path.endsWith("ses_reopen")) return send({ ...snapshot, sessionID: "ses_reopen", pending: [] });
    send(snapshot);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("测试HTTP服务未监听");
  const serverUrl = `http://127.0.0.1:${address.port}`;
  try {
    await refreshSandboxSessionTree(createClient(serverUrl), "ws_reopen", "ses_reopen", "D:/root");
    expect(getReactQueryClient().getQueryData<SandboxPending[]>(sandboxPendingKey("ws_reopen", "ses_reopen"))?.[0]?.sessionID).toBe(snapshot.sessionID);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
  }
});

test("同代次不丢审批，后端重启为disabled清掉旧token与等待状态", () => {
  const status = { instanceId: "generation-one", supported: true, enabled: true, effective: true, connection: { state: "ready" as const, epoch: 1 }, exceptions: [] };
  reconcileSandboxStatus("ws_generation", status);
  applySandboxSnapshot("ws_generation", { ...snapshot, instanceId: status.instanceId });
  reconcileSandboxStatus("ws_generation", status);
  expect(hasUnansweredHitl("ws_generation", snapshot.sessionID)).toBe(true);
  reconcileSandboxStatus("ws_generation", { ...status, instanceId: "generation-two", enabled: false, effective: false });
  applySandboxSnapshot("ws_generation", { ...snapshot, instanceId: status.instanceId, revision: 999 });
  expect(hasUnansweredHitl("ws_generation", snapshot.sessionID)).toBe(false);
  expect(useSessionActivityStore.getState().recordsByWorkspaceId.ws_generation?.[snapshot.sessionID]?.waitingPermissionIds).toEqual([]);
});

test("关闭快照后迟到旧revision不能重新弹出审批", () => {
  applySandboxSnapshot("ws_stopped", snapshot);
  applySandboxSnapshot("ws_stopped", { ...snapshot, revision: 3, state: "closed", pending: [] });
  applySandboxSnapshot("ws_stopped", snapshot);
  expect(getReactQueryClient().getQueryData<SandboxPending[]>(sandboxPendingKey("ws_stopped", snapshot.sessionID))).toEqual([]);
  expect(hasUnansweredHitl("ws_stopped", snapshot.sessionID)).toBe(false);
});

test("父子会话审批独立更新，子会话清空不能删除父会话仍有效审批", () => {
  const workspaceId = "ws_tree_updates";
  const rootId = "ses_tree_root";
  registerSessionParent(workspaceId, snapshot.sessionID, rootId);
  applySandboxSnapshot(workspaceId, { ...snapshot, sessionID: rootId, pending: [{ ...approval, approvalId: "approval-parent" }] });
  applySandboxSnapshot(workspaceId, snapshot);
  expect(getReactQueryClient().getQueryData<SandboxPending[]>(sandboxPendingKey(workspaceId, rootId))).toHaveLength(2);
  applySandboxSnapshot(workspaceId, { ...snapshot, revision: 3, pending: [] });
  const pending = getReactQueryClient().getQueryData<SandboxPending[]>(sandboxPendingKey(workspaceId, rootId));
  expect(pending?.map(item => item.approvalId)).toEqual(["approval-parent"]);
  expect(pending?.[0]?.sessionID).toBe(rootId);
  expect(hasUnansweredHitl(workspaceId, rootId)).toBe(true);
});

test("同进程暂停生效后丢弃旧快照，状态404也清理旧等待", () => {
  const workspaceId = "ws_scope_off";
  const status = { instanceId: snapshot.instanceId, supported: true, enabled: true, effective: true, connection: { state: "ready" as const, epoch: 1 }, exceptions: [] };
  reconcileSandboxStatus(workspaceId, status);
  applySandboxSnapshot(workspaceId, snapshot);
  reconcileSandboxStatus(workspaceId, { ...status, effective: false });
  applySandboxSnapshot(workspaceId, { ...snapshot, revision: 999 });
  expect(hasUnansweredHitl(workspaceId, snapshot.sessionID)).toBe(false);
  reconcileSandboxStatus(workspaceId, null);
  expect(getReactQueryClient().getQueryData<SandboxPending[]>(sandboxPendingKey(workspaceId, snapshot.sessionID))).toBeUndefined();
});

test("同实例关闭旧token再收到新token，只保留新审批", () => {
  applySandboxSnapshot("ws_new_token", snapshot);
  applySandboxSnapshot("ws_new_token", { ...snapshot, revision: 3, pending: [] });
  applySandboxSnapshot("ws_new_token", { ...snapshot, revision: 4, pending: [{ ...approval, token: "next-token" }] });
  applySandboxSnapshot("ws_new_token", snapshot);
  expect(getReactQueryClient().getQueryData<SandboxPending[]>(sandboxPendingKey("ws_new_token", snapshot.sessionID))?.[0]?.token).toBe("next-token");
});

test("沙箱手动拒绝与超时拒绝文案保留到工具错误展示", () => {
  for (const error of ["已在沙箱审批中拒绝：D:/fixture.txt", "沙箱审批超时，已拒绝：D:/fixture.txt"]) {
    const part = parseDynamicToolUIPart({ id: "part_denied", sessionID: "ses_denied", messageID: "msg_denied", type: "tool", callID: "call_denied", tool: "write",
      state: { status: "error", input: { filePath: "D:/fixture.txt" }, error, metadata: { errorKind: "permission_rejected", deniedPath: "D:/fixture.txt" }, time: { start: 1, end: 2 } } });
    expect(part?.state).toBe("output-error");
    expect(part?.errorText).toBe(error);
  }
});
