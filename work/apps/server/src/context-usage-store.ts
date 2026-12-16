import { dirname } from "node:path";
import { mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { z } from "zod";
import { runtimeDbPath } from "./openwork-workspace-config-store.js";
import { openSqliteDb } from "./sqlite-db.js";
import type { ServerConfig } from "./types.js";
import { withServerConfigFiles } from "./server-file-scope.js";
import { assertServerExecutionCurrent } from "./execution-context.js";

const count = z.number().finite().nonnegative();
const counts = z.object({ system: count, tools: count, mcp: count, skills: count, messages: count, other: count });
const observation = z.object({
  counts, overheadCounts: counts, baseBytes: count, systemMessageCount: count,
  messageId: z.string(), modelId: z.string(), providerId: z.string(), startedAt: count,
});
const snapshot = z.object({
  fingerprint: z.string(),
  usage: z.object({
    used: count, capacity: count.positive(), messageId: z.string(),
    // preflight、engine-budget、threshold 仅兼容历史快照；新读数使用 usage 或 compaction。
    source: z.enum(["usage", "compaction", "preflight", "engine-budget", "threshold"]),
    breakdown: z.array(z.object({ source: z.enum(["system", "tools", "mcp", "skills", "messages", "other"]), chars: count, percent: count.max(100) })),
  }),
});
const record = z.object({ version: z.literal(1), observation: observation.optional(), snapshot: snapshot.optional() });
type RecordData = z.infer<typeof record>;

/** 会话 ID 由引擎全局生成；数据库路径隔离不同运行环境。仅保存数值和身份，不保存正文。 */
export async function openContextUsageStore(path: string) {
  await mkdir(dirname(path), { recursive: true });
  const db = await openSqliteDb(path);
  db.exec("CREATE TABLE IF NOT EXISTS session_context_usage (session_id TEXT PRIMARY KEY NOT NULL, data_json TEXT, deleted INTEGER NOT NULL DEFAULT 0)");
  const select = db.prepare("SELECT data_json, deleted FROM session_context_usage WHERE session_id = ?");
  const write = db.prepare("INSERT INTO session_context_usage (session_id, data_json) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET data_json = excluded.data_json WHERE session_context_usage.deleted = 0");
  const remove = db.prepare("INSERT INTO session_context_usage (session_id, data_json, deleted) VALUES (?, NULL, 1) ON CONFLICT(session_id) DO UPDATE SET data_json = NULL, deleted = 1");
  const rowSchema = z.object({ data_json: z.string().nullable(), deleted: z.number() });
  function read(sessionId: string): RecordData | null {
    const row = rowSchema.safeParse(select.get(sessionId));
    if (!row.success || row.data.deleted || !row.data.data_json) return null;
    try {
      const parsed = record.safeParse(JSON.parse(row.data.data_json));
      return parsed.success ? parsed.data : null;
    } catch { return null; }
  }
  return {
    read,
    isDeleted(sessionId: string) {
      const row = rowSchema.safeParse(select.get(sessionId));
      return row.success && row.data.deleted === 1;
    },
    saveObservation(sessionId: string, value: unknown) {
      const parsed = observation.parse(value);
      const current = read(sessionId);
      if (current?.observation && current.observation.startedAt > parsed.startedAt) return;
      write.run(sessionId, JSON.stringify({ ...current, version: 1, observation: parsed }));
    },
    saveSnapshot(sessionId: string, value: unknown) {
      const parsed = snapshot.parse(value);
      const current = read(sessionId);
      // 迟到的历史窗口读取不能覆盖更新消息的快照。
      if (current?.snapshot && current.snapshot.usage.messageId > parsed.usage.messageId) return;
      write.run(sessionId, JSON.stringify({ ...current, version: 1, snapshot: parsed }));
    },
    remove(sessionId: string) {
      // 清空统计，保留极小删除标记，阻止仍在收尾的模型请求重新写回。
      remove.run(sessionId);
    },
    close: () => { select.finalize?.(); write.finalize?.(); remove.finalize?.(); db.close(); },
  };
}

function scopedContextUsageStore(config: ServerConfig, store: Awaited<ReturnType<typeof openContextUsageStore>>) {
  return {
    read: (sessionId: string) => { assertServerExecutionCurrent(config); return store.read(sessionId); },
    isDeleted: (sessionId: string) => { assertServerExecutionCurrent(config); return store.isDeleted(sessionId); },
    saveObservation: (sessionId: string, value: unknown) => withServerConfigFiles(config, async () => store.saveObservation(sessionId, value)),
    saveSnapshot: (sessionId: string, value: unknown) => withServerConfigFiles(config, async () => store.saveSnapshot(sessionId, value)),
    remove: (sessionId: string) => withServerConfigFiles(config, async () => store.remove(sessionId)),
    close: () => store.close(),
  };
}

export type ContextUsageStore = ReturnType<typeof scopedContextUsageStore>;
const stores = new WeakMap<object, Promise<ContextUsageStore>>();
const closingStores = new WeakMap<object, Promise<void>>();
export function contextUsageStore(config: ServerConfig): Promise<ContextUsageStore> {
  const path = runtimeDbPath(config);
  let pending = stores.get(config);
  if (!pending) {
    pending = withServerConfigFiles(config, async () => scopedContextUsageStore(config, await openContextUsageStore(path)))
      .catch((error: unknown) => { stores.delete(config); throw error; });
    stores.set(config, pending);
  }
  return pending;
}
export function closeContextUsageStore(config: Pick<ServerConfig, "configPath">): Promise<void> {
  const closing = closingStores.get(config);
  if (closing) return closing;
  const pending = stores.get(config);
  if (!pending) return Promise.resolve();
  const result = pending.then(store => {
    store.close();
    stores.delete(config);
  }).finally(() => { closingStores.delete(config); });
  closingStores.set(config, result);
  return result;
}

export async function removeSessionContextUsage(config: ServerConfig, sessionId: string) {
  const path = runtimeDbPath(config);
  if (!stores.has(config) && !existsSync(path)) return;
  try { await (await contextUsageStore(config)).remove(sessionId); }
  catch (error) { console.warn("[context-usage] 删除分类记录失败", error); }
}
