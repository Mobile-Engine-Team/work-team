import type { AutomationJob } from "../auth/mobilework-client";
import { t } from "@/i18n";
import { biweeklyWeekdayText, cronTimeText } from "./cron-utils";

/**
 * 时间戳格式化。失败详情用 `-` 分隔且带秒；运行记录列表按设计稿用 `-` 分隔、只到分。
 * 两种写法共用同一份实现，避免页面里出现第二套时间格式化。
 */
export function formatDateTime(
  ts: number,
  options: { separator?: "-" | "/"; seconds?: boolean } = {},
): string {
  const { separator = "-", seconds = true } = options;
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  const clock = seconds
    ? `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
    : `${p(d.getHours())}:${p(d.getMinutes())}`;
  return `${d.getFullYear()}${separator}${p(d.getMonth() + 1)}${separator}${p(d.getDate())} ${clock}`;
}

/** 相对「未来」的文案（例如 14小时后执行 / 6天后执行）。 */
export function relFuture(ts: number, now: number): string {
  const diff = ts - now;
  if (diff <= 0) return t("automation.about_to_start");
  const min = Math.floor(diff / 60_000);
  if (min < 60) return t("automation.minutes_until", { n: Math.max(1, min) });
  const hr = Math.floor(min / 60);
  if (hr < 24) return t("automation.hours_until", { n: hr });
  return t("automation.days_until", { n: Math.floor(hr / 24) });
}

const WEEKDAY_CN = ["日", "一", "二", "三", "四", "五", "六"];

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** 将 cron 的 dow 字段转为中文星期（支持 *, 单值, 列表, 区间 0-6）。 */
function cronDowToCn(dow: string): string {
  if (dow === "*") return "";
  const expand = (field: string): number[] => {
    const nums: number[] = [];
    for (const part of field.split(",")) {
      if (part.includes("-")) {
        const [a, b] = part.split("-").map(Number);
        for (let i = a; i <= b; i++) nums.push(i);
      } else {
        nums.push(Number(part));
      }
    }
    return nums;
  };
  const days = expand(dow);
  if (days.length === 7) return "";
  if (days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))) return "工作日";
  if (days.length === 2 && [0, 6].every((d) => days.includes(d))) return "周末";
  if (days.length === 1) return `每周${WEEKDAY_CN[days[0]]}`;
  return `每周${days.map((d) => WEEKDAY_CN[d]).join("、")}`;
}

/** 将 cron 的 dom 字段转为「每月 N 日」（支持 *, 单值, 列表）。 */
function cronDomToCn(dom: string): string {
  if (dom === "*") return "";
  const days = dom.split(",").map(Number);
  if (days.length === 1) return `每月${days[0]}日`;
  return `每月${days.join("、")}日`;
}

/** 解析 cycle cron → 人类可读摘要。返回 "" 表示无法解析。 */
function cycleCronSummary(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return "";
  const [minStr, hourStr, dom, month, dow] = parts;
  const min = parseInt(minStr, 10);
  const hour = parseInt(hourStr, 10);
  const time = `${pad2(hour)}:${pad2(min)}`;

  const dowLabel = cronDowToCn(dow);
  const domLabel = cronDomToCn(dom);

  if (month !== "*") {
    return `${time}`;
  }
  if (dowLabel && domLabel) {
    return `${domLabel} · ${dowLabel} ${time}`;
  }
  if (dowLabel) {
    return `${dowLabel} ${time}`;
  }
  if (domLabel) {
    return `${domLabel} ${time}`;
  }
  return `每日 ${time}`;
}

/** intervalMs → "每30分钟" / "每2小时" / "每1天"。 */
function intervalLabel(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 60) return `每${min}分钟`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `每${hr}小时`;
  return `每${Math.round(hr / 24)}天`;
}

function minuteToClock(m: number): string {
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
}

function datePart(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`;
}

/**
 * 根据任务的 scheduleKind / cron / intervalMs / runOnce 返回人类可读的执行摘要。
 * 用于卡片左下角，替代原来的原始时间戳格式化。
 */
export function scheduleSummary(job: AutomationJob): string {
  const kind = job.scheduleKind ?? (job.runOnce ? "once" : job.intervalMs ? "interval" : "cycle");

  if (kind === "once") {
    const base = job.startDate ?? job.createdAt ?? Date.now();
    const cronTime = job.cron?.trim().split(/\s+/);
    let timeStr = "";
    if (cronTime && cronTime.length === 5) {
      const m = parseInt(cronTime[0], 10);
      const h = parseInt(cronTime[1], 10);
      timeStr = `${pad2(h)}:${pad2(m)}`;
    }
    return `单次 · ${datePart(base)} ${timeStr}`.trim();
  }

  if (kind === "interval" && job.intervalMs) {
    const label = intervalLabel(job.intervalMs);
    if (job.intervalStartMinute !== undefined && job.intervalEndMinute !== undefined) {
      return `${minuteToClock(job.intervalStartMinute)}-${minuteToClock(job.intervalEndMinute)} · ${label}`;
    }
    return label;
  }

  const clock = cronTimeText(job.cron ?? "");
  if (job.cycleEvery === "statutory" && clock) return `法定工作日 ${clock}`;
  if (job.cycleEvery === "biweekly" && clock) {
    const weekday = biweeklyWeekdayText((job.cron ?? "").trim().split(/\s+/)[4] ?? "", (day) => ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][day] ?? "");
    return weekday ? `每两周 ${weekday} ${clock}` : `每两周 ${clock}`;
  }
  if (job.cron) {
    return cycleCronSummary(job.cron);
  }

  return "";
}
