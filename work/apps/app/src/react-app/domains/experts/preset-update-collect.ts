/**
 * 内置 preset 动态更新——收集本次发送引用的内置资源（PRD §2 步骤①）。
 *
 * 来源两路：
 * - 专家/专家团：pending preset（未消费时）或 draft lead（eager 预置消费
 *   pending 后，ActiveLeadAgent.assetId/version 是内置 preset 召唤点写入的
 *   身份快照；云目录/我的专家召唤不写这两个字段，天然不参与）；
 * - 技能：草稿文本的 `[skill x]` 标记（readSkillTokens），按 preset manifest
 *   的 version + 环境映射的 assetId 解析（缺一即跳过，fail-open）。
 *
 * 只产出「assetId + manifest 版本」齐备的条目——无 assetId 的资源不进
 * checkPresetUpdates（零网络、零比对，走内置包，PRD §3.5 短路）。
 */

import type { ActiveLeadAgent, PendingExpert } from "./expert-handoff";
import type { PresetUpdateCheckAsset } from "../shared/preset-update-check";
import { readSkillTokens } from "../session/surface/composer/skill-tokens";

/** 收集产物：PresetUpdateCheckAsset + 技能条目的 preset id（执行器安装兜底用）。 */
export type CollectedPresetAsset = PresetUpdateCheckAsset & { skillId?: string };

export type PresetUpdateCollectInput = {
  /** 发送草稿文本（技能以 `[skill x]` 标记内嵌）。 */
  draftText: string;
};

export type PresetUpdateCollectDeps = {
  peekPending: () => PendingExpert | null;
  readDraftLead: () => ActiveLeadAgent | null;
  /** 内置技能清单（presets:list 的 skills，含 manifest version）。 */
  listPresetSkills: () => Promise<Array<{ id: string; version?: string }>>;
  /** 当前构建环境的 preset id → assetId 映射（presets:assetMapping IPC）。 */
  readAssetMapping: () => Promise<{ environment: string | null; mapping: Record<string, string> }>;
};

function pendingIdentity(pending: PendingExpert | null): CollectedPresetAsset | null {
  if (!pending || pending.videoMode) return null;
  const assetId = pending.assetId?.trim() ?? "";
  const version = pending.version?.trim() ?? "";
  if (!assetId || !version) return null;
  return { assetId, manifestVersion: version };
}

function leadIdentity(lead: ActiveLeadAgent | null): CollectedPresetAsset | null {
  if (!lead) return null;
  const assetId = lead.assetId?.trim() ?? "";
  const version = lead.version?.trim() ?? "";
  if (!assetId || !version) return null;
  return { assetId, manifestVersion: version };
}

export async function collectPresetUpdateAssets(
  input: PresetUpdateCollectInput,
  deps: PresetUpdateCollectDeps,
): Promise<CollectedPresetAsset[]> {
  const assets: CollectedPresetAsset[] = [];

  // 专家/专家团：pending 优先（含最近召唤重选）；eager 已消费时回落 draft lead。
  const pending = pendingIdentity(deps.peekPending());
  if (pending) {
    assets.push(pending);
  } else {
    const lead = leadIdentity(deps.readDraftLead());
    if (lead) assets.push(lead);
  }

  // 技能：草稿技能标记 → manifest version + 环境映射 assetId，齐备才纳入。
  const skillTokens = readSkillTokens(input.draftText);
  if (skillTokens.length > 0) {
    const [skills, mappingResult] = await Promise.all([
      deps.listPresetSkills().catch(() => [] as Array<{ id: string; version?: string }>),
      deps.readAssetMapping().catch(() => ({
        environment: null,
        mapping: {} as Record<string, string>,
      })),
    ]);
    const versionById = new Map(
      skills.flatMap((skill) => {
        const version = skill.version?.trim() ?? "";
        return skill.id && version ? [[skill.id, version] as const] : [];
      }),
    );
    for (const id of new Set(skillTokens)) {
      const assetId = mappingResult.mapping[id]?.trim() ?? "";
      const version = versionById.get(id) ?? "";
      if (assetId && version) assets.push({ assetId, manifestVersion: version, skillId: id });
    }
  }

  return assets;
}
