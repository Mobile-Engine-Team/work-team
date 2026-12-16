// 专家包统一存储的派生索引。
//
// 真相源是磁盘上的包目录 `~/.mobilework/experts/{installed|personal|preset}/<slug>/`；
// 本模块的 catalog 只是可完全重建的索引，用于加速 inspect / 列表 / 卸载查询。
// 任何时候索引与磁盘不一致，一律以磁盘为准（见
// docs/prd/unified-expert-store-global-agents.md §5.3 的对账方向表）。
//
// 全局 agents 池是索引的下游投影：池 → 索引 → 磁盘 反向溯源，
// 池里出现索引没记的文件即孤儿，直接删。
//
// homeDir 约定见 expert-global-publish.mjs 头部：全部函数的 homeDir 刻意
// 缺省化（undefined），统一存储路径由 mobilework-paths 的 os.homedir() 默认、
// 全局池路径由 MOBILE_CODER_CONFIG_DIR env 解析；显式传 homeDir（测试）不受影响。

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readFile, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";

import {
  EXPERT_INSTALL_MARKER_FILE,
  EXPERT_PACKAGE_KINDS,
  mobileworkExpertCatalogPath,
  mobileworkExpertKindDir,
  mobileworkExpertPackageDir,
  mobileworkGlobalAgentsDir,
} from "@openwork/mobilework-paths";
import { removeWithRetry, renameWithRetry } from "./skill-filesystem.mjs";
import { writeFileDurable } from "./atomic-write.mjs";

const expertFileOps = { rename, rm };

export const EXPERT_CATALOG_SCHEMA_VERSION = 1;

/**
 * 索引条目里无法从磁盘派生、需从旧索引继承的字段。
 * @typedef {object} ExpertCatalogInheritedFields
 * @property {string} [assetId]
 * @property {string} [packageVersion]
 * @property {string} [installedAt]
 * @property {string} [packageRevision]
 * @property {string} [updatedAt]
 */

/** 索引主键：`<kind>:<slug>`。 */
export function catalogEntryId(kind, slug) {
  return `${kind}:${slug}`;
}

function isRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

/** expert.json 里的角色 id：兼容 `id` 与旧包的 `agent_id`。 */
function roleId(role) {
  if (!isRecord(role)) return "";
  return text(role.id) || text(role.agent_id);
}

/**
 * Custom tool 的包内 path 同时决定全局 tools 落点与 OpenCode tool name。
 * 这里复刻 expert-manager 的公开合同：POSIX 相对路径、无 dot/glob 段、仅 .js/.ts，
 * 并以 basename stem 作为 OpenCode tool name。发布、冲突检测与回收都只消费该结果，
 * 避免各模块各写一套路径判断。
 */
export function normalizeExpertCustomToolPath(value, field = "custom tool path") {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) {
    throw new Error(`${field}: must be a non-empty package-relative path`);
  }
  if (value.includes("\\")) throw new Error(`${field}: must use forward slashes`);
  if (value.startsWith("/") || value.startsWith("~/") || /^[A-Za-z]:\//.test(value)) {
    throw new Error(`${field}: absolute paths are not allowed`);
  }
  const parts = value.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error(`${field}: path traversal and dot segments are not allowed`);
  }
  if (/[*?[]/.test(value)) throw new Error(`${field}: glob characters are not allowed`);
  const extension = path.posix.extname(value);
  if (extension !== ".js" && extension !== ".ts") {
    throw new Error(`${field}: must end with .js or .ts`);
  }
  const toolName = path.posix.basename(value, extension);
  if (!toolName) throw new Error(`${field}: must include a tool name`);
  if (toolName === "todoread" || toolName === "todowrite") {
    throw new Error(`${field}: Todo tools are system managed`);
  }
  return { relativePath: parts.join("/"), toolName };
}

