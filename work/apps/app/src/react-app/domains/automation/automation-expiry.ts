import type { AutomationJob } from "../auth/mobilework-client";
import { isJobExpired } from "./job-schedule";

/** 单次任务在计划时刻之后的宽限：tick 每 60 秒一次，别把正要执行的那一次判成过期。 */
const ONCE_GRACE_MS = 120_000;

/**
 * 单次任务的计划执行时刻：`startDate` 那天 + cron 里的时分。
 * 口径与 `packages/types/src/automation-schedule.mjs` 的 `nextJobRun` / `jobOccurrencesInWindow`
 * 的 once 分支一致。
 */
export function onceJobRunTs(job: AutomationJob): number | undefined {
  if (job.scheduleKind !== "once" || job.startDate === undefined) return undefined;
  const [minute, hour] = String(job.cron ?? "")
    .trim()
    .split(/\s+/)
    .map((field) => Number(field));
  if (!Number.isFinite(minute) || !Number.isFinite(hour)) return undefined;
  const date = new Date(job.startDate);
  date.setHours(hour, minute, 0, 0);
  return date.getTime();
}

/**
 * 列表 / 启用开关用的「已过期」判定。
 *
 * 除共享的 `isJobExpired`（只看 endDate）外，单次任务过了计划时刻也算过期：它执行完就
 * 自动停用，再打开也不会再跑，继续显示「已暂停」并允许开启只会误导。
 *
 * 调度器仍用共享的 `isJobExpired`，这里不改 SSOT 的补跑与限额口径。
 */
export function automationJobExpired(job: AutomationJob, now: number): boolean {
  if (isJobExpired(job, now)) return true;
  const runAt = onceJobRunTs(job);
  return runAt !== undefined && now > runAt + ONCE_GRACE_MS;
}
