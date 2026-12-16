import { type Dirent, existsSync, mkdirSync, readdirSync, readFileSync, lstatSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { mobileworkWorkspaceMarkerPath } from "@openwork/mobilework-paths";
import { engineDirectoryKey } from "./on-disk-directory.js";

/**
 * Per-session physical isolation for **local workspaces**: each session gets its
 * own subdirectory under the workspace root — named by the task-creation
 * timestamp (see allocateTimestampDir) — so its files don't collide with other
 * sessions. OpenCode buckets sessions by *project* (the directory it was created
 * in), and a non-git subdirectory becomes its own project. The session id is
 * only known *after* `session.create`, so the subdir is named by the timestamp
 * directory and the `sessionId → dir` mapping is persisted here; every consumer
 * resolves with `join(root, value)`. The engine CWD is the timestamp dir, so
 * model artifacts, inbox/outbox resolution and reload fan-out all land inside it.
 *
 * **历史映射值形态（仅老数据，零迁移；新分配不再产生）：**
 * - 早期实现：随机容器 id（如 `2g9586y2`），映射值为裸 dirId，inbox 住容器内；
 * - 时间戳目录首版：默认空间随机容器 + 嵌套时间目录，映射值为复合路径
 *   `<dirId>/<ts>`。扁平化后三类 local 工作区统一为 `<root>/<ts>/`（时间目录即
 *   映射值），`listDirs` / outbox 批次 / `resolveSessionInbox` 中的历史形态识别
 *   逻辑为老数据保留（勿删）——映射文件 version 仍为 1，三种值混存。
 * Remote workspaces never use this (see resolveOpencodeDirectory).
 *
 * **`pending` 是创建票据。** 映射文件除 `sessions`（已绑定）外还有 `pending`：一条预留
 * 目录在**请求引擎之前**由 `reserveTimestampDir` 落盘成 `pending` 票据，结算成功（`bind`）
 * 或判定失败（`discardReservedDir`）时清掉。
 * fix-record 2026-09-17-session-creation-response-lost-recovery.md。
 *
 * **空的扁平时间目录可以先从磁盘收起，名字仍然占用。** 一轮对话结束（交付登记已完成）
 * 后，若该会话的扁平时间目录里没有任何文件，`releaseEmptyBoundDir` 删掉目录但**不**
 * `unbind`。引擎仍在监听该目录时删除会被占用拒绝，调用方要先释放该目录实例再删。
 * `pruneMissingDirs` 对这种绑定不回收：名字继续占着，新任务不能抢走。
 * 下次真正要用这个会话（发消息、跑命令）时 `ensureBoundDir` 按绑定值把**同一个**
 * 目录名建回来，不重新取当前时刻。历史复合路径与随机目录名不参与收起。
 *
 * **What this isolation does NOT cover.** Only per-session *files* are isolated.
 * Experts/agents, skills and providers stay **workspace-level and shared across
 * all sessions**: they are installed to `<root>/.mobile-coder/` (plus global skills
 * under `~/.mobilework/skills/`) and reach the engine through an absolute
 * `MOBILE_CODER_CONFIG` path computed at engine start, which never depends on the
 * session's cwd. An expert summoned in one session is therefore immediately
 * visible in every other one. That is intended — experts are workspace assets,
 * not per-conversation state — but nothing in the install path is aware that
 * subdirectories exist, so the property holds by construction rather than by
 * design. Two consequences worth knowing before changing either side:
 *
 * 1. A workspace-level reload must dispose the root **and** every live session
 *    subdirectory, or the session the user is sitting in keeps stale config
 *    (see resolveOpencodeReloadTargets in opencode-reload-targets.ts).
 * 2. `.opencode/agents/*.md` is reachable from a subdirectory only because
 *    opencode walks up from the cwd to the worktree root and the parent happens
 *    to be that root. Nesting another level, or `git init` inside a subdir
 *    (which moves the walk-up boundary), breaks that path. The install also
 *    writes each agent's full definition into `.opencode/opencode.jsonc`, and
 *    that copy is injected by absolute path, so experts survive — asymmetrically.
 */

/** Mapping file living at the scratch root. */
export const SESSION_SUBDIR_MAP_FILE = ".mobilework-sessions.json";

type MapFile = {
  version: 1;
  sessions: Record<string, string>;
  pending: string[];
};

function emptyMap(): MapFile {
  return { version: 1, sessions: {}, pending: [] };
}

type ReusedDirectoryUse = { sourceSessionId: string; dirId: string; sessionId: string | null; owner?: object };
/** 服务端本次运行内的使用关系；不改目录绑定、创建票据或磁盘结构。 */
const reusedDirectoryUses = new Map<string, Set<ReusedDirectoryUse>>();

export type ReusedDirectoryClaim = {
  directory: string;
  attach: (sessionId: string) => void;
  release: () => void;
};

/**
 * 任务产物目录命名模式的对外提示（能力响应 `toolProviders.files.artifactDirName`
 * 下发）。与 formatTaskDirTimestamp 的实际输出形状一致，测试锁死二者不漂移。
 */
export const TASK_ARTIFACT_DIR_NAME_PATTERN = "YYYY-MM-DD-HH-mm-ss";

/**
 * 任务产物时间目录命名（**单一事实来源**）：`YYYY-MM-DD-HH-mm-ss`，本地时区的任务
 * 创建时刻。目录名对用户可见，故用本地时区而非 UTC。全连字符在 Windows /
 * macOS / Linux 均为合法目录名（无冒号）。同秒碰撞由 allocateTimestampDir 原子
 * 分配追加 `-2`、`-3` 序号消解。
 */
export function formatTaskDirTimestamp(date: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join("-");
}

const TIMESTAMP_DIR_ID_PATTERN = /^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}(-\d+)?$/;