async function listDirNames(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

async function listFileNames(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

/**
 * 三态读取（AGENTS §2.8）：不存在静默走默认值；损坏必须告警（含路径）后回落，
 * 不得无声重置。索引损坏不是灾难——它可以从磁盘全量重建。
 */
async function readJsonTriState(targetPath) {
  let raw;
  try {
    raw = await readFile(targetPath, "utf8");
  } catch {
    return { state: "missing", value: null };
  }
  try {
    return { state: "ok", value: JSON.parse(raw) };
  } catch (error) {
    console.warn(
      `[expert-catalog] ${targetPath} is corrupt; rebuilding from package dirs`,
      error instanceof Error ? error.message : String(error),
    );
    return { state: "corrupt", value: null };
  }
}

/**
 * 原子写（落盘安全）：委托 writeFileDurable，rename/remove 走 Windows 瞬态锁
 * 重试变体。裸 writeFile 中途崩溃会留下截断的索引，而读取端把它当空索引
 * → 全部已安装专家凭空消失（model-projection.mjs 同款教训）。
 */
async function writeFileAtomic(file, content) {
  await writeFileDurable(file, content, {
    rename: (from, to) => renameWithRetry(expertFileOps, from, to),
    remove: (target) => removeWithRetry(expertFileOps, target),
  });
}

function emptyCatalog() {
  return {
    schemaVersion: EXPERT_CATALOG_SCHEMA_VERSION,
    updatedAt: new Date(0).toISOString(),
    entries: {},
  };
}

/**
 * 读索引。不存在 / 损坏 / schema 版本不认识 → 返回 null，由调用方重建。
 * 返回 null 不是错误，是「请重建」的信号。
 * @param {{ homeDir?: string }} [options]
 */
export async function readExpertCatalog({ homeDir } = {}) {
  const { state, value } = await readJsonTriState(mobileworkExpertCatalogPath(homeDir));
  if (state !== "ok") return null;
  if (!isRecord(value) || !isRecord(value.entries)) return null;
  if (value.schemaVersion !== EXPERT_CATALOG_SCHEMA_VERSION) return null;
  return value;
}

/**
 * @param {{ entries?: Record<string, object> }} catalog
 * @param {{ homeDir?: string }} [options]
 */
export async function writeExpertCatalog(catalog, { homeDir } = {}) {
  const payload = {
    schemaVersion: EXPERT_CATALOG_SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    entries: catalog?.entries ?? {},
  };
  await writeFileAtomic(
    mobileworkExpertCatalogPath(homeDir),
    `${JSON.stringify(payload, null, 2)}\n`,
  );
  return payload;
}

/** 包内容指纹：路径 + 长度 + 字节，排序后逐个 hash，与 my-experts 的 revision 同构。 */
async function hashFile(file) {
  const bytes = await readFile(file);
  return createHash("sha256").update(bytes).digest("hex");
}

async function packageRevision(packageDir, agentFiles, toolFiles = []) {
  const hash = createHash("sha256");
  const resources = [
    ...agentFiles.map((file) => ({ resourcePath: `agents/${file.fileName}`, digest: file.digest })),
    ...toolFiles.map((file) => ({ resourcePath: `tools/${file.relativePath}`, digest: file.digest })),
  ];
  for (const { resourcePath, digest } of resources.sort((left, right) =>
    left.resourcePath < right.resourcePath ? -1 : left.resourcePath > right.resourcePath ? 1 : 0,
  )) {
    hash.update(resourcePath, "utf8");
    hash.update("\0");
    hash.update(digest, "utf8");
    hash.update("\0");
  }
  const manifest = await readFile(path.join(packageDir, "expert.json")).catch(() => Buffer.alloc(0));
  hash.update(manifest);
  return hash.digest("hex");
}

/**
 * 解析一个包目录的 expert.json，产出索引所需的身份信息。
 *
 * 只取身份（slug / type / agent ids / 成员数），不产出展示卡片——卡片渲染仍归
 * my-experts.mjs，两者关心的是同一份文件的不同切面，不要在这里复制一套。
 */
export async function readExpertPackageManifest(packageDir, dirSlug) {
  const { state, value } = await readJsonTriState(path.join(packageDir, "expert.json"));
  if (state !== "ok" || !isRecord(value)) return null;

  const slug = text(value.slug);
  // 目录名是 slug 的权威。对不上说明包被手改过，交给上层当异常包处理。
  if (!slug || slug !== dirSlug) return null;

  const packageType = value.type === "team" ? "team" : value.type === "expert" ? "expert" : null;
  if (!packageType) return null;

  const primary = isRecord(value.primary_agent) ? value.primary_agent : value.agent;
  const primaryAgentId = roleId(primary);
  if (!primaryAgentId) return null;

  const subagentIds = [];
  if (packageType === "team") {
    for (const role of Array.isArray(value.subagents) ? value.subagents : []) {
      const id = roleId(role);
      if (id && id !== primaryAgentId && !subagentIds.includes(id)) subagentIds.push(id);
    }
  }

  const customTools = [];
  const toolNames = new Map();
  const runtimeExtensions = isRecord(value.runtime_extensions) ? value.runtime_extensions : {};
  const declaredTools = runtimeExtensions.custom_tools ?? [];
  if (!Array.isArray(declaredTools)) return null;
  for (let index = 0; index < declaredTools.length; index += 1) {
    const declaration = declaredTools[index];
    if (!isRecord(declaration) || typeof declaration.content !== "string" || !declaration.content) {
      return null;
    }
    let normalized;
    try {
      normalized = normalizeExpertCustomToolPath(
        declaration.path,
        `runtime_extensions.custom_tools[${index}].path`,
      );
    } catch {
      return null;
    }
    const previousPath = toolNames.get(normalized.toolName);
    if (previousPath && previousPath !== normalized.relativePath) return null;
    if (customTools.some((tool) => tool.relativePath === normalized.relativePath)) return null;
    toolNames.set(normalized.toolName, normalized.relativePath);
    customTools.push({ ...normalized, content: declaration.content });
  }

  return {
    slug,
    packageType,
    name: text(value.name) || text(primary?.title) || slug,
    primaryAgentId,
    subagentIds,
    agentIds: [primaryAgentId, ...subagentIds],
    memberCount: 1 + subagentIds.length,
    skillIds: await listDirNames(path.join(packageDir, ".opencode", "skills")),
    customTools,
  };
}

/** 包内待发布的 agent 文件（`<packageDir>/.opencode/agents/<agentId>.md`）及其 digest。 */
export async function readPackageAgentFiles(packageDir, agentIds) {
  const agentsDir = path.join(packageDir, ".opencode", "agents");
  const files = [];
  for (const agentId of agentIds) {
    const source = path.join(agentsDir, `${agentId}.md`);
    if (!existsSync(source)) continue;
    files.push({ agentId, fileName: `${agentId}.md`, digest: await hashFile(source) });
  }
  return files;
}

/** 包内声明的 custom tool backing files；拒绝 symlink、缺失和 manifest/content 漂移。 */
export async function readPackageToolFiles(packageDir, customTools = []) {
  const toolsDir = path.join(packageDir, ".opencode", "tools");
  const files = [];
  for (const declaration of customTools) {
    const { relativePath, toolName } = normalizeExpertCustomToolPath(declaration.relativePath);
    const source = path.join(toolsDir, ...relativePath.split("/"));
    let stat;
    try {
      stat = await lstat(source);
    } catch (error) {
      if (error?.code === "ENOENT") throw new Error(`专家包缺少 custom tool 文件：${relativePath}`);
      throw error;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`custom tool 必须是普通文件：${relativePath}`);
    }
    const content = await readFile(source, "utf8");
    if (content !== declaration.content) {
      throw new Error(`custom tool 内容与 expert.json 不一致：${relativePath}`);
    }
    files.push({ relativePath, toolName, digest: await hashFile(source) });
  }
  return files;
}

/**
 * 扫描磁盘上全部包目录。这是唯一的原始事实入口。
 *
 * 每项带 `manifest`（解析失败为 null）与 `installing`（`.installing` 标记残留），
 * 由 planner 决定收编还是清理——扫描本身不做判断、不改磁盘。
 * @param {{ homeDir?: string }} [options]
 */
export async function scanExpertPackages({ homeDir } = {}) {
  const packages = [];
  for (const kind of EXPERT_PACKAGE_KINDS) {
    const kindDir = mobileworkExpertKindDir(kind, homeDir);
    for (const slug of await listDirNames(kindDir)) {
      const packageDir = path.join(kindDir, slug);
      const installing = existsSync(path.join(packageDir, EXPERT_INSTALL_MARKER_FILE));
      const manifest = installing ? null : await readExpertPackageManifest(packageDir, slug);
      // agentFiles 随扫描一起产出：对账要以「磁盘上该发布什么」为准，
      // 拿索引里记的旧值判定会让新收编的包的池文件被误判成孤儿。
      const agentFiles = manifest
        ? await readPackageAgentFiles(packageDir, manifest.agentIds)
        : [];
      let toolFiles = [];
      let validManifest = manifest;
      if (manifest) {
        try {
          toolFiles = await readPackageToolFiles(packageDir, manifest.customTools);
        } catch (error) {
          console.warn(
            `[expert-catalog] ${packageDir} custom tools invalid; package will be skipped`,
            error instanceof Error ? error.message : String(error),
          );
          validManifest = null;
        }
      }
      packages.push({ kind, slug, packageDir, installing, manifest: validManifest, agentFiles, toolFiles });
    }
  }
  return packages;
}

/**
 * 全局池里现存的 `.md` 及其 digest，用于孤儿判定与 drift 检测。
 * @param {{ homeDir?: string, agentPoolDir?: string }} [options]
 */
export async function scanGlobalAgentPool({ homeDir, agentPoolDir } = {}) {
  const poolDir = agentPoolDir ?? mobileworkGlobalAgentsDir(homeDir);
  if (!path.isAbsolute(poolDir)) {
    throw new Error("agentPoolDir must be an absolute path");
  }
  const files = [];
  for (const fileName of await listFileNames(poolDir)) {
    if (!fileName.endsWith(".md")) continue;
    files.push({ fileName, digest: await hashFile(path.join(poolDir, fileName)) });
  }
  return files;
}

/**
 * 扫描 OpenCode 全局 tools 目录用于冲突与 drift 检测。
 * 与 agents 池不同，这里可能存在用户自建工具；调用方不得把未认领文件当孤儿删除。
 * @param {{ toolPoolDir?: string }} [options]
 */
export async function scanGlobalToolPool({ toolPoolDir } = {}) {
  if (typeof toolPoolDir !== "string" || !path.isAbsolute(toolPoolDir)) {
    throw new Error("toolPoolDir must be an absolute path");
  }
  const files = [];
  const walk = async (dir, prefix = "") => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolutePath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(absolutePath, relativePath);
        continue;
      }
      if (!entry.isFile() || !/\.(?:js|ts)$/.test(entry.name)) continue;
      const normalized = normalizeExpertCustomToolPath(relativePath);
      files.push({ ...normalized, digest: await hashFile(absolutePath) });
    }
  };
  await walk(toolPoolDir);
  return files;
}

