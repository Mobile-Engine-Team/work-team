import { test, expect } from "bun:test";
import { mkdtemp, rm, readFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { openContextUsageStore, type ContextUsageStore } from "./context-usage-store.js";
import { sessionMessageSchema } from "./session-read-model.js";

const counts = { system: 100, tools: 200, skills: 30, mcp: 40, messages: 500, other: 0 };
const observation = { counts, overheadCounts: counts, baseBytes: 900, systemMessageCount: 1, messageId: "user1", providerId: "provider", modelId: "model", startedAt: 10 };
const snapshot: NonNullable<ReturnType<ContextUsageStore["read"]>>["snapshot"] = { fingerprint: "hash", usage: { used: 1000, capacity: 200000, source: "usage", messageId: "msg2", breakdown: [{ source: "skills", chars: 30, percent: 100 }] } };
async function fixtureDirectory() {
  const root = fileURLToPath(new URL("../../../out/", import.meta.url));
  await mkdir(root, { recursive: true });
  return mkdtemp(join(root, "context-usage-store-test-"));
}

test("会话快照保留引擎压缩预算，重连时不丢失扩展字段", () => {
  for (const budget of [{ tokens: 180000, providerID: "mw-auto", modelID: "auto" }, null]) {
    const message = sessionMessageSchema.parse({
      info: { id: "msg_marker", sessionID: "ses_test", role: "user" },
      parts: [{ id: "prt_marker", messageID: "msg_marker", sessionID: "ses_test", type: "compaction", auto: true, contextBudget: budget }],
    });
    expect(message.parts[0].contextBudget).toEqual(budget);
  }
});

test("引擎预算空分类可落盘重开，旧 preflight 来源仍可读取", async () => {
  const dir = await fixtureDirectory();
  const path = join(dir, "runtime.sqlite");
  let store = await openContextUsageStore(path);
  try {
    const current: typeof snapshot = { ...snapshot, usage: { ...snapshot.usage, source: "engine-budget", breakdown: [] } };
    const legacy: typeof snapshot = { ...snapshot, usage: { ...snapshot.usage, source: "preflight" } };
    store.saveSnapshot("current", current);
    store.saveSnapshot("legacy", legacy);
    store.close();
    store = await openContextUsageStore(path);
    expect(store.read("current")?.snapshot).toEqual(current);
    expect(store.read("legacy")?.snapshot).toEqual(legacy);
  } finally { store.close(); await rm(dir, { recursive: true, force: true }); }
});

test("同一 runtime.sqlite 关闭重开恢复分类，未知原始正文不落盘", async () => {
  const dir = await fixtureDirectory();
  const path = join(dir, "runtime.sqlite");
  let store = await openContextUsageStore(path);
  try {
    store.saveObservation("main", { ...observation, preflightTokens: 999999, payload: "不得保存的提示词正文" });
    store.saveSnapshot("main", snapshot);
    store.saveObservation("child", { ...observation, startedAt: 20, counts: { ...counts, messages: 9000 } });
    store.close();
    store = await openContextUsageStore(path);
    expect(store.read("main")?.observation).toEqual(observation);
    expect(store.read("main")?.snapshot).toEqual(snapshot);
    expect(store.read("child")?.observation?.counts.messages).toBe(9000);
    expect(store.read("missing")).toBeNull();
    expect((await readFile(path)).includes(Buffer.from("不得保存的提示词正文"))).toBe(false);
  } finally { store.close(); await rm(dir, { recursive: true, force: true }); }
});

test("迟到写入不倒退，删除后重启及在途响应均不能复活统计", async () => {
  const dir = await fixtureDirectory();
  const path = join(dir, "runtime.sqlite");
  let store = await openContextUsageStore(path);
  try {
    store.saveObservation("s", observation);
    store.saveObservation("s", { ...observation, startedAt: 9, counts: { ...counts, skills: 0 } });
    store.saveSnapshot("s", snapshot);
    store.saveSnapshot("s", { ...snapshot, usage: { ...snapshot.usage, messageId: "msg1" } });
    expect(store.read("s")?.observation?.counts.skills).toBe(30);
    expect(store.read("s")?.snapshot?.usage.messageId).toBe("msg2");
    store.remove("s");
    store.close();
    store = await openContextUsageStore(path);
    store.saveObservation("s", { ...observation, startedAt: 30 });
    store.saveSnapshot("s", snapshot);
    expect(store.isDeleted("s")).toBe(true);
    expect(store.read("s")).toBeNull();
    expect(() => store.saveObservation("bad", { ...observation, baseBytes: -1 })).toThrow();
  } finally { store.close(); await rm(dir, { recursive: true, force: true }); }
});
