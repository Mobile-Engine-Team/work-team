// TODO(2026-10-22): 专家包使用约定散落在 catalog、召唤和专家管家；本期只复用可用校验。
// 后续统一专家包使用约定时，由专家模块维护者移除这里的补充校验。
import { constants as fsConstants } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";
import { crc32 } from "node:zlib";
import { mobileworkGlobalAgentsDir } from "@openwork/mobilework-paths";
import {
  normalizeExpertCustomToolPath, readExpertCatalogOrRebuild,
  readExpertPackageManifest, readPackageToolFiles, scanGlobalToolPool,
} from "./expert-catalog.mjs";
import { myExpertsDir, withMyExpertPackageLock } from "./my-experts.mjs";
import {
  preflightSkillDirectory, removeWithRetry, renameWithRetry, sharedSkillRoot, validateImportedSkillDirectory,
} from "./skill-filesystem.mjs";
import { extractZipToDirectory, listZipEntries } from "./zip-extract.mjs";

export const MAX_EXPERT_IMPORT_BYTES = 512 * 1024 * 1024;
// 不同 slug 的导入也串行提交，避免并发检查遗漏智能体和工具重名。
let commitQueue = Promise.resolve();

function reject(errorCode, message) {
  throw Object.assign(new Error(message), { errorCode });
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
async function exists(target) {
  try { await lstat(target); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}
async function requiredPackageFile(root, name) {
  const file = path.join(root, name);
  let stat;
  try { stat = await lstat(file); }
  catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") reject("invalid-manifest", `缺少必需的 ${name} 文件`);
    throw error;
  }
  if (!stat.isFile()) reject("invalid-manifest", `${name} 必须是普通文件`);
  const contents = await readFile(file, "utf8");
  if (!contents.trim()) reject("invalid-manifest", `${name} 内容不能为空`);
  return contents;
}
async function jsonObject(root, name) {
  const contents = await requiredPackageFile(root, name);
  let value;
  try { value = JSON.parse(contents); }
  catch (error) { reject("invalid-manifest", `${name} 不是合法 JSON：${error.message}`); }
  if (!isRecord(value)) reject("invalid-manifest", `${name} 必须是 JSON 对象`);
  if (Object.keys(value).length === 0) reject("invalid-manifest", `${name} 不能是空 JSON 对象`);
  return value;
}

function unsafePathPart(part) {
  return !part || part === "." || part === ".."
    || /[<>:"|?*\\\x00-\x1f]/.test(part) || /[. ]$/.test(part)
    || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part);
}

async function readArchive(filePath) {
  const handle = await open(filePath, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) reject("invalid-package-path", "所选路径不是普通文件");
    if (stat.size > MAX_EXPERT_IMPORT_BYTES) reject("archive-too-large", "ZIP 文件大小不能超过 512 MiB");
    const bytes = await handle.readFile();
    if (bytes.length > MAX_EXPERT_IMPORT_BYTES) reject("archive-too-large", "ZIP 文件大小不能超过 512 MiB");
    return { bytes, entries: inspectArchive(bytes) };
  } finally { await handle.close(); }
}

// 先完整检查目录，再复制快照；源目录不参与后续校验与落盘。
async function copyDirectoryPackage(sourceDir, staging, copyPackageFile) {
  const files = [];
  const directories = [];
  let totalBytes = 0;
  async function inspect(directory, relative = "") {
    const names = new Set();
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (unsafePathPart(entry.name)) reject("invalid-package-path", "文件夹包含不安全路径：" + entry.name);
      const key = entry.name.toLowerCase();
      if (names.has(key)) reject("invalid-package-path", "文件夹包含大小写重复路径：" + entry.name);
      names.add(key);
      const source = path.join(directory, entry.name);
      const target = path.join(staging, relative, entry.name);
      const stat = await lstat(source);
      if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) {
        reject("invalid-package-path", "文件夹不能包含符号链接或特殊文件：" + path.join(relative, entry.name));
      }
      if (stat.isDirectory()) {
        directories.push(target);
        await inspect(source, path.join(relative, entry.name));
      } else {
        totalBytes += stat.size;
        if (totalBytes > MAX_EXPERT_IMPORT_BYTES) reject("archive-too-large", "专家包文件夹的文件总大小不能超过 512 MiB");
        files.push({ source, target, size: stat.size, mtimeMs: stat.mtimeMs });
      }
    }
  }
  await inspect(sourceDir);
  for (const directory of directories) await mkdir(directory, { recursive: true });
  for (const file of files) {
    const stat = await lstat(file.source);
    if (!stat.isFile() || stat.size !== file.size || stat.mtimeMs !== file.mtimeMs) {
      reject("invalid-package-path", "导入期间源文件夹发生变化，请重试");
    }
    await mkdir(path.dirname(file.target), { recursive: true });
    await copyPackageFile(file.source, file.target, fsConstants.COPYFILE_EXCL);
    if ((await lstat(file.target)).size !== file.size) reject("invalid-package-path", "导入期间源文件夹发生变化，请重试");
  }
}