/** 目录名是否为任务产物时间目录格式（含同秒碰撞的 `-N` 序号后缀）。 */
export function isTimestampDirId(name: string): boolean {
  return TIMESTAMP_DIR_ID_PATTERN.test(name);
}

/**
 * 会话目录形态（按映射值分类，inbox 落点等消费方据此分流，见 resolveSessionInbox）：
 * - `flat`：扁平时间目录——映射值即时间目录名，会话目录直接在工作区根下（本次
 *   扁平化后新建会话的唯一形态）；
 * - `composite`：历史复合 `<容器>/<ts>`——扁平化前默认空间的形态（含 `/` 即复合）；
 * - `legacy`：早期随机 dirId。
 */
export type SessionDirForm = "flat" | "composite" | "legacy";

export function classifySessionDirValue(value: string): SessionDirForm {
  if (value.includes("/")) return "composite";
  return isTimestampDirId(value) ? "flat" : "legacy";
}

/**
 * 在 parentDir 下查找任务产物时间目录，返回最旧的一个（每个会话只在创建时分配
 * 一个；模型自建同名目录的概率≈0，即便有也更晚 —— 最旧即分配的那个）。没有则
 * null。这是「会话目录内嵌套时间目录」的跨进程事实源（历史复合/过渡形态识别）：
 * server（artifacts listing）与引擎插件（outbox 复制根）都按格式从磁盘识别，
 * 无需 marker 文件。
 */
export function resolveTimestampChildDir(parentDir: string): string | null {
  try {
    const candidates = readdirSync(parentDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && isTimestampDirId(entry.name))
      .map((entry) => entry.name)
      .sort();
    return candidates[0] ?? null;
  } catch {
    // parentDir 不存在或不可读 → 视为无时间目录，调用方回退现行为。
    return null;
  }
}

export class SessionSubdirMapError extends Error {
  constructor(readonly code: "session_subdir_path_invalid" | "session_subdir_binding_conflict") {
    super({
      session_subdir_path_invalid: "会话目录或映射路径不安全",
      session_subdir_binding_conflict: "会话目录预留或绑定冲突",
    }[code]);
    this.name = "SessionSubdirMapError";
  }
}

