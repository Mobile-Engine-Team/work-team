import { createHash } from "node:crypto";
import { mkdir, open, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "../atomic-write.js";

export const contextDigest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const sourceSchema = z.object({
  id: z.string(), agent: z.string(), kind: z.enum(["submission", "continue"]),
  digest: z.string(), systemDigest: z.string(),
  // 只存身份与指纹；原 system 每次从引擎保存记录读取。
  predecessor: z.string().optional(), boundary: z.string().optional(),
});
const anchorSchema = z.object({
  id: z.string(), policy: z.string(), text: z.string(), generation: z.number().int(),
  boundary: z.string().nullable(),
  epoch: z.number().int().optional(), reason: z.enum(["submission", "policy-change", "compaction"]).optional(),
});
const boundarySchema = z.object({
  control: z.string(), summary: z.string(), source: z.string(), agent: z.string(),
  tail: z.string().optional(), continuation: z.string().optional(),
  auto: z.boolean().optional(),
});
const stateSchema = z.object({
  version: z.literal(1), scope: z.string(), sessionID: z.string(), revision: z.number().int(),
  skills: z.boolean(), system: z.boolean(), suspended: z.boolean(),
  sources: z.array(sourceSchema).max(256), boundaries: z.array(boundarySchema).max(64),
  rejected: z.array(z.string()).max(256).optional(),
  anchor: anchorSchema.optional(), pendingAnchor: anchorSchema.optional(),
  pendingCompaction: boundarySchema.partial({ summary: true }).optional(),
  generation: z.number().int().optional(),
  activated: z.boolean().optional(),
});
const policySchema = z.object({ fingerprint: z.string(), epoch: z.number().int().positive() });
const enrollmentSchema = z.object({ skills: z.boolean(), system: z.boolean(), activated: z.boolean().optional() });
export type ContextPromptState = z.infer<typeof stateSchema>;
export type ContextSource = z.infer<typeof sourceSchema>;
export type ContextBoundary = z.infer<typeof boundarySchema>;

// 同进程的实例重载共用队列；跨进程争用只降级，不轮询、不抢占崩溃遗留锁。
const queues = new Map<string, Promise<unknown>>();
export class ContextPromptStore {
  constructor(private readonly root: string, readonly scope: string) {}

  private paths(sessionID: string) {
    const directory = join(this.root, contextDigest([this.scope, sessionID]));
    return { directory, state: join(directory, "state.json"), marker: join(directory, "enrolled"), lock: join(directory, "lock") };
  }

  async enrollment(sessionID: string): Promise<z.infer<typeof enrollmentSchema> | undefined> {
    try {
      const text = await readFile(this.paths(sessionID).marker, "utf8");
      // 兼容首批空标记；未知损坏标记不授权回退或借用会话语言缓存。
      return text ? enrollmentSchema.parse(JSON.parse(text)) : { skills: true, system: true, activated: true };
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    }
  }

  async policy(): Promise<z.infer<typeof policySchema> | undefined> {
    try { return policySchema.parse(JSON.parse(await readFile(join(this.root, `policy-${contextDigest(this.scope)}.json`), "utf8"))); }
    catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      try { await readFile(join(this.root, `policy-${contextDigest(this.scope)}.enrolled`)); }
      catch (missing) {
        if (missing instanceof Error && "code" in missing && missing.code === "ENOENT") return undefined;
        throw missing;
      }
      throw new Error("context_policy_record_missing");
    }
  }

  async configure(fingerprint: string): Promise<number> {
    const file = join(this.root, `policy-${contextDigest(this.scope)}.json`);
    const previous = queues.get(file) ?? Promise.resolve();
    const work = previous.catch(() => {}).then(async () => {
      await mkdir(this.root, { recursive: true });
      const lock = await open(`${file}.lock`, "wx");
      try {
        const current = await this.policy();
        // 先记录该目录发布过策略；数据文件丢失不能当作首次配置重置代次、恢复旧锚点。
        await writeFileAtomic(join(this.root, `policy-${contextDigest(this.scope)}.enrolled`), "1");
        if (current?.fingerprint === fingerprint) return current.epoch;
        const epoch = (current?.epoch ?? 0) + 1;
        await writeFileAtomic(file, JSON.stringify({ fingerprint, epoch }));
        return epoch;
      } finally { await lock.close(); await rm(`${file}.lock`); }
    });
    queues.set(file, work);
    try { return await work; } finally { if (queues.get(file) === work) queues.delete(file); }
  }

  async read(sessionID: string): Promise<ContextPromptState | undefined> {
    const paths = this.paths(sessionID);
    let text: string;
    try {
      text = await readFile(paths.state, "utf8");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      // 已启用后丢记录不能退回 C0 的最后 user 算法。
      try { await readFile(paths.marker); } catch (missing) {
        if (missing instanceof Error && "code" in missing && missing.code === "ENOENT") return undefined;
        throw missing;
      }
      throw new Error("context_record_missing");
    }
    if (Buffer.byteLength(text, "utf8") > 1024 * 1024) throw new Error("context_record_limit");
    const state = stateSchema.parse(JSON.parse(text));
    if (state.scope !== this.scope || state.sessionID !== sessionID) throw new Error("context_scope_mismatch");
    return state;
  }

  async settled(sessionID: string): Promise<ContextPromptState | undefined> {
    // 只等待已收到的生命周期写入，不轮询或从请求视图补造事件。
    await queues.get(this.paths(sessionID).state)?.catch(() => {});
    return this.read(sessionID);
  }

  async change<T>(sessionID: string, update: (state: ContextPromptState | undefined) => Promise<{ state?: ContextPromptState; value: T }>, options: { recoverDeleted?: boolean; existingOnly?: boolean } = {}): Promise<T> {
    const paths = this.paths(sessionID);
    const previous = queues.get(paths.state) ?? Promise.resolve();
    const work = previous.catch(() => {}).then(async () => {
      if (options.existingOnly && !await this.read(sessionID)) return (await update(undefined)).value;
      await mkdir(paths.directory, { recursive: true });
      const lock = await open(paths.lock, "wx");
      try {
        const current = await this.read(sessionID).catch(error => { if (!options.recoverDeleted) throw error; return undefined; });
        const result = await update(current);
        if (result.state) {
          result.state.revision = (current?.revision ?? 0) + 1;
          stateSchema.parse(result.state);
          const serialized = JSON.stringify(result.state);
          if (Buffer.byteLength(serialized, "utf8") > 1024 * 1024) throw new Error("context_record_limit");
          // 先持久登记启用，再原子发布；任一步失败均不发布请求投影。
          await writeFileAtomic(paths.marker, JSON.stringify({ skills: result.state.skills, system: result.state.system,
            activated: Boolean(result.state.activated || result.state.anchor || result.state.suspended) }));
          await writeFileAtomic(paths.state, serialized);
        }
        return result.value;
      } finally {
        await lock.close();
        await rm(paths.lock);
      }
    });
    queues.set(paths.state, work);
    try { return await work; } finally { if (queues.get(paths.state) === work) queues.delete(paths.state); }
  }

  async remove(sessionID: string): Promise<void> {
    // 首次登记可能已经入队但尚未写 marker；删除必须排在该登记之后，不能当成未入组跳过。
    await queues.get(this.paths(sessionID).state)?.catch(() => {});
    const enrolled = await this.enrollment(sessionID).catch(() => ({ skills: true, system: true }));
    if (!enrolled) return;
    await this.change(sessionID, async current => {
      // 留无正文的墓碑，迟到事件不能重新启用已经删除的会话。
      return { state: { version: 1, scope: this.scope, sessionID, revision: 0, skills: current?.skills ?? enrolled.skills, system: current?.system ?? enrolled.system, suspended: true, sources: [], boundaries: [] }, value: undefined };
    }, { recoverDeleted: true });
  }
}
