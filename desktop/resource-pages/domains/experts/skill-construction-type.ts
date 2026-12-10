/** 技能市场 constructionType：总部统建 / 省专公司 / 外部生态。 */

export const SKILL_CONSTRUCTION_TYPES = ["headquarters", "provincial", "external"] as const;

export type SkillConstructionType = (typeof SKILL_CONSTRUCTION_TYPES)[number];

const LABEL_TO_TYPE: Record<string, SkillConstructionType> = {
  总部统建: "headquarters",
  省专公司: "provincial",
  外部生态: "external",
};

export function resolveSkillConstructionType(value: string | undefined): SkillConstructionType | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  if (lower === "headquarters" || lower === "provincial" || lower === "external") return lower;
  return LABEL_TO_TYPE[raw];
}

export const SKILL_CONSTRUCTION_TYPE_I18N: Record<SkillConstructionType, string> = {
  headquarters: "skills.construction.headquarters",
  provincial: "skills.construction.provincial",
  external: "skills.construction.external",
};

/** 卡片上的建设类型标签：浅色 Gray9，深色 #494F5B，字色 Gray3。 */
const CONSTRUCTION_TYPE_TAG_CLASS = "bg-[var(--mw-construction-tag-bg)] text-[var(--mw-gray-3)]";

export const SKILL_CONSTRUCTION_TYPE_CLASS: Record<SkillConstructionType, string> = {
  headquarters: CONSTRUCTION_TYPE_TAG_CLASS,
  provincial: CONSTRUCTION_TYPE_TAG_CLASS,
  external: CONSTRUCTION_TYPE_TAG_CLASS,
};
