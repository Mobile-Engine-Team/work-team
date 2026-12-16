import type { AutomationDraft } from "@openwork/types/automation-creation";
import type { AutomationJob } from "../auth/mobilework-client";
export function automationDraftSchedule(draft: AutomationDraft, now: number): Pick<AutomationJob, "cron" | "scheduleKind" | "intervalMs" | "runOnce" | "startDate" | "endDate"> {
    const schedule = draft.schedule;
    if (schedule.kind === "interval") {
        const units = { minute: 60000, hour: 3600000, day: 86400000 };
        return { cron: "", scheduleKind: "interval", intervalMs: schedule.every * units[schedule.unit] };
    }
    const [hour, minute] = schedule.time.split(":").map(Number);
    if (schedule.kind === "once") {
        const date = new Date(schedule.date + "T" + schedule.time + ":00");
        const [year, month, day] = schedule.date.split("-").map(Number);
        if (!Number.isFinite(date.getTime()) || date.getFullYear() !== year || date.getMonth() + 1 !== month || date.getDate() !== day || date.getTime() <= now)
            throw new Error("单次任务必须指定真实且尚未到达的日期和时间。");
        return { cron: minute + " " + hour + " * * *", scheduleKind: "once", runOnce: true, startDate: new Date(year, month - 1, day).getTime(), endDate: new Date(year, month - 1, day, 23, 59, 59, 999).getTime() };
    }
    const weekdays = schedule.kind === "weekly" ? [...new Set(schedule.weekdays)].sort((a, b) => a - b).join(",") : "*";
    const days = schedule.kind === "monthly" ? [...new Set(schedule.days)].sort((a, b) => a - b).join(",") : "*";
    return { cron: minute + " " + hour + " " + days + " * " + weekdays, scheduleKind: "cycle" };
}
