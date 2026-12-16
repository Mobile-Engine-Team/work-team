/**
 * 系统技能云更新通道——组 C 渲染层对账（方案 v3）。
 *
 * 组 C = manifest 标记 `internal && requiredAtStartup` 的必装技能去掉豁免的
 * 知识百科（mobilework-knowledge），即参与「启动对账 + 后台对账」的云更新通道。
 * 与首发浮层前的 preset 更新检查复用同一套判定（checkPresetUpdates + 版本记录
 * preset-versions.json），差别只在执行侧：命中更新时**只下载进主进程缓存并标记
 * 「待应用」**，由主进程在下次 engineStart 前幂等安装，绝不在运行中重写被
 * opencode watcher 监听的共享技能目录（违反「引擎只启动一次」不变量）。
 *
 * 全部 fail-open：assetId 未登记（空串）时 assets 为空 → checkPresetUpdates 零
 * 网络短路；任何异常（清单/映射/检查/下载/标记失败）都不上抛、不阻断调用方。
 *
 * 触发方式：与用户技能对账共用同一生命周期（启动 + 窗口可见 + registry 变更），
 * 见 use-workspace-skill-reconciliation.ts。
 */

import {
  downloadAssetInstallPackage,
  resolveAssetInstallPackageVersion,
} from "../shared/assets-api";
import {
  listPresets,
  markSkillPackagePendingApply,
  readPresetAssetMapping,
  readPresetVersionRecords,
  writePresetVersionRecord,
} from "../auth/mobilework-client";
import {
  checkPresetUpdates,
  type PresetUpdate,
  type PresetUpdateCheckAsset,
  type PresetVersionRecord,
} from "../shared/preset-update-check";
import { MOBILEWORK_KNOWLEDGE_SKILL_ID } from "../shared/skill-id-aliases";

export type RequiredSystemSkillManifestEntry = {
  id: string;
  version?: string;
  internal?: boolean;
  requiredAtStartup?: boolean;
};

/**
 * 从 preset manifest 派生组 C 技能 id：`internal && requiredAtStartup` 的必装
 * 系统技能去掉知识百科。manifest 是 SSOT，不再硬编码 id 清单。
 */
export function deriveRequiredSystemSkillUpdateIds(
  skills: readonly RequiredSystemSkillManifestEntry[],
): string[] {
  return skills
    .filter((skill) => skill.internal === true && skill.requiredAtStartup === true)
    .map((skill) => skill.id.trim())
    .filter((id) => id && id !== MOBILEWORK_KNOWLEDGE_SKILL_ID);
}

export type RequiredSystemSkillUpdateDeps = {
  listSkills: () => Promise<readonly RequiredSystemSkillManifestEntry[]>;
  readAssetMapping: () => Promise<{ environment: string | null; mapping: Record<string, string> }>;
  readRecords: () => Promise<Record<string, PresetVersionRecord>>;
  writeRecord: (assetId: string, record: PresetVersionRecord) => Promise<void>;
  /** 取云端 installPackage.packageVersion（失败返回 ""）。 */
  fetchRemoteVersion: (assetId: string) => Promise<string>;
  /** 把安装包下载进主进程缓存（仅下载，不安装）。 */
  downloadPackage: (assetId: string, version: string) => Promise<unknown>;
  /** 标记「已预下载、待 engineStart 前应用」。 */
  markPendingApply: (input: { skillId: string; assetId: string; version: string }) => Promise<unknown>;
  /** 检查实现（默认 checkPresetUpdates，测试可注入以控制超时/时序）。 */
  checkUpdates?: typeof checkPresetUpdates;
};

export type RequiredSystemSkillUpdateResult = {
  /** 判定需更新的资源（assetId）。 */
  updates: PresetUpdate[];
  /** 成功下载并标记待应用的技能 id。 */
  pending: string[];
  /** 下载或标记失败的技能 id（fail-open，下次对账重试）。 */
  failed: string[];
};

/**
 * 对组 C 系统技能做一次云更新对账：判定命中更新后只下载 + 标记待应用。
 * 任何异常都不上抛（调用方按 fire-and-forget 使用）。
 */
