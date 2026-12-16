import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { UIMessage } from "ai";
import { LoaderCircle } from "lucide-react";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import { isDesktopRuntime } from "@/app/utils";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/i18n";
import { getCompactionProgressReason } from "@/components/chat/utils";
import { readSessionContextUsage, type ContextUsage } from "@/react-app/domains/auth/mobilework-client";
import { contextUsageDisplay, contextUsageRefreshKey, contextUsageTone, formatContextTokens, shouldReadContextUsage } from "./context-usage-view";

import { contextUsageQueryOptions } from "./context-usage-cache";
import { useSessionActivityStore } from "../status/session-activity-store";

const SOURCE_COLORS: Record<ContextUsage["breakdown"][number]["source"], string> = {
  system: "var(--mw-skill-accent-purple)", tools: "var(--mw-skill-accent-orange)",
  messages: "var(--mw-skill-accent-cyan)", mcp: "var(--mw-context-pink)",
  skills: "var(--mw-context-blue)", other: "var(--mw-gray-4)",
};

export function ContextUsageIndicator(props: {
  workspaceId: string; serverWorkspaceId: string; sessionId: string; client: OpenworkServerClient;
  messages: UIMessage[]; compacting: boolean; streaming: boolean;
}) {
  const queryClient = useQueryClient();
  const compaction = useSessionActivityStore((state) => state.getCompaction(props.workspaceId, props.sessionId));
  const compacting = props.compacting || getCompactionProgressReason(props.messages, props.streaming, compaction?.reason) !== null;
  const refresh = contextUsageRefreshKey(props.messages);
  const query = useQuery({
    ...contextUsageQueryOptions(queryClient, props.workspaceId, props.sessionId, refresh, async () => {
      const snapshot = await props.client.getSessionSnapshot(props.serverWorkspaceId, props.sessionId);
      return readSessionContextUsage(props.sessionId, snapshot.item.messages);
    }),
    enabled: isDesktopRuntime() && refresh !== null && shouldReadContextUsage(props.messages, compaction, compacting),
  });
  if (!query.data && !compacting) return null;
  return <ContextUsageView key={props.sessionId} usage={query.data ?? null} compacting={compacting} />;
}

export function ContextUsageView({ usage, compacting }: { usage: ContextUsage | null; compacting: boolean }) {
  const [open, setOpen] = useState(false);
  if (!usage && !compacting) return null;
  const display = usage ? contextUsageDisplay(usage) : null;
  const percent = usage ? usage.used / usage.capacity * 100 : 0;
  const percentage = display?.percent.toFixed(1);
  const color = "var(--mw-context-" + contextUsageTone(percent) + ")";
  const label = usage ? t("context_usage.used", { used: formatContextTokens(usage.used), total: formatContextTokens(usage.capacity) }) : null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip disabled={open}>
        <TooltipTrigger render={<PopoverTrigger />} aria-label={t(compacting ? "context_usage.compacting" : "context_usage.title")} aria-busy={compacting}
          className="flex size-6 shrink-0 items-center justify-center rounded hover:bg-[var(--mw-row-active-bg)] focus-visible:outline-2 focus-visible:outline-primary">
          {compacting ? <LoaderCircle size={16} className="animate-spin text-muted-foreground" /> : (
            <span aria-hidden className="size-4 rounded-full p-[2px]" style={{ background: "conic-gradient(" + color + " " + Math.min(100, Math.max(0, percent)) + "%, var(--mw-gray-7) 0)" }}>
              <span className="block size-full rounded-full bg-background" />
            </span>
          )}
        </TooltipTrigger>
        <TooltipContent>{compacting ? t("context_usage.compacting") : percentage + "% · " + label}</TooltipContent>
      </Tooltip>
      <PopoverContent side="top" align="end" sideOffset={8} className="w-[268px] gap-0 rounded-lg p-4 shadow-[var(--mw-shadow-15)]">
        <PopoverTitle className="border-b border-[var(--mw-divider)] pb-4 text-base font-medium">{t("context_usage.title")}</PopoverTitle>
        {compacting ? <p role="status" className="pt-4 text-xs text-muted-foreground">{t("context_usage.compacting")}</p> : display && usage ? <>
        <div className="pt-4">
          <span className="text-4xl font-medium tabular-nums">{percentage}</span><span className="ml-0.5 text-xs text-muted-foreground">%</span>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">{label}</p>
        </div>
        {display.breakdown.length > 0 ? <>
          <div className="my-4 flex h-2 overflow-hidden rounded-full bg-[var(--mw-gray-7)]" aria-hidden>
            {display.breakdown.map((item) => <span key={item.source} className="shrink-0" style={{ width: item.width + "%", background: SOURCE_COLORS[item.source] }} />)}
          </div>
          <ul className="space-y-2 text-xs leading-5">
            {display.breakdown.map((item) => <li key={item.source} className="flex items-center gap-2">
              <span className="size-2 rounded-full" style={{ background: SOURCE_COLORS[item.source] }} />
              <span className="flex-1">{t("context_usage.source_" + item.source)}</span>
              <span className="tabular-nums text-muted-foreground">{item.percent.toFixed(1)}%</span>
            </li>)}
          </ul>
        </> : <p className="mt-4 text-xs text-muted-foreground">{t("context_usage.no_breakdown")}</p>}
        {usage.source === "compaction" ? <p role="status" className="mt-3 text-xs text-muted-foreground">{t("context_usage.compacted")}</p> : null}
        </> : null}
      </PopoverContent>
    </Popover>
  );
}
