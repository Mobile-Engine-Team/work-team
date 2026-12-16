// 全局 agents 池的发布/回收，以及全局委派授权（子智能体 deny）基线。
//
// 上游是 expert-catalog.mjs 的派生索引；本模块只负责把索引的结论投影到
// 引擎真正会读的三处：
//
//   1. `<opencodeConfigDir>/agents/<agentId>.md`   —— 包内 agent 的 copy
//   2. `<opencodeConfigDir>/tools/<tool>.js|ts`   —— 包内 custom tool 的 copy
//   3. `<opencodeConfigDir>/config.json`          —— 顶层 permission.subagent deny 基线
//      （刻意不用 opencode.jsonc，见下方 ENGINE_GLOBAL_CONFIG_BASENAME 注释；
//      MobileCoder 引擎权限键为 `subagent`，OpenCode 链路的旧键 `task` 读取/清理兼容）
//
// 三处都在**现有**的 MOBILE_CODER_CONFIG_DIR 之下，不改任何 env：引擎对每个 config
// 目录都扫 `{agent,agents}/**/*.md`，且顶层 permission 会 push 给所有 agent。
// 见 docs/prd/unified-expert-store-global-agents.md §5.5 / §7 与其 §16 实测。
//
// homeDir 约定：本模块（及 expert-catalog / expert-reconcile）所有函数的 homeDir
// 刻意不设 os.homedir() 默认值——缺省（undefined）时由 @openwork/mobilework-paths
// 解析：统一存储（experts/ 与索引）落 os.homedir()（dev 下是重定向后的虚拟 home），
// 全局池与 deny 基线吃 MOBILE_CODER_CONFIG_DIR env（dev 下该目录在虚拟 home 之外，
// 与引擎实际扫描目录一致；prod 下两者本就相等）。显式传 homeDir 的调用（测试）
// 不受影响。

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";

import { applyEdits, modify, parse as parseJsonc } from "jsonc-parser";

import {
  isExpertPackageKind,
  mobileworkExpertPackageDir,
  mobileworkGlobalAgentPath,
  mobileworkGlobalAgentsDir,
} from "@openwork/mobilework-paths";

import {
  buildExpertCatalogFromDisk,
  catalogEntryId,
  normalizeExpertCustomToolPath,
  readExpertCatalog,
  readExpertPackageManifest,
  readPackageToolFiles,
  removeExpertCatalogEntry,
  scanGlobalToolPool,
  upsertExpertCatalogEntry,
} from "./expert-catalog.mjs";
import {
  removeWithRetry,
  renameWithRetry,
  SkillLockedError,
} from "./skill-filesystem.mjs";
import { writeFileDurable } from "./atomic-write.mjs";
import { migrateExpertPackagePermissions } from "./expert-permission-migration.mjs";

const expertFileOps = { rename, rm };

/**
 * 授权基线的落盘文件名。
 *
 * 引擎从全局 config 目录读三个文件并合并：`config.json` → `opencode.json` →
 * `opencode.jsonc`（后者覆盖前者）。这里选 `config.json`，而不是
 * `globalMobileworkConfigPath()` 解析出的那个文件：
 *
 * 「全局 opencode 配置」的写入路径（server.ts 的
 * `POST /workspace/:id/opencode-config?scope=global`）是**整文件覆盖**。授权基线
 * 与它共用一个文件，就可能被一次全局配置写入静默抹掉。`config.json` 不在
 * `globalMobileworkConfigPath()` 的候选名单（`opencode.jsonc` / `opencode.json` /
 * `mobilework.jsonc` / `mobilework.json`）里，天然隔离。
 *
 * 代价：用户若自己写 `opencode.jsonc` 的同名 subagent/task 规则会覆盖本基线——
 * 这与 PRD §7.4「默认安全、非强制安全」的定位一致，不是回退。
 */
const ENGINE_GLOBAL_CONFIG_BASENAME = "config.json";