/** 目录名必须是不含路径穿越/绝对路径/Windows 盘符与冒号的相对片段（或 `/` 连接的片段）。 */
function validDirId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/[\\:\x00]/.test(value)
    && !value.split("/").some((part) => !part || part === "." || part === "..");
}

export class SessionSubdirStore {
  private readonly mapPath: string;

  constructor(private readonly scratchRoot: string) {
    this.mapPath = join(scratchRoot, SESSION_SUBDIR_MAP_FILE);
  }

  /**
   * 创建任务产物时间目录 `YYYY-MM-DD-HH-mm-ss`（scratchRoot 下）并返回目录名
   * （不含父路径）。时间目录即会话目录：映射值 = 目录名，引擎 CWD = 该目录，
   * 产物/inbox/outbox 解析链（join 根）自动落位。三类 local 工作区同一形态。
   *
   * 分配必须**原子**：用非递归 mkdirSync 的 EEXIST 作为重名信号，命中后递增
   * `-2`、`-3` 序号重试。不能「先 existsSync 再 mkdir」——两步之间并发 create
   * 同秒互检都通过、recursive mkdir 对已存在目录静默成功，两个会话会静默共享
   * 同一产物目录、产物串扰（自动化批量触发同秒任务是现实场景）。
   *
   * 已绑定或仍在 `pending` 里的名字即使目录已被收起也算占用：先跳过这些名字，
   * 再对剩下的名字做原子 mkdir。只看磁盘会把收起后的创建时刻目录名分给新任务。
   */
  allocateTimestampDir(now: Date = new Date()): string {
    mkdirSync(this.scratchRoot, { recursive: true });
    const map = this.load();
    const reserved = new Set<string>([...Object.values(map.sessions), ...map.pending]);
    const base = formatTaskDirTimestamp(now);
    for (let suffix = 1; ; suffix += 1) {
      const name = suffix === 1 ? base : `${base}-${suffix}`;
      if (reserved.has(name)) continue;
      try {
        mkdirSync(join(this.scratchRoot, name));
        return name;
      } catch (error) {
        if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
      }
    }
  }

  /**
   * Persist the `sessionId → dir` association. The value is the timestamp dir
   * name for sessions allocated here; historical sessions carry legacy values
   * (a random dirId, or the composite `<dirId>/<ts>`) — callers resolve any of
   * them with `join(root, value)`.
   */
  bind(sessionId: string, dirId: string): void {
    const map = this.load();
    if (typeof sessionId !== "string" || !sessionId || !validDirId(dirId)) {
      throw new SessionSubdirMapError("session_subdir_path_invalid");
    }
    // 一个会话只能绑一个目录，一个目录只能属于一个会话；重复绑同一对是幂等的。
    if (Object.hasOwn(map.sessions, sessionId) && map.sessions[sessionId] !== dirId) {
      throw new SessionSubdirMapError("session_subdir_binding_conflict");
    }
    if (Object.entries(map.sessions).some(([id, directory]) => id !== sessionId && directory === dirId)) {
      throw new SessionSubdirMapError("session_subdir_binding_conflict");
    }
    map.sessions[sessionId] = dirId;
    map.pending = map.pending.filter((value) => value !== dirId);
    this.save(map);
  }

