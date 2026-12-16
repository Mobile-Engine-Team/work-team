import { LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS } from "./skill-id-aliases";

/** Runtime-only compatibility packages hidden from user-managed skill surfaces. */
export const INTERNAL_RUNTIME_SKILL_IDS: ReadonlySet<string> = new Set(
  LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS,
);

/**
 * 内置必装系统技能：始终强制启用，用户不可禁用。
 * 对齐 desktop 侧 `REQUIRED_SYSTEM_SKILL_IDS` 的语义——这类技能由安装包分发，
 * 首次启动自动安装，reconcile 时无论 registry 状态如何都强制 `enabled: true`，
 * 保证 agent 始终能调用。卸载后重启也会自动恢复可用。
 */
export const REQUIRED_SYSTEM_SKILL_IDS: ReadonlySet<string> = new Set(["mindmap", "cmit-browser","cmjt-desktop-auto"]);

export type InternalRuntimeSkillDescriptor = {
  id?: string;
  name?: string;
  internal?: boolean;
};

export function isInternalRuntimeSkillId(id: string): boolean {
  return INTERNAL_RUNTIME_SKILL_IDS.has(id.trim());
}

/** 是否为内置必装系统技能（reconcile 时强制 enabled）。 */
export function isRequiredSystemSkillId(id: string): boolean {
  return REQUIRED_SYSTEM_SKILL_IDS.has(id.trim());
}

export function isInternalRuntimeSkill(skill: InternalRuntimeSkillDescriptor): boolean {
  const id = skill.id?.trim() || skill.name?.trim() || "";
  return skill.internal === true || isInternalRuntimeSkillId(id);
}

export function userManageableSkills<T extends InternalRuntimeSkillDescriptor>(skills: readonly T[]): T[] {
  return skills.filter((skill) => !isInternalRuntimeSkill(skill));
}
