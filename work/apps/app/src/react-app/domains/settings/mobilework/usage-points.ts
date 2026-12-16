/**
 * 积分口径的数值格式化与分档（头像下拉「用量余额」与消息尾部「共消耗」共用）。
 *
 * 展示口径：千分位 + 固定两位小数（云端返回 4 位，展示取 2 位）。
 *
 * 余额的两个值来自「获取用户当月可用积分额度」：`data.remianTokenPoint`（周期剩余）
 * 与 `data.totaltokenPoint`（周期可用）。两者必须同时有效才能算百分比；任一缺失或
 * 非法（接口异常）都按 null 处理，界面显示「—」，不猜数值、不回退默认额度。
 */

const POINT_AMOUNT_FORMAT = new Intl.NumberFormat("zh-CN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** 积分文案：千分位 + 固定两位小数（如「1,246.50」）；未取到返回 null。 */
export function formatPointBalance(balance: number | null): string | null {
  if (balance === null || !Number.isFinite(balance)) return null;
  return POINT_AMOUNT_FORMAT.format(balance);
}

/**
 * 剩余积分占周期可用积分的百分比：剩余或总额任一缺失/非法时返回 null（界面显示「—」）。
 * 四舍五入取整并限制在 0–100；申请加额后剩余高于总额时按 100% 封顶。
 */
export function pointUsagePercent(
  balance: number | null,
  total: number | null,
): number | null {
  if (balance === null || !Number.isFinite(balance)) return null;
  if (total === null || !Number.isFinite(total) || total <= 0) return null;
  const percent = Math.round((balance / total) * 100);
  return Math.min(100, Math.max(0, percent));
}

export type PointUsageTone = "danger" | "warning" | "success";

/** 高保三档：低于 20% 红、20%–39% 黄、40% 及以上绿（按取整后的百分比判档）。 */
export function pointUsageTone(percent: number): PointUsageTone {
  if (percent < 20) return "danger";
  if (percent < 40) return "warning";
  return "success";
}

/**
 * 进度条填充色。黄/绿与高保同值（#F8B02D / #22CE76）；高保红 #EB7C87 在仓内没有
 * 对应 token，改用语义 error（#E5616E），深色主题随 token 自动换色。
 */
export const POINT_USAGE_TONE_CLASS: Record<PointUsageTone, string> = {
  danger: "bg-[var(--mw-error)]",
  warning: "bg-[var(--mw-notice)]",
  success: "bg-[var(--mw-success-normal)]",
};
