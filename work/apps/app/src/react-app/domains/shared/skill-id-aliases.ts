export const MOBILEWORK_SKILL_CREATOR_SKILL_ID = "mobilework-skill-creator";
/** 内置产品知识百科（随包发布的系统必需技能，组 A：不参与云更新通道）。唯一权威常量来源。 */
export const MOBILEWORK_KNOWLEDGE_SKILL_ID = "mobilework-knowledge";
export const LEGACY_SKILL_MANAGER_SKILL_ID = "skill-manager";
export const LEGACY_SKILL_CREATOR_SKILL_ID = "skill-creator";
export const LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS: readonly string[] = [
  LEGACY_SKILL_MANAGER_SKILL_ID,
  LEGACY_SKILL_CREATOR_SKILL_ID,
];

export function canonicalSkillId(id: string): string {
  const normalized = id.trim();
  return LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS.some((legacyId) => legacyId === normalized)
    ? MOBILEWORK_SKILL_CREATOR_SKILL_ID
    : normalized;
}

export function canonicalizeSkillTokens(value: string): string {
  return value.replace(/\[skill ([^\]]+)\]/g, (_token, id: string) => (
    `[skill ${canonicalSkillId(id)}]`
  ));
}
