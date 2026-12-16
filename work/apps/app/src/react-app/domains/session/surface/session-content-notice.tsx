/** @jsxImportSource react */
import { Loader2 } from "lucide-react";

/**
 * 会话主区「无内容但非空任务」的说明卡：补全中 / 可能还有更早历史（可继续查找）/
 * 历史已穷尽仍无可展示内容 / 当前环境无法补全 / 补全失败可重试。
 *
 * 统一由 `selectSessionContentPhase` 选择显示哪一个，避免各组件各自推断空态。
 */
export function SessionContentNotice({
  message,
  loading = false,
  actionLabel,
  onAction,
}: {
  message: string;
  loading?: boolean;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="px-6 py-12">
      <div className="mx-auto flex max-w-sm flex-col items-center gap-3 rounded-2xl border border-dls-border bg-dls-hover/40 px-6 py-8 text-center">
        {loading ? <Loader2 className="size-5 animate-spin text-dls-secondary" /> : null}
        <p className="text-sm text-dls-secondary">{message}</p>
        {actionLabel && onAction ? (
          <button
            type="button"
            onClick={onAction}
            className="rounded-lg border border-[var(--mw-brand)]/30 bg-[var(--mw-brand-bg)] px-4 py-2 text-sm font-medium text-[var(--mw-brand)] transition-colors hover:border-[var(--mw-brand)]/50"
          >
            {actionLabel}
          </button>
        ) : null}
      </div>
    </div>
  );
}
