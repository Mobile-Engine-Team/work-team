// 自动化调度预测与数量校验的共享实现；桌面原子写入和界面预检使用同一规则。
// 包类型是 commonjs，Node 认不出具名导出；默认导入上有 isWorkday。界面打包走这份默认导出。
import chineseDays from "chinese-days";

const isWorkday = chineseDays.isWorkday ?? chineseDays.default?.isWorkday;
export const MAX_AUTOMATION_BATCH = 5;
/** 标准五字段 cron：分钟、小时、日期、月份、星期。 */
function parseField(field, min, max) {
    if (field === "*")
        return null;
    const values = new Set();
    for (const part of field.split(",")) {
        if (part.includes("/")) {
            const [range, stepStr] = part.split("/");
            const step = parseInt(stepStr, 10) || 1;
            const [lo, hi] = range === "*" ? [min, max] : range.split("-").map((n) => parseInt(n, 10));
            for (let v = lo; v <= (hi ?? lo); v += step)
                values.add(v);
        }
        else if (part.includes("-")) {
            const [lo, hi] = part.split("-").map((n) => parseInt(n, 10));
            for (let v = lo; v <= hi; v++)
                values.add(v);
        }
        else {
            values.add(parseInt(part, 10));
        }
    }
    return values;
}
export function cronMatches(cron, date) {
    const fields = cron.trim().split(/\s+/);
    if (fields.length !== 5)
        return false;
    const [min, hour, dom, mon, dow] = fields;
    const mSet = parseField(min, 0, 59);
    const hSet = parseField(hour, 0, 23);
    const domSet = parseField(dom, 1, 31);
    const monSet = parseField(mon, 1, 12);
    const dowSet = parseField(dow, 0, 6);
    if (mSet && !mSet.has(date.getMinutes()))
        return false;
    if (hSet && !hSet.has(date.getHours()))
        return false;
    if (monSet && !monSet.has(date.getMonth() + 1))
        return false;
    const domOk = !domSet || domSet.has(date.getDate());
    const dowOk = !dowSet || dowSet.has(date.getDay());
    if (domSet && dowSet) {
        if (!domOk && !dowOk)
            return false;
    }
    else if (!domOk || !dowOk) {
        return false;
    }
    return true;
}
export function cronOccurrences(cron, fromTs, toTs, cap = 500) {
    const out = [];
    if (!cron)
        return out;
    const start = new Date(fromTs);
    start.setSeconds(0, 0);
    for (let t = start.getTime(); t <= toTs && out.length < cap; t += 60000) {
        if (cronMatches(cron, new Date(t)))
            out.push(t);
    }
    return out;
}
/** 含这一天的周一。周日归到刚结束的这一周，不当成下一周的第一天。 */
function mondayOf(date) {
    const local = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const sinceMonday = local.getDay() === 0 ? 6 : local.getDay() - 1;
    local.setDate(local.getDate() - sinceMonday);
    return local;
}
function mondayWeekOffset(anchor, date) {
    const start = mondayOf(anchor);
    const current = mondayOf(date);
    const startUtc = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate());
    const currentUtc = Date.UTC(current.getFullYear(), current.getMonth(), current.getDate());
    return Math.round((currentUtc - startUtc) / 86_400_000 / 7);
}
function onBiweeklyWeek(job, date) {
    const anchorTs = typeof job.startDate === "number" ? job.startDate : job.createdAt;
    if (typeof anchorTs !== "number")
        return false;
    const offset = mondayWeekOffset(new Date(anchorTs), date);
    return ((offset % 2) + 2) % 2 === 0;
}
/**
 * 五字段 cron 表达不了每双周和法定工作日，靠 cycleEvery 区分。
 * 缺省仍只看 cron，已有每天、每周、每月任务的到期点不变。
 */
export function scheduleMatches(job, date) {
    if (!job?.cron || !cronMatches(job.cron, date))
        return false;
    if (job.cycleEvery === "biweekly") {
        if (typeof job.startDate === "number" && date.getTime() < job.startDate)
            return false;
        return onBiweeklyWeek(job, date);
    }
    if (job.cycleEvery === "statutory")
        return isWorkday(date) === true;
    return true;
}
export function scheduleOccurrences(job, fromTs, toTs, cap = 500) {
    const out = [];
    if (!job?.cron)
        return out;
    const start = new Date(fromTs);
    start.setSeconds(0, 0);
    for (let t = start.getTime(); t <= toTs && out.length < cap; t += 60000) {
        if (scheduleMatches(job, new Date(t)))
            out.push(t);
    }
    return out;
}
/** 24:00 is the exclusive end of the local day, not a separate fire time. */
export const INTERVAL_DAY_MINUTES = 1440;
/**
 * Daily window for interval jobs saved with start/end minutes.
 * Absent fields keep the older lastRunAt cadence.
 */