/** @param {{ homeDir?: string, opencodeConfigDir?: string, env?: NodeJS.ProcessEnv }} [options] */
function resolveGlobalOpencodeConfigDir({ homeDir, opencodeConfigDir, env = process.env } = {}) {
  const explicitConfigDir = typeof opencodeConfigDir === "string" ? opencodeConfigDir.trim() : "";
  if (explicitConfigDir) {
    if (!path.isAbsolute(explicitConfigDir)) {
      throw new Error("opencodeConfigDir must be an absolute path");
    }
    return explicitConfigDir;
  }
  if (typeof homeDir === "string" && homeDir.trim()) {
    return path.dirname(mobileworkGlobalAgentsDir(homeDir, env));
  }
  const runtimeConfigDir = String(env.MOBILE_CODER_CONFIG_DIR ?? "").trim();
  if (runtimeConfigDir) {
    if (!path.isAbsolute(runtimeConfigDir)) {
      throw new Error("MOBILE_CODER_CONFIG_DIR must be an absolute path");
    }
    return runtimeConfigDir;
  }
  return path.dirname(mobileworkGlobalAgentsDir(undefined, env));
}

/** @param {{ homeDir?: string, opencodeConfigDir?: string, env?: NodeJS.ProcessEnv }} [options] */
export function globalAgentPoolDir({ homeDir, opencodeConfigDir, env } = {}) {
  return path.join(resolveGlobalOpencodeConfigDir({ homeDir, opencodeConfigDir, env }), "agents");
}

/** @param {{ homeDir?: string, opencodeConfigDir?: string, env?: NodeJS.ProcessEnv }} [options] */
export function globalToolPoolDir({ homeDir, opencodeConfigDir, env } = {}) {
  return path.join(resolveGlobalOpencodeConfigDir({ homeDir, opencodeConfigDir, env }), "tools");
}

/**
 * Resolve one published agent through the canonical path helper. Besides keeping
 * MOBILE_CODER_CONFIG_DIR routing in one place, that helper rejects separators,
 * `.` and `..` before any package-controlled identifier reaches fs APIs.
 */
function globalAgentTarget(poolDir, agentId) {
  return mobileworkGlobalAgentPath(agentId, undefined, {
    MOBILE_CODER_CONFIG_DIR: path.dirname(poolDir),
  });
}

function validatedAgentFile(poolDir, agentId, fileName) {
  const target = globalAgentTarget(poolDir, agentId);
  const expectedFileName = path.basename(target);
  if (fileName !== expectedFileName) {
    throw new Error(`agent 文件名与 agent id 不匹配：${String(fileName)}`);
  }
  return { target, fileName: expectedFileName };
}

function legacyAgentId(fileName) {
  if (typeof fileName !== "string" || !fileName.endsWith(".md")) {
    throw new Error(`无效的 agent 文件名：${String(fileName)}`);
  }
  return fileName.slice(0, -3);
}

function validatedToolTarget(poolDir, file) {
  let normalized;
  try {
    normalized = normalizeExpertCustomToolPath(file?.relativePath);
  } catch {
    throw new Error(`无效的 custom tool 路径：${String(file?.relativePath ?? "")}`);
  }
  const { relativePath, toolName } = normalized;
  const segments = relativePath.split("/");
  if (file?.toolName && file.toolName !== toolName) {
    throw new Error(`custom tool 名称与路径不匹配：${relativePath}`);
  }
  const target = path.resolve(poolDir, ...segments);
  const root = path.resolve(poolDir);
  if (!target.startsWith(`${root}${path.sep}`)) {
    throw new Error(`custom tool 路径越界：${relativePath}`);
  }
  return { relativePath, toolName, target };
}

/**
 * 全局引擎配置文件（deny 基线落点）。
 * @param {string} [homeDir]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function globalEngineConfigPath(homeDir, env = process.env) {
  return path.join(
    resolveGlobalOpencodeConfigDir({ homeDir, env }),
    ENGINE_GLOBAL_CONFIG_BASENAME,
  );
}

async function hashFile(file) {
  return createHash("sha256").update(await readFile(file)).digest("hex");
}

/** 原子写（落盘安全）：委托 writeFileDurable，rename/remove 走 Windows 瞬态锁
 * 重试变体——避免半截文件被引擎读成损坏的 agent。 */
