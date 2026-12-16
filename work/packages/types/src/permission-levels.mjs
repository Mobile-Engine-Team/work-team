/**
 * 权限风险等级与处置矩阵（SRS v1.1 4.1.3 / 4.1.5 的唯一事实源）。
 *
 * 为什么放在这里：等级要同时被渲染层（判定、卡片、留痕）与主进程（审计导出、
 * 一键上报片段）消费，两边各写一份枚举会漂移。
 *
 * 处置语义：
 * - L0 / L1：不弹窗，后台放行一次（`auto`）；区别只在会话流呈现（L0 折叠留痕、
 *   L1 提示条），由渲染层决定，不属于处置矩阵。
 * - L2：普通确认卡（`card`），可「在会话期间允许」同类操作。
 * - L3：高风险强确认卡（`card_high_risk`）。产品 20261027 确认：L3 同样可以选择
 *   「在会话期间允许」；完全访问档下 L2/L3 都不再弹窗（由策略层按档位放行）。
 */

/** 等级由低到高；下标即严格程度。 */
const PERMISSION_LEVELS = Object.freeze(["L0", "L1", "L2", "L3"]);

/**
 * 比较用序号：L0=0 … L3=3。非法值按最高级处理（fail-closed）。
 * @param {string} level
 */
export function permissionLevelRank(level) {
  const index = PERMISSION_LEVELS.indexOf(level);
  return index === -1 ? PERMISSION_LEVELS.length - 1 : index;
}

/**
 * 等级 → 系统处置。
 * @param {string} level
 * @returns {"auto" | "card" | "card_high_risk"}
 */
export function permissionLevelDisposition(level) {
  if (level === "L0" || level === "L1") return "auto";
  if (level === "L2") return "card";
  return "card_high_risk";
}

/**
 * 会话级授权对 L2/L3 开放（产品 20261027 确认红线也保留该功能）。
 * L0/L1 本来就不弹窗，不需要授权。
 * @param {string} level
 */
export function isSessionGrantableLevel(level) {
  return level === "L2" || level === "L3";
}

/**
 * 会话级授权的类别键（R-09：同一等级 + 同一影响类别）。
 *
 * 键里必须同时含等级与影响类别，否则「允许一次覆盖源码」会把「删除源码」也放行。
 * 位置只取类别（workspace/outside/personal/system/disk），不含具体路径 —— 授权是
 * 会话级的，按路径放行等于把用户没看过的文件也放掉。
 *
 * @param {{ permission: string, level: string, impactKind: string, location?: string | null }} input
 */
export function permissionCategoryKey(input) {
  return [
    input.permission,
    input.level,
    input.impactKind,
    input.location ?? "none",
  ].join("|");
}