  /**
   * 预留一个任务产物时间目录：分配（mkdir）后**立即把票据落到映射文件的 `pending`**
   * （语义：「已预留、未绑定」，见文件头与 `discardReservedDir`）。
   *
   * 为什么票据必须先于引擎请求落盘：创建的受理与结算分两段，结算只在「引擎 2xx 且响应体
   * 带合法会话 ID」时发生。引擎报错、客户端断连、进程退出这三条路径都不结算，而物理目录在
   * 受理时就已经建好——不落票据就没有任何跨进程事实能证明「这个空目录是本进程预留的」，
   * 于是响应丢失/被强杀留下的空日期目录永远留在用户文件夹里（`pruneMissingDirs` 只清目录
   * 已消失的条目，目录还在就永远清不掉这条 `pending`）。
   *
   * 落盘失败即视为预留失败：退掉刚建好的目录并把错误上抛（调用方整体拒绝受理），
   * 绝不带着「无票据的目录」去请求引擎。
   */
  reserveTimestampDir(now: Date = new Date()): string {
    const dirId = this.allocateTimestampDir(now);
    try {
      const map = this.load();
      if (!map.pending.includes(dirId)) map.pending.push(dirId);
      this.save(map);
    } catch (error) {
      this.discardReservedDir(dirId);
      throw error;
    }
    return dirId;
  }

  /**
   * 结算一条预留：**清掉票据**，并删掉那个**仍为空**的自建目录（`rmdirSync` 对非空目录
   * 会失败，因此即便引擎已经往里面写过产物也绝不会误删，只留下目录本身）。
   *
   * 两种情况共用本方法，语义都是「这条预留已经有结论了」：
   * - 引擎明确拒绝创建（非 2xx）：引擎不可能还在往这个目录里写，就地判定；
   * - 后续启动清理判定「目录内零条会话行」。
   *
   * 票据与目录分开处理是刻意的：目录非空（引擎写过产物）时不能删用户内容，但票据必须清掉
   * ——留着它会让 `hasMappings()` 恒为真、并让这个目录永久进入 `listDirs`/`listMappedDirs`
   * 的扇出（每次会话列表/重载都多一个目标）。目录本身仍会被 `listDirs()` 的磁盘扫描看到。
   */
  discardReservedDir(dirId: string): { ticketCleared: boolean; dirRemoved: boolean } {
    if (!validDirId(dirId)) return { ticketCleared: false, dirRemoved: false };
    let ticketCleared = false;
    try {
      const map = this.load();
      if (map.pending.includes(dirId)) {
        map.pending = map.pending.filter((value) => value !== dirId);
        this.save(map);
        ticketCleared = true;
      }
    } catch {
      // 票据写盘失败不阻断目录回收判定：下次启动的补结算会再看到这条票据。
    }
    let dirRemoved = false;
    try {
      rmdirSync(join(this.scratchRoot, dirId));
      dirRemoved = true;
    } catch {
      // 非空或已不存在 —— 都按「目录保留」处理。
    }
    return { ticketCleared, dirRemoved };
  }

  /**
   * 会话被删除后解绑映射（**只解绑，不删目录、不删产物**——产物是用户的东西，
   * 是否随会话删除属产品决策）。
   *
   * 不解绑的话，`.mobilework-sessions.json` 会一直留着 `sessionId → dirId`：残留目录
   * 继续参与会话列表扇出与重载目标枚举（生产默认 DB 读模型下多一次 DB 查询，`fanout`
   * 回退模式下多一次引擎调用），而那个会话已经不存在了。返回被解绑的 dirId（无映射返回 null）。
   */
  unbindSession(sessionId: string): string | null {
    const trimmed = sessionId?.trim() ?? "";
    if (!trimmed) return null;
    this.releaseReusedDirectory(trimmed);
    const map = this.load();
    const dirId = map.sessions[trimmed];
    if (!dirId) return null;
    delete map.sessions[trimmed];
    // 该目录不再挂任何会话时，把 pending 里的同名条目一起清掉（pending 表示「预留未绑定」）。
    const stillMapped = Object.values(map.sessions).includes(dirId);
    if (!stillMapped) map.pending = map.pending.filter((value) => value !== dirId);
    this.save(map);
    const key = engineDirectoryKey(this.scratchRoot);
    const uses = reusedDirectoryUses.get(key);
    if (uses) {
      for (const use of uses) if (use.sourceSessionId === trimmed && use.sessionId === null) uses.delete(use);
      if (uses.size === 0) reusedDirectoryUses.delete(key);
    }
    return dirId;
  }

