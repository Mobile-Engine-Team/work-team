import * as React from "react"
import type { ReportQaStatus } from "@openwork/types/reporting";

import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  ElapsedTimeGlyph,
  PointUsageGlyph,
  RunStatusFailedGlyph,
  RunStatusInterceptedGlyph,
  RunStatusStoppedGlyph,
  RunStatusSuccessGlyph,
  RunStatusTimeoutGlyph,
  TokenRateGlyph,
} from "@/react-app/design-system/message-usage-glyphs";
import { formatPointBalance } from "@/react-app/domains/settings/mobilework/usage-points";

/**
 * 消息尾部的消耗统计行（高保 205117697746898 · 图层 3:1694 实时 / 3:1958 最终）：
 *
 * ```
 * │ 共消耗 🪙23.12 │ 🕐1m25s │ ✅执行成功
 * ```
 *
 * 实时行（执行中）与最终行（AI 消息操作栏）用同一个组件：实时行只给速率（产品
 * 20261102 口径，执行中不再展示 token 消耗）；最终行展示积分、速率、耗时与终态。
 *
 * 积分取接口 3 查到的 `points`，接口报错或没有数据时显示「—」；按产品口径固定
 * 两位小数（云端返回 4 位）、只展示数值、不带「积分」单位。
 *
 * **必须放在 flex 行里**：组件自身以片段渲染（分割线 + 各项），靠宿主行的 flex 排布；
 * 块内部固定 16px 间距（高保的行内节奏），与相邻内容的边界间距由宿主行自己的 gap 决定。
 */

/** 分割线：1px × 13px（高保值 #E7EBF0 = --mw-gray-7）。 */
function StatDivider() {
  return (
    <span
      aria-hidden="true"
      className="h-[13px] w-px shrink-0 rounded-full bg-[color:var(--mw-gray-7)]"
    />
  );
}

/**
 * 单项：[可选前缀文案] [图标] [值]，组内 8px 间距（高保 容器 120259 的 gap）。
 * 整项作为 tooltip 的触发面——需求里的「鼠标悬浮 tips」。
 */
function UsageStat({ label, value, tip, glyph }: {
  label?: string;
  value: string;
  tip: string;
  glyph: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="inline-flex items-center gap-2 text-xs leading-5 text-[color:var(--mw-gray-3)]">
            {label ? <span>{label}</span> : null}
            {glyph}
            <span>{value}</span>
          </span>
        }
      />
      <TooltipContent side="top" sideOffset={6} showArrow>
        {tip}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * 五档终态 → 图形 + 颜色。
 *
 * 五档各有自己的高保图形（72:54598）。颜色取本仓语义 token：成功用
 * `--mw-success-normal`（#22ce76，与高保 color/success/normal 同值；注意不是
 * `--mw-success` #00d68f）、失败用 `--mw-error`、超时用 `--mw-notice`（#f8b02d，与高保
 * color/warning/normal 同值；本仓 `--mw-warning` 是另一个橙色，别混用）。
 *
 * 执行停止与安全拦截**沿用失败色**：这是产品口径（这两档的严重度按失败处理）。高保
 * 里这两个图形另配了 color/chart 系列色（停止 #87A0CF、拦截 #F6903D），本仓没有对应的
 * 状态语义 token，且与「按失败色」的口径冲突，故不采用；若产品要改成高保配色，只改这
 * 两个 color 字段即可。
 */
const STATUS_PRESENTATION: Record<ReportQaStatus, { labelKey: string; color: string; Glyph: typeof RunStatusSuccessGlyph }> = {
  success: { labelKey: "session.usage_status_success", color: "text-[color:var(--mw-success-normal)]", Glyph: RunStatusSuccessGlyph },
  fail: { labelKey: "session.usage_status_failed", color: "text-[color:var(--mw-error)]", Glyph: RunStatusFailedGlyph },
  timeout: { labelKey: "session.usage_status_timeout", color: "text-[color:var(--mw-notice)]", Glyph: RunStatusTimeoutGlyph },
  stop: { labelKey: "session.usage_status_stopped", color: "text-[color:var(--mw-error)]", Glyph: RunStatusStoppedGlyph },
  intercept: { labelKey: "session.usage_status_blocked", color: "text-[color:var(--mw-error)]", Glyph: RunStatusInterceptedGlyph },
};

export interface MessageUsageStatsProps {
  className?: string;
  /**
   * 本轮已消耗的积分（接口 3）；`null` = 接口报错/无数据，显示「—」。
   * 缺省时不渲染消耗项（实时行只给速率）。
   */
  points?: number | null;
  /**
   * 积分仍在结算（核对最后一次模型调用 / 等待云端入账）：显示「计算中...」，
   * 不提前给出还会变化的读数。
   */
  pointsPending?: boolean;
  /**
   * 隐藏消耗项（外部模型轮用：其消耗不产生云犀积分记账，产品 20261031 口径）。
   * 耗时/终态照旧。
   */
  hideConsumptionItem?: boolean;
  /** 每秒速率文案（本轮口径）；null 不渲染该单项。 */
  rate?: string | null;
  /** 执行耗时文案；缺省/null 不渲染该单项（实时行不给）。 */
  durationLabel?: string | null;
  /** 本轮终态；缺省/null 不渲染该单项（实时行不给）。 */
  status?: ReportQaStatus | null;
}

export function MessageUsageStats({
  className,
  points,
  pointsPending = false,
  hideConsumptionItem = false,
  rate = null,
  durationLabel = null,
  status = null,
}: MessageUsageStatsProps) {
  const statusEntry = status ? STATUS_PRESENTATION[status] : null;
  // 最终行展示积分：即使接口报错也保留该项（显示「—」），不因没取到数值而缺一项。
  const showsPoints = points !== undefined && !hideConsumptionItem;
  const pointText = showsPoints
    ? (pointsPending ? t("session.usage_points_calculating") : formatPointBalance(points))
    : null;
  // 逐项判空，各项互不连坐：失败轮常常一个 token 都没有（引擎没跑到 step 结束就被拒），
  // 耗时与终态因此仍要渲染——不能因为没消耗就整块消失。
  const hasAnyItem =
    showsPoints
    || rate !== null
    || durationLabel !== null
    || statusEntry !== null;
  if (!hasAnyItem) return null;

  return (
    <span className={cn("inline-flex shrink-0 items-center gap-4", className)}>
      {showsPoints ? (
        <>
          <StatDivider />
          <UsageStat
            label={t("session.usage_consumed_final")}
            value={pointText === null ? "—" : pointText}
            tip={t("session.usage_points_tip")}
            glyph={<PointUsageGlyph className="size-4 shrink-0" />}
          />
        </>
      ) : null}
      {rate ? (
        <>
          <StatDivider />
          <UsageStat
            value={rate}
            tip={t("session.usage_rate_tip")}
            glyph={<TokenRateGlyph className="size-4 shrink-0" />}
          />
        </>
      ) : null}
      {durationLabel ? (
        <>
          <StatDivider />
          <UsageStat
            value={durationLabel}
            tip={t("session.usage_duration_tip")}
            glyph={<ElapsedTimeGlyph className="size-4 shrink-0" />}
          />
        </>
      ) : null}
      {statusEntry ? (
        <>
          <StatDivider />
          <UsageStat
            value={t(statusEntry.labelKey)}
            tip={t("session.usage_status_tip")}
            glyph={<statusEntry.Glyph className={`size-4 shrink-0 ${statusEntry.color}`} />}
          />
        </>
      ) : null}
    </span>
  );
}
