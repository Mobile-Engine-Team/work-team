import type { AutomationJob } from "../auth/mobilework-client";
import { biweeklyWeekdayText, cronTimeText, describeCron, describeInterval } from "./cron-utils";
import { t } from "@/i18n";

const WEEKDAY_KEYS = [
    "automation.weekday_sun",
    "automation.weekday_mon",
    "automation.weekday_tue",
    "automation.weekday_wed",
    "automation.weekday_thu",
    "automation.weekday_fri",
    "automation.weekday_sat",
];
export function describeJobSchedule(job: AutomationJob): string {
    if (job.scheduleKind === "interval" && typeof job.intervalMs === "number" && job.intervalMs > 0) {
        return describeInterval(job.intervalMs, t);
    }
    if (job.scheduleKind === "once") {
        const fields = (job.cron || "").trim().split(/\s+/);
        const hh = (fields[1] ?? "0").padStart(2, "0");
        const mm = (fields[0] ?? "0").padStart(2, "0");
        const d = typeof job.startDate === "number" ? new Date(job.startDate) : null;
        const datePart = d
            ? `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`
            : "";
        return t("automation.schedule_once", { date: datePart, time: `${hh}:${mm}` }).trim();
    }
    const time = cronTimeText(job.cron ?? "");
    if (job.cycleEvery === "statutory" && time) return t("automation.schedule_statutory", { time });
    if (job.cycleEvery === "biweekly" && time) {
        const dow = (job.cron ?? "").trim().split(/\s+/)[4] ?? "";
        const weekday = biweeklyWeekdayText(dow, (day) => t(WEEKDAY_KEYS[day] ?? "automation.weekday_sun"));
        return weekday ? t("automation.schedule_biweekly", { weekday, time }) : t("automation.schedule_biweekly_time", { time });
    }
    return describeCron(job.cron, t);
}