  /** Resolve a session's subdir id, or null when unknown. */
  resolveDir(sessionId: string): string | null {
    const map = this.load();
    const bound = map.sessions[sessionId];
    if (bound) return bound;
    const use = [...(this.reusedUses() ?? [])].find((entry) => entry.sessionId === sessionId);
    return use && map.sessions[use.sourceSessionId] === use.dirId ? use.dirId : null;
  }

  /** 复用会话的生命周期仍由来源绑定决定；来源解绑后不能重建它的目录。 */
  reusedDirectorySource(sessionId: string): string | null {
    return [...(this.reusedUses() ?? [])].find((entry) => entry.sessionId === sessionId)?.sourceSessionId ?? null;
  }

  /** create 前先占用再恢复；共享同一 Store 的其它实例也不能在 idle 时收起该目录。 */
  claimReusedDirectory(sourceSessionId: string, owner?: object): ReusedDirectoryClaim | null {
    const dirId = this.load().sessions[sourceSessionId];
    if (!dirId || classifySessionDirValue(dirId) !== "flat" || !existsSync(this.scratchRoot)) return null;
    const key = engineDirectoryKey(this.scratchRoot);
    const uses = reusedDirectoryUses.get(key) ?? new Set<ReusedDirectoryUse>();
    const use: ReusedDirectoryUse = { sourceSessionId, dirId, sessionId: null, ...(owner ? { owner } : {}) };
    uses.add(use);
    reusedDirectoryUses.set(key, uses);
    const release = () => {
      uses.delete(use);
      if (uses.size === 0 && reusedDirectoryUses.get(key) === uses) reusedDirectoryUses.delete(key);
    };
    try {
      const directory = this.ensureBoundDir(sourceSessionId);
      if (!directory) { release(); return null; }
      return { directory, attach: (sessionId) => { use.sessionId = sessionId; }, release };
    } catch (error) {
      release();
      throw error;
    }
  }

  releaseReusedDirectory(sessionId: string): void {
    const key = engineDirectoryKey(this.scratchRoot);
    const uses = reusedDirectoryUses.get(key);
    if (!uses) return;
    for (const use of uses) if (use.sessionId === sessionId) uses.delete(use);
    if (uses.size === 0) reusedDirectoryUses.delete(key);
  }

  static releaseOwnedReusedDirectories(owner: object): void {
    for (const [key, uses] of reusedDirectoryUses) {
      for (const use of uses) if (use.owner === owner) uses.delete(use);
      if (uses.size === 0) reusedDirectoryUses.delete(key);
    }
  }

  private reusedUses(): Set<ReusedDirectoryUse> | undefined {
    return reusedDirectoryUses.get(engineDirectoryKey(this.scratchRoot));
  }

  /**
   * 下次使用已绑定的扁平时间目录之前，按绑定值把目录建回来。
   * 目录名来自创建时的绑定，不重新取当前时刻。历史复合路径与随机目录名不在这里创建。
   * 无绑定返回 null。目录已在时幂等。
   */
  ensureBoundDir(sessionId: string): string | null {
    const dirId = this.resolveDir(sessionId);
    if (!dirId || classifySessionDirValue(dirId) !== "flat") return null;
    const path = join(this.scratchRoot, dirId);
    try {
      mkdirSync(path);
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
      if (!lstatSync(path).isDirectory()) throw new SessionSubdirMapError("session_subdir_path_invalid");
    }
    return path;
  }

