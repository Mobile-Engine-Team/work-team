import { MOBILEWORK_EXPERT_MANAGER_SKILL_ID } from "../experts/expert-manager-handoff";
import { canonicalSkillId, MOBILEWORK_SKILL_CREATOR_SKILL_ID } from "./skill-id-aliases";
import { EXPERT_ORIGIN, USER_IMPORT_ORIGIN } from "./skill-origin-marking";

/**
 * 「已安装技能」口径的排除谓词（唯一权威来源）：技能市场「已安装技能」页签与首页
 * 任务输入框的技能选择面板共用同一份判据，避免两处各写一份而随需求演进而漂移。
 *
 * 判据一律走「排除法」：不拿 custom.origin / assetId 这类后补标记做正判——存量
 * 技能没有这些标记，用它当分类依据会把存量技能错分（见 builtin-presets.ts 中
 * SkillPreset.origin 的注释）。后补标记只作补充排除依据：命中专家来源标记即按
 * 随包技能隐藏；随包技能是否算用户主动新增见 isBundledSkillUserAdded。
 */

/** 按需核心技能：只服务创建/管理流程，不单独出卡（也不进选择器的用户技能档）。 */
const ON_DEMAND_CORE_SKILL_IDS = new Set([
  MOBILEWORK_EXPERT_MANAGER_SKILL_ID,
  MOBILEWORK_SKILL_CREATOR_SKILL_ID,
]);

export function isOnDemandCoreSkillId(id: string): boolean {
  return ON_DEMAND_CORE_SKILL_IDS.has(canonicalSkillId(id));
}

/** registry 条目中本谓词需要的字段（结构类型，兼容各域的 SkillOverrides 定义）。 */
type SkillVisibilityOverride = {
  installFailed?: boolean;
  custom?: { origin?: string; assetId?: string };
};

export type HiddenInstalledSkillIds = {
  /** manifest 预设技能 id（canonical），命中且非用户主动新增时排除。 */
  presetSkillIds?: ReadonlySet<string>;
  /** 内置专家/专家团携带的技能引用（canonical id），命中且非用户主动安装时排除。 */
  bundledExpertSkillIds?: ReadonlySet<string>;
};

/** 随包技能是否算「用户主动新增」：用户导入(user_import) 或 商城安装(带 assetId) 视为主动安装。 */
function isBundledSkillUserAdded(custom: SkillVisibilityOverride["custom"]): boolean {
  return custom?.origin === USER_IMPORT_ORIGIN || Boolean(custom?.assetId);
}

/** 「已安装技能」列表的排除规则:
 * - 按需核心技能(expert-manager / skill-creator)只服务创建/管理流程,不单独出卡;
 * - manifest 预设技能(系统必需 requiredAtStartup 与预置可选 packaged)默认隐藏:
 *   由启动/召唤自动安装维护;但用户主动导入或从市场安装的同名技能仍正常展示,
 *   判据见 isBundledSkillUserAdded(SKL-38 承诺用户主动新增的仍展示);
 * - 来源标记为专家的技能按随包技能处理,一律隐藏:不依赖随包清单是否覆盖到
 *   (三源清单可能漏掉已卸载/换版的包);
 * - 内置专家/专家团包携带的技能随包安装维护,不单独出卡;只有用户主动新增的同名技能
 *   正常展示,判据见 isBundledSkillUserAdded;
 * - installFailed 保留失败状态用于市场重试。 */
export function filterInstalledTabSkills<T extends { id: string }>(
  skills: readonly T[],
  overrides: Readonly<Record<string, SkillVisibilityOverride | undefined>> = {},
  hidden: HiddenInstalledSkillIds = {},
): T[] {
  const { presetSkillIds, bundledExpertSkillIds } = hidden;
  return skills.filter((skill) => {
    if (isOnDemandCoreSkillId(skill.id)) return false;
    const custom = overrides[skill.id]?.custom;
    // 预设技能默认隐藏；用户主动导入/市场安装的同名技能仍展示（SKL-38）。
    if (presetSkillIds?.has(canonicalSkillId(skill.id)) && !isBundledSkillUserAdded(custom)) {
      return false;
    }
    // 后补的来源打标与既有判据并存：命中专家来源标记即隐藏，市场安装仍按原判据展示。
    if (custom?.origin === EXPERT_ORIGIN) return false;
    if (bundledExpertSkillIds?.has(canonicalSkillId(skill.id)) && !isBundledSkillUserAdded(custom)) {
      return false;
    }
    return overrides[skill.id]?.installFailed !== true;
  });
}
