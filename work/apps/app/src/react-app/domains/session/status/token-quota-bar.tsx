/** @jsxImportSource react */
import { useEffect, useState } from "react";
import { X } from "lucide-react";

import { t } from "@/i18n";
import { toast } from "@/components/ui/sonner";
import {
  openUsageDetailsWithFeedback,
} from "@/react-app/domains/settings/mobilework/lib/account-links";
import { useTokenQuotaStore } from "./token-quota-store";
import { isTokenQuotaManagedProviderAsync } from "./token-quota-scope";

/** MasterGo 7:14856 Message 全局提示 — warning icon (#F8B02D, 20×20). */
function TokenQuotaWarningIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      xmlns="http://www.w3.org/2000/svg"
      viewBox="1 1 14 14"
      fill="none"
      aria-hidden
    >
      <path
        d="M15,8.0000024C15.000001,4.1340091,11.865995,1.0000011829168,8.0000024,1.0000000000010978C4.1340091,0.9999978581429,1.0000011829168,4.1340048,1.0000000000010978,7.9999981C0.9999978581429,11.865992,4.1340048,14.999999,7.9999981,15C11.865992,15.000001,14.999999,11.865995,15,8.0000024Z M8.4999981,4.000303000000001C8.4999981,4.000303000000001,8.4999981,9.4999943,8.4999981,9.4999943C8.4999981,9.4999943,7.4999981,9.4999943,7.4999981,9.4999943C7.4999981,9.4999943,7.4999981,4.000303000000001,7.4999981,4.000303000000001C7.4999981,4.000303000000001,8.4999981,4.000303000000001,8.4999981,4.000303000000001Z M7.3942852,10.9999943C7.3942852,10.9999943,8.594285,10.9999943,8.594285,10.9999943C8.594285,10.9999943,8.594285,12.199994,8.594285,12.199994C8.594285,12.199994,7.3942852,12.199994,7.3942852,12.199994C7.3942852,12.199994,7.3942852,10.9999943,7.3942852,10.9999943Z"
        fill="#F8B02D"
        fillRule="evenodd"
      />
    </svg>
  );
}

/**
 * Token quota exceeded — MasterGo「Message 全局提示」(layer 7:14856).
 * Must be rendered inside a `position: relative` composer shell; sits just
 * above that shell (`bottom: 100%`) and centers on the same horizontal axis.
 *
 * 当前会话选中自建模型时不展示（自建不纳入管控；账户级 exceeded 仍保留，
 * 切回平台模型发送时预检会再弹出）。
 */
export function TokenQuotaBar({ providerId }: { providerId?: string | null } = {}) {
  const bannerVisible = useTokenQuotaStore((state) => state.bannerVisible);
  const [managed, setManaged] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void isTokenQuotaManagedProviderAsync(providerId).then((next) => {
      if (!cancelled) setManaged(next);
    });
    return () => {
      cancelled = true;
    };
  }, [providerId]);

  if (!bannerVisible || !managed) return null;

  const openMyUsage = () => {
    void openUsageDetailsWithFeedback(() => {
      toast.error(t("mw_settings.common.open_link_failed"));
    });
  };

  return (
    <div
      className="pointer-events-none absolute inset-x-0 bottom-full z-[100] mb-3 flex justify-center px-6"
      aria-live="polite"
      role="status"
    >
      <div className="pointer-events-auto flex w-[min(666px,100%)] max-w-[800px] items-center gap-6 rounded-[6px] border border-[var(--mw-gray-6)] bg-[var(--mw-message-surface)] px-6 py-[13px] shadow-[var(--mw-message-shadow)]">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <TokenQuotaWarningIcon className="size-5 shrink-0" />
          <p className="min-w-0 text-[14px] font-normal leading-[22px] text-[var(--mw-gray-1)] dark:text-dls-text">
            {t("mw_settings.account.token_quota_exceeded")}
          </p>
        </div>
        <button
          type="button"
          className="flex h-[30px] shrink-0 items-center rounded-lg bg-[var(--mw-brand)] px-4 text-[14px] font-normal leading-[22px] text-white transition-colors hover:bg-[var(--mw-brand)]/90"
          onClick={openMyUsage}
        >
          {t("mw_settings.account.raise_quota")}
        </button>
        <button
          type="button"
          className="shrink-0 text-[var(--mw-gray-4)] transition-colors hover:text-[var(--mw-gray-2)] dark:text-dls-text-secondary dark:hover:text-dls-text"
          aria-label={t("mw_settings.common.close")}
          onClick={() => useTokenQuotaStore.getState().dismissBanner()}
        >
          <X className="size-4" strokeWidth={2} />
        </button>
      </div>
    </div>
  );
}
