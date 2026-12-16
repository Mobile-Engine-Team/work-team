import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { t } from "@/i18n";
import { composerToolbarPanelClassName } from "@/react-app/design-system/composer-icons";
import { formatMobileWorkErrorTitle, type MobileWorkError } from "@/react-app/domains/shared/errors/mobilework-error";

export function ModelPickerLoading() {
  return <span role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
    <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />
    {t("model_select.catalog_loading")}
  </span>;
}

/** 本机读取故障独立于工作区认证/就绪状态，保留各自提示与恢复动作。 */
export function ModelPickerCatalogStatus({ pending, error, onRetry }: {
  pending: boolean;
  error: MobileWorkError | null;
  onRetry: () => void;
}) {
  if (pending) return <div className="px-4 py-3"><ModelPickerLoading /></div>;
  if (!error) return null;
  return <div role="alert" className="flex flex-col gap-2 px-4 py-3 text-xs text-muted-foreground">
    <span>{t("model_select.catalog_read_failed")}</span>
    <span>{formatMobileWorkErrorTitle(error)}</span>
    <span>{error.description}</span>
    <button type="button" className="self-start rounded-md border border-border px-2 py-1 text-foreground hover:bg-accent" onClick={onRetry}>
      {t("model_readiness.retry_now")}
    </button>
  </div>;
}

export function ModelPickerPanel({ open, pending, deferUntilReady = false, className, children }: {
  open: boolean;
  pending: boolean;
  deferUntilReady?: boolean;
  className?: string;
  children: ReactNode;
}) {
  if (!open) return null;
  // 仅预加载的输入框入口延后展开；等待时在按钮旁反馈，不展示残缺菜单。
  if (deferUntilReady && pending) {
    return <div className={`${composerToolbarPanelClassName("right")} whitespace-nowrap`}><ModelPickerLoading /></div>;
  }
  return className ? <div className={className}>{children}</div> : <>{children}</>;
}
