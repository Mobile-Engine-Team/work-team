/** @jsxImportSource react */
import { useRef, useState } from "react";

import { abortSessionSafe } from "@/app/lib/opencode-session";
import { toast } from "@/components/ui/sonner";
import { useAuth } from "@/react-app/domains/auth/auth-provider";
import { useEngineClient } from "@/react-app/domains/shared/use-engine-client";
import { useOpenworkStore } from "@/react-app/kernel/store";
import { t } from "@/i18n";

import { AccountLogoutDialog } from "./account-logout-dialog";
import { createAccountLogoutRunner, runAccountLogoutFromUi } from "../lib/account-logout";

/**
 * 设置页账户卡与侧栏账号菜单共用的登出确认弹窗（唯一权威来源）：
 * 确认 → 先中止运行中会话 → logout → 关弹窗并回调 onLoggedOut。
 * 登出中（busy）禁用取消/关闭，防中途关弹窗；失败时弹窗保留、toast 报错。
 * onLoggedOut 供设置页关设置弹窗；auth 置为 signed-out 后
 * app-root 门控会自动跳转 /login，无需额外导航。
 */
export function AccountLogoutConfirmDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onLoggedOut?: () => void;
}) {
  const auth = useAuth();
  // 当前活动工作区的 per-workspace client;为空(无工作空间/未连接)时,登出跳过会话中止。
  const client = useEngineClient();
  const selectedSessionId = useOpenworkStore((state) => state.selectedSessionId);
  const [loggingOut, setLoggingOut] = useState(false);
  const logoutRunner = useRef(createAccountLogoutRunner()).current;

  const confirmLogout = () =>
    runAccountLogoutFromUi(
      () =>
        logoutRunner.run({
          abortCurrentSession:
            selectedSessionId && client
              ? () => abortSessionSafe(client, selectedSessionId)
              : undefined,
          logout: () => auth.logout(),
          onLoggedOut: () => {
            props.onOpenChange(false);
            props.onLoggedOut?.();
          },
          onBusyChange: setLoggingOut,
        }),
      () => toast.error(t("mw_settings.account.logout_failed")),
    );

  return (
    <AccountLogoutDialog
      open={props.open}
      onOpenChange={(next) => {
        if (!loggingOut) props.onOpenChange(next);
      }}
      title={t("mw_settings.account.sign_out_title")}
      description={t("mw_settings.account.sign_out_description")}
      confirmLabel={t("mw_settings.account.sign_out_confirm")}
      cancelLabel={t("mw_settings.common.cancel")}
      closeLabel={t("mw_settings.common.close")}
      processingLabel={t("mw_settings.common.processing")}
      busy={loggingOut}
      onConfirm={() => void confirmLogout()}
    />
  );
}