export function intervalWindowMinutes(job) {
    const start = job.intervalStartMinute;
    const end = job.intervalEndMinute;
    if (typeof start !== "number" || typeof end !== "number")
        return undefined;
    if (!Number.isInteger(start) || !Number.isInteger(end))
        return undefined;
    if (start < 0 || start >= INTERVAL_DAY_MINUTES)
        return undefined;
    if (end <= start || end > INTERVAL_DAY_MINUTES)
        return undefined;
    return { start, end };
}
/**
 * 一日内的执行落点：从开始起按间隔推进，落点 ≤ 截止即执行。
 * 例：14:00–17:00 / 每 2 小时 → 14:00、16:00；18:00 已过截止不排。24:00 不当落点。
 */
export function intervalSlotMinutes(start, end, intervalMs) {
    const step = Math.round(intervalMs / 60_000);
    if (step <= 0)
        return [];
    const slots = [];
    for (let minute = start; minute <= end && minute < INTERVAL_DAY_MINUTES; minute += step) {
        slots.push(minute);
    }
    return slots;
}
function startOfLocalDay(ts) {
    const date = new Date(ts);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
}
function addLocalDays(dayStart, days) {
    const date = new Date(dayStart);
    date.setDate(date.getDate() + days);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
}
function atLocalMinute(dayStart, minute) {
    const date = new Date(dayStart);
    date.setHours(0, 0, 0, 0);
    date.setMinutes(minute, 0, 0);
    return date.getTime();
}
/**
 * Next daily-window fire strictly after the last run (or after creation).
 * Each day restarts at the start minute: 09:00–17:00 every 2 hours is
 * 09:00, 11:00, 13:00, 15:00, 17:00.
 */
export function nextWindowIntervalRunTs(job, fallbackTs) {
    const window = intervalWindowMinutes(job);
    if (!window || typeof job.intervalMs !== "number" || job.intervalMs <= 0)
        return undefined;
    const slots = intervalSlotMinutes(window.start, window.end, job.intervalMs);
    if (slots.length === 0)
        return undefined;
    const createdAt = typeof job.createdAt === "number" ? job.createdAt : fallbackTs;
    const after = typeof job.lastRunAt === "number" ? job.lastRunAt : createdAt - 1;
    const rangeStart = typeof job.startDate === "number" ? job.startDate : startOfLocalDay(Math.min(after, fallbackTs));
    const rangeEnd = typeof job.endDate === "number" ? job.endDate : addLocalDays(startOfLocalDay(fallbackTs), 366);
    let day = startOfLocalDay(Math.max(rangeStart, after));
    const lastDay = startOfLocalDay(rangeEnd);
    for (let guard = 0; day <= lastDay && guard < 400; guard += 1) {
        for (const minute of slots) {
            const ts = atLocalMinute(day, minute);
            if (ts <= after || ts < rangeStart)
                continue;
            if (ts > rangeEnd)
                return undefined;
            return ts;
        }
        day = addLocalDays(day, 1);
    }
    return undefined;
}
/**
 * Every daily-window fire inside [fromTs, toTs]. Returns undefined when the job
 * has no daily window, so callers can fall back to the older cadence.
 */
export function windowIntervalOccurrences(job, fromTs, toTs, cap) {
    const window = intervalWindowMinutes(job);
    if (!window || typeof job.intervalMs !== "number" || job.intervalMs <= 0 || fromTs > toTs)
        return undefined;
    const slots = intervalSlotMinutes(window.start, window.end, job.intervalMs);
    const out = [];
    let day = startOfLocalDay(fromTs);
    const lastDay = startOfLocalDay(toTs);
    for (let guard = 0; day <= lastDay && out.length < cap && guard < 400; guard += 1) {
        for (const minute of slots) {
            const ts = atLocalMinute(day, minute);
            if (ts < fromTs || ts > toTs)
                continue;
            out.push(ts);
            if (out.length >= cap)
                break;
        }
        day = addLocalDays(day, 1);
    }
    return out;
}
/**
 * 按间隔任务能否生效：
 * 1. 执行间隔必须落在每日「开始～截止」窗口内。窗口仅 2 小时却每 3 小时 → 不通过。
 * 2. 从 `now` 起，生效日期区间里还要有至少一次落点。区间已经过完、或最后一天的落点都已过去 → 不通过。
 * 没有每日起止时间的旧任务不走这条规则。不沿用 createdAt / lastRunAt，避免编辑时把已经过去的落点当成还能执行。
 */
