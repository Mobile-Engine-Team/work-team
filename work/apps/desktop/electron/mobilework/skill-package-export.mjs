/**
 * 将已安装技能目录打包为 zip（发布资产中心）。
 * installSkillZipPackage 的逆过程：主进程读技能目录打包，渲染层只拿 zipBase64，
 * 不接触文件系统、不新增通用目录读取 IPC。
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { zipSync } from "fflate";

/** 与 assets-proxy.mjs 解包时的垃圾条目口径一致，打出去的包不带回垃圾。 */
function shouldSkipEntry(relativeName) {
  return relativeName
    .split("/")
    .some(
      (segment) =>
        segment === "__MACOSX"
        || /^\.DS_Store$/i.test(segment)
        || /^\._/.test(segment),
    );
}

async function collectFiles(rootDir, prefix = "") {
  const entries = await readdir(rootDir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (shouldSkipEntry(relative)) continue;
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(path.join(rootDir, entry.name), relative)));
    } else if (entry.isFile()) {
      files.push(relative);
    }
  }
  return files;
}

/**
 * 打包技能目录为 zip：SKILL.md 位于 zip 根（扁平结构），与资产 zip 安装约定一致
 * （installSkillZipPackage 优先识别根目录 SKILL.md）。
 * @param {string} skillDir 含 SKILL.md 的技能目录
 * @returns {Promise<Uint8Array>} zip 字节
 */
export async function zipSkillDirectory(skillDir) {
  const files = await collectFiles(skillDir);
  if (!files.some((name) => name.toUpperCase() === "SKILL.MD")) {
    throw new Error("技能目录中未找到 SKILL.md");
  }
  /** @type {import("fflate").Zippable} */
  const input = {};
  for (const name of files) {
    input[name] = new Uint8Array(await readFile(path.join(skillDir, ...name.split("/"))));
  }
  return zipSync(input, { level: 6 });
}

/**
 * 计算技能目录内容指纹（整目录 md5）：文件集合与 zipSkillDirectory 同一口径
 * （shouldSkipEntry 排除垃圾条目），字节序排序后按 `relPath\0content\0` 灌入
 * 单个 md5——任何文件增/删/改都会改变指纹，且“指纹不变 ⇒ 发布 zip 内容不变”。
 * @param {string} skillDir 技能目录（允许无 SKILL.md，指纹只反映当前内容状态）
 * @returns {Promise<string>} 32 位 hex 指纹
 */
export async function fingerprintSkillDirectory(skillDir) {
  // 默认 sort() 为 UTF-16 码元字节序，跨机器/跨 locale 确定性（禁用 localeCompare）。
  const files = (await collectFiles(skillDir)).sort();
  const hash = createHash("md5");
  for (const name of files) {
    hash.update(name);
    hash.update("\0");
    hash.update(await readFile(path.join(skillDir, ...name.split("/"))));
    hash.update("\0");
  }
  return hash.digest("hex");
}
