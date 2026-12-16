export const MOBILEWORK_SKILL_CREATOR_SKILL_ID = "mobilework-skill-creator";
export const LEGACY_SKILL_MANAGER_SKILL_ID = "skill-manager";
export const LEGACY_SKILL_CREATOR_SKILL_ID = "skill-creator";
export const LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS = [
  LEGACY_SKILL_MANAGER_SKILL_ID,
  LEGACY_SKILL_CREATOR_SKILL_ID,
];

export function canonicalSkillId(id) {
  const normalized = String(id ?? "").trim();
  return LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS.includes(normalized)
    ? MOBILEWORK_SKILL_CREATOR_SKILL_ID
    : normalized;
}
