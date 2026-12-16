import { describe, expect, test } from "bun:test";
import { createSandboxClient, sandboxPolicyInputSchema, sandboxSnapshotSchema, sandboxStatusSchema, type SandboxStatus } from "./engine-sandbox";
const status = { instanceId: "one", supported: true, enabled: false, effective: false,
  connection: { state: "unavailable", epoch: 0 }, exceptions: [] };
const snapshot = { instanceId: "one", sessionID: "ses_one", revision: 1, state: "ready", pending: [], submitted: 0 };
function rig(response: () => Response) {
  const requests: Request[] = [];
  const client = createSandboxClient(async (input, init) => { requests.push(new Request(input, init)); return response(); },
    "http://localhost:9000/w/project/opencode", { Authorization: "Bearer fixture" }, "D:/测试 空格");
  return { client, requests };
}
describe("沙箱 SDK 边界", () => {
  test("仅404判定旧合同", async () => {
    expect(await rig(() => new Response(null, { status: 404 })).client.status()).toBeNull();
    await expect(rig(() => new Response(null, { status: 503 })).client.status()).rejects.toThrow("503");
    await expect(rig(() => Response.json({})).client.status()).rejects.toThrow();
  });
  test("未启用状态不伪造成有效", async () => {
    expect((await rig(() => Response.json(status)).client.status())?.effective).toBe(false);
  });
  test("连接失败保留原始说明，缺省字段不破坏旧快照", () => {
    const failure = { instanceId: "one", attemptId: "attempt", epoch: 1, stage: "connect", reason: "transport", outcome: "unknown" as const, message: "Sandbox connect: transport", grpcCode: 14, grpcDetails: "unavailable" };
    const parsed = sandboxStatusSchema.safeParse({ ...status, connection: { ...status.connection, failure } });
    expect(parsed.success && parsed.data.connection.failure).toEqual(failure);
    const legacy = sandboxSnapshotSchema.safeParse({ ...snapshot, state: "unavailable", failure: { instanceId: "one", attemptId: "attempt", epoch: 1, stage: "events", reason: "transport", outcome: "unknown" } });
    expect(legacy.success && legacy.data.failure?.message).toBeUndefined();
  });
  test("连接与会话失联保留阶段、原因和结果不确定性", async () => {
    const failure: NonNullable<SandboxStatus["connection"]["failure"]> = { instanceId: "one", attemptId: "attempt", epoch: 1, stage: "events", reason: "transport", outcome: "unknown" };
    expect((await rig(() => Response.json({ ...status, connection: { ...status.connection, failure } })).client.status())?.connection.failure).toEqual(failure);
    expect((await rig(() => Response.json({ ...snapshot, state: "unavailable", failure })).client.snapshot("ses_one")).failure).toEqual(failure);
  });
  test("代理前缀、鉴权与中文目录保留", async () => {
    const { client, requests } = rig(() => Response.json(snapshot));
    await client.snapshot("ses_one");
    expect(new URL(requests[0]!.url).pathname).toBe("/w/project/opencode/sandbox/session/ses_one");
    expect(new URL(requests[0]!.url).searchParams.get("directory")).toBe("D:/测试 空格");
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer fixture");
    expect(decodeURIComponent(requests[0]!.headers.get("x-opencode-directory")!)).toBe("D:/测试 空格");
  });
  for (const decision of ["trustOnce", "trustFile", "trustDir", "deny"] as const) {
    test(`审批${decision}携带原token与所属目录`, async () => {
      const { client, requests } = rig(() => Response.json({ result: "accepted", snapshot }));
      await client.reply("ses_child", "approval/1", "original-token", decision, "D:/child");
      expect(requests[0]?.url).toContain("ses_child/approval/approval%2F1");
      expect(await requests[0]?.json()).toEqual({ token: "original-token", decision });
      expect(decodeURIComponent(requests[0]!.headers.get("x-opencode-directory")!)).toBe("D:/child");
      expect(new URL(requests[0]!.url).searchParams.get("directory")).toBe("D:/child");
    });
  }
  test("宿主自动结算可声明 decisionSource", async () => {
    const { client, requests } = rig(() => Response.json({ result: "accepted", snapshot }));
    await client.reply("ses_child", "approval/1", "original-token", "trustOnce", "D:/child", {
      actor: "host",
      reason: "full_access",
    });
    expect(await requests[0]?.json()).toEqual({
      token: "original-token",
      decision: "trustOnce",
      decisionSource: { actor: "host", reason: "full_access" },
    });
  });
  test("失效审批返回inactive而非成功", async () => {
    expect((await rig(() => Response.json({ result: "inactive", snapshot })).client.reply("ses_one", "id", "token", "deny")).result).toBe("inactive");
  });
  test("未知策略及过短超时拒绝保存", () => {
    const input = { controlMode: "ENFORCE", approvalTimeoutSeconds: 30, approvalTimeoutDecision: "DENY", whitelist: [], blacklist: [] };
    expect(sandboxPolicyInputSchema.safeParse(input).success).toBe(true);
    expect(sandboxPolicyInputSchema.safeParse({ ...input, controlMode: "UNKNOWN" }).success).toBe(false);
    expect(sandboxPolicyInputSchema.safeParse({ ...input, approvalTimeoutSeconds: 1 }).success).toBe(false);
  });
  test("缺失审批token的快照拒绝消费", () => {
    expect(sandboxSnapshotSchema.safeParse({ ...snapshot, pending: [{ approvalId: "one" }] }).success).toBe(false);
  });
  test("rename/move 的目的路径保留，缺省时快照仍可解析", () => {
    const approval = {
      approvalId: "one", token: "token", path: "D:/from.txt", operation: "move", dstPath: "D:/to.txt",
      process: { processId: 1, processName: "bun.exe", processPath: "D:/bun.exe" }, timeout: { kind: "infinite" },
    };
    const kept = sandboxSnapshotSchema.safeParse({ ...snapshot, pending: [approval] });
    expect(kept.success && kept.data.pending[0]?.dstPath).toBe("D:/to.txt");
    const omitted = sandboxSnapshotSchema.safeParse({ ...snapshot, pending: [{ ...approval, dstPath: undefined }] });
    expect(omitted.success && omitted.data.pending[0]?.dstPath).toBeUndefined();
  });
  test("已保存与当前生效值分开", async () => {
    const { client, requests } = rig(() => Response.json({ saved: true, effective: false, restartRequired: true }));
    expect((await client.saveEnabled(true)).effective).toBe(false);
    expect(requests[0]?.method).toBe("PUT");
  });
  test("状态代次与异常时间遵守 SDK 整数合同", () => {
    for (const epoch of [-1, 0.5]) {
      expect(sandboxStatusSchema.safeParse({ ...status, connection: { ...status.connection, epoch } }).success).toBe(false);
    }
    expect(sandboxStatusSchema.safeParse({ ...status, exceptions: [{ type: "driver", message: "fixture", timestamp: 0.5 }] }).success).toBe(false);
  });
  test("快照 revision 与 submitted 拒绝负数或小数", () => {
    for (const value of [-1, 0.5]) {
      expect(sandboxSnapshotSchema.safeParse({ ...snapshot, revision: value }).success).toBe(false);
      expect(sandboxSnapshotSchema.safeParse({ ...snapshot, submitted: value }).success).toBe(false);
    }
  });
  test("审批进程编号与有界超时必须为正整数", () => {
    const approval = { approvalId: "one", token: "token", path: "D:/file", operation: "write",
      process: { processId: 12, processName: "fixture", processPath: "D:/fixture.exe" }, timeout: { kind: "seconds", seconds: 30 } };
    for (const value of [-1, 0, 0.5]) {
      expect(sandboxSnapshotSchema.safeParse({ ...snapshot, pending: [{ ...approval, process: { ...approval.process, processId: value } }] }).success).toBe(false);
      expect(sandboxSnapshotSchema.safeParse({ ...snapshot, pending: [{ ...approval, timeout: { ...approval.timeout, seconds: value } }] }).success).toBe(false);
    }
  });
  test("审计历史走引擎端点并携带筛选与游标参数", async () => {
    const record = { id: "11111111-1111-4111-8111-111111111111", revision: 2, capability: "file", kind: "approval",
      instanceId: "instance-1", epoch: 1, taskId: "task-1", approvalId: "apr-1", sessionID: "ses_one", directory: "D:/ws",
      processId: 12, path: "/workspace/private/.env", operation: "write",
      controlMode: "BLOCK", modeSource: "sandbox", actor: "sandbox", choice: "deny", outcome: "accepted",
      state: "resolved", result: "block",
      occurredAt: 1791900000000, receivedAt: 1791900000100, decidedAt: 1791900000050, resolvedAt: 1791900000099, updatedAt: 1791900000100 };
    const page = { items: [record], nextCursor: "Y3Vyc29y", matched: 41,
      summary: { total: 42, allowed: 40, blocked: 1, pending: 1, unconfirmed: 0 }, incomplete: false };
    const { client, requests } = rig(() => Response.json(page));
    const result = await client.audit({ controlMode: "BLOCK", result: "block", limit: 20, cursor: "Y3Vyc29y" });
    expect(requests[0]?.url).toBe("http://localhost:9000/w/project/opencode/global/sandbox/audit/records?controlMode=BLOCK&result=block&limit=20&cursor=Y3Vyc29y");
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer fixture");
    expect(result.summary).toEqual({ total: 42, allowed: 40, blocked: 1, pending: 1, unconfirmed: 0 });
    expect(result.items[0]?.kind).toBe("approval");
    expect(result.items[0]?.result).toBe("block");
    expect(result.nextCursor).toBe("Y3Vyc29y");
  });
  test("审计历史无筛选时不带查询串，非 2xx 与非法记录拒绝消费", async () => {
    const empty = { items: [], matched: 0, summary: { total: 0, allowed: 0, blocked: 0, pending: 0, unconfirmed: 0 }, incomplete: false };
    const { client, requests } = rig(() => Response.json(empty));
    expect((await client.audit()).matched).toBe(0);
    expect(requests[0]?.url).toBe("http://localhost:9000/w/project/opencode/global/sandbox/audit/records");
    await expect(rig(() => new Response(null, { status: 503 })).client.audit()).rejects.toThrow("503");
    const invalid = { ...empty, items: [{ id: "x", revision: 1, capability: "file", kind: "approval", instanceId: "i", epoch: 0,
      taskId: "t", processId: 1, path: "/a", operation: null, controlMode: "ENFORCE", modeSource: "sandbox", actor: "sandbox",
      state: "resolved", result: "granted", occurredAt: null, receivedAt: 1, updatedAt: 1 }] };
    await expect(rig(() => Response.json(invalid)).client.audit()).rejects.toThrow();
  });
  test("审计按真实操作读取，未知 reason 与已删除的展示字段不使整页失败", async () => {
    const record = { id: "11111111-1111-4111-8111-111111111111", revision: 1, capability: "file", kind: "audit",
      instanceId: "instance-1", epoch: 1, taskId: "task-1", processId: 12, path: "D:/target.txt", operation: "rename",
      displayOperation: "write", reason: "future-reason",
      controlMode: "ENFORCE", modeSource: "sandbox", actor: "sdk",
      state: "resolved", result: "allow", occurredAt: 1791900000000, receivedAt: 1791900000100, updatedAt: 1791900000100 };
    const page = { items: [record], matched: 1, summary: { total: 1, allowed: 1, blocked: 0, pending: 0, unconfirmed: 0 }, incomplete: false };
    const result = await rig(() => Response.json(page)).client.audit();
    expect(result.items[0]?.operation).toBe("rename");
    expect(result.items[0]?.reason).toBe("future-reason");
    expect(result.items[0]).not.toHaveProperty("displayOperation");
  });
});
