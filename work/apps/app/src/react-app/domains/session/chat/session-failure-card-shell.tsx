/** @jsxImportSource react */
import type { ComponentType, ReactNode } from "react";

import { CloseIcon } from "@/components/design-icons";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

/**
 * 会话异常卡的公共外壳（高保真 mobile11.03「会话异常信息」`354:45716`）：
 * 标题区 862×56、说明区 min-height 54（码在行尾）、按钮区 58（内边距 16/24、右对齐）。
 * 会话错误卡、网络异常卡、执行已中断卡共用这一份几何与**同一套配色**（设计只给了
 * 警告色这一版画板）：失败/超时/中止共用同一枚 `basic/error-circle` 图标，靠状态
 * 文字区分，不再各配一套色调。
 */
const CARD_RING = "ring-[color:var(--mw-failure-border)]";
const CARD_HEADER = "bg-[var(--mw-failure-header-bg)]";
const CARD_ICON = "text-[var(--mw-failure-icon)]";

/** 按钮 76×26、圆角 4、12/20 —— 高保真 `354:48820`；所有异常卡共用这一套尺寸。 */
export const FAILURE_CARD_BUTTON =
  "inline-flex h-[26px] min-w-[76px] items-center justify-center rounded-[4px] px-2 text-xs leading-5 transition-colors disabled:cursor-not-allowed disabled:opacity-50";
export const FAILURE_CARD_BUTTON_PRIMARY =
  "bg-[var(--mw-brand)] text-white hover:bg-[var(--mw-brand-dark)] disabled:hover:bg-[var(--mw-brand)]";
export const FAILURE_CARD_BUTTON_SECONDARY =
  "border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] text-[var(--mw-gray-2)] hover:bg-[var(--mw-hover)] disabled:hover:bg-[var(--mw-surface)]";

type StateIcon = ComponentType<{ className?: string; size?: number }>;

export type SessionFailureCardShellProps = {
  Icon: StateIcon;
  title: string;
  /** 状态标识文字（SRS 4.2.6「图标与文字」）；没有三态语义的卡不传。 */
  stateLabel?: string | null;
  description: string;
  /** 说明行尾的错误码。 */
  code?: string | null;
  onDismiss?: () => void;
  /** 展开后的详情（码/追踪编号/复制），位于说明区与按钮区之间。 */
  details?: ReactNode;
  /** 按钮区左侧入口（如「查看详情」）。 */
  footerLeft?: ReactNode;
  /** 按钮区右侧的动作按钮。 */
  actions: ReactNode;
  className?: string;
  /** 外层的 data-* 标记（错误码/状态/身份），供样式与测试定位。 */
  dataAttributes?: Record<string, string | undefined>;
};

export function SessionFailureCardShell({
  Icon,
  title,
  stateLabel = null,
  description,
  code = null,
  onDismiss,
  details = null,
  footerLeft = null,
  actions,
  className,
  dataAttributes,
}: SessionFailureCardShellProps) {
  return (
    <div className={cn("w-full", className)} {...dataAttributes}>
      <div
        className={cn(
          // 高保真卡 862×168、圆角 16；项目 --radius-2xl 是 12.96，这里按设计稿取 16。
          // 描边用 inset ring 而不是 border：设计稿的 1px 描边画在卡内，不占内容宽高（862×168）。
          "flex flex-col rounded-[16px] bg-[var(--mw-surface)] shadow-[var(--mw-failure-shadow)] ring-1 ring-inset",
          CARD_RING,
        )}
      >
        <div className={cn("flex h-14 items-center gap-4 rounded-t-[15px] px-6", CARD_HEADER)}>
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <Icon size={18} className={cn("shrink-0", CARD_ICON)} />
            <p className="min-w-0 truncate text-base leading-6 text-[var(--mw-gray-1)]">{title}</p>
          </div>
          {stateLabel ? (
            <span className="shrink-0 text-xs leading-5 text-[var(--mw-gray-3)]">{stateLabel}</span>
          ) : null}
          {onDismiss ? (
            <button
              type="button"
              className="shrink-0 text-[var(--mw-gray-2)] transition-colors hover:text-[var(--mw-gray-1)]"
              onClick={onDismiss}
              aria-label={t("session.failure.dismiss")}
            >
              <CloseIcon size={16} />
            </button>
          ) : null}
        </div>

        {description.trim() !== "" || code ? (
          <div className="flex min-h-[54px] items-start gap-6 px-4 py-4">
            <p className="min-w-0 flex-1 whitespace-pre-wrap text-sm leading-[22px] text-[var(--mw-gray-2)]">
              {description}
            </p>
            {code ? (
              <span className="shrink-0 text-sm leading-[22px] text-[var(--mw-gray-3)]">{code}</span>
            ) : null}
          </div>
        ) : null}

        {details}

        <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4">
          {footerLeft}
          <div className="ml-auto flex flex-wrap items-center justify-end gap-4">{actions}</div>
        </div>
      </div>
    </div>
  );
}