/**
 * @param {{ kind: string, slug: string, manifest: object }} pkg
 * @param {Array<object>} agentFiles
 * @param {string} revision
 * @param {ExpertCatalogInheritedFields | null} previous
 */
function entryFromPackage(pkg, agentFiles, toolFiles, revision, previous) {
  const now = new Date().toISOString();
  const { kind, slug, manifest } = pkg;
  return {
    id: catalogEntryId(kind, slug),
    kind,
    slug,
    packageType: manifest.packageType,
    name: manifest.name,
    status: "installed",
    packageRevision: revision,
    primaryAgentId: manifest.primaryAgentId,
    agentIds: manifest.agentIds,
    subagentIds: manifest.subagentIds,
    memberCount: manifest.memberCount,
    skillIds: manifest.skillIds,
    packagePath: `${kind}/${slug}`,
    // 资产元信息无法从包目录派生，重建时从旧索引继承；旧索引没有就是没有。
    ...(previous?.assetId ? { assetId: previous.assetId } : {}),
    ...(previous?.packageVersion ? { packageVersion: previous.packageVersion } : {}),
    installedAt: previous?.installedAt ?? now,
    updatedAt: previous?.packageRevision === revision ? (previous.updatedAt ?? now) : now,
    globalAgentFiles: agentFiles,
    globalToolFiles: toolFiles,
  };
}

