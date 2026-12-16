/**
 * 系统技能云更新通道——组 B 使用入口即时更新（方案 v3）。
 *
 * 组 B = mobilework-expert-manager + mobilework-skill-creator。二者在「使用」入口
 * 触发准备流程；本模块在该入口比对云端 installPackage 版本，命中更新即
 * installSkillFromAssetPackageWithProgress（overwrite:true）装入共享技能目录并推进
 * preset-versions.json 记录，使本次使用拿到云端最新版本。
 *
 * 与组 A/C 的差别：A 随包豁免；C 启动/后台对账只下载进主进程缓存、由 engineStart
 * 前幂等应用；B 由用户「使用」动作即时安装（用户主动触发，允许当场重写并重载）。
 *
 * fail-open：assetId 未登记（空串）/ 取版本失败 / 无更新 / 安装失败，一律返回
 * `{ updated: false }`，调用方照常走内置包准备流程。判定复用 checkPresetUpdates。
 */

import {
  listPresets,
  readPresetAssetMapping,
  readPresetVersionRecords,
  writePresetVersionRecord,
} from "../auth/mobilework-client";
import { resolveAssetInstallPackageVersion } from "../shared/assets-api";
import { installSkillFromAssetPackageWithProgress } from "./install-from-asset-package";
import {
  checkPresetUpdates,
  type PresetVersionRecord,
} from "../shared/preset-update-check";

export type SystemSkillUsageInstallDeps = {
  listSkills: () => Promise<readonly { id: string; version?: string }[]>;
  readAssetMapping: () => Promise<{ environment: string | null; mapping: Record<string, string> }>;
  readRecords: () => Promise<Record<string, PresetVersionRecord>>;
  writeRecord: (assetId: string, record: PresetVersionRecord) => Promise<void>;
  fetchRemoteVersion: (assetId: string) => Promise<string>;
  install: (assetId: string, workspaceRoot: string, skillId: string, version: string) => Promise<unknown>;
};

/**
 * 使用入口的系统技能云更新：命中云端更新即安装并写记录。
 *
 * @returns `{ updated: true }` 表示已用云包覆盖安装；`{ updated: false }` 表示未命中
 *   或无 assetId / 失败（调用方照常走内置包流程）。
 */
export async function installSystemSkillCloudUpdateOnUse(
  skillId: string,
  workspaceRoot: string,
  deps: SystemSkillUsageInstallDeps,
): Promise<{ updated: boolean }> {
  const id = String(skillId ?? "").trim();
  if (!id || !workspaceRoot) return { updated: false };
  try {
    const skills = await deps.listSkills().catch(() => [] as const);
    const manifestVersion = skills.find((skill) => skill.id.trim() === id)?.version?.trim() ?? "";
    if (!manifestVersion) return { updated: false };

    const mapping = await deps.readAssetMapping().catch(() => ({
      environment: null,
      mapping: {} as Record<string, string>,
    }));
    const assetId = mapping.mapping[id]?.trim() ?? "";
    if (!assetId) return { updated: false };

    const check = await checkPresetUpdates({ assets: [{ assetId, manifestVersion }] }, {
      readRecords: deps.readRecords,
      writeRecord: deps.writeRecord,
      fetchRemoteVersion: deps.fetchRemoteVersion,
    }).catch(() => ({ status: "no-update" as const }));
    if (check.status !== "update-available") return { updated: false };

    const update = check.updates[0];
    await deps.install(assetId, workspaceRoot, id, update.latestVersion);
    await deps.writeRecord(assetId, {
      version: update.latestVersion,
      checkedAt: Date.now(),
      failCount: 0,
    }).catch(() => undefined);
    return { updated: true };
  } catch {
    return { updated: false };
  }
}

/**
 * 生产接线：用桌面桥依赖跑一次使用入口云更新。永不抛出。
 */
export function installSystemSkillCloudUpdateOnUseFromBridge(
  skillId: string,
  workspaceRoot: string,
): Promise<{ updated: boolean }> {
  return installSystemSkillCloudUpdateOnUse(skillId, workspaceRoot, {
    listSkills: async () => (await listPresets()).skills,
    readAssetMapping: readPresetAssetMapping,
    readRecords: readPresetVersionRecords,
    writeRecord: async (assetId, record) => {
      await writePresetVersionRecord(assetId, record);
    },
    fetchRemoteVersion: resolveAssetInstallPackageVersion,
    install: (assetId, root, id, version) =>
      installSkillFromAssetPackageWithProgress(assetId, root, { id }, undefined, {
        version,
        overwrite: true,
      }),
  });
}
