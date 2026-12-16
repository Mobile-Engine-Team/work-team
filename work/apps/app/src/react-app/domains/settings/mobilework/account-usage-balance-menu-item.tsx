/** @jsxImportSource react */

import type { MouseEvent } from "react";

import { t } from "@/i18n";
import { toast } from "@/components/ui/sonner";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  MwUsageBalanceIcon,
  MwUsageBalanceRefreshIcon,
  MwUsageChevronRightIcon,
} from "@/react-app/domains/settings/mobilework/nav-icons";
import {
  openUsageDetailsWithFeedback,
} from "@/react-app/domains/settings/mobilework/lib/account-links";
import {
  POINT_USAGE_TONE_CLASS,
  formatPointBalance,
  pointUsagePercent,
  pointUsageTone,
} from "@/react-app/domains/settings/mobilework/usage-points";

type AccountUsageBalanceMenuItemProps = {
  balance: number | null;
  /** 周期可用积分（剩余比例的分母）；缺失或非法时为 null，百分比显示「—」。 */
  total: number | null;
  loading: boolean;
  onRefresh: () => void;
};

/**
 * 头像下拉「用量余额」（高保 mobile11.03 · MasterGo 477:61168）：
 * 主行闪电 + 标签 + 刷新 + 剩余积分 + 右箭头，副行剩余比例进度条与百分比。
 * 点击整行在新标签页打开云犀「我的用量」；刷新只更新数值，不触发跳转。
 */
export function AccountUsageBalanceMenuItem({
  balance,
  total,
  loading,
  onRefresh,
}: AccountUsageBalanceMenuItemProps) {
  const amount = formatPointBalance(balance);
  const percent = pointUsagePercent(balance, total);
  const valueText = amount === null
    ? "—"
    : `${amount} ${t("mw_settings.account.usage_points_unit")}`;
  const percentText = percent === null ? "—" : `${percent}%`;
  const fillClass = percent === null
    ? null
    : POINT_USAGE_TONE_CLASS[pointUsageTone(percent)];

  const openMyUsage = () => {
    void openUsageDetailsWithFeedback(() => {
      toast.error(t("mw_settings.common.open_link_failed"));
    });
  };

  // 刷新不冒泡到整行：冒泡会让 Base UI 按「点了菜单项」关闭下拉并打开用量页。
  const handleRefresh = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onRefresh();
  };

  return (
    <DropdownMenuItem
      onClick={openMyUsage}
      className="gap-0 rounded-lg px-4 py-1.5 font-normal text-[var(--mw-gray-1)] hover:bg-[var(--mw-hover)] focus:bg-[var(--mw-hover)] data-highlighted:bg-[var(--mw-hover)] dark:hover:bg-[var(--mw-dropdown-row-hover)] dark:focus:bg-[var(--mw-dropdown-row-hover)] dark:data-highlighted:bg-[var(--mw-dropdown-row-hover)]"
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-[34px] items-center gap-2">
          <MwUsageBalanceIcon className="size-4 shrink-0 text-[var(--mw-gray-2)]" />
          <span className="min-w-0 truncate text-[14px] font-normal leading-[22px] text-[var(--mw-gray-1)]">
            {t("mw_settings.account.usage_balance")}
          </span>
          <span className="ml-auto inline-flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={loading}
              className="inline-flex size-4 shrink-0 items-center justify-center rounded text-[var(--mw-gray-4)] transition-colors enabled:hover:text-[var(--mw-gray-2)] disabled:cursor-default"
              aria-label={t("mw_settings.account.usage_balance_refresh")}
              onClick={handleRefresh}
            >
              <MwUsageBalanceRefreshIcon className={cn("size-4", loading && "animate-spin")} />
            </button>
            <span className="text-[12px] font-normal leading-5 text-[var(--mw-gray-3)] tabular-nums">
              {valueText}
            </span>
          </span>
          <MwUsageChevronRightIcon className="size-4 shrink-0 text-[var(--mw-gray-4)]" />
        </div>
        <div className="flex h-5 items-center gap-2">
          {/* 与主行闪电同宽的空列，保证进度条左缘和标签文字对齐（高保 477:61196）。 */}
          <span aria-hidden="true" className="size-4 shrink-0" />
          <div className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--mw-gray-7)]">
            <div
              className={cn(
                "h-full rounded-full transition-[width,background-color]",
                fillClass,
              )}
              style={{ width: percent === null ? "0%" : `${percent}%` }}
            />
          </div>
          {/* 高保 477:61199 的百分比列宽 27px，两三位数时列宽不塌缩、进度条长度不跳动。 */}
          <span className="min-w-[27px] shrink-0 text-[12px] font-normal leading-5 text-[var(--mw-gray-3)] tabular-nums">
            {percentText}
          </span>
        </div>
      </div>
    </DropdownMenuItem>
  );
}