/**
 * 从磁盘全量重建索引。
 *
 * `previous` 仅用于继承无法派生的字段（assetId / packageVersion / installedAt），
 * 不参与「装没装」的判断——那由包目录是否存在决定。
 * @param {{ homeDir?: string, previous?: { entries?: Record<string, ExpertCatalogInheritedFields> } | null }} [options]
 */
export async function buildExpertCatalogFromDisk({ homeDir, previous = null } = {}) {
  const packages = await scanExpertPackages({ homeDir });
  const entries = {};
  for (const pkg of packages) {
    if (pkg.installing || !pkg.manifest) continue;
    const revision = await packageRevision(pkg.packageDir, pkg.agentFiles, pkg.toolFiles);
    const id = catalogEntryId(pkg.kind, pkg.slug);
    entries[id] = entryFromPackage(
      pkg,
      pkg.agentFiles,
      pkg.toolFiles,
      revision,
      previous?.entries?.[id] ?? null,
    );
  }
  return { schemaVersion: EXPERT_CATALOG_SCHEMA_VERSION, updatedAt: new Date().toISOString(), entries };
}

/**
 * 读索引；缺失 / 损坏 / schema 版本不认识时从磁盘全量重建（只重建不落盘）。
 * 这是「读不到就重建」的唯一组合入口——engine.mjs 与 ipc.mjs 都用它，
 * 不要再写第三套读取逻辑（PRD §5.3：索引可删、可自愈）。
 * @param {{ homeDir?: string }} [options]
 */
