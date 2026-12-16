/**
 * 技能元数据校验规则的唯一事实来源。
 *
 * 消费方：
 * - apps/desktop（skill-filesystem.mjs 导入预检）——映射为用户可见的中文原因；
 * - apps/server（validators.ts / skills.ts 列表与 upsert）——映射为 ApiError 契约。
 *
 * 只放规则（常量、正则、违规分类），不放文案：两端消息格式不同（用户可读中文 vs
 * API 英文契约），由各自消费方格式化。改任何一条规则必须同步考虑两端行为。
 */

/** 技能 name 上限（字符）。 */
export const SKILL_NAME_MAX_LENGTH = 64;
/** 技能 description 上限（字符）。 */
export const SKILL_DESCRIPTION_MAX_LENGTH = 1024;
/** 技能 name 规则：kebab-case（小写字母、数字、连字符）。 */
export const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** SKILL.md 顶部的 YAML frontmatter 块（--- 包裹）。 */
export const SKILL_FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/**
 * @typedef {"name-missing"|"name-invalid"|"name-too-long"|"description-missing"|"description-too-long"} SkillMetadataRule
 *
 * @typedef {Object} SkillMetadataViolation
 * @property {SkillMetadataRule} rule
 * @property {string} [value] 违规字段的当前值（仅 name-invalid）
 * @property {number} [actualLength] 违规字段的实际长度（仅 *-too-long）
 */

/**
 * 纯规则判定：返回第一条违规，合规返回 null。
 *
 * name/description 以 YAML 解析后的原始字符串判定——不做 trim：trim 后的串能
 * 过正则而原始串过不了（或反之）会造成两端口径漂移（历史上「桌面放行、服务端
 * 静默丢弃」的一部分根因）。空串/纯空白视为缺失。
 *
 * @param {{ name?: unknown, description?: unknown }} metadata
 * @returns {SkillMetadataViolation | null}
 */
export function checkSkillMetadataViolation(metadata) {
  const name = metadata && typeof metadata.name === "string" ? metadata.name : "";
  const description = metadata && typeof metadata.description === "string" ? metadata.description : "";
  if (!name.trim()) return { rule: "name-missing" };
  if (!SKILL_NAME_PATTERN.test(name)) return { rule: "name-invalid", value: name };
  if (name.length > SKILL_NAME_MAX_LENGTH) {
    return { rule: "name-too-long", actualLength: name.length };
  }
  if (!description.trim()) return { rule: "description-missing" };
  if (description.length > SKILL_DESCRIPTION_MAX_LENGTH) {
    return { rule: "description-too-long", actualLength: description.length };
  }
  return null;
}