async function writeFileAtomic(file, content) {
  await writeFileDurable(file, content, {
    rename: (from, to) => renameWithRetry(expertFileOps, from, to),
    remove: (target) => removeWithRetry(expertFileOps, target),
  });
}

/**
 * 把一个包的 agent `.md` 复制进全局池（扁平，按 agentId 命名）。
 *
 * `agentFiles` 来自 expert-catalog 的磁盘扫描（含期望 digest）。复制后回读校验，
 * 不一致即抛错：宁可安装失败，也不要池里留一份内容对不上索引的文件——那会让
 * 后续 reconcile 每次都判 drift 并反复重刷。
 * @param {{
 *   packageDir: string,
 *   agentFiles?: Array<{ agentId: string, fileName: string, digest?: string }>,
 *   homeDir?: string,
 *   opencodeConfigDir?: string,
 * }} options
 */
export async function publishPackageAgents({
  packageDir,
  agentFiles = [],
  homeDir,
  opencodeConfigDir,
}) {
  const poolDir = globalAgentPoolDir({ homeDir, opencodeConfigDir });
  const published = [];
  for (const { agentId, fileName, digest } of agentFiles) {
    const validated = validatedAgentFile(poolDir, agentId, fileName);
    const source = path.join(packageDir, ".opencode", "agents", validated.fileName);
    if (!existsSync(source)) {
      throw new Error(`专家包缺少 agent 文件：${source}`);
    }
    const target = validated.target;
    await writeFileAtomic(target, await readFile(source, "utf8"));
    const written = await hashFile(target);
    if (digest && written !== digest) {
      throw new Error(`agent 文件发布后校验失败：${fileName}`);
    }
    published.push({ agentId, fileName, digest: written });
  }
  return published;
}

/**
 * 从全局池删除指定文件。
 *
 * 删前比对 digest：池是扁平命名空间，用户完全可能手放一个同名 `.md`。
 * digest 对不上就跳过并告警，不做「按名字删干净」——那会静默吃掉用户的文件。
 * 传 `force: true` 用于确知该文件属于本包的场景（如 drift 重刷前的覆盖）。
 * @param {{
 *   agentFiles?: Array<{ agentId?: string, fileName: string, digest?: string }>,
 *   homeDir?: string,
 *   opencodeConfigDir?: string,
 *   force?: boolean,
 * }} [options]
 */
export async function unpublishAgentFiles({
  agentFiles = [],
  homeDir,
  opencodeConfigDir,
  force = false,
} = {}) {
  const poolDir = globalAgentPoolDir({ homeDir, opencodeConfigDir });
  const removed = [];
  const skipped = [];
  for (const { agentId, fileName, digest } of agentFiles) {
    const resolvedAgentId = agentId || legacyAgentId(fileName);
    const { target } = validatedAgentFile(poolDir, resolvedAgentId, fileName);
    if (!existsSync(target)) continue;
    if (!force && digest) {
      const actual = await hashFile(target);
      if (actual !== digest) {
        console.warn(
          `[expert-agents] ${target} 内容与索引记录不符，跳过删除（疑似用户手改或同名冲突）`,
        );
        skipped.push({ fileName, reason: "digest-mismatch" });
        continue;
      }
    }
    await removeWithRetry(expertFileOps, target);
    removed.push(fileName);
  }
  return { removed, skipped };
}

/**
 * 把专家包声明的 custom tools 原样复制到 OpenCode 全局 tools 目录。
 *
 * @param {{
 *   packageDir: string,
 *   toolFiles?: Array<{ relativePath: string, toolName: string, digest?: string }>,
 *   homeDir?: string,
 *   opencodeConfigDir?: string,
 * }} options
 */