export async function readExpertCatalogOrRebuild({ homeDir } = {}) {
  return (await readExpertCatalog({ homeDir })) ?? (await buildExpertCatalogFromDisk({ homeDir }));
}

/**
 * 单包安装/升级后的索引 upsert：以磁盘上的包目录为准重建该条目并写回索引。
 *
 * assetId / packageVersion 无法从磁盘派生，由安装方显式传入并覆盖旧值；
 * 索引不存在或损坏时先全量重建再合入，保持「索引可删、可自愈」。
 * 包目录或 expert.json 无效时返回 null（调用方按安装失败处理）。
 * @param {{
 *   kind: string,
 *   slug: string,
 *   packageDir?: string,
 *   assetId?: string,
 *   packageVersion?: string,
 *   homeDir?: string,
 * }} options
 */
export async function upsertExpertCatalogEntry({
  kind,
  slug,
  packageDir: packageDirOverride,
  assetId,
  packageVersion,
  homeDir,
}) {
  // personal 包可能不在规范目录（MOBILEWORK_MY_EXPERTS_DIR 覆盖）：以调用方给的
  // 实际包目录为准；缺省回落规范路径（installed/preset 总是规范路径）。
  const packageDir = packageDirOverride ?? mobileworkExpertPackageDir(kind, slug, homeDir);
  const manifest = await readExpertPackageManifest(packageDir, slug);
  if (!manifest) return null;
  const agentFiles = await readPackageAgentFiles(packageDir, manifest.agentIds);
  const toolFiles = await readPackageToolFiles(packageDir, manifest.customTools);
  const revision = await packageRevision(packageDir, agentFiles, toolFiles);
  const catalog = (await readExpertCatalog({ homeDir })) ?? (await buildExpertCatalogFromDisk({ homeDir }));
  const id = catalogEntryId(kind, slug);
  const entry = entryFromPackage(
    { kind, slug, manifest },
    agentFiles,
    toolFiles,
    revision,
    catalog.entries[id] ?? null,
  );
  if (text(assetId)) entry.assetId = text(assetId);
  if (text(packageVersion)) entry.packageVersion = text(packageVersion);
  catalog.entries[id] = entry;
  await writeExpertCatalog(catalog, { homeDir });
  return entry;
}

