/** @jsxImportSource react */
import { toast } from "@/components/ui/sonner";

import { t } from "@/i18n";
import { openIssueFeedbackReport } from "@/react-app/domains/settings/mobilework/components/issue-feedback-host";
import { assetApiErrorCode } from "../shared/assets-api";

/**
 * MasterGo「Message 全局提示」error 图标（与登录网络门禁同源 path，色 --mw-error）。
 */
export function MessageErrorIcon({ className }: { className?: string }) {
  return (
    <svg className={className} xmlns="http://www.w3.org/2000/svg" viewBox="1 1 14 14" fill="none" aria-hidden>
      <path
        d="M15,8.0000024C15.000001,4.1340091,11.865995,1.0000011829168,8.0000024,1.0000000000010978C4.1340091,0.9999978581429,1.0000011829168,4.1340048,1.0000000000010978,7.9999981C0.9999978581429,11.865992,4.1340048,14.999999,7.9999981,15C11.865992,15.000001,14.999999,11.865995,15,8.0000024Z M8.4999981,4.000303000000001C8.4999981,4.000303000000001,8.4999981,9.4999943,8.4999981,9.4999943C8.4999981,9.4999943,7.4999981,9.4999943,7.4999981,9.4999943C7.4999981,9.4999943,7.4999981,4.000303000000001,7.4999981,4.000303000000001C7.4999981,4.000303000000001,8.4999981,4.000303000000001,8.4999981,4.000303000000001Z M7.3942852,10.9999943C7.3942852,10.9999943,8.594285,10.9999943,8.594285,10.9999943C8.594285,10.9999943,8.594285,12.199994,8.594285,12.199994C8.594285,12.199994,7.3942852,12.199994,7.3942852,12.199994C7.3942852,12.199994,7.3942852,10.9999943,7.3942852,10.9999943Z"
        fill="var(--mw-error)"
        fillRule="evenodd"
      />
    </svg>
  );
}

/** `技能加载` → `技能加载失败（错误码：123）` / 无码时 `技能加载失败`（文案走 i18n assets.action_failed*）。 */
export function formatAssetActionFailureLead(actionLabel: string, error: unknown, errorCode?: string): string {
  const code = errorCode ?? assetApiErrorCode(error);
  if (code !== undefined) return t("assets.action_failed_with_code", { action: actionLabel, code });
  return t("assets.action_failed", { action: actionLabel });
}

/**
 * 资产操作失败 Message 提示（MasterGo 492:17868）。
 * 文案：`{action}失败（错误码：XXX），您可以重试。`；点击「重试」关闭并执行 onRetry；
 * 未操作时约 4 秒自动消失。
 * `errorCode` 可传入统一错误码（mobilework-error 体系），优先于从 error 提取的资产 API 错误码。
 */
export function showAssetLoadRetryToast(options: {
  id: string;
  /** 动作名，如「专家加载」「专家召唤」「技能加载」。 */
  actionLabel: string;
  error: unknown;
  /** 统一错误码（`MobileWorkError.code`）；缺省时回退到 `assetApiErrorCode(error)`。 */
  errorCode?: string;
  onRetry: () => void;
}): void {
  const lead = formatAssetActionFailureLead(options.actionLabel, options.error, options.errorCode);
  toast.custom(
    (toastId) => (
      <div
        className="flex w-max max-w-[min(582px,92vw)] items-center gap-2 rounded-[6px] border border-[var(--mw-gray-6)] bg-[var(--mw-message-surface)] px-6 py-[13px] shadow-[var(--mw-message-shadow)]"
        role="alert"
      >
        <MessageErrorIcon className="size-5 shrink-0" />
        <p className="text-[14px] leading-[22px] text-[var(--mw-gray-1)]">
          {lead}{t("assets.action_failed_retry_prefix")}
          <button
            type="button"
            className="mx-0.5 text-[var(--mw-brand)]"
            onClick={() => {
              toast.dismiss(toastId);
              options.onRetry();
            }}
          >
            {t("assets.retry_label")}
          </button>
          {t("assets.action_failed_retry_suffix")}
        </p>
        <button
          type="button"
          className="shrink-0 text-[14px] leading-[22px] text-[var(--mw-brand)]"
          onClick={() => {
            toast.dismiss(toastId);
            openIssueFeedbackReport({ defaultContent: lead, session: null });
          }}
        >
          {t("session.issue_report_label")}
        </button>
      </div>
    ),
    { id: options.id, duration: 4000, position: "top-center" },
  );
}
