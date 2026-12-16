import { describe, expect, it } from "bun:test";

import type { AutomationJob } from "../auth/mobilework-client";
import {
  AUTOMATION_TIMEPOINT_WINDOW_MS,
  MAX_ACTIVE_AUTOMATION_JOBS,
  MAX_AUTOMATION_JOBS_PER_TIMEPOINT,
  validateAutomationTaskCountLimits,
} from "./task-count-limits";

/**
 * 需规（JZA-MW-2026.01.10）提交校验的口径回归：
 * - 分母 = 启用中且未过期；停用、已超过生效时间范围的不占名额。
 * - 并行生效上限只看数量；同一时间点上限看未来 30 天逐分钟分桶（含月度任务、间隔任务、单次任务）。
 * - 编辑排除自身；存量已超限时编辑同样被拦；启用/停用开关不经过本校验（不在本模块）。
 * - 两个额度都从常量取；分桶用例显式传 limits 放大并行上限，避免并行上限先命中。
 */

const NOW = new Date(2026, 9, 12, 10, 30).getTime(); // 2026-10-12 10:30（本地时区）
const DAILY_9 = "0 9 * * *";
const TOMORROW_9 = new Date(2026, 9, 13, 9, 0).getTime();

const ACTIVE = MAX_ACTIVE_AUTOMATION_JOBS;
const POINT = MAX_AUTOMATION_JOBS_PER_TIMEPOINT;
/** 只验分桶规则：并行上限放大到不可达，保证命中的只能是时间点上限。 */
const BUCKET_ONLY = { active: 1000, timepoint: POINT };

function makeJob(id: string, overrides: Partial<AutomationJob> = {}): AutomationJob {
  return { id, name: id, prompt: "p", cron: DAILY_9, mode: "ask", enabled: true, ...overrides };
}

/** n 条各占独立分钟（每天 9 点 i 分）的任务，互不撞时间点，仅用于撑数量。 */
function spreadJobs(n: number, overrides: Partial<AutomationJob> = {}): AutomationJob[] {
  return Array.from({ length: n }, (_, i) => makeJob(`job-${i}`, { cron: `${i % 60} 9 * * *`, ...overrides }));
}

/** 额度调大后这些用例要逐分钟扫未来 30 天，机器有负载时会超过 bun 默认的 5s 超时；
 *  给足预算，别让它冒充代码回归。 */
const SLOW = 30_000;

describe(`并行生效任务 ≤ ${ACTIVE}`, () => {
  it(`${ACTIVE - 1} 条生效 + 新建 → 通过`, () => {
    expect(validateAutomationTaskCountLimits(spreadJobs(ACTIVE - 1), makeJob("new"), NOW)).toBeNull();
  }, SLOW);

  it(`${ACTIVE} 条生效 + 新建 → 拦截`, () => {
    const violation = validateAutomationTaskCountLimits(spreadJobs(ACTIVE), makeJob("new"), NOW);
    expect(violation).toEqual({ kind: "active-count", limit: ACTIVE });
  }, SLOW);

  it("停用与已超过生效时间范围的不占名额", () => {
    // 满额里 1 条停用、1 条已过期 → 生效只剩 ACTIVE - 2 条，新建后仍在上限内。
    const jobs = spreadJobs(ACTIVE).map((job, i) =>
      i === 0 ? { ...job, enabled: false } : i === 1 ? { ...job, endDate: NOW - 1 } : job,
    );
    expect(validateAutomationTaskCountLimits(jobs, makeJob("new"), NOW)).toBeNull();
  }, SLOW);

  it("编辑排除自身：满额里含自己 → 通过", () => {
    const existing = spreadJobs(ACTIVE);
    expect(validateAutomationTaskCountLimits(existing, makeJob("job-0", { name: "改名" }), NOW)).toBeNull();
  }, SLOW);

  it("生效开始时间在未来的任务仍占名额", () => {
    const futureStart = NOW + 40 * 86_400_000;
    const jobs = spreadJobs(ACTIVE, { startDate: futureStart, endDate: futureStart + 86_400_000 });
    const violation = validateAutomationTaskCountLimits(jobs, makeJob("new"), NOW);
    expect(violation).toEqual({ kind: "active-count", limit: ACTIVE });
  }, SLOW);

  it("候选自身停用（编辑停用任务）不触发并行上限", () => {
    expect(validateAutomationTaskCountLimits(spreadJobs(ACTIVE), makeJob("new", { enabled: false }), NOW)).toBeNull();
  }, SLOW);
});