export function intervalExecutionsFitRange(job, now) {
    const window = intervalWindowMinutes(job);
    if (!window)
        return true;
    if (typeof job.intervalMs !== "number" || job.intervalMs <= 0)
        return false;
    const windowMs = (window.end - window.start) * 60_000;
    if (job.intervalMs > windowMs)
        return false;
    if (intervalSlotMinutes(window.start, window.end, job.intervalMs).length === 0)
        return false;
    const upcoming = nextWindowIntervalRunTs({
        intervalMs: job.intervalMs,
        intervalStartMinute: job.intervalStartMinute,
        intervalEndMinute: job.intervalEndMinute,
        startDate: job.startDate,
        endDate: job.endDate,
        createdAt: now,
    }, now);
    return upcoming !== undefined;
}
/**
 * Resolve the fixed-interval anchor.
 *
 * `startDate` is a date-only effective-window boundary (stored at 00:00), so it
 * must not move a task created later that day back to midnight. A future
 * effective start still delays the cadence until that date begins.
 * Daily-window jobs do not use this anchor.
 */
export function intervalAnchorTs(job, fallbackTs) {
    if (typeof job.lastRunAt === "number")
        return job.lastRunAt;
    const createdAt = typeof job.createdAt === "number" ? job.createdAt : fallbackTs;
    return typeof job.startDate === "number" ? Math.max(createdAt, job.startDate) : createdAt;
}
export function nextIntervalRunTs(job, fallbackTs) {
    if (typeof job.intervalMs !== "number" || job.intervalMs <= 0)
        return undefined;
    if (intervalWindowMinutes(job))
        return nextWindowIntervalRunTs(job, fallbackTs);
    return intervalAnchorTs(job, fallbackTs) + job.intervalMs;
}
export function isJobExpired(job, now) {
    return job.endDate !== undefined && now > job.endDate;
}
/** Shared prediction for the list and workspace precreation. Persisted window is inclusive.
 * The default horizon covers all daily/weekly/monthly presets, including skipped months.
 * Interval catch-up stays due now; this function does not advance its cadence anchor.
 */
export function nextJobRun(job, now, until) {
    if (isJobExpired(job, now))
        return undefined;
    const from = Math.max(now, job.startDate ?? now);
    const to = Math.min(until ?? from + 366 * 86_400_000, job.endDate ?? Infinity);
    if (from > to)
        return undefined;
    if (job.scheduleKind === "interval" && typeof job.intervalMs === "number" && job.intervalMs > 0) {
        const due = nextIntervalRunTs(job, now);
        if (due === undefined)
            return undefined;
        const next = Math.max(from, due);
        return next <= to ? next : undefined;
    }
    if (job.scheduleKind === "once") {
        if (job.startDate === undefined)
            return undefined;
        const fields = job.cron.trim().split(/\s+/);
        const date = new Date(job.startDate);
        date.setHours(Number(fields[1]), Number(fields[0]), 0, 0);
        const next = date.getTime();
        return next >= from && next <= to ? next : undefined;
    }
    // scheduleOccurrences floors to the minute; round up first so past/before-start ticks cannot leak in.
    return scheduleOccurrences(job, Math.ceil(from / 60_000) * 60_000, to, 1)[0];
}
/**
 * All planned occurrences of a job inside [fromTs, toTs], clipped to the effective
 * window — same per-kind semantics as nextJobRun above and the main-process planner
 * (interval off its anchor, once pinned to its startDate day, cycle off cron), so
 * quantity checks and the calendar agree on when a job fires.
 *
 * Interval cadence is minute-granularity at minimum (editor units), so a 30-day
 * window holds at most 43_200 points; the cap bounds pathological hand-edited data.
 */