  /**
   * 已绑定的扁平时间目录如果还在、且里面没有任何文件，返回它的绝对路径。
   * 否则返回 null。调用方据此决定要不要先放开引擎对这个目录的占用再删除。
   */
  emptyFlatBoundDirectory(sessionId: string): string | null {
    const dirId = this.resolveDir(sessionId);
    if (!dirId || classifySessionDirValue(dirId) !== "flat") return null;
    const bindings = this.load().sessions;
    if ([...(this.reusedUses() ?? [])].some((use) => use.dirId === dirId && bindings[use.sourceSessionId] === dirId)) return null;
    const path = join(this.scratchRoot, dirId);
    if (!existsSync(path) || directoryHasAnyFile(path)) return null;
    return path;
  }

  /** 仍占着磁盘、且里面没有文件的扁平时间目录。启动时用来补收被引擎占用而没删掉的目录。 */
  listEmptyFlatBoundDirectories(): Array<{ sessionId: string; directory: string }> {
    const found: Array<{ sessionId: string; directory: string }> = [];
    for (const sessionId of Object.keys(this.load().sessions)) {
      const directory = this.emptyFlatBoundDirectory(sessionId);
      if (directory) found.push({ sessionId, directory });
    }
    return found;
  }

  /**
   * 一轮结束后收起没有文件的扁平时间目录。绑定保留，名字继续占用。
   * 有任意文件（含附件、交付副本、空目录以外的内容）或不是扁平绑定则不动。
   * 目录仍被占用时删除失败，返回 false，留给下次启动再试。
   */
  releaseEmptyBoundDir(sessionId: string): boolean {
    const path = this.emptyFlatBoundDirectory(sessionId);
    if (!path) return false;
    try {
      removeEmptyDirectoryTree(path);
    } catch {
      return false;
    }
    return !existsSync(path);
  }

  /**
   * 映射文件是否记录了任何会话子目录（只看映射，不做磁盘扫描）——「曾是默认、后被
   * 降级」工作区的判定事实源（P1-8/F1）：磁盘扫描会把常规工作区的用户目录误当
   * 会话子目录，只有映射文件能精确标识「这个工作区跑过 per-session 子目录」。
   */
  hasMappings(): boolean {
    const map = this.load();
    return Object.keys(map.sessions).length > 0 || map.pending.length > 0;
  }

  /**
   * 未结算的预留票据（`pending`：已分配目录但还没有绑定会话）；正常路径下这里应当是空的。
   */
  listPendingDirs(): string[] {
    return [...this.load().pending];
  }

  /**
   * 映射文件记录的子目录 id（sessions ∪ pending，不做磁盘扫描）。用于降级工作区的
   * reload/reply 扇出：只触达映射知道的会话目录，不扫用户内容。
   */
  listMappedDirs(): string[] {
    const map = this.load();
    return [...new Set([...Object.values(map.sessions), ...map.pending])];
  }

  /**
   * All known subdir ids — the union of persisted mapping values and the actual
   * subdirectories on disk, so a lost/partial mapping file still surfaces every
   * session's files (self-heal). Used to aggregate the default workspace's
   * session list across per-session projects.
   */
  listDirs(): string[] {
    const map = this.load();
    const seen = new Set<string>([
      ...Object.values(map.sessions),
      ...map.pending,
    ]);
    if (existsSync(this.scratchRoot)) {
      for (const entry of readdirSync(this.scratchRoot, { withFileTypes: true })) {
        // 跳过带 .mobilework-workspace 标记文件的子目录：它们是嵌套在该空间的
        // 子工作空间根（注册/预留即写标记），而非会话隔离目录；扫入会把子空间
        // 会话误聚合进默认空间，导致任务重复显示。判据是显式标记文件而非裸
        // .opencode——专家团工作流会往会话产物目录写 .opencode/scripts，
        // 裸 .opencode 会把这类会话目录整个跳过（2026-09-22 会话消失事故）。
        // 隐藏目录（.opencode/.git/.mobilework 等工作区级目录）同样不是会话目录：
        // 映射值为时间戳名，从不以 . 开头，扫入只会白启实例。
        if (
          !entry.isDirectory() ||
          entry.name.startsWith(".") ||
          existsSync(mobileworkWorkspaceMarkerPath(join(this.scratchRoot, entry.name)))
        ) {
          continue;
        }
        // 历史形态识别（扁平化后新分配不再产生容器，此分支仅为老数据保留）：含
        // 时间子目录的顶层目录是**容器**（首版 allocateTimestampSessionDir 的
        // 产物），会话住在复合路径 `<容器>/<ts>` 里（引擎 CWD）——扫复合、跳容器：
        // 容器里没有会话，扫它只会白启一个空实例。历史随机目录（无时间子目录）与
        // 扁平时间目录照旧按自身扫描。
        const timestampChild = resolveTimestampChildDir(join(this.scratchRoot, entry.name));
        seen.add(timestampChild ? `${entry.name}/${timestampChild}` : entry.name);
      }
    }
    return [...seen];
  }