// 在解压前检查全部条目，避免 Windows 路径别名、重复文件和链接被宽松解压器接受。
function inspectArchive(bytes) {
  let entries;
  try { entries = listZipEntries(bytes); }
  catch { reject("invalid_zip", "ZIP 包格式无效或文件已损坏"); }
  const names = new Map();
  const checkedEntries = [];
  let central = 0;
  // EOCD 可以携带注释，因此从已解析条目的中央目录定位逐项属性。
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65557); offset -= 1) {
    if (bytes.readUInt32LE(offset) === 0x06054b50) { central = bytes.readUInt32LE(offset + 16); break; }
  }
  for (const entry of entries) {
    const unixType = (bytes.readUInt32LE(central + 38) >>> 16) & 0xf000;
    if (unixType && unixType !== 0x8000 && unixType !== 0x4000) reject("invalid_zip", "ZIP 不能包含符号链接或特殊文件");
    const checksum = bytes.readUInt32LE(central + 16);
    checkedEntries.push({ ...entry, checksum });
    const flags = bytes.readUInt16LE(central + 8);
    central += 46 + bytes.readUInt16LE(central + 28) + bytes.readUInt16LE(central + 30) + bytes.readUInt16LE(central + 32);
    const name = entry.name.replaceAll("\\", "/");
    const parts = (name.endsWith("/") ? name.slice(0, -1) : name).split("/");
    if (name.startsWith("/") || parts.some(unsafePathPart)) {
      reject("invalid_zip", `ZIP 包含不安全路径：${entry.name}`);
    }
    const key = parts.join("/").toLowerCase();
    if (names.has(key)) reject("invalid_zip", `ZIP 包含重复路径：${entry.name}`);
    names.set(key, name.endsWith("/"));
    const local = entry.localOffset;
    if (local + 30 > bytes.length || bytes.readUInt32LE(local) !== 0x04034b50
      || (bytes.readUInt16LE(local + 6) | flags) & 1) reject("invalid_zip", "ZIP 包损坏或已加密");
    const localName = bytes.toString("utf8", local + 30, local + 30 + bytes.readUInt16LE(local + 26));
    if (localName !== entry.name || bytes.readUInt16LE(local + 8) !== entry.method) reject("invalid_zip", "ZIP 文件头与中央目录不一致");
    const end = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28) + entry.compressedSize;
    if (end > bytes.length) reject("invalid_zip", "ZIP 包内容不完整");
  }
  for (const key of names.keys()) {
    const parts = key.split("/");
    for (let i = 1; i < parts.length; i += 1) {
      if (names.get(parts.slice(0, i).join("/")) === false) reject("invalid_zip", "ZIP 文件与目录路径冲突");
    }
  }
  if (!names.has("expert.json") || names.get("expert.json") !== false) {
    reject("invalid_zip", "ZIP 根目录必须直接包含 expert.json，请使用平铺专家包");
  }
  return checkedEntries;
}