describe(`同一时间点 ≤ ${POINT}（未来 30 天逐分钟分桶）`, () => {
  it(`${POINT} 条每日 9:00 + 新建每日 9:00 → 拦在下一个撞车分钟`, () => {
    const existing = Array.from({ length: POINT }, (_, i) => makeJob(`daily-${i}`));
    const violation = validateAutomationTaskCountLimits(existing, makeJob("new"), NOW, BUCKET_ONLY);
    expect(violation).toEqual({
      kind: "timepoint-count",
      limit: POINT,
      atTs: TOMORROW_9,
    });
  });

  it("错开分钟（每日 10:00）→ 通过", () => {
    const existing = Array.from({ length: POINT }, (_, i) => makeJob(`daily-${i}`));
    expect(
      validateAutomationTaskCountLimits(existing, makeJob("new", { cron: "0 10 * * *" }), NOW, BUCKET_ONLY),
    ).toBeNull();
  });

  it("月度任务与每日任务在每月 15 日 9:00 撞车（窗口内可见）", () => {
    const monthly = Array.from({ length: POINT }, (_, i) => makeJob(`m-${i}`, { cron: "0 9 15 * *" }));
    const violation = validateAutomationTaskCountLimits(monthly, makeJob("new"), NOW, BUCKET_ONLY);
    expect(violation).toEqual({
      kind: "timepoint-count",
      limit: POINT,
      atTs: new Date(2026, 9, 15, 9, 0).getTime(),
    });
  });

  it("撞车点在 30 天窗口之外 → 不拦", () => {
    const start = NOW + AUTOMATION_TIMEPOINT_WINDOW_MS + 86_400_000;
    const far = Array.from({ length: POINT }, (_, i) =>
      makeJob(`far-${i}`, { startDate: start, endDate: start + 86_400_000 }),
    );
    expect(validateAutomationTaskCountLimits(far, makeJob("new"), NOW, BUCKET_ONLY)).toBeNull();
  });

  it("间隔任务按锚点参与分桶", () => {
    const hourly = Array.from({ length: POINT }, (_, i) =>
      makeJob(`itv-${i}`, { scheduleKind: "interval", intervalMs: 3_600_000, createdAt: NOW, cron: "" }),
    );
    const candidate = makeJob("new", { scheduleKind: "interval", intervalMs: 3_600_000, createdAt: NOW, cron: "" });
    const violation = validateAutomationTaskCountLimits(hourly, candidate, NOW, BUCKET_ONLY);
    expect(violation).toEqual({
      kind: "timepoint-count",
      limit: POINT,
      atTs: NOW + 3_600_000,
    });
  });

  it("单次任务只计所选那天的一次，不同天的单次互不撞车", () => {
    const dayA = new Date(2026, 9, 20, 0, 0).getTime();
    const dayB = new Date(2026, 9, 21, 0, 0).getTime();
    const onceA = Array.from({ length: POINT }, (_, i) =>
      makeJob(`onceA-${i}`, { scheduleKind: "once", startDate: dayA, endDate: dayA + 86_399_000 }),
    );
    expect(
      validateAutomationTaskCountLimits(
        onceA,
        makeJob("once-b", { scheduleKind: "once", startDate: dayB }),
        NOW,
        BUCKET_ONLY,
      ),
    ).toBeNull();
    expect(
      validateAutomationTaskCountLimits(
        onceA,
        makeJob("once-a", { scheduleKind: "once", startDate: dayA }),
        NOW,
        BUCKET_ONLY,
      ),
    ).toEqual({
      kind: "timepoint-count",
      limit: POINT,
      atTs: new Date(2026, 9, 20, 9, 0).getTime(),
    });
  });

  it("已过期的同分钟任务不参与分桶", () => {
    const existing = Array.from({ length: POINT }, (_, i) =>
      i === 0 ? makeJob(`daily-${i}`, { endDate: NOW - 1 }) : makeJob(`daily-${i}`),
    );
    expect(validateAutomationTaskCountLimits(existing, makeJob("new"), NOW, BUCKET_ONLY)).toBeNull();
  });

  it("存量同分钟已超限时，编辑（不撞车的候选）同样被拦", () => {
    const over = Array.from({ length: POINT + 1 }, (_, i) => makeJob(`over-${i}`));
    const violation = validateAutomationTaskCountLimits(over, makeJob("edit", { cron: "0 15 * * *" }), NOW, BUCKET_ONLY);
    expect(violation).toEqual({
      kind: "timepoint-count",
      limit: POINT,
      atTs: TOMORROW_9,
    });
  });
});

describe("两条上限同时超出", () => {
  it("先报并行上限", () => {
    const existing = Array.from({ length: ACTIVE }, (_, i) => makeJob(`same-${i}`));
    const violation = validateAutomationTaskCountLimits(existing, makeJob("new"), NOW);
    expect(violation?.kind).toBe("active-count");
  });
});