  /**
   * Garbage-collect persisted entries whose subdirectory no longer exists on
   * disk. Deleted subdirs otherwise linger in the mapping forever, and the
   * session-list fan-out would try to boot an OpenCode instance for a missing
   * directory (which can hang the whole aggregated list). Only missing dirs are
   * dropped — entries for existing dirs and the surviving `pending` semantics
   * are untouched. Returns the pruned dir ids (empty when nothing changed, in
   * which case the file is left as-is).
   *
   * 扁平时间目录的绑定在目录被收起后仍然保留：名字必须继续占用，下次使用时按
   * 创建时刻重建。历史复合路径与随机目录名仍按「目录没了就解绑」回收。
   */
  pruneMissingDirs(): string[] {
    const map = this.load();
    const pruned = new Set<string>();
    const sessions: Record<string, string> = {};
    for (const [sessionId, dirId] of Object.entries(map.sessions)) {
      if (existsSync(join(this.scratchRoot, dirId)) || classifySessionDirValue(dirId) === "flat") {
        sessions[sessionId] = dirId;
      } else {
        pruned.add(dirId);
      }
    }
    const pending = map.pending.filter((dirId) => {
      if (existsSync(join(this.scratchRoot, dirId))) return true;
      pruned.add(dirId);
      return false;
    });
    if (pruned.size === 0) return [];
    this.save({ version: 1, sessions, pending });
    return [...pruned];
  }

  private load(): MapFile {
    try {
      const raw = readFileSync(this.mapPath, "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (
        parsed &&
        typeof parsed === "object" &&
        "sessions" in parsed &&
        typeof (parsed as MapFile).sessions === "object"
      ) {
        const map = parsed as MapFile;
        return {
          version: 1,
          sessions: { ...map.sessions },
          pending: Array.isArray(map.pending)
            ? map.pending.filter((value) => typeof value === "string")
            : [],
        };
      }
    } catch {
      // Missing or corrupt file → start fresh (callers rely on listDirs scan).
    }
    return emptyMap();
  }

  private save(map: MapFile): void {
    mkdirSync(this.scratchRoot, { recursive: true });
    writeFileSync(this.mapPath, JSON.stringify(map, null, 2), "utf8");
  }
}

/** 目录树里是否有文件或符号链接。读不了目录时按「有内容」处理，避免误删。 */
function directoryHasAnyFile(directory: string): boolean {
  let entries: Dirent[];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return true;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) return true;
    if (entry.isDirectory()) {
      if (directoryHasAnyFile(join(directory, entry.name))) return true;
      continue;
    }
    return true;
  }
  return false;
}

/** 逐层 rmdir 只删除空目录；检查之后新增的文件或符号链接会使删除失败。 */
function removeEmptyDirectoryTree(directory: string): void {
  if (!lstatSync(directory).isDirectory()) throw new SessionSubdirMapError("session_subdir_path_invalid");
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) throw new Error("任务目录已有内容，保留目录");
    removeEmptyDirectoryTree(join(directory, entry.name));
  }
  rmdirSync(directory);
}
