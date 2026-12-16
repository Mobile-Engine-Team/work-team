export const EXPERT_MANAGER_SKILL_ID = "mobilework-expert-manager";
/** 内置产品知识百科（#765 引入）：必装但不参与云更新通道（见下）。 */
export const KNOWLEDGE_SYSTEM_SKILL_ID = "mobilework-knowledge";
export const RESERVED_SYSTEM_SKILL_IDS = Object.freeze([EXPERT_MANAGER_SKILL_ID]);
// 「客户端运行必需」的系统技能：启动期由 ensureRequiredSystemSkills
// (system-skill-startup.mjs) 保证安装，渲染层对用户管理界面隐藏。
// mobilework-knowledge 是内置产品知识百科（#765 引入），作为 internal
// 系统技能随包发布，不进 p0-allowlist.json 的公开技能列表。
// mindmap（脑图生成）作为必装系统技能随包自动安装，用户无需手动点装。
// cmit-browser 为内置浏览器自动化技能，随包安装并保持启用。
// cmjt-desktop-auto 为桌面自动化技能，随包安装并保持启用。
export const REQUIRED_SYSTEM_SKILL_IDS = Object.freeze([
  KNOWLEDGE_SYSTEM_SKILL_ID,
  "mindmap",
  "cmit-browser",
  "cmjt-desktop-auto",
]);

// ---- 系统技能云更新通道（docs/designs/required-system-skill-cloud-update.md）------
//
// 三组通道的成员判定归渲染层所有（本模块不再提供清单，避免出现没有消费者的
// 第二来源）；三组都 fail-open，assetId 未登记时天然 inert（空 assetId 不触发
// 任何网络/安装）：
// - 组 A：KNOWLEDGE_SYSTEM_SKILL_ID（内置知识百科），纯随包，不参与云更新。
// - 组 B：使用入口即时比对、命中即安装（渲染层 system-skill-usage-update.ts）。
// - 组 C：启动/后台对账 + engineStart 前幂等应用（渲染层
//   required-system-skill-update.ts 从 preset manifest 的
//   `internal && requiredAtStartup` 派生），不在运行中重写被监听的技能目录。
export const INTERNAL_SYSTEM_SKILL_MUTATION_ERROR = "MobileWork 保留技能 ID 不能通过普通写入覆盖。";

export function isInternalSystemSkillId(id) {
  return RESERVED_SYSTEM_SKILL_IDS.includes(String(id ?? "").trim());
}

/** @returns {{ ok: false, error: string } | null} */
export function internalSystemSkillMutationDenied(id) {
  return isInternalSystemSkillId(id)
    ? { ok: false, error: INTERNAL_SYSTEM_SKILL_MUTATION_ERROR }
    : null;
}
