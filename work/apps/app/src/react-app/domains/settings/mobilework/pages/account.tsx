/** @jsxImportSource react */
import { useState } from "react";

import { useAuth } from "@/react-app/domains/auth/auth-provider";
import { toast } from "@/components/ui/sonner";
import { AccountAvatar } from "@/react-app/design-system/account-avatar";
import { t } from "@/i18n";

import { AccountAvatarEditor } from "../components/account-avatar-editor";
import { AccountLogoutConfirmDialog } from "../components/account-logout-confirm";
import { MwButton, MwPageTitle } from "../kit";
import {
  openUsageDetailsWithFeedback,
} from "../lib/account-links";
import { useSettingsUiStore } from "../settings-ui-store";

/**
 * 账户管理(改版后布局,PRD §3.1):
 *   - 卡片左侧头像独占一列,右列展示用户名
 *   - 卡片右侧「退出登录」→ 确认弹窗(与侧栏同源 AccountLogoutConfirmDialog)
 *   - 「我的积分」桌面走 OIDC web login 打开云犀用量页（与管理控制台同链路）
 */
export function AccountPage() {
  const auth = useAuth();
  const closeSettings = useSettingsUiStore((state) => state.closeSettings);
  const account = auth.account;

  const [logoutOpen, setLogoutOpen] = useState(false);

  const displayName = account?.displayName ?? t("mw_settings.account.signed_out");
  const username = account?.username ?? t("mw_settings.account.signed_out");
  const glyph = displayName.trim().charAt(0) || username.trim().charAt(0) || t("mw_settings.account.avatar_fallback");

  const openMyUsage = () =>
    void openUsageDetailsWithFeedback(() => {
      toast.error(t("mw_settings.common.open_link_failed"));
    });

  return (
    <div className="flex flex-col gap-6 [font-family:var(--mw-font-family-cn)]">
      <MwPageTitle className="leading-7 font-medium">{t("mw_settings.account.title")}</MwPageTitle>

      <div
        className="flex h-[100px] items-center gap-4 rounded-[8px] bg-[image:var(--mw-account-card-background)] bg-cover bg-center bg-no-repeat px-5"
      >
        {/* 头像独占一列；已登录时点它换头像（悬停出上传蒙层） */}
        {account ? (
          <AccountAvatarEditor accountId={account.id} glyph={glyph} size={50} />
        ) : (
          <AccountAvatar src={null} size={50} glyph={glyph} tone="gradient" />
        )}
        <span className="min-w-0 truncate text-[18px] font-medium leading-6 text-[var(--mw-account-card-text)]">
          {displayName}
        </span>
        <div className="ml-auto flex items-center gap-4">
          <MwButton
            variant="secondary"
            className="h-10 w-[104px] px-0 dark:!border-[var(--mw-account-logout-bg)] dark:!bg-[var(--mw-account-logout-bg)] dark:!text-[var(--mw-gray-1)] dark:hover:!bg-[var(--mw-hover)]"
            onClick={() => setLogoutOpen(true)}
          >
            {t("mw_settings.account.sign_out")}
          </MwButton>
          <MwButton
            className="h-10 w-[104px] px-0 dark:hover:!bg-[var(--mw-brand-light)]"
            onClick={openMyUsage}
          >
            {t("mw_settings.account.my_usage")}
          </MwButton>
        </div>
      </div>

      <AccountLogoutConfirmDialog
        open={logoutOpen}
        onOpenChange={setLogoutOpen}
        onLoggedOut={closeSettings}
      />
    </div>
  );
}
