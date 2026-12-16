export { cronMatches, cronOccurrences, scheduleMatches, scheduleOccurrences } from "@openwork/types/automation-schedule";

const DOW_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** 每双周的星期按周一到周日排列，顿号连接。 */
export function biweeklyWeekdayText(dow: string, label: (day: number) => string): string {
  const selected = new Set(dow.split(",").map((part) => Number.parseInt(part, 10)));
  return DOW_ORDER.filter((day) => selected.has(day)).map(label).join("、");
}

export function cronTimeText(cron: string): string | undefined {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return undefined;
  const [minute, hour] = fields;
  if (!/^\d+$/.test(minute) || !/^\d+$/.test(hour)) return undefined;
  return `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
}

/** Human-readable description of a fixed interval. */
export function describeInterval(ms: number, t?: (...args: any[]) => string): string {
  if (t) {
    if (ms % 86400000 === 0) return t("automation.schedule_interval_days", { n: ms / 86400000 });
    if (ms % 3600000 === 0) return t("automation.schedule_interval_hours", { n: ms / 3600000 });
    return t("automation.schedule_interval_minutes", { n: Math.max(1, Math.round(ms / 60000)) });
  }
  if (ms % 86400000 === 0) return `每 ${ms / 86400000} 天`;
  if (ms % 3600000 === 0) return `每 ${ms / 3600000} 小时`;
  return `每 ${Math.max(1, Math.round(ms / 60000))} 分钟`;
}

/** Human-readable description of a cron preset (best-effort). */
export function describeCron(cron: string, t?: (...args: any[]) => string): string {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return cron;
  const [min, hour, dom, mon, dow] = fields;
  const time = `${hour.padStart(2, "0")}:${min.padStart(2, "0")}`;
  const weekdays = t
    ? [
        t("automation.weekday_sun"),
        t("automation.weekday_mon"),
        t("automation.weekday_tue"),
        t("automation.weekday_wed"),
        t("automation.weekday_thu"),
        t("automation.weekday_fri"),
        t("automation.weekday_sat"),
      ]
    : ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  if (mon !== "*" && dom === "*" && dow === "*") {
    return t ? t("automation.schedule_months", { months: mon, time }) : `每年 ${mon} 月每日 · ${time}`;
  }
  if (dow !== "*") {
    const days = dow.split(",").map((d) => weekdays[parseInt(d, 10)] ?? d).join(t ? ", " : "、");
    if (t) return t("automation.schedule_weekly", { weekday: days, time });
    return `每周 ${days} · ${time}`;
  }
  if (dom !== "*") {
    if (t) return t("automation.schedule_monthly", { day: dom, time });
    return `每月 ${dom} 日 · ${time}`;
  }
  if (t) return t("automation.schedule_daily", { time });
  return `每日 ${time}`;
}
