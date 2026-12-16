/**
 * 「未生效 = 不可选择」的统一约定。
 *
 * 未生效的配置项（技能 / 专家 / MCP 工具…）在引擎里还不存在、或者还是旧版本：把它选进
 * 任务里只会得到一个发不出去的引用 —— 发送门禁会拦下引用了未生效技能的消息，用户却
 * 不知道为什么。所以所有选择入口统一成同一口径：
 *
 * - 未生效项**不能被新选中**（列表行仍显示「未生效」徽标 + hover「立即生效」）；
 * - **已经选中的允许取消**选中：否则用户会被自己操作前留下的旧选择困住，只能先去改配置；
 * - 视觉统一（`PENDING_ITEM_BLOCKED_CLASS`：禁用光标 + 降透明度），避免每个入口各写一套。
 *
 * 判据由调用方给出：技能用服务端 `pendingSkillIds`（`skill-application-query.ts`），
 * 其它配置项用 `pending-config-items-store` 的按项标记；本模块不自行判断是否生效。
 */

/** 未生效项在选择入口上的统一禁用态（禁用光标 + 降透明度）。 */
export const PENDING_ITEM_BLOCKED_CLASS = "cursor-not-allowed opacity-55";

/**
 * 本次点击是否应被忽略：未生效且当前**未**选中。
 * 已选中时返回 false —— 允许取消选择（见模块注释）。
 */
export function isPendingSelectionBlocked(pending: boolean, selected: boolean): boolean {
  return pending && !selected;
}
