import type { SkillPreset } from "./builtin-presets";
import { canonicalSkillId } from "./skill-id-aliases";

export type SkillOverrides = Record<string, {
  enabled?: boolean;
  installed?: boolean;
  installFailed?: boolean;
  /** 进入本机时间（epoch ms）：商城安装/上传导入为动作完成时刻；agent 落盘/对话式创建为对账首次发现时刻。供首页技能选择器与已安装技能页签综合排序，不参与分类。 */
  installedAt?: number;
  /** 本地上传导入完成时间（epoch ms）。供首页技能选择器与已安装技能页签综合排序，不参与分类。 */
  uploadedAt?: number;
  /** 最近一次使用（发送引用）时间（epoch ms）。仅供首页技能选择器排序，不参与分类。 */
  lastUsedAt?: number;
  custom?: SkillPreset;
}>;

export function isSkillEnabled(
  skill: { id: string; defaultEnabled?: boolean },
  overrides: SkillOverrides,
): boolean {
  const entry = overrides[skill.id];
  if (entry?.enabled === false) return false;
  if (entry?.enabled === true || entry?.installed) return true;
  return skill.defaultEnabled === true;
}

/** 会话选择器 / 发送门禁：registry 显式 `enabled: false` 才不可调用，缺省视为可调用。 */
export function isSkillInvokeEnabled(skillId: string, overrides: SkillOverrides): boolean {
  const raw = skillId.trim();
  if (!raw) return false;
  const canonical = canonicalSkillId(raw);
  if (overrides[canonical]?.enabled === false) return false;
  if (raw !== canonical && overrides[raw]?.enabled === false) return false;
  return true;
}
