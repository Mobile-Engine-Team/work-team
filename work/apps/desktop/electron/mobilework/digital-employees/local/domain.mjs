// 数智员工本地管理的核心领域模型与纯规则。

import {
  mobileworkExpertsDir,
  mobileworkGlobalAgentsDir,
  mobileworkSkillsDir
} from "@openwork/mobilework-paths";
import os from "node:os";
import path from "node:path";

/** 安装状态枚举 */
export const InstallationStatus = Object.freeze({
  INSTALLED: "installed",
});

/** 数智员工安装根目录名称 */
const INSTALLED_DIR_NAME = "digital-employees";

/**
 * 获取数智员工的安装根目录。
 * @returns {string}
 */
export function getInstallBaseDir() {
  return path.dirname(mobileworkExpertsDir());
}

/**
 * 获取指定 agent 的安装目录。
 * @returns {string}
 */
export function getEmployeeInstallDir() {
  return path.join(getInstallBaseDir(), INSTALLED_DIR_NAME);
}


/**
 * @param {string} agentSlug 数智员工的 slug 名称
 * 获取指定 agent 的卸载根目录。
 * @returns {string}
 */
export function getEmployeeUninstallDir(agentSlug) {
  return path.join(getInstallBaseDir(), INSTALLED_DIR_NAME, agentSlug);
}

/**
 * 获取指定 agent 的安装目录。
 * @returns {string}
 */
export function getMobileworkAgentInstallDir() {
  return mobileworkGlobalAgentsDir();
}

/**
 * 获取指定 agent 的安装目录。
 * @returns {string}
 */
export function getMobileworkSkillInstallDir() {
  return mobileworkSkillsDir();
}



