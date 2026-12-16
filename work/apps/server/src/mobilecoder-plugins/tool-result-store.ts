import { createHash } from "node:crypto";
import { mkdir, open, readFile, readdir, stat, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "../atomic-write.js";
import { COMPACTION_MATERIALS_VERSION } from "./compaction-checkpoint-core.js";

export const toolResultDigest = (text: string): string => createHash("sha256").update(text).digest("hex");
export const TOOL_RESULT_BUDGET = 16 * 1024;
export const TOOL_RESULT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const toolResultMode = z.enum(["B-L", "B-F", "B-N"]);
export type ToolResultMode = z.infer<typeof toolResultMode>;
const strategySchema = z.object({
  version: z.literal(1), scope: z.string(), sessionID: z.string(), account: digest,
  mode: toolResultMode, firstMessage: z.string(), firstDigest: digest, expiresAt: z.number(),
  summaryMaterials: z.literal(COMPACTION_MATERIALS_VERSION).optional(),
});
const recordSchema = z.object({
  version: z.literal(1), sessionID: z.string(), messageID: z.string(), partID: z.string(), callID: z.string(),
  tool: z.literal("read"), argsDigest: digest,
  // pending 是永久未适配决定；只有收到本进程 before 的那一次 after 可以原子发布 fixed。
  decision: z.enum(["pending", "fixed"]),
  sourceHash: digest.optional(), resultHash: digest.optional(), original: z.boolean().optional(), modelText: z.string().optional(), modelHash: digest.optional(),
  path: z.string().optional(), permissionPattern: z.string().optional(),
});
export type ToolResultStrategy = z.infer<typeof strategySchema>;
export type ToolResultRecord = z.infer<typeof recordSchema>;

async function readJson(file: string, max: number): Promise<unknown | undefined> {
  try {
    if ((await stat(file)).size > max) throw new Error("tool_result_record_limit");
    const text = await readFile(file, "utf8");
    if (Buffer.byteLength(text) > max) throw new Error("tool_result_record_limit");
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}
async function createOnce(file: string, text: string): Promise<boolean> {
  let handle;
  try { handle = await open(file, "wx"); }
  catch (error) { if (error instanceof Error && "code" in error && error.code === "EEXIST") return false; throw error; }
  try { await handle.writeFile(text, "utf8"); await handle.sync(); }
  finally { await handle.close(); }
  return true;
}

/** 只存策略和固定视图的小索引。详情的唯一权威源仍是引擎保存的 tool part。
 * 与 P1 可变来源/锚点表不同，调用 claim 不可重复创建；无重试、无崩溃锁抢占。
 */
export class ToolResultStore {
  constructor(readonly root: string, readonly scope: string) {}
  directory(sessionID: string) { return join(this.root, toolResultDigest(JSON.stringify([this.scope, sessionID]))); }
  resultID(record: Pick<ToolResultRecord, "sessionID" | "messageID" | "partID" | "callID">) {
    return toolResultDigest(JSON.stringify([this.scope, record.sessionID, record.messageID, record.partID, record.callID]));
  }
  async available(): Promise<boolean> {
    if ((await readJson(join(this.root, "registered.json"), 100)) === 1) return true;
    // 注册标记只是快速路径。丢失时仍保留旧索引的工具入口，不能因回退移除回读能力。
    try { return (await readdir(this.root)).some(name => /^[a-f0-9]{64}$/.test(name)); }
    catch (error) { if (error instanceof Error && "code" in error && error.code === "ENOENT") return false; throw error; }
  }
  async strategy(sessionID: string): Promise<ToolResultStrategy | undefined> {
    const value = await readJson(join(this.directory(sessionID), "strategy.json"), 4096);
    if (value === undefined) return;
    const strategy = strategySchema.parse(value);
    if (strategy.scope !== this.scope || strategy.sessionID !== sessionID) throw new Error("tool_result_scope_mismatch");
    return strategy;
  }
  async enroll(strategy: ToolResultStrategy): Promise<void> {
    strategySchema.parse(strategy);
    await mkdir(this.directory(strategy.sessionID), { recursive: true });
    // 先保留工具注册，再入组；关闭开关后已有引用仍有真实回读入口。
    await writeFileAtomic(join(this.root, "registered.json"), "1");
    const text = JSON.stringify(strategy);
    if (Buffer.byteLength(text) > 4096) throw new Error("tool_result_record_limit");
    await createOnce(join(this.directory(strategy.sessionID), "strategy.json"), text);
  }
  async claim(record: ToolResultRecord): Promise<boolean> {
    const directory = this.directory(record.sessionID);
    // 硬配额 256 个候选/会话；竞争或崩溃锁直接旁路，不等待，不在恢复后补做。
    const lockPath = join(directory, "claim.lock");
    const lock = await open(lockPath, "wx");
    try {
      if ((await readdir(directory)).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).length >= 256) throw new Error("tool_result_quota");
      const text = JSON.stringify(recordSchema.parse(record));
      if (Buffer.byteLength(text) > 128 * 1024) throw new Error("tool_result_record_limit");
      // 必须等 claim 文件发布后才释放配额锁，不能提前返回未完成的写入 promise。
      return await createOnce(join(directory, `${this.resultID(record)}.json`), text);
    } finally { await lock.close(); await rm(lockPath); }
  }
  async read(sessionID: string, id: string): Promise<ToolResultRecord | undefined> {
    if (!digest.safeParse(id).success) throw new Error("tool_result_id_invalid");
    const value = await readJson(join(this.directory(sessionID), `${id}.json`), 128 * 1024);
    if (value === undefined) return;
    const record = recordSchema.parse(value);
    if (record.sessionID !== sessionID || this.resultID(record) !== id) throw new Error("tool_result_identity_mismatch");
    if (record.decision === "fixed" && (!record.sourceHash || !record.resultHash || !record.path || record.permissionPattern === undefined ||
      (record.original ? record.modelHash !== record.sourceHash : !record.modelText || toolResultDigest(record.modelText) !== record.modelHash ||
      Buffer.byteLength(record.modelText) > TOOL_RESULT_BUDGET))) throw new Error("tool_result_view_corrupt");
    return record;
  }
  async publish(record: ToolResultRecord): Promise<void> {
    recordSchema.parse(record);
    if (record.decision !== "fixed" || (!record.original && (!record.modelText || Buffer.byteLength(record.modelText) > TOOL_RESULT_BUDGET))) throw new Error("tool_result_view_limit");
    const text = JSON.stringify(record);
    if (Buffer.byteLength(text) > 128 * 1024) throw new Error("tool_result_record_limit");
    await writeFileAtomic(join(this.directory(record.sessionID), `${this.resultID(record)}.json`), text);
  }
}
