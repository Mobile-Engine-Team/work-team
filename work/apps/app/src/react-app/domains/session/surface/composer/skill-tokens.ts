import {
  LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS,
  MOBILEWORK_SKILL_CREATOR_SKILL_ID,
  canonicalSkillId,
} from "../../../shared/skill-id-aliases";

/**
 * 草稿里的技能标记 `[skill name]` —— 技能面板的多选态就是这些标记本身：
 * 勾选=插入标记，取消=删除标记，选中态从草稿反推，
 * 因此手改输入框（删掉某个技能胶囊）也能让面板的勾选保持同步。
 */

const SKILL_TOKEN_PATTERN = /\[skill ([^\]]+)\]/g;
/** 草稿开头连续的 `[skill x] [skill y] ` —— 新勾选的技能插在这一段末尾，保持勾选顺序。 */
const LEADING_SKILL_TOKENS_PATTERN = /^(?:\[skill [^\]]+\]\s*)*/;

export function readSkillTokens(draft: string) {
  return [...draft.matchAll(SKILL_TOKEN_PATTERN)].map((match) => canonicalSkillId(match[1]));
}

export function addSkillToken(draft: string, name: string) {
  const leading = draft.match(LEADING_SKILL_TOKENS_PATTERN)?.[0] ?? "";
  return `${leading}[skill ${canonicalSkillId(name)}] ${draft.slice(leading.length)}`;
}

export function removeSkillToken(draft: string, name: string) {
  const canonical = canonicalSkillId(name);
  const aliases = canonical === MOBILEWORK_SKILL_CREATOR_SKILL_ID
    ? [MOBILEWORK_SKILL_CREATOR_SKILL_ID, ...LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS]
    : [canonical];
  return aliases.reduce((value, alias) => {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return value.replace(new RegExp(`\\[skill ${escaped}\\][ \\t]?`, "g"), "");
  }, draft);
}

/** 把提示词加上一组预选技能标记（首页快捷胶囊等入口用）。 */
export function promptWithSkillTokens(prompt: string, skills?: string[]) {
  if (!skills?.length) return prompt;
  return `${skills.map((name) => `[skill ${canonicalSkillId(name)}]`).join(" ")} ${prompt}`;
}
