// 数智员工应用层的能力聚合服务。
// 组合 platform DTO、local/domain 与前端 Transport Result，编排市场、订阅、本地状态、
// 安装、更新、修复和卸载用例，并在安装和更新前实时确认账号授权及包元数据。

import {
  deleteDigitalEmployee,
  downloadAgent,
  getAgentDownloadInfo,
} from "./platform/caller.mjs";
import {
  success as createDigitalEmployeeIpcSuccess,
} from "./transport-contract.mjs";
import { createDigitalEmployeeStore } from "./local/store.mjs";
import { digitalEmployeeLogger, inspectLogValue } from "./logger.mjs";
import { DigitalEmployeeError } from "./errors.mjs";
import {installAgent, uninstallAgent} from "./local/installer.mjs";
import { InstallationStatus } from "./local/domain.mjs";

/** @typedef {{ send: (channel: string, payload: unknown) => void, isDestroyed?: () => boolean }} DigitalEmployeeProgressSender */
/**
 * 创建本次召唤的下载进度发送器。
 * sender 只用于主进程向发起请求的渲染窗口发事件，不继续传入 platform caller。
 *
 * @param {string} requestId 本次召唤请求的唯一标识。
 * @param {DigitalEmployeeProgressSender | null} sender 发起 IPC 请求的 Electron WebContents。
 * @returns {((progress: number) => void) | undefined} 可传给 caller 的进度回调；参数无效时不启用进度通知。
 */
export function assetsDownloadProgress(requestId, sender) {
  if (
    typeof requestId !== "string"
    || !requestId.trim()
    || typeof sender?.send !== "function"
  ) return undefined;

  const id = requestId.trim();
  return (progress) => {
    // 页面关闭后停止通知；文件下载本身仍由 caller 按原流程完成。
    try {
      if (typeof sender.isDestroyed === "function" && sender.isDestroyed()) return;
      sender.send("digitalEmployee:summon-progress", { requestId: id, progress });
    } catch (error) {
      digitalEmployeeLogger.warn("数智员工进度通知失败", error);
    }
  };
}

/**
 * 根据 agentId 从外部开发空间平台拉取数智员工信息和版本信息，
 * 映射为 transport-contract 实体类后存入本地 SQLite。
 *
 * @param {string} agentId 数智员工业务主键。
 * @param {string} requestId 请求ID。
 * @param {DigitalEmployeeProgressSender | null} sender 发起 IPC 请求的 Electron WebContents。
 * @returns {Promise<import("./transport-contract.mjs").DigitalEmployeeIpcResponse<{
 *   message: string,
 * }>>}
 */
export async function syncByAgentId(agentId, requestId, sender = null) {
  if (!agentId || typeof agentId !== "string" || !agentId.trim()) {
    throw new DigitalEmployeeError("agentId不能为空");
  }

  digitalEmployeeLogger.info(`开始召唤数智员工数据，agentId: ${agentId}`);

  const employeeStore = createDigitalEmployeeStore();
  try {
    const existingAgentResult = employeeStore.getAgentResult(agentId);
    // service 负责把 Electron sender 适配成普通回调，platform 层只感知下载进度数值。
    const onProgress = assetsDownloadProgress(requestId, sender);
    const downloadInfo = await getAgentDownloadInfo({ agentId });
    let isUpdate = false;
    if (existingAgentResult) {
      isUpdate = true;
      const installedVersion = employeeStore.getAgentVersionResult(agentId);
      if (
        existingAgentResult.version === downloadInfo.version
        && installedVersion?.version === downloadInfo.version
        && installedVersion.status === InstallationStatus.INSTALLED
      ) {
        digitalEmployeeLogger.info(
          `数智员工已是最新版本，跳过召唤，agentId: ${agentId}，version: ${downloadInfo.version}`,
        );
        return createDigitalEmployeeIpcSuccess({ message: "数智员工已是最新版本，召唤成功" });
      }
    }
    digitalEmployeeLogger.info(
      existingAgentResult
        ? `数智员工本地安装未满足复用条件，开始召唤，agentId: ${agentId}，本地版本: ${existingAgentResult.version}，云端版本: ${downloadInfo.version}`
        : `开始召唤数智员工数据，agentId: ${agentId}`,
    );
    const employee = await downloadAgent(downloadInfo, { onProgress });
    const agentVersionResultSchema = await installAgent(employee.agentSlug, employee.filePath, isUpdate);
    if (agentVersionResultSchema.status !== InstallationStatus.INSTALLED) {
      throw new DigitalEmployeeError(`数智员工安装失败: ${employee.agentSlug}`);
    }
    agentVersionResultSchema.agentId = agentId;
    agentVersionResultSchema.version = employee.version;

    digitalEmployeeLogger.info(
      `平台数据召唤完成，agentId: ${agentId}，版本信息: ${employee.version}`,
    );
    employeeStore.upsertAgentResult(employee);
    employeeStore.upsertAgentVersionResult(agentVersionResultSchema);

    digitalEmployeeLogger.info(
      `数智员工数据召唤完成并已写入本地数据库，agentId: ${agentId}，employee: ${inspectLogValue(employee)}`,
    );
    onProgress?.(100);
    return createDigitalEmployeeIpcSuccess({ message: "数智员工数据召唤完成并已写入本地数据库" });
  } finally {
    employeeStore.close();
  }
}

/**
 * 卸载数智员工。
 * 流程：查询数据库 → 删除投影文件和投影目录 → 删除本地资源包 → 清理数据库记录 → 调用平台删除接口。
 *
 * @param {string} agentId 数智员工业务主键。
 * @returns {Promise<import("./transport-contract.mjs").DigitalEmployeeIpcResponse<{ agentId: string }>>}
 */
export async function deleteAgent(agentId) {
  if (!agentId || typeof agentId !== "string" || !agentId.trim()) {
    throw new DigitalEmployeeError("agentId不能为空");
  }
  // 删除接口要求 agentId 为整数
  const agentIdInt = Number.parseInt(agentId, 10);
  if (Number.isNaN(agentIdInt)) {
    throw new DigitalEmployeeError(`agentId 必须为有效的整数: ${agentId}`);
  }
  await deleteDigitalEmployee({ agentId: agentIdInt });
  digitalEmployeeLogger.info(`开始卸载数智员工，agentId: ${agentId}`);
  const employeeStore = createDigitalEmployeeStore();
  try {
    const agentResult = employeeStore.getAgentResult(agentId);
    if (!agentResult) {
      digitalEmployeeLogger.info(`数智员工不存在，agentId: ${agentId}`);
      return createDigitalEmployeeIpcSuccess({ agentId });
    }
    const { agentSlug } = agentResult;
    let agentVersionResult = employeeStore.getAgentVersionResult(agentId);
    if (!agentVersionResult) {
      digitalEmployeeLogger.info(`数智员工版本不存在，agentId: ${agentId}`);
    }
    const agentsFileList = agentVersionResult?.agentsFileList || "";
    const skillsFileList = agentVersionResult?.skillsFileList || "";
    await uninstallAgent(agentSlug, agentsFileList, skillsFileList);
  } catch (error) {
    digitalEmployeeLogger.error(`数智员工卸载失败，agentId: ${agentId}，错误信息: ${error}`);
  }
  employeeStore.deleteAgentResult(agentId);
  employeeStore.deleteAgentVersionResult(agentId);
  employeeStore.close();
  digitalEmployeeLogger.info(`平台删除接口调用完成，agentId: ${agentId}`);
  return createDigitalEmployeeIpcSuccess({ agentId });
}
