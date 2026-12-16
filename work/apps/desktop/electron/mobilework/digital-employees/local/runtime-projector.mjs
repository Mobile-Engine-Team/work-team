// 数智员工资源向 OpenCode 全局运行时的投影模块。
// 负责将解压后的资源包中的 agents、skills、tools 投影到 OpenCode 引擎可识别的全局目录，
// 参考 expert-global-publish.mjs 的 agent/tool 池发布模式与 skill-filesystem.mjs 的技能安装逻辑。

import { existsSync } from "node:fs";
import {cp, mkdir, readFile, readdir, rename, rm, writeFile, stat} from "node:fs/promises";
import path from "node:path";

import { renameWithRetry, removeWithRetry } from "../../skill-filesystem.mjs";
import { digitalEmployeeLogger } from "../logger.mjs";
import { restrictAgentPermissions } from "./agent-permissions.mjs";

const projectorFileOps = { rename, rm };

class ProjectionTransaction {
  constructor() {
    this.backups = [];
    this.committed = false;
    this.rolledBack = false;
  }

  addBackup(originalPath, backupPath) {
    if (backupPath) {
      this.backups.push({ originalPath, backupPath });
    }
  }

  async commit() {
    if (this.rolledBack) return;
    await cleanupBackups(this.backups);
    this.committed = true;
  }

  async rollback() {
    if (this.committed) return;
    await rollbackBackups(this.backups);
    this.rolledBack = true;
  }
}

/**
 * 获取本地时区 24小时制 时间字符串，格式：yyyyMMdd_HHmm
 * @returns {string} 示例：20260916_1030
 */
function getLocalDateTime() {
  const d = new Date();
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0")
  ].join("") + "_" + [
    String(d.getHours()).padStart(2, "0"),
    String(d.getMinutes()).padStart(2, "0")
  ].join("");
}

/**
 * 原子写：先写同目录 .tmp 再 rename，避免引擎读到半截文件。
 * 参考 expert-global-publish.mjs 的 writeFileAtomic 模式。
 */
async function writeFileAtomic(file, content) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, content, "utf8");
    await renameWithRetry(projectorFileOps, tmp, file);
  } catch (error) {
    await removeWithRetry(projectorFileOps, tmp).catch(() => undefined);
    throw error;
  }
}

async function copyDirRecursive(srcDir, destDir) {
  await mkdir(destDir, {recursive: true});
  const entries = await readdir(srcDir, {withFileTypes: true});
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      const content = await readFile(srcPath);
      await writeFileAtomic(destPath, content);
    }
  }
}

async function backupIfExists(filePath) {
  if (!existsSync(filePath)) return null;
  const ext = path.extname(filePath);
  const base = path.basename(filePath, ext);
  const dir = path.dirname(filePath);
  const date = getLocalDateTime();
  let backupPath = path.join(dir, `${base}_${date}${ext}`);
  let counter = 1;
  while (existsSync(backupPath)) {
    backupPath = path.join(dir, `${base}_${date}_${counter}${ext}`);
    counter++;
  }
  await rename(filePath, backupPath);
  return backupPath;
}

/**
 * @param {string} src 源文件路径
 * @param {string} dest 目标文件路径
 */
async function forceRename(src, dest) {
  try {
    await rename(src, dest);
  } catch (err) {
    if (err.code !== 'EPERM') throw err;
    await cp(src, dest, { recursive: true, force: true });
    await stat(dest);
    await rm(src, { recursive: true, force: true });
  }
}

async function backupDirRecursive(destDir) {
  if (!existsSync(destDir)) return null;
  const base = path.basename(destDir);
  const dir = path.dirname(destDir);
  const date = getLocalDateTime();
  let backupPath = path.join(dir, `${base}_${date}`);
  let counter = 1;
  while (existsSync(backupPath)) {
    backupPath = path.join(dir, `${base}_${date}_${counter}`);
    counter++;
  }
  await forceRename(destDir, backupPath);
  digitalEmployeeLogger.info(`备份目录: ${destDir} → ${backupPath}`);
  return backupPath;
}