export async function publishPackageTools({
  packageDir,
  toolFiles = [],
  homeDir,
  opencodeConfigDir,
}) {
  const poolDir = globalToolPoolDir({ homeDir, opencodeConfigDir });
  const published = [];
  for (const file of toolFiles) {
    const validated = validatedToolTarget(poolDir, file);
    const source = path.join(packageDir, ".opencode", "tools", ...validated.relativePath.split("/"));
    let stat;
    try {
      stat = await lstat(source);
    } catch (error) {
      if (error?.code === "ENOENT") {
        throw new Error(`专家包缺少 custom tool 文件：${validated.relativePath}`);
      }
      throw error;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`custom tool 必须是普通文件：${validated.relativePath}`);
    }
    await writeFileAtomic(validated.target, await readFile(source, "utf8"));
    const written = await hashFile(validated.target);
    if (file.digest && written !== file.digest) {
      throw new Error(`custom tool 发布后校验失败：${validated.relativePath}`);
    }
    published.push({
      relativePath: validated.relativePath,
      toolName: validated.toolName,
      digest: written,
    });
  }
  return published;
}

/**
 * 仅删除 catalog 明确拥有且 digest 相符的 custom tool；未知用户工具永不清理。
 *
 * @param {{
 *   toolFiles?: Array<{ relativePath: string, toolName?: string, digest?: string }>,
 *   homeDir?: string,
 *   opencodeConfigDir?: string,
 *   force?: boolean,
 * }} [options]
 */
export async function unpublishToolFiles({
  toolFiles = [],
  homeDir,
  opencodeConfigDir,
  force = false,
} = {}) {
  const poolDir = globalToolPoolDir({ homeDir, opencodeConfigDir });
  const removed = [];
  const skipped = [];
  for (const file of toolFiles) {
    const { relativePath, target } = validatedToolTarget(poolDir, file);
    if (!existsSync(target)) continue;
    if (!force && file.digest) {
      const actual = await hashFile(target);
      if (actual !== file.digest) {
        console.warn(
          `[expert-tools] ${target} 内容与索引记录不符，跳过删除（疑似用户手改或同名冲突）`,
        );
        skipped.push({ relativePath, reason: "digest-mismatch" });
        continue;
      }
    }
    await removeWithRetry(expertFileOps, target);
    removed.push(relativePath);
  }
  return { removed, skipped };
}

/**
 * 委派授权 deny 基线：索引里全部专家团成员（subagent）的 agentId。
 *
 * 只收 subagent。`mode: primary` 的包不会进主 agent 的委派清单——引擎的
 * `describeTask` 第一个 filter 就是 `mode !== "primary"`，给它们写 deny 是无效噪音。
 *
 * 纯函数，排序输出，便于比较与快照测试。
 */
export function buildGlobalTaskDenyBaseline(catalog) {
  const ids = new Set();
  for (const entry of Object.values(catalog?.entries ?? {})) {
    for (const id of entry?.subagentIds ?? []) ids.add(id);
  }
  return [...ids].sort();
}