export function jobOccurrencesInWindow(job, fromTs, toTs, now) {
    if (isJobExpired(job, now))
        return [];
    const from = Math.max(fromTs, job.startDate ?? fromTs);
    const to = Math.min(toTs, job.endDate ?? toTs);
    if (from > to)
        return [];
    if (job.scheduleKind === "interval" && typeof job.intervalMs === "number" && job.intervalMs > 0) {
        const windowed = windowIntervalOccurrences(job, from, to, 43_200);
        if (windowed)
            return windowed;
        const ms = job.intervalMs;
        const anchor = intervalAnchorTs(job, now);
        let first = anchor + ms;
        if (first < from)
            first = anchor + Math.ceil((from - anchor) / ms) * ms;
        const out = [];
        for (let t = first; t <= to && out.length < 43_200; t += ms)
            out.push(t);
        return out;
    }
    if (job.scheduleKind === "once") {
        if (job.startDate === undefined)
            return [];
        const fields = job.cron.trim().split(/\s+/);
        const date = new Date(job.startDate);
        date.setHours(Number(fields[1]), Number(fields[0]), 0, 0);
        const ts = date.getTime();
        return ts >= from && ts <= to ? [ts] : [];
    }
    // Cap matches the interval branch above: a hand-edited dense cron must not
    // under-count time-point buckets by silently truncating at the default 500.
    return scheduleOccurrences(job, Math.ceil(from / 60_000) * 60_000, to, 43_200);
}
/**
 * 需规《桌面端-自动化-任务数量限制》（JZA-MW-2026.01.10）：新建/编辑提交、停用任务
 * 重新启用时校验数量上限，超限 toast 提示且动作不生效。停用与已超过生效时间范围的
 * 任务不占名额（停用口径为 2026-10-12 与产品对齐结论）；存量超限任务照常执行，
 * 仅提交/启用动作受拦；停用与删除只腾名额，永远放行。
 */
export const MAX_ACTIVE_AUTOMATION_JOBS = 5;
export const MAX_AUTOMATION_JOBS_PER_TIMEPOINT = 5;
/** 「同一时间点」前瞻窗口：未来 30 天内逐分钟分桶（窗口长短为对齐口径，可调）。 */
export const AUTOMATION_TIMEPOINT_WINDOW_MS = 30 * 86_400_000;
/** 限额分母：启用中且未超过生效时间范围（停用、过期不计数）。 */
function countsTowardLimit(job, now) {
    return job.enabled !== false && !isJobExpired(job, now);
}
/**
 * 提交前数量校验。`candidate` 是本次提交（新建或编辑后）的任务，`existingJobs` 为
 * 当前账号的全部任务，编辑时同 id 的旧任务不计入。返回首个违规——并行上限优先于
 * 同一时间点上限（两条同超时先提示并行文案）；合规返回 null。
 *
 * `limits` 仅供测试/联调改写额度（默认取上面的常量）；运行期调用方不传。
 */
export function validateAutomationTaskCountLimits(existingJobs, candidate, now, limits = {}) {
    const activeLimit = limits.active ?? MAX_ACTIVE_AUTOMATION_JOBS;
    const timepointLimit = limits.timepoint ?? MAX_AUTOMATION_JOBS_PER_TIMEPOINT;
    const others = existingJobs.filter((job) => job.id !== candidate.id && countsTowardLimit(job, now));
    if (countsTowardLimit(candidate, now) && others.length + 1 > activeLimit) {
        return { kind: "active-count", limit: activeLimit };
    }
    const windowEnd = now + AUTOMATION_TIMEPOINT_WINDOW_MS;
    const buckets = new Map();
    const bump = (ts) => {
        const minute = Math.floor(ts / 60_000);
        buckets.set(minute, (buckets.get(minute) ?? 0) + 1);
    };
    for (const job of others) {
        for (const ts of jobOccurrencesInWindow(job, now, windowEnd, now))
            bump(ts);
    }
    if (countsTowardLimit(candidate, now)) {
        for (const ts of jobOccurrencesInWindow(candidate, now, windowEnd, now))
            bump(ts);
    }
    let violatedMinute;
    for (const [minute, count] of buckets) {
        if (count > timepointLimit && (violatedMinute === undefined || minute < violatedMinute)) {
            violatedMinute = minute;
        }
    }
    if (violatedMinute !== undefined) {
        return { kind: "timepoint-count", limit: timepointLimit, atTs: violatedMinute * 60_000 };
    }
    return null;
}