/**
 * 移除单个索引条目（卸载/删除用）。返回被移除的条目（没有则 null），
 * 调用方据此回收全局池文件与重写 deny 基线。
 * @param {{ kind: string, slug: string, homeDir?: string }} options
 */
export async function removeExpertCatalogEntry({ kind, slug, homeDir }) {
  const catalog = (await readExpertCatalog({ homeDir })) ?? (await buildExpertCatalogFromDisk({ homeDir }));
  const id = catalogEntryId(kind, slug);
  const entry = catalog.entries[id] ?? null;
  if (entry) {
    delete catalog.entries[id];
    await writeExpertCatalog(catalog, { homeDir });
  }
  return entry;
}

/**
 * 纯函数对账计划：给定磁盘扫描结果、当前索引、池内文件，算出要做哪些动作。
 *
 * 五种场景与 PRD §5.3 的表一一对应，全部单向（磁盘 → 索引 → 池）：
 *
 * | 场景 | 动作 |
 * |------|------|
 * | 包目录带 `.installing` 残留 | `purge-crashed-install` |
 * | 包目录存在、索引无条目 | `adopt-package` |
 * | 索引有条目、包目录已消失 | `drop-entry` + 删其 globalAgentFiles |
 * | 池内 `.md` 无人认领 | `remove-orphan-agent` |
 * | 池内 digest 与索引不符 / 文件缺失 | `republish-agents` |
 *
 * 不改磁盘、不读环境——调用方拿到计划后自行执行，便于单测与 dry-run。
 */