async function validatePackage(root) {
  const value = await jsonObject(root, "expert.json");
  if (typeof value.slug !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(value.slug)) {
    reject("invalid-slug", "expert.json 的 slug 必须为小写字母、数字或连字符组成的标识");
  }
  if (value.type !== "expert" && value.type !== "team") reject("invalid-package-kind", "type 只能为 expert 或 team");
  for (const field of ["name", "summary", "description"]) {
    if (typeof value[field] !== "string" || !value[field].trim()) {
      reject("invalid-manifest", `expert.json 字段 ${field} 必须为非空字符串`);
    }
  }
  for (const field of ["tags", "quick_prompts"]) {
    const items = value[field];
    if (!Array.isArray(items) || items.length === 0
      || items.some((item) => typeof item !== "string" || !item.trim())) {
      reject("invalid-manifest", `expert.json 字段 ${field} 必须是至少包含一个非空字符串的数组`);
    }
  }
  if (value.type === "expert" && value.primary_agent !== undefined) {
    reject("invalid-manifest", "expert 类型必须使用 agent，不能声明 primary_agent");
  }
  const primary = value.type === "expert" ? value.agent : value.primary_agent;
  if (value.type === "team" && (!Array.isArray(value.subagents) || value.subagents.length === 0)) {
    reject("invalid-manifest", "专家团必须声明 primary_agent 和至少一个 subagents 成员");
  }
  const roles = [primary, ...(value.type === "team" ? value.subagents : [])];
  const ids = new Set();
  for (const role of roles) {
    const id = isRecord(role) ? (typeof role.id === "string" && role.id.trim() ? role.id.trim() : typeof role.agent_id === "string" ? role.agent_id.trim() : undefined) : undefined;
    if (typeof id !== "string" || !id.trim() || id !== id.trim() || id === "." || id === ".."
      || /[<>:"/\\|?*\x00-\x1f]/.test(id)) reject("invalid-manifest", "每个智能体必须有合法的 id（兼容 agent_id）");
    if (ids.has(id)) reject("invalid-manifest", `智能体 ID 重复：${id}`);
    ids.add(id);
    await requiredPackageFile(root, `.opencode/agents/${id}.md`);
  }
  await jsonObject(root, "opencode.json");
  await requiredPackageFile(root, "README.md");
  await requiredPackageFile(root, "AGENTS.md");
  if (value.runtime_extensions !== undefined && !isRecord(value.runtime_extensions)) reject("invalid-manifest", "runtime_extensions 必须是对象");
  const declarations = value.runtime_extensions?.custom_tools === undefined ? [] : value.runtime_extensions.custom_tools;
  if (!Array.isArray(declarations)) reject("invalid-manifest", "runtime_extensions.custom_tools 必须是数组");
  const toolNames = new Set();
  for (const declaration of declarations) {
    if (!isRecord(declaration) || typeof declaration.content !== "string" || !declaration.content) reject("invalid-manifest", "自定义工具必须声明非空 content");
    let normalized;
    try { normalized = normalizeExpertCustomToolPath(declaration.path); }
    catch (error) { reject("invalid-manifest", `自定义工具路径不合法：${error.message}`); }
    if (toolNames.has(normalized.toolName)) reject("invalid-manifest", `自定义工具名称重复：${normalized.toolName}`);
    toolNames.add(normalized.toolName);
  }
  const manifest = await readExpertPackageManifest(root, value.slug);
  if (!manifest) reject("invalid-manifest", "expert.json 不符合专家包使用约定");
  try { await readPackageToolFiles(root, manifest.customTools); }
  catch (error) { reject("invalid-manifest", error.message); }
  for (const id of manifest.skillIds) {
    try { await validateImportedSkillDirectory(path.join(root, ".opencode", "skills", id), id); }
    catch (error) { reject("invalid_skill", `技能 ${id} 校验失败：${error.message}`); }
  }
  return manifest;
}

async function checkConflicts(manifest, root, personalDir) {
  if (await exists(path.join(personalDir, manifest.slug))) reject("slug-conflict", `专家 ${manifest.slug} 已存在，请先删除原专家后再导入`);
  const catalog = await readExpertCatalogOrRebuild();
  const others = Object.values(catalog.entries);
  // personal 可能被环境变量重定向，且尚未召唤的包未必进入已有索引。
  for (const entry of await readdir(personalDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const other = await readExpertPackageManifest(path.join(personalDir, entry.name), entry.name);
    if (other) others.push({ ...other, globalToolFiles: other.customTools });
  }
  for (const other of others) {
    const conflicts = manifest.agentIds.filter((id) => other.agentIds.includes(id));
    if (conflicts.length) reject("agent-id-conflict", `智能体 ID ${conflicts.join("、")} 已被「${other.name}」占用`);
    for (const tool of manifest.customTools) {
      if ((other.globalToolFiles ?? []).some((item) => item.toolName === tool.toolName || item.relativePath === tool.relativePath)) {
        reject("tool-name-conflict", `工具 ${tool.toolName} 已被「${other.name}」占用`);
      }
    }
  }
  const toolPoolDir = path.join(path.dirname(mobileworkGlobalAgentsDir()), "tools");
  const pool = await scanGlobalToolPool({ toolPoolDir });
  for (const tool of manifest.customTools) {
    if (pool.some((item) => item.toolName === tool.toolName || item.relativePath === tool.relativePath)) reject("tool-name-conflict", `全局工具 ${tool.toolName} 已存在，请先移除冲突工具`);
  }
  // 仅与已存在的共享技能只读比较；不扫描其他未召唤专家包的技能。
  for (const id of manifest.skillIds) {
    const plan = await preflightSkillDirectory(path.join(root, ".opencode", "skills", id), path.join(sharedSkillRoot(), id));
    if (!plan.ok) reject("skill-conflict", `共享技能 ${id} 已存在且内容不同`);
  }
}

/** 导入只落 personal 包，不发布全局池、不安装共享技能、不重载引擎。 */
export async function importMyExpertPackage(input, { renamePackage = rename, copyPackageFile = copyFile } = {}) {
  let staging;
  try {
    const filePath = input?.filePath;
    if (typeof filePath !== "string" || !path.isAbsolute(filePath)) reject("invalid-package-path", "请选择本机 ZIP 专家包文件或专家包文件夹");
    const sourceStat = await lstat(filePath);
    if (!sourceStat.isDirectory() && (!sourceStat.isFile() || path.extname(filePath).toLowerCase() !== ".zip")) {
      reject("invalid-package-path", "请选择本机 ZIP 专家包文件或专家包文件夹，不支持符号链接");
    }
    const archive = sourceStat.isDirectory() ? null : await readArchive(filePath);
    const personalDir = myExpertsDir();
    await mkdir(personalDir, { recursive: true });
    if (!archive) {
      const relative = path.relative(await realpath(filePath), await realpath(personalDir));
      if (relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep))) {
        reject("invalid-package-path", "所选文件夹不能包含“我的专家”存储目录，请选择具体的专家包文件夹");
      }
    }
    staging = await mkdtemp(path.join(personalDir, ".import-"));
    if (archive) {
      try {
        await extractZipToDirectory(archive.bytes, staging);
        for (const entry of archive.entries) {
          const file = path.join(staging, ...entry.name.replaceAll("\\", "/").split("/"));
          if (entry.name.replaceAll("\\", "/").endsWith("/")) { await mkdir(file, { recursive: true }); continue; }
          const contents = await readFile(file);
          if (contents.length !== entry.uncompressedSize || crc32(contents) !== entry.checksum) reject("invalid_zip", "ZIP 解压内容不完整");
        }
      } catch (error) { reject("invalid_zip", "ZIP 解压失败：" + error.message); }
    } else {
      await copyDirectoryPackage(filePath, staging, copyPackageFile);
    }
    const manifest = await validatePackage(staging);
    const run = () => withMyExpertPackageLock(manifest.slug, async () => {
      await checkConflicts(manifest, staging, personalDir);
      await renameWithRetry({ rename: renamePackage }, staging, path.join(personalDir, manifest.slug));
      staging = undefined;
      return { ok: true, slug: manifest.slug, kind: manifest.packageType, primaryAgentId: manifest.primaryAgentId };
    });
    const pending = commitQueue.then(run);
    commitQueue = pending.then(() => undefined, () => undefined);
    return await pending;
  } catch (error) {
    let reason = error.message;
    let recoveryPath;
    if (staging) {
      try { await removeWithRetry({ rm }, staging); }
      catch (cleanupError) {
        recoveryPath = staging;
        reason += `；暂存清理失败：${cleanupError.message}`;
      }
    }
    const message = `专家上传失败：${reason}`;
    return { ok: false, errorCode: recoveryPath ? "recovery-failed" : error.errorCode ?? "import-failed",
      message, error: message, ...(recoveryPath ? { recoveryPath } : {}) };
  }
}