function parseJsoncObject(content, filePath) {
  const errors = [];
  const value = parseJsonc(content, errors, { allowTrailingComma: true });
  if (errors.length > 0) {
    console.warn(`[expert-agents] ${filePath} 解析失败，按空配置处理（不覆盖原文件内容）`);
    return null;
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/**
 * 把 deny 基线写进全局 `config.json` 的顶层 `permission.subagent`。
 *
 * MobileCoder 引擎的子智能体权限键是 `subagent`；OpenCode 链路写入过的旧键
 * `task` 不再作为基线生效（引擎会整段丢弃），读取与清理仍兼容：清理 managed
 * key 时同时从 `subagent` 与旧 `task` 两个 map 移除。
 *
 * 逐 key 走 jsonc `modify`，不整体重写：该文件可能同时承载用户/服务端写入的
 * 其他配置与注释，全量覆盖会连带清掉它们。
 *
 * `managedAgentIds` 是本模块**允许触碰**的 key 集合，必须由调用方给出且包含
 * 本次要移除的旧 id——否则卸载后的 deny key 会永远留在文件里。不在这个集合里的
 * key 一律不动（用户自己写的规则受保护）。
 * @param {{
 *   homeDir?: string,
 *   opencodeConfigDir?: string,
 *   denyAgentIds?: string[],
 *   managedAgentIds?: string[],
 * }} [options]
 */
export async function applyGlobalTaskDenyBaseline({
  homeDir,
  opencodeConfigDir,
  denyAgentIds = [],
  managedAgentIds = denyAgentIds,
} = {}) {
  const file = path.join(
    resolveGlobalOpencodeConfigDir({ homeDir, opencodeConfigDir }),
    ENGINE_GLOBAL_CONFIG_BASENAME,
  );
  const original = existsSync(file) ? await readFile(file, "utf8") : "{}\n";
  const parsed = parseJsoncObject(original, file);
  // 解析失败：不动原文件（§2.8——损坏要告警后回落，不得无声重置用户配置）。
  if (parsed === null) return { ok: false, reason: "corrupt-config", file, added: [], removed: [] };

  const desired = new Set(denyAgentIds);
  const managed = new Set([...managedAgentIds, ...denyAgentIds]);
  const readRuleMap = (permissionKey) => {
    const value =
      parsed.permission && typeof parsed.permission === "object" && !Array.isArray(parsed.permission)
        ? parsed.permission[permissionKey]
        : undefined;
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  };
  // 新基线只写 `subagent`；读取合并旧 `task`（历史写入的 managed key 要能被清理）。
  const currentSubagent = readRuleMap("subagent");
  const currentTask = readRuleMap("task");

  const added = [];
  const removed = [];
  let text = original;
  const edit = (segments, value) => {
    text = applyEdits(
      text,
      modify(text, segments, value, { formattingOptions: { insertSpaces: true, tabSize: 2 } }),
    );
  };
  const removeManagedKey = (permissionKey, agentId) => {
    edit(["permission", permissionKey, agentId], undefined);
  };

  for (const agentId of [...desired].sort()) {
    if (currentSubagent[agentId] === "deny") continue;
    edit(["permission", "subagent", agentId], "deny");
    added.push(agentId);
  }
  // 清理两个 map 里的 managed key：不在 desired 集合（已卸载）且在 managed 集合。
  // 同一 id 可能同时残留在 subagent 与旧 task 两个 map——都清掉，`removed` 只报告一次。
  const removableIds = new Set(
    [...Object.keys(currentSubagent), ...Object.keys(currentTask)].filter(
      (agentId) => !desired.has(agentId) && managed.has(agentId),
    ),
  );
  for (const agentId of [...removableIds].sort()) {
    if (agentId in currentSubagent) removeManagedKey("subagent", agentId);
    if (agentId in currentTask) removeManagedKey("task", agentId);
    removed.push(agentId);
  }

  if (text !== original) await writeFileAtomic(file, text);
  return { ok: true, file, added, removed, changed: text !== original };
}

/**
 * 把一个已在磁盘上就位的包同步到「全局 agents/tools 池 + 索引 + deny 基线」。
 * 三种 kind 共用：installed（资产 zip 落盘后）、preset（首次召唤 copy 后）、
 * personal（my-experts 投影同步）。
 *
 * 顺序：冲突校验 → publish agents/tools → deny 基线（先于索引，不留「有条目无闸门」
 * 窗口）→ upsert 索引 → 回收上一版不再发布的池文件。中途失败回收本次发布的
 * agents/tools 池文件（force，均为本次所写），调用方负责清理包目录。
 *
 * 返回 action 供调用方决定是否需要引擎 reload：
 * "installed"（新条目）/ "updated"（revision 变化）/ "unchanged"（内容未变）。
 * @param {{
 *   kind: string,
 *   slug: string,
 *   packageDir: string,
 *   homeDir?: string,
 *   opencodeConfigDir?: string,
 *   assetId?: string,
 *   packageVersion?: string,
 * }} options
 */
export async function syncExpertPackageToStore({
  kind,
  slug,
  packageDir,
  homeDir,
  opencodeConfigDir,
  assetId,
  packageVersion,
}) {
  const catalogHomeDir = homeDir;
  const resolvedConfigDir = resolveGlobalOpencodeConfigDir({ homeDir, opencodeConfigDir });
  const poolDir = globalAgentPoolDir({ opencodeConfigDir: resolvedConfigDir });
  const toolPoolDir = globalToolPoolDir({ opencodeConfigDir: resolvedConfigDir });
  const manifest = await readExpertPackageManifest(packageDir, slug);
  if (!manifest) return { ok: false, error: "专家包清单（expert.json）无效。" };
  let toolFiles;
  try {
    toolFiles = await readPackageToolFiles(packageDir, manifest.customTools);
  } catch (error) {
    return {
      ok: false,
      errorCode: "custom-tool-invalid",
      error: error instanceof Error ? error.message : "专家包 custom tool 无效。",
    };
  }

  // action 语义只信落盘索引：重建会把磁盘上未发布的包收编进来，若拿重建结果当
  // 「上一次同步状态」，首次发布会误判成 unchanged，调用方据此跳过引擎 reload。
  const stored = await readExpertCatalog({ homeDir: catalogHomeDir });
  const catalog = stored ?? (await buildExpertCatalogFromDisk({ homeDir: catalogHomeDir }));
  const entryId = catalogEntryId(kind, slug);
  const previous = stored?.entries?.[entryId] ?? null;

  // 全局池是扁平命名空间：不同包不得发布同名 agentId，冲突拒绝并提示卸载旧包。
  for (const [id, entry] of Object.entries(catalog.entries)) {
    if (id === entryId) continue;
    const conflicts = manifest.agentIds.filter((agentId) => (entry?.agentIds ?? []).includes(agentId));
    if (conflicts.length > 0) {
      return {
        ok: false,
        errorCode: "agent-id-conflict",
        error: `Agent ${conflicts.join("、")} 已被「${entry?.name ?? id}」占用，请先卸载对应专家包。`,
      };
    }
    const otherTools = entry?.globalToolFiles ?? [];
    const toolConflicts = toolFiles.filter((file) => otherTools.some((other) => {
      const otherPath = String(other.relativePath ?? "");
      const otherName = String(other.toolName ?? path.posix.basename(otherPath, path.posix.extname(otherPath)));
      return otherPath === file.relativePath || otherName === file.toolName;
    }));
    if (toolConflicts.length > 0) {
      return {
        ok: false,
        errorCode: "tool-name-conflict",
        error: `工具 ${toolConflicts.map((file) => file.toolName).join("、")} 已被「${entry?.name ?? id}」占用，请先卸载对应专家包。`,
      };
    }
  }

  const poolTools = await scanGlobalToolPool({ toolPoolDir });
  const currentOwned = previous?.globalToolFiles ?? [];
  for (const file of toolFiles) {
    const collisions = poolTools.filter((candidate) =>
      candidate.relativePath === file.relativePath || candidate.toolName === file.toolName);
    for (const collision of collisions) {
      const ownedByCurrent = currentOwned.some((owned) => {
        const ownedPath = String(owned.relativePath ?? "");
        const ownedName = String(
          owned.toolName ?? path.posix.basename(ownedPath, path.posix.extname(ownedPath)),
        );
        return ownedPath === collision.relativePath && ownedName === collision.toolName;
      });
      if (!ownedByCurrent) {
        return {
          ok: false,
          errorCode: "tool-file-conflict",
          error: `全局工具 ${collision.toolName} 已存在且不属于当前专家包，请先移除冲突工具。`,
        };
      }
    }
  }

  let published = [];
  let publishedTools = [];
  try {
    await migrateExpertPackagePermissions(packageDir, manifest.agentIds);
    const agentFiles = [];
    for (const agentId of manifest.agentIds) {
      const target = globalAgentTarget(poolDir, agentId);
      const fileName = path.basename(target);
      const source = path.join(packageDir, ".opencode", "agents", fileName);
      if (!existsSync(source)) continue;
      agentFiles.push({ agentId, fileName, digest: await hashFile(source) });
    }
    // 发布前记录池内现状：内容与包内一致才算「池已是最新」，用于 action 判定。
    let poolAlreadyCurrent = agentFiles.length > 0;
    for (const file of agentFiles) {
      const target = globalAgentTarget(poolDir, file.agentId);
      poolAlreadyCurrent = poolAlreadyCurrent
        && existsSync(target)
        && (await hashFile(target)) === file.digest;
    }
    for (const file of toolFiles) {
      const { target } = validatedToolTarget(toolPoolDir, file);
      poolAlreadyCurrent = poolAlreadyCurrent
        && existsSync(target)
        && (await hashFile(target)) === file.digest;
    }
    published = await publishPackageAgents({
      packageDir,
      agentFiles,
      opencodeConfigDir: resolvedConfigDir,
    });
    publishedTools = await publishPackageTools({
      packageDir,
      toolFiles,
      opencodeConfigDir: resolvedConfigDir,
    });

    const denyAgentIds = buildGlobalTaskDenyBaseline({
      entries: { ...catalog.entries, [entryId]: { subagentIds: manifest.subagentIds } },
    });
    const baseline = await applyGlobalTaskDenyBaseline({
      opencodeConfigDir: resolvedConfigDir,
      denyAgentIds,
      managedAgentIds: [...new Set([...denyAgentIds, ...(previous?.subagentIds ?? [])])],
    });
    if (!baseline.ok) {
      throw new Error("专家委派授权基线写入失败，请检查全局配置文件后重试。");
    }

    const entry = await upsertExpertCatalogEntry({
      kind,
      slug,
      packageDir,
      assetId,
      packageVersion,
      homeDir: catalogHomeDir,
    });
    if (!entry) throw new Error("专家索引写入失败。");

    // 升级回收：上一版发布过、本版不再发布的池文件精确删除（digest 校验保护用户同名文件）。
    const publishedNames = new Set(published.map((file) => file.fileName));
    const stale = (previous?.globalAgentFiles ?? []).filter((file) => !publishedNames.has(file.fileName));
    if (stale.length > 0) {
      await unpublishAgentFiles({ agentFiles: stale, opencodeConfigDir: resolvedConfigDir });
    }
    const publishedToolPaths = new Set(publishedTools.map((file) => file.relativePath));
    const staleTools = (previous?.globalToolFiles ?? []).filter(
      (file) => !publishedToolPaths.has(file.relativePath),
    );
    if (staleTools.length > 0) {
      await unpublishToolFiles({ toolFiles: staleTools, opencodeConfigDir: resolvedConfigDir });
    }

    const action = !previous
      ? "installed"
      : previous.packageRevision === entry.packageRevision && poolAlreadyCurrent ? "unchanged" : "updated";
    return { ok: true, manifest, entry, previous, published, publishedTools, action };
  } catch (error) {
    await unpublishAgentFiles({
      agentFiles: published,
      opencodeConfigDir: resolvedConfigDir,
      force: true,
    }).catch(() => undefined);
    await unpublishToolFiles({
      toolFiles: publishedTools,
      opencodeConfigDir: resolvedConfigDir,
      force: true,
    }).catch(() => undefined);
    if (error instanceof SkillLockedError) {
      return { ok: false, errorCode: "skill_locked", error: error.message };
    }
    return {
      ok: false,
      error: error instanceof Error ? error.message : "专家包发布失败",
    };
  }
}

/**
 * 从「全局 agents/tools 池 + 索引 + deny 基线」回收一个包（卸载/删除用）。
 * 池文件按索引记录的 digest 校验后删除（保护用户手放的同名文件）；
 * 包目录本身的删除由调用方负责。
 * @param {{ kind: string, slug: string, homeDir?: string, opencodeConfigDir?: string }} options
 */
/**
 * @param {{ kind?: string, slug?: string, homeDir?: string, opencodeConfigDir?: string }} options
 * @returns {Promise<{ ok: true, removed: string[], skipped: { fileName: string, reason: string }[], removedTools?: string[], skippedTools?: { relativePath: string, reason: string }[] }>}
 */
export async function unpublishExpertPackageFromStore({
  kind,
  slug,
  homeDir,
  opencodeConfigDir,
}) {
  const catalogHomeDir = homeDir;
  const resolvedConfigDir = resolveGlobalOpencodeConfigDir({ homeDir, opencodeConfigDir });
  const entry = await removeExpertCatalogEntry({ kind, slug, homeDir: catalogHomeDir });
  if (!entry) return { ok: true, removed: [], skipped: [] };
  const { removed, skipped } = await unpublishAgentFiles({
    agentFiles: entry.globalAgentFiles ?? [],
    opencodeConfigDir: resolvedConfigDir,
  });
  const tools = await unpublishToolFiles({
    toolFiles: entry.globalToolFiles ?? [],
    opencodeConfigDir: resolvedConfigDir,
  });
  const catalog = (await readExpertCatalog({ homeDir: catalogHomeDir })) ?? { entries: {} };
  await applyGlobalTaskDenyBaseline({
    opencodeConfigDir: resolvedConfigDir,
    denyAgentIds: buildGlobalTaskDenyBaseline(catalog),
    managedAgentIds: entry.subagentIds ?? [],
  });
  return {
    ok: true,
    removed,
    skipped,
    ...(tools.removed.length > 0 ? { removedTools: tools.removed } : {}),
    ...(tools.skipped.length > 0 ? { skippedTools: tools.skipped } : {}),
  };
}

/**
 * 将包目录或全局资源回收异常收敛为 renderer 可稳定处理的无路径结果。
 * @param {unknown} error
 * @param {"package" | "global"} phase
 * @returns {{ ok: false, errorCode: string, error: string }}
 */
export function toExpertPackageRemovalFailure(error, phase) {
  if (error instanceof SkillLockedError) {
    return { ok: false, errorCode: "skill_locked", error: error.message };
  }
  return {
    ok: false,
    errorCode: "io_error",
    error: phase === "package"
      ? "专家包目录删除失败，请检查目录权限后重试。"
      : "专家包全局资源回收失败，请稍后重试。",
  };
}

/**
 * 卸载一个专家包：删规范包目录（真相源），再回收「全局 agents/tools 池 + 索引 + deny 基线」。
 *
 * - 仅处理 `installed` / `preset`；`personal` 走 myExperts:delete 的带锁删除语义
 *   （PRD §8.3），这里直接拒绝，不做任何磁盘动作。
 * - 顺序固定为先目录后 unpublish：目录删除失败说明真相源还在，继续回收会留下
 *   「包还在、索引与池已清」的不一致态，交给启动 reconcile 反而更糟。
 * - 幂等：目录不存在时 `rm(force)` 是 noop；索引无条目时
 *   `unpublishExpertPackageFromStore` 也是 noop，最终返回 `{ ok: true, removed: [], skipped: [] }`。
 * @param {{ kind: string, slug: string, homeDir?: string, opencodeConfigDir?: string }} options
 */
/**
 * @param {{ kind?: string, slug?: string, homeDir?: string, opencodeConfigDir?: string }} options
 * @returns {Promise<{ ok: true, removed: string[], skipped: { fileName: string, reason: string }[], removedTools?: string[], skippedTools?: { relativePath: string, reason: string }[], errorCode?: undefined, error?: undefined } | { ok: false, errorCode: string, error: string, removed?: undefined, skipped?: undefined }>}
 */
export async function uninstallExpertPackage({ kind, slug, homeDir, opencodeConfigDir }) {
  if (kind === "personal") {
    return {
      ok: false,
      errorCode: "use-my-experts-delete",
      error: "个人专家包请走「我的专家」的删除入口（myExperts:delete），这里不做处理。",
    };
  }
  let packageDir;
  try {
    // kind 非三种合法值 / slug 含路径分隔符或越界段时，路径函数会抛错——
    // 抛在这里比 rm 到错误位置好。
    if (!isExpertPackageKind(kind)) throw new Error(`Unknown expert package kind: ${String(kind)}`);
    packageDir = mobileworkExpertPackageDir(kind, slug, homeDir);
  } catch (error) {
    return {
      ok: false,
      errorCode: "invalid-catalog-id",
      error: error instanceof Error ? error.message : "专家包标识无效。",
    };
  }
  try {
    await removeWithRetry(expertFileOps, packageDir);
  } catch (error) {
    return toExpertPackageRemovalFailure(error, "package");
  }
  try {
    return await unpublishExpertPackageFromStore({
      kind,
      slug,
      homeDir,
      opencodeConfigDir,
    });
  } catch (error) {
    return toExpertPackageRemovalFailure(error, "global");
  }
}
