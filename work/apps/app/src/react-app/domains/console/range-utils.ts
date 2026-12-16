/** Date-range helpers for the 管理者视图 time filter (today / 7d / 30d / custom). */

export type RangePreset = "today" | "7d" | "30d" | "custom";

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function toDayKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Returns {fromDay, toDay} (inclusive, local) for a preset. */
export function presetRange(preset: Exclude<RangePreset, "custom">): { fromDay: string; toDay: string } {
  const now = new Date();
  const toDay = toDayKey(now);
  if (preset === "today") {
    return { fromDay: toDay, toDay };
  }
  const days = preset === "7d" ? 6 : 29;
  const from = new Date(now);
  from.setDate(from.getDate() - days);
  return { fromDay: toDayKey(from), toDay };
}

export function formatDuration(ms: number): string {
  if (!ms || ms <= 0) return "—";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}秒`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem ? `${m}分${rem}秒` : `${m}分`;
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat("zh-CN").format(n || 0);
}

export function formatPercent(ratio: number): string {
  return `${Math.round((ratio || 0) * 1000) / 10}%`;
}
