// 数智员工本地管理的编排入口。
// 协调下载、解压、OpenCode 投影、安装记录的全流程。

import {mkdir, rm} from "node:fs/promises";
import { extractPackage } from "./package-processor.mjs";
import { projectDigitalEmployeeAssets, removeDigitalEmployeeAssets } from "./runtime-projector.mjs";
import {
  getEmployeeInstallDir,
  getEmployeeUninstallDir,
  getMobileworkAgentInstallDir,
  getMobileworkSkillInstallDir,
  InstallationStatus,
} from "./domain.mjs";
import { agentVersionResultSchema } from "../platform/dto.mjs";
import { digitalEmployeeLogger, inspectLogValue } from "../logger.mjs";
import { DigitalEmployeeError } from "../errors.mjs";
import {existsSync} from "node:fs";
import path from "node:path";

/**
 * 安装数智员工到本地。
 * 流程：创建安装agentVersionResultSchema记录 → 下载资源包 → 解压 → 投影到 OpenCode → 记录安装。
 *
 * @param {string} agentSlug 数智员工的唯一标识符，用于在本地存储中定位
 * @param {string} filePath 数智员工资源包的本地路径
 * @param {boolean} isUpdate 是否为升级安装，默认 false
 * @returns {Promise<import("zod").output<typeof agentVersionResultSchema>>}
 */
export async function installAgent(agentSlug, filePath, isUpdate = false) {
  if (!agentSlug || !filePath) {
    throw new DigitalEmployeeError("agentSlug 和 filePath不能为空");
  }
  const employeeInstallDir = getEmployeeInstallDir();
  const agentInstallDir = getMobileworkAgentInstallDir();
  const skillInstallDir = getMobileworkSkillInstallDir();
  digitalEmployeeLogger.info(
    `开始安装数智员工，agentSlug: ${agentSlug}，安装目录: ${employeeInstallDir}`,
  );
  try {
    await mkdir(employeeInstallDir, { recursive: true });
    // 解压资源包到指定目录
    await extractPackage(filePath, employeeInstallDir);
    digitalEmployeeLogger.info(`资源包解压完成，开始投影到 OpenCode 全局运行时`);
    const projectionInfo = await projectDigitalEmployeeAssets(path.join(employeeInstallDir, agentSlug), agentInstallDir, skillInstallDir, isUpdate);
    digitalEmployeeLogger.info(
      `数智员工安装完成，agentSlug: ${agentSlug}，路径: ${employeeInstallDir}，投影信息: ${inspectLogValue(projectionInfo)}`,
    );
    await rm(path.join(filePath), { recursive: true, force: true });
    // 记录安装成功（含投影信息）
    return agentVersionResultSchema.parse({
        agentId: '',
        version: '',
        agentsFileList: projectionInfo.agentsFileList,
        skillsFileList: projectionInfo.skillsFileList,
        installTime: String(Date.now()),
        status: InstallationStatus.INSTALLED
    });
  } catch (error) {
    digitalEmployeeLogger.error(
      `数智员工安装失败，agentSlug: ${agentSlug}`,
      error,
    );
    throw new DigitalEmployeeError(`数智员工安装失败: ${agentSlug}`, { cause: error });
  }
}

/**
 * 卸载数智员工本地资源。
 * 流程：清理投影文件和投影目录 → 删除本地资源包目录。
 *
 * @param {string} agentSlug 数智员工的 slug 名称
 * @param {string} agentsFileList 逗号分隔的 agent 文件名列表
 * @param {string} skillsFileList 逗号分隔的 skill 目录名列表
 * @returns {Promise<void>}
 */
export async function uninstallAgent(agentSlug, agentsFileList, skillsFileList) {
  if (!agentSlug) {
    throw new DigitalEmployeeError("agentSlug 不能为空");
  }
  const agentInstallDir = getMobileworkAgentInstallDir();
  const skillInstallDir = getMobileworkSkillInstallDir();
  const employeeInstallDir = getEmployeeUninstallDir(agentSlug);
  digitalEmployeeLogger.info(`开始卸载数智员工本地资源，agentSlug: ${agentSlug}`);
  await removeDigitalEmployeeAssets(agentsFileList, skillsFileList, agentInstallDir, skillInstallDir);
  if (existsSync(employeeInstallDir)) {
    await rm(employeeInstallDir, { recursive: true, force: true });
    digitalEmployeeLogger.info(`删除本地资源包: ${employeeInstallDir}`);
  }
  digitalEmployeeLogger.info(`数智员工本地资源卸载完成，agentSlug: ${agentSlug}`);
}
