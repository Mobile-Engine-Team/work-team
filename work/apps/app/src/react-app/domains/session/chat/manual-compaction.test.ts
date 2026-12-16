import { describe, expect, test } from "bun:test";
import type { AssistantMessage } from "@opencode-ai/sdk/v2/client";
import type { OpenworkSessionSnapshot } from "@/app/lib/openwork-server";
import { OpencodeRequestError } from "@/app/lib/opencode";
import { QueryClient } from "@tanstack/react-query";
import { useSessionActivityStore } from "../status/session-activity-store";
import { ingestCanonicalSnapshot } from "../sync/canonical-snapshot-ingestor";
import { runManualCompaction, seedManualCompactionSnapshot } from "./manual-compaction";

const startedAt = 100;
function snapshot(overrides: Partial<AssistantMessage> = {}, idle = false): OpenworkSessionSnapshot {
  return {
    session: { id: "ses_test", slug: "test", projectID: "project", directory: "C:/task", title: "test", version: "1", time: { created: 1, updated: 1 } },
    status: idle ? { type: "idle" } : { type: "busy" }, todos: [],
    messages: [{ parts: [], info: {
      id: "summary", sessionID: "ses_test", role: "assistant", parentID: "manual",
      summary: true, agent: "compaction", mode: "compaction", modelID: "model", providerID: "provider",
      path: { cwd: "C:/task", root: "C:/task" }, time: { created: startedAt + 1 },
      cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, ...overrides,
    } }],
  };
}
const transportError = new OpencodeRequestError("request failed", 500, { causeCode: "internal_error" });
const sendFailed = async () => { throw transportError; };

describe("手动压缩等待回执", () => {
  test("正常成功不额外查询、不重复发送", async () => {
    let sent = 0;
    const result = await runManualCompaction({ startedAt, send: async () => { sent++; }, readSnapshot: async () => { throw new Error("不应查询"); } });
    expect(result.status).toBe("completed");
    expect(sent).toBe(1);
  });
  test("回执失败但本次摘要仍在生成，正常返回并保留正在压缩，不进入发送失败恢复草稿路径", async () => {
    let restored = false;
    let reads = 0;
    let result;
    try {
      result = await runManualCompaction({ startedAt, send: sendFailed, readSnapshot: async () => { reads++; return snapshot(); } });
    } catch { restored = true; }
    expect(restored).toBe(false);
    expect(result?.status).toBe("running");
    expect(reads).toBe(1);
  });
  test("完成回执丢失，以本次摘要终局确认完成", async () => {
    const result = await runManualCompaction({ startedAt, send: sendFailed, readSnapshot: async () => snapshot({ time: { created: 101, completed: 500 }, finish: "stop" }, true) });
    expect(result.status).toBe("completed");
  });
  test("历史已完成摘要不能掩盖本次失败", async () => {
    await expect(runManualCompaction({ startedAt, send: sendFailed, readSnapshot: async () => snapshot({ time: { created: 1, completed: 2 }, finish: "stop" }, true) })).rejects.toBe(transportError);
  });
  test("无本次摘要的其他忙碌任务不能冒充压缩受理", async () => {
    await expect(runManualCompaction({ startedAt, send: sendFailed, readSnapshot: async () => snapshot({ summary: false }) })).rejects.toBe(transportError);
  });
  test("摘要真实失败和用户取消仍报告失败，即使引擎忙碌或带完成时间", async () => {
    for (const name of ["UnknownError", "MessageAbortedError"] as const) {
      await expect(runManualCompaction({ startedAt, send: sendFailed, readSnapshot: async () => snapshot({ error: { name, data: { message: "failed" } }, time: { created: 101, completed: 500 }, finish: "stop" }) })).rejects.toBe(transportError);
    }
  });
  test("空闲但未完成的摘要不能当作成功或继续压缩", async () => {
    await expect(runManualCompaction({ startedAt, send: sendFailed, readSnapshot: async () => snapshot({}, true) })).rejects.toBe(transportError);
  });
  test("读不到权威状态时明确保持待确认，不伪造失败或完成", async () => {
    const result = await runManualCompaction({ startedAt, send: sendFailed, readSnapshot: async () => { throw new Error("offline"); } });
    expect(result.status).toBe("unconfirmed");
  });
  test("鉴权、校验等明确拒绝直接透传，不被网络恢复掩盖", async () => {
    let reads = 0;
    const rejection = new OpencodeRequestError("unauthorized", 401);
    await expect(runManualCompaction({ startedAt, send: async () => { throw rejection; }, readSnapshot: async () => { reads++; return snapshot(); } })).rejects.toBe(rejection);
    expect(reads).toBe(0);
  });
});

test("回执丢失后保留手动压缩态，后续同步到完成摘要时正常结束", async () => {
  const workspaceId = "manual-response-loss";
  const sessionId = "ses_test";
  const activity = useSessionActivityStore.getState();
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  activity.beginCompaction(workspaceId, sessionId, "manual");
  const created = Date.now() + 1;
  const running = snapshot({ time: { created } });
  const result = await runManualCompaction({ startedAt, send: sendFailed, readSnapshot: async () => running });
  expect(result.status).toBe("running");
  const queryClient = new QueryClient();
  const ingest = (value: OpenworkSessionSnapshot) => ingestCanonicalSnapshot({
    queryClient, workspaceId, sessionId, status: value.status, rawMessages: value.messages,
    mafController: null, mafGateRequired: false,
  });
  ingest(running);
  expect(activity.getCompaction(workspaceId, sessionId)?.reason).toBe("manual");
  const completed = snapshot({ time: { created, completed: created + 100 }, finish: "stop" }, true);
  ingest(completed);
  expect(activity.getCompaction(workspaceId, sessionId)).toBeNull();
  expect(activity.getStatus(workspaceId, sessionId)).toBe("idle");
  queryClient.clear();
});

test("摘要失败终局不受完成时间和忙碌状态影响", async () => {
  for (const completed of [undefined, 500]) {
    const failed = snapshot({ finish: "error", time: { created: 101, completed } });
    await expect(runManualCompaction({ startedAt, send: sendFailed, readSnapshot: async () => failed })).rejects.toBe(transportError);
    const nullError = snapshot({ time: { created: 101, completed } });
    Reflect.set(nullError.messages[0].info, "error", null);
    await expect(runManualCompaction({ startedAt, send: sendFailed, readSnapshot: async () => nullError })).rejects.toBe(transportError);
  }
});

test("补种异常不冒充压缩请求失败，仍保留原压缩状态", async () => {
  const activity = useSessionActivityStore.getState();
  activity.setRunStatus("seed-failure", "s", { type: "busy" });
  activity.beginCompaction("seed-failure", "s", "manual");
  const original = activity.getCompaction("seed-failure", "s");
  await seedManualCompactionSnapshot(async () => { throw new Error("seed failed"); });
  expect(activity.getCompaction("seed-failure", "s")).toBe(original);
  expect(activity.getStatus("seed-failure", "s")).toBe("compacting");
  activity.removeSession("seed-failure", "s");
});