async function cleanupBackups(backups) {
  const BACKUP_TIMESTAMP_PATTERN = /\d{8}_\d{4}/;
  for (const { originalPath, backupPath } of backups) {
    if (!backupPath || !existsSync(backupPath)) continue;
    // 防护：backupPath 不应与 originalPath 相同
    if (backupPath === originalPath) {
      digitalEmployeeLogger.info(`备份路径与原始路径相同，跳过清理: ${backupPath}`);
      continue;
    }

    // 防护：backupPath 应包含时间戳标记
    if (!BACKUP_TIMESTAMP_PATTERN.test(path.basename(backupPath))) {
      digitalEmployeeLogger.info(`备份路径不包含时间戳，跳过清理: ${backupPath}`);
      continue;
    }
    try {
      const s = await stat(backupPath);
      await rm(backupPath, { recursive: s.isDirectory(), force: true });
      digitalEmployeeLogger.info(`清理备份: ${backupPath}`);
    } catch (error) {
      digitalEmployeeLogger.error(`清理备份失败: ${backupPath}，错误: ${error}`);
    }
  }
}
async function rollbackBackups(backups) {
  for (const { originalPath, backupPath } of backups) {
    if (!backupPath || !existsSync(backupPath)) continue;
    try {
      if (existsSync(originalPath)) {
        const s = await stat(originalPath);
        await rm(originalPath, { recursive: s.isDirectory(), force: true });
        digitalEmployeeLogger.info(`删除已存在的原路径: ${originalPath}`);
      }
      await forceRename(backupPath, originalPath);
      digitalEmployeeLogger.info(`回退备份: ${backupPath} → ${originalPath}`);
    } catch (error) {
      digitalEmployeeLogger.error(`回退备份失败: ${backupPath} → ${originalPath}，错误: ${error}`);
    }
  }
}

// ── Agent 投影 ──

/**
 * 扫描资源包中 .opencode/agents/ 目录下的所有 agent markdown 文件。
 * @param {string} extractedDir
 * @returns {Promise<Array<{ fileName: string, sourcePath: string }>>}
 */
