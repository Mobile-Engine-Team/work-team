/** @jsxImportSource react */
import { useEffect, useRef } from "react";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { useAuth } from "./auth-provider";
import { resolveMobileWorkError } from "../shared/errors/mobilework-error";
import { MobileWorkErrorDisplay } from "../shared/errors/mobilework-error-display";

/** 安全存储提示只占用全局通知层，不改变登录卡内容和布局。 */
export function SecureStorageToast() {
  const { secureStorage, storageRetrying, storageRetryFailed, retryStorage } = useAuth();
  const toastId = useRef<string | number | undefined>(undefined);
  const reason = secureStorage?.state === "unavailable" ? secureStorage.reason : null;
  const recovery = secureStorage?.state === "unavailable" ? secureStorage.recovery : null;

  useEffect(() => {
    if (!reason) {
      if (toastId.current !== undefined) toast.dismiss(toastId.current);
      toastId.current = undefined;
      return;
    }
    const error = resolveMobileWorkError(
      reason === "no-keychain" ? "authVaultNoKeychain" : "authSecureStorageUnavailable",
    );
    const description = [
      recovery === "restart" && reason !== "no-keychain"
        ? t("login.storage_restart_hint") : error.description,
      storageRetryFailed ? t("login.storage_retry_failed") : null,
    ].filter(Boolean).join(" ");
    toastId.current = toast.error(<MobileWorkErrorDisplay error={error} variant="compact" showCode={false} />, {
      id: toastId.current,
      description,
      duration: Infinity,
      position: "top-center",
      dismissible: false,
      inlineAction: {
        label: storageRetrying ? t("login.storage_retrying")
          : recovery === "restart" ? t("login.storage_restart") : t("login.storage_retry"),
        disabled: storageRetrying,
        dismissOnClick: false,
        onClick: () => void retryStorage(),
      },
    });
  }, [reason, recovery, storageRetrying, storageRetryFailed, retryStorage]);

  // 更新复用同一条通知；重新挂载使用新 id，避免旧关闭动画误删新通知。
  useEffect(() => () => {
    if (toastId.current !== undefined) toast.dismiss(toastId.current);
    toastId.current = undefined;
  }, []);
  return null;
}