export function planExpertCatalogReconcile({
  packages = [],
  catalog = null,
  poolFiles = [],
  toolPoolFiles = [],
} = {}) {
  const actions = [];
  const entries = { ...(catalog?.entries ?? {}) };
  const livePackageIds = new Set();

  for (const pkg of packages) {
    const id = catalogEntryId(pkg.kind, pkg.slug);
    if (pkg.installing) {
      // 安装中崩溃：半个包不可信，整目录删掉重来，不做部分收编。
      actions.push({ type: "purge-crashed-install", id, kind: pkg.kind, slug: pkg.slug, packageDir: pkg.packageDir });
      delete entries[id];
      continue;
    }
    if (!pkg.manifest) {
      actions.push({ type: "skip-invalid-package", id, kind: pkg.kind, slug: pkg.slug, packageDir: pkg.packageDir });
      continue;
    }
    livePackageIds.add(id);
    if (!entries[id]) {
      actions.push({ type: "adopt-package", id, kind: pkg.kind, slug: pkg.slug, packageDir: pkg.packageDir });
    }
  }

  for (const [id, entry] of Object.entries(catalog?.entries ?? {})) {
    if (livePackageIds.has(id)) continue;
    // 包目录没了，索引条目就是陈旧事实；连同它发布过的池文件一起清。
    actions.push({
      type: "drop-entry",
      id,
      removeAgentFiles: (entry?.globalAgentFiles ?? []).map((file) => file.fileName),
      removeToolFiles: entry?.globalToolFiles ?? [],
    });
    delete entries[id];
  }

  // 池里「该有什么」由磁盘上的包决定，不由索引决定——索引可能还没收编新包。
  const claimed = new Map();
  for (const pkg of packages) {
    if (pkg.installing || !pkg.manifest) continue;
    const id = catalogEntryId(pkg.kind, pkg.slug);
    for (const file of pkg.agentFiles ?? []) {
      const owner = claimed.get(file.fileName);
      if (owner && owner.id !== id) {
        // 两个包发布同名 agentId。安装前本应拦下，走到这里说明磁盘被手改或
        // 校验被绕过：先到先得，后来者报冲突，由上层提示卸载其一。
        actions.push({ type: "agent-id-conflict", fileName: file.fileName, holder: owner.id, conflicting: id });
        continue;
      }
      if (!owner) claimed.set(file.fileName, { id, digest: file.digest });
    }
  }

  const poolByName = new Map(poolFiles.map((file) => [file.fileName, file.digest]));
  for (const { fileName } of poolFiles) {
    if (!claimed.has(fileName)) {
      actions.push({ type: "remove-orphan-agent", fileName });
    }
  }

  for (const [fileName, { id, digest }] of claimed) {
    const poolDigest = poolByName.get(fileName);
    if (poolDigest !== digest) {
      actions.push({ type: "republish-agents", id, fileName, reason: poolDigest === undefined ? "missing" : "drift" });
    }
  }

  // tools/ 是用户与 MobileWork 共享目录：只对包声明或旧索引明确拥有的文件动作，
  // 永不把未知文件按“孤儿”删除。冲突既按 relative path，也按 OpenCode stem 名判断。
  const claimedToolsByName = new Map();
  const claimedToolsByPath = new Map();
  for (const pkg of packages) {
    if (pkg.installing || !pkg.manifest) continue;
    const id = catalogEntryId(pkg.kind, pkg.slug);
    for (const file of pkg.toolFiles ?? []) {
      const ownerByName = claimedToolsByName.get(file.toolName);
      const ownerByPath = claimedToolsByPath.get(file.relativePath);
      const owner = ownerByName ?? ownerByPath;
      if (owner && owner.id !== id) {
        actions.push({
          type: "tool-name-conflict",
          toolName: file.toolName,
          relativePath: file.relativePath,
          holder: owner.id,
          conflicting: id,
        });
        continue;
      }
      const claim = { id, digest: file.digest, toolName: file.toolName, relativePath: file.relativePath };
      claimedToolsByName.set(file.toolName, claim);
      claimedToolsByPath.set(file.relativePath, claim);
    }

    const currentPaths = new Set((pkg.toolFiles ?? []).map((file) => file.relativePath));
    const previous = catalog?.entries?.[id];
    for (const file of previous?.globalToolFiles ?? []) {
      if (!currentPaths.has(file.relativePath)) {
        actions.push({ type: "remove-stale-tool", id, file });
      }
    }
  }

  const toolPoolByPath = new Map(toolPoolFiles.map((file) => [file.relativePath, file]));
  const toolPoolByName = new Map();
  for (const file of toolPoolFiles) {
    if (!toolPoolByName.has(file.toolName)) toolPoolByName.set(file.toolName, file);
  }
  const indexedToolOwnersByPath = new Map();
  const indexedToolOwnersByName = new Map();
  for (const [id, entry] of Object.entries(catalog?.entries ?? {})) {
    for (const file of entry?.globalToolFiles ?? []) {
      const relativePath = String(file.relativePath ?? "");
      const extension = path.posix.extname(relativePath);
      const toolName = String(file.toolName ?? path.posix.basename(relativePath, extension));
      if (relativePath) indexedToolOwnersByPath.set(relativePath, id);
      if (toolName) indexedToolOwnersByName.set(toolName, id);
    }
  }
  for (const claim of claimedToolsByPath.values()) {
    const currentByPath = toolPoolByPath.get(claim.relativePath);
    const currentByName = toolPoolByName.get(claim.toolName);
    if (currentByName && currentByName.relativePath !== claim.relativePath) {
      const indexedOwner = indexedToolOwnersByPath.get(currentByName.relativePath)
        ?? indexedToolOwnersByName.get(currentByName.toolName);
      if (indexedOwner !== claim.id) {
        actions.push({
          type: "external-tool-conflict",
          id: claim.id,
          toolName: claim.toolName,
          relativePath: currentByName.relativePath,
        });
        continue;
      }
    }
    if (currentByPath) {
      const indexedOwner = indexedToolOwnersByPath.get(currentByPath.relativePath)
        ?? indexedToolOwnersByName.get(currentByPath.toolName);
      if (indexedOwner !== claim.id) {
        actions.push({
          type: "external-tool-conflict",
          id: claim.id,
          toolName: claim.toolName,
          relativePath: currentByPath.relativePath,
        });
        continue;
      }
    }
    if (!currentByPath || currentByPath.digest !== claim.digest) {
      actions.push({
        type: "republish-tools",
        id: claim.id,
        relativePath: claim.relativePath,
        reason: !currentByPath ? "missing" : "drift",
      });
    }
  }

  return { entries, actions };
}
