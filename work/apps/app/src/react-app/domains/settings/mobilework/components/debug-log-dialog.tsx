/** @jsxImportSource react */
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Check, Copy, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import { MwButton } from "../kit";
import {
  clearDebugLog,
  ensureDebugLogTaps,
  getDebugLogSnapshot,
  KNOWN_CATEGORY_LABEL_KEYS,
  subscribeDebugLog,
  type DebugLogEntry,
  type DebugLogLevel,
} from "../debug-log/debug-log-store";
import { startOtelEngineLogTap, stopOtelEngineLogTap } from "../debug-log/otel-engine-log";

const ALL = "__all__";

const LEVEL_STYLES: Record<DebugLogLevel, string> = {
  debug: "text-[var(--mw-gray-3)]",
  info: "text-[var(--mw-brand)]",
  warn: "text-[#B7791F]",
  error: "text-[var(--mw-danger)]",
};

function categoryLabel(category: string): string {
  const key = KNOWN_CATEGORY_LABEL_KEYS[category];
  return key ? t(key) : category;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, "0")}`;
}

function formatLogEntries(entries: readonly DebugLogEntry[]): string {
  return entries
    .map((entry) => {
      const head = `${formatTime(entry.ts)} [${categoryLabel(entry.category)}] ${entry.level.toUpperCase()} ${entry.message}`;
      return entry.detail ? `${head}\n${entry.detail}` : head;
    })
    .join("\n");
}

function LogRow(props: { entry: DebugLogEntry }) {
  const { entry } = props;
  const [expanded, setExpanded] = useState(false);
  const hasDetail = Boolean(entry.detail);
  return (
    <div className="border-b border-[var(--mw-gray-7)] py-1.5 last:border-b-0">
      <button
        type="button"
        disabled={!hasDetail}
        onClick={() => setExpanded((v) => !v)}
        className={cn(
          "flex w-full items-start gap-2 text-start font-mono text-[12px] leading-5",
          hasDetail && "cursor-pointer",
        )}
      >
        <span className="shrink-0 text-[var(--mw-gray-4)]">{formatTime(entry.ts)}</span>
        <span className="shrink-0 rounded-[3px] bg-[var(--mw-gray-8)] px-1.5 text-[var(--mw-gray-2)]">
          {categoryLabel(entry.category)}
        </span>
        <span className={cn("shrink-0 uppercase", LEVEL_STYLES[entry.level])}>{entry.level}</span>
        <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[var(--mw-gray-1)]">
          {entry.message}
        </span>
      </button>
      {hasDetail && expanded ? (
        <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-[6px] border border-[var(--mw-gray-6)] bg-[var(--mw-gray-9)] px-3 py-2 font-mono text-[11px] leading-4 text-[var(--mw-gray-2)]">
          {entry.detail}
        </pre>
      ) : null}
    </div>
  );
}

export function DebugLogDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  // 桥可能在应用启动后才就绪:每次打开都补装一次采集器(幂等)。
  const { open } = props;
  useEffect(() => {
    if (open) ensureDebugLogTaps();
  }, [open]);

  // otel 分类:弹窗打开期间轮询引擎日志(engineOtelLog IPC),关闭即停。
  useEffect(() => {
    if (!open) return;
    startOtelEngineLogTap();
    return () => stopOtelEngineLogTap();
  }, [open]);

  const entries = useSyncExternalStore(subscribeDebugLog, getDebugLogSnapshot, getDebugLogSnapshot);

  const [category, setCategory] = useState<string>(ALL);
  const [levels, setLevels] = useState<Set<DebugLogLevel>>(
    () => new Set<DebugLogLevel>(["debug", "info", "warn", "error"]),
  );
  const [copied, setCopied] = useState(false);

  // 出现过的分类(保持稳定顺序:已知分类在前,其余按首次出现排在后)。
  const categories = useMemo(() => {
    const seen = new Set<string>();
    for (const e of entries) seen.add(e.category);
    const known = Object.keys(KNOWN_CATEGORY_LABEL_KEYS).filter((c) => seen.has(c));
    const extra = [...seen].filter((c) => !(c in KNOWN_CATEGORY_LABEL_KEYS));
    return [...known, ...extra];
  }, [entries]);

  const filtered = useMemo(
    () =>
      entries.filter(
        (e) => (category === ALL || e.category === category) && levels.has(e.level),
      ),
    [entries, category, levels],
  );
  const displayEntries = filtered;

  const toggleLevel = (level: DebugLogLevel) => {
    setLevels((prev) => {
      const next = new Set(prev);
      if (next.has(level)) next.delete(level);
      else next.add(level);
      return next;
    });
  };

  const onCopy = useCallback(async () => {
    const text = formatLogEntries(filtered);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard 不可用时静默失败 */
    }
  }, [filtered]);

  const chip = (active: boolean) =>
    cn(
      "h-7 shrink-0 rounded-full px-3 text-[13px] transition-colors",
      active
        ? "bg-[var(--mw-brand)] text-[var(--primary-foreground)]"
        : "border border-[var(--mw-gray-6)] text-[var(--mw-gray-2)] hover:bg-[var(--mw-hover)]",
    );

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPortal>
        <DialogOverlay className="bg-black/25 backdrop-blur-sm" />
        <DialogPrimitive.Popup
          aria-label={t("mw_settings.debug_log.title")}
          className="fixed start-1/2 top-1/2 z-[60] flex max-h-[min(720px,calc(100%-2rem))] w-[min(760px,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[10px] border border-[var(--mw-gray-6)] bg-[var(--mw-dialog-surface)] shadow-[var(--mw-account-dialog-shadow)] outline-none"
        >
          <header className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--mw-gray-6)] px-4">
            <span className="text-[16px] font-medium text-[var(--mw-gray-1)]">
              {t("mw_settings.debug_log.title")}
            </span>
            <DialogPrimitive.Close
              aria-label={t("mw_settings.common.close")}
              className="flex size-8 items-center justify-center rounded-md text-[var(--mw-gray-3)] hover:bg-[var(--mw-hover)]"
            >
              <X size={18} />
            </DialogPrimitive.Close>
          </header>

          {/* 分类筛选 */}
          <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-[var(--mw-gray-6)] px-4 py-2.5">
            <button type="button" className={chip(category === ALL)} onClick={() => setCategory(ALL)}>
              {t("mw_settings.debug_log.category_all")}
            </button>
            {categories.map((c) => (
              <button key={c} type="button" className={chip(category === c)} onClick={() => setCategory(c)}>
                {categoryLabel(c)}
              </button>
            ))}
          </div>

          {/* 级别筛选 */}
          <div className="flex shrink-0 items-center gap-2 border-b border-[var(--mw-gray-6)] px-4 py-2">
            {(["debug", "info", "warn", "error"] as const).map((level) => (
              <button
                key={level}
                type="button"
                onClick={() => toggleLevel(level)}
                className={cn(
                  "h-6 rounded-[3px] px-2 text-[12px] uppercase transition-colors",
                  levels.has(level)
                    ? cn("bg-[var(--mw-gray-8)]", LEVEL_STYLES[level])
                    : "text-[var(--mw-gray-4)] line-through",
                )}
              >
                {level}
              </button>
            ))}
            <span className="ml-auto text-[12px] text-[var(--mw-gray-3)]">
              {t("mw_settings.debug_log.count", { count: filtered.length })}
            </span>
          </div>

          {/* 日志列表 */}
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
            {filtered.length === 0 ? (
              <p className="py-10 text-center text-[13px] text-[var(--mw-gray-3)]">
                {t("mw_settings.debug_log.empty")}
              </p>
            ) : (
              <div className="flex flex-col">
                {displayEntries.map((entry) => (
                  <LogRow key={entry.id} entry={entry} />
                ))}
              </div>
            )}
          </div>

          <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--mw-gray-6)] px-4 py-3">
            <span className="text-[12px] text-[var(--mw-gray-3)]">
              {t("mw_settings.debug_log.hint")}
            </span>
            <div className="flex items-center gap-2">
              <MwButton variant="secondary" size="sm" disabled={filtered.length === 0} onClick={() => void onCopy()}>
                {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                {copied ? t("mw_settings.common.copied") : t("mw_settings.debug_log.copy")}
              </MwButton>
              <MwButton variant="secondary" size="sm" disabled={entries.length === 0} onClick={() => clearDebugLog()}>
                <Trash2 className="size-3.5" />
                {t("mw_settings.debug_log.clear")}
              </MwButton>
            </div>
          </footer>
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}