export async function reconcileRequiredSystemSkillUpdates(
  deps: RequiredSystemSkillUpdateDeps,
): Promise<RequiredSystemSkillUpdateResult> {
  const checkUpdates = deps.checkUpdates ?? checkPresetUpdates;

  const skills = await deps.listSkills().catch(() => [] as const);
  const ids = deriveRequiredSystemSkillUpdateIds(skills);
  if (ids.length === 0) return { updates: [], pending: [], failed: [] };

  const mappingResult = await deps.readAssetMapping().catch(() => ({
    environment: null,
    mapping: {} as Record<string, string>,
  }));
  const versionById = new Map(skills.map((skill) => [skill.id.trim(), skill.version?.trim() ?? ""]));

  // 技能 id → assetId；assetId → 技能 id（判定结果按 assetId 回路由技能）。
  const skillIdByAssetId = new Map<string, string>();
  const assets: PresetUpdateCheckAsset[] = [];
  for (const id of ids) {
    const assetId = mappingResult.mapping[id]?.trim() ?? "";
    const version = versionById.get(id) ?? "";
    if (!assetId || !version || skillIdByAssetId.has(assetId)) continue;
    skillIdByAssetId.set(assetId, id);
    assets.push({ assetId, manifestVersion: version });
  }
  if (assets.length === 0) return { updates: [], pending: [], failed: [] };

  const check = await checkUpdates({ assets }, {
    readRecords: deps.readRecords,
    writeRecord: deps.writeRecord,
    fetchRemoteVersion: deps.fetchRemoteVersion,
  }).catch(() => ({ status: "no-update" as const }));
  if (check.status !== "update-available") return { updates: [], pending: [], failed: [] };

  const pending: string[] = [];
  const failed: string[] = [];
  for (const update of check.updates) {
    const skillId = skillIdByAssetId.get(update.assetId);
    if (!skillId) continue;
    try {
      await deps.downloadPackage(update.assetId, update.latestVersion);
      await deps.markPendingApply({
        skillId,
        assetId: update.assetId,
        version: update.latestVersion,
      });
      pending.push(skillId);
    } catch {
      failed.push(skillId);
    }
  }
  return { updates: check.updates, pending, failed };
}

/**
 * 生产接线：用桌面桥依赖跑一次对账。fire-and-forget，永不抛出。
 *
 * 带轻量冷却：对账与用户技能对账共用生命周期（启动 / 窗口可见 / registry 变更），
 * registry 变更可能较频繁；组 C 判定本身无 TTL，用冷却避免每次触发都打一轮云端
 * 详情请求（不新增独立定时器）。同一时刻只允许一次在飞。
 *
 * @returns 对账结果（异常 / 冷却跳过返回空结果），供调用方选择是否使用。
 */
const REQUIRED_SYSTEM_SKILL_UPDATE_COOLDOWN_MS = 30 * 60 * 1000;
const EMPTY_RESULT: RequiredSystemSkillUpdateResult = { updates: [], pending: [], failed: [] };
let lastRunAt = 0;
let inFlight: Promise<RequiredSystemSkillUpdateResult> | null = null;

export function reconcileRequiredSystemSkillUpdatesFromBridge(): Promise<RequiredSystemSkillUpdateResult> {
  if (inFlight) return inFlight;
  if (Date.now() - lastRunAt < REQUIRED_SYSTEM_SKILL_UPDATE_COOLDOWN_MS) {
    return Promise.resolve(EMPTY_RESULT);
  }
  const run = (async () => {
    try {
      return await reconcileRequiredSystemSkillUpdates({
        listSkills: async () => (await listPresets()).skills,
        readAssetMapping: readPresetAssetMapping,
        readRecords: readPresetVersionRecords,
        writeRecord: async (assetId, record) => {
          await writePresetVersionRecord(assetId, record);
        },
        fetchRemoteVersion: resolveAssetInstallPackageVersion,
        downloadPackage: async (assetId, version) => {
          await downloadAssetInstallPackage(assetId, { version });
        },
        markPendingApply: async (input) => {
          await markSkillPackagePendingApply(input);
        },
      });
    } catch {
      return EMPTY_RESULT;
    } finally {
      inFlight = null;
      lastRunAt = Date.now();
    }
  })();
  inFlight = run;
  return run;
}