async function scanPackageAgents(extractedDir) {
  const agentsDir = path.join(extractedDir, ".opencode", "agents");
  try {
    const entries = await readdir(agentsDir, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && e.name.endsWith(".md"))
      .map((e) => ({
        fileName: e.name,
        sourcePath: path.join(agentsDir, e.name),
      }));
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

/**
 * 将资源包中的 agent markdown 文件投影到 OpenCode 全局 agents 池。
 * 参考 expert-global-publish.mjs 的 publishPackageAgents 模式。
 *
 * @param {string} extractedDir 解压后的资源包根目录
 * @param {string} agentInstallDir 数智员工的 agents 安装目录
 * @param {ProjectionTransaction} tx 投影事务
 * @returns {Promise<Array<{ fileName: string }>>}
 */
export async function projectAgents(extractedDir, agentInstallDir, tx) {
  const agentFiles = await scanPackageAgents(extractedDir);
  if (agentFiles.length === 0) {
    digitalEmployeeLogger.info("资源包中无 agent 文件，跳过 agent 投影");
    return [];
  }

  // 全部文件先校验，避免后续 Agent 的坏配置留下部分发布产物。
  const prepared = await Promise.all(agentFiles.map(async (file) => ({
    ...file,
    content: restrictAgentPermissions(await readFile(file.sourcePath, "utf8")),
  })));
  const results = [];
  for (const { fileName, sourcePath, content } of prepared) {

    digitalEmployeeLogger.info(`投影 agent，源: ${sourcePath}，目标: ${agentInstallDir}`);

    const agentInstallFilePath = path.join(agentInstallDir, fileName);
    const backupPath = await backupIfExists(agentInstallFilePath);
    tx.addBackup(agentInstallFilePath, backupPath);

    await writeFileAtomic(agentInstallFilePath, content);

    results.push({ fileName });
  }

  digitalEmployeeLogger.info(`Agent 投影完成，共 ${results.length} 个`);
  return results;
}

// ── Skill 投影 ──

/**
 * 扫描资源包中 .opencode/skills/ 目录下的所有技能子目录。
 * @param {string} extractedDir
 * @returns {Promise<Array<{ skillName: string, sourcePath: string }>>}
 */
async function scanPackageSkills(extractedDir) {
  const skillsDir = path.join(extractedDir, ".opencode", "skills");
  try {
    const entries = await readdir(skillsDir, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory())
      .map((e) => ({
        skillName: e.name,
        sourcePath: path.join(skillsDir, e.name),
      }));
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

/**
 * 将资源包中的技能目录投影到共享技能目录。
 * 参考 skill-filesystem.mjs 的 installSkillDirectory 安装逻辑。
 *
 * @param {string} extractedDir 解压后的资源包根目录
 * @param {string} skillInstallDir 数智员工的 skills 安装目录
 * @param {ProjectionTransaction} tx 投影事务
 * @returns {Promise<Array<{ skillName: string }>>}
 */
export async function projectSkills(extractedDir, skillInstallDir, tx) {
  const skillDirs = await scanPackageSkills(extractedDir);
  if (skillDirs.length === 0) {
    digitalEmployeeLogger.info("资源包中无技能目录，跳过 skill 投影");
    return [];
  }

  const results = [];
  for (const { skillName, sourcePath } of skillDirs) {
    const targetPath = path.join(skillInstallDir, skillName);
    digitalEmployeeLogger.info(`投影 skill: ${skillName}，源: ${sourcePath}，目标: ${targetPath}`);

    // ① 备份（记录到事务）
    const backupPath = await backupDirRecursive(targetPath);
    tx.addBackup(targetPath, backupPath);

    await copyDirRecursive(sourcePath, targetPath);

    results.push({ skillName });
  }

  digitalEmployeeLogger.info(`Skill 投影完成，共 ${results.length} 个`);
  return results;
}
// ── 主编排 ──

/**
 * 将解压后的数智员工资源包投影到 OpenCode 全局运行时。
 * 依次执行：agents 投影 → skills 投影 → tools 投影。
 *
 * @param {string} extractedDir 解压后的资源包根目录
 * @param {string} agentInstallDir 数智员工的 agents 安装目录
 * @param {string} skillInstallDir 数智员工的 skills 安装目录
 * @param {boolean} isUpdate 是否为升级安装，默认 false
 * @returns {Promise<{ agentsFileList: string, skillsFileList: string }>}
 */
export async function projectDigitalEmployeeAssets(extractedDir,agentInstallDir,skillInstallDir, isUpdate = false) {
  digitalEmployeeLogger.info(`开始投影数智员工资源，提取包目录: ${extractedDir}`);
  digitalEmployeeLogger.info(`agents 安装目录: ${agentInstallDir}`);
  digitalEmployeeLogger.info(`skills 安装目录: ${skillInstallDir}`);

  const tx = new ProjectionTransaction();

  try {
    const agentsFileList = (
      await projectAgents(extractedDir, agentInstallDir, tx)
    ).map(a => a.fileName).join(",");

    const skillsFileList = (
      await projectSkills(extractedDir, skillInstallDir, tx)
    ).map(a => a.skillName).join(",");

    // 全部成功 → 提交事务（清理备份）
    if (isUpdate) {
      await tx.commit();
    }

    digitalEmployeeLogger.info(
      `数智员工资源投影完成，agents: ${agentsFileList}，skills: ${skillsFileList}`
    );

    return {
      agentsFileList: agentsFileList,
      skillsFileList: skillsFileList,
    };
  } catch (error) {
    // 任一环节失败 → 回滚事务（恢复备份）
    digitalEmployeeLogger.error(`投影失败，开始回滚: ${error}`);
    await tx.rollback();
    throw error;
  }
}

/**
 * 清理数智员工的投影文件和投影目录。
 * 根据 agentsFileList 删除 agentInstallDir 下的投影文件，
 * 根据 skillsFileList 删除 skillInstallDir 下的投影目录。
 *
 * @param {string} agentsFileList 逗号分隔的 agent 文件名列表
 * @param {string} skillsFileList 逗号分隔的 skill 目录名列表
 * @param {string} agentInstallDir agent 投影安装目录
 * @param {string} skillInstallDir skill 投影安装目录
 * @returns {Promise<void>}
 */
export async function removeDigitalEmployeeAssets(agentsFileList, skillsFileList, agentInstallDir, skillInstallDir) {
  if (agentsFileList !== "") {
    const agentFileNames = agentsFileList.split(",").filter(Boolean);
    for (const fileName of agentFileNames) {
      const filePath = path.join(agentInstallDir, fileName);
      if (existsSync(filePath)) {
        await rm(filePath, { force: true });
        digitalEmployeeLogger.info(`删除投影文件: ${filePath}`);
      }
    }
  }
  if (skillsFileList !== "") {
    const skillNames = skillsFileList.split(",").filter(Boolean);
    for (const skillName of skillNames) {
      const skillDir = path.join(skillInstallDir, skillName);
      if (existsSync(skillDir)) {
        await rm(skillDir, { recursive: true, force: true });
        digitalEmployeeLogger.info(`删除投影目录: ${skillDir}`);
      }
    }
  }
  digitalEmployeeLogger.info(`投影清理完成，agents: ${agentsFileList || ""}，skills: ${skillsFileList || ""}`);
}
