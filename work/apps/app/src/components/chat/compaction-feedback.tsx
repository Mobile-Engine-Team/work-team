import type { ReactNode } from "react";
import { t } from "@/i18n";
import { ContextCompactionIcon } from "@/components/context-compaction-icon";

export function CompactionDivider({ messageId, compacting = false }: { messageId?: string; compacting?: boolean }) {
  const label = t(compacting ? "session.context_compacting_manual" : "context_usage.compacted");
  return (
    <div className="flex w-full max-w-3xl justify-center py-2" role={compacting ? "status" : "separator"}
      aria-live={compacting ? "polite" : undefined} aria-label={label} data-message-id={messageId}
      data-testid={compacting ? "compaction-progress" : "compaction-divider"}>
      <div className="flex w-[330px] max-w-full items-center gap-4">
        <span aria-hidden="true" className="h-px min-w-0 flex-1 bg-[var(--mw-gray-8)]" />
        <span className="flex shrink-0 items-center gap-1 text-xs leading-5 text-[var(--mw-gray-4)]">
          <ContextCompactionIcon variant={compacting ? "inline" : "completed"} className="size-3.5" />
          <span className={compacting ? "mw-compaction-shimmer" : undefined}>{label}</span>
        </span>
        <span aria-hidden="true" className="h-px min-w-0 flex-1 bg-[var(--mw-gray-8)]" />
      </div>
    </div>
  );
}

export function CompactionProgress({ reason, icon }: { reason: "auto" | "manual"; icon: ReactNode }) {
  return (
    <div className="flex w-full max-w-3xl flex-col gap-3">
      <CompactionDivider compacting />
      {reason === "auto" ? <div role="status" aria-live="polite" data-testid="compaction-auto-progress"
        className="flex items-center gap-1.5 py-1 text-xs text-[var(--mw-gray-3)]">
        {icon}
        <span>{t("session.context_compacting_auto")}…</span>
      </div> : null}
    </div>
  );
}
