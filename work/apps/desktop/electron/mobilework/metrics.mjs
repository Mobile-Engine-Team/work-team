// MobileWork operations metrics (管理者视图 / Phase 2).
//
// Records a metric event per task / automation run and rolls them up by day so
// the console dashboard never has to scan the full event log. Mirrors the data
//口径 from lingxixiaoban (DiaControlSummary / UsageStatistics / OperationDailyReport)
// but stays local-first (JSON under the account dir).

import {
  appendScopedJsonl,
  readScoped,
  readScopedJsonl,
  writeScoped,
} from "./store.mjs";

const RUNS_PATH = "analytics/runs.jsonl";
const ROLLUP_PATH = "analytics/daily-rollups.json";

/** YYYY-MM-DD in local time for a given epoch ms. */
function dayKey(ts) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function emptyDay() {
  return {
    tokensInput: 0,
    tokensOutput: 0,
    tokensTotal: 0,
    tasksCreated: 0,
    tasksCompleted: 0,
    tasksFailed: 0,
    tasksRunning: 0,
    automationRuns: 0,
    automationSuccess: 0,
    automationFailed: 0,
    durationMsTotal: 0,
    durationCount: 0,
  };
}

/**
 * Record a metric event.
 * event = {
 *   type: "task" | "automation" | "expert" | "team",
 *   name, instanceId,
 *   status: "completed" | "failed" | "running" | "created",
 *   tokensInput, tokensOutput, durationMs, ts
 * }
 */
export async function recordRun(accId, event) {
  const ts = event.ts || Date.now();
  const record = { ...event, ts };
  await appendScopedJsonl(accId, RUNS_PATH, record);
  await applyToRollup(accId, record);
  return { ok: true };
}

async function applyToRollup(accId, record) {
  const rollups = await readScoped(accId, ROLLUP_PATH, { days: {} });
  if (!rollups.days) rollups.days = {};
  const key = dayKey(record.ts);
  const day = rollups.days[key] || emptyDay();

  const tin = Number(record.tokensInput) || 0;
  const tout = Number(record.tokensOutput) || 0;
  day.tokensInput += tin;
  day.tokensOutput += tout;
  day.tokensTotal += tin + tout;

  if (record.type === "automation") {
    if (record.status !== "created") day.automationRuns += 1;
    if (record.status === "completed") day.automationSuccess += 1;
    if (record.status === "failed") day.automationFailed += 1;
  } else {
    if (record.status === "created") day.tasksCreated += 1;
    if (record.status === "completed") day.tasksCompleted += 1;
    if (record.status === "failed") day.tasksFailed += 1;
  }

  if (Number(record.durationMs) > 0) {
    day.durationMsTotal += Number(record.durationMs);
    day.durationCount += 1;
  }

  rollups.days[key] = day;
  await writeScoped(accId, ROLLUP_PATH, rollups);
}

/** Overview KPIs + daily trend for a date range (inclusive, YYYY-MM-DD). */
export async function getOverview(accId, fromDay, toDay) {
  const rollups = await readScoped(accId, ROLLUP_PATH, { days: {} });
  const days = rollups.days || {};
  const keys = Object.keys(days)
    .filter((k) => (!fromDay || k >= fromDay) && (!toDay || k <= toDay))
    .sort();

  const totals = emptyDay();
  const trend = [];
  for (const k of keys) {
    const d = days[k];
    for (const field of Object.keys(totals)) {
      totals[field] += d[field] || 0;
    }
    trend.push({ day: k, ...d });
  }

  const avgDurationMs = totals.durationCount > 0 ? Math.round(totals.durationMsTotal / totals.durationCount) : 0;
  const automationSuccessRate =
    totals.automationRuns > 0 ? totals.automationSuccess / totals.automationRuns : 0;

  return {
    kpis: {
      tokensInput: totals.tokensInput,
      tokensOutput: totals.tokensOutput,
      tokensTotal: totals.tokensTotal,
      tasksCreated: totals.tasksCreated,
      tasksCompleted: totals.tasksCompleted,
      tasksFailed: totals.tasksFailed,
      tasksRunning: totals.tasksRunning,
      automationRuns: totals.automationRuns,
      automationSuccess: totals.automationSuccess,
      automationSuccessRate,
      avgDurationMs,
    },
    trend,
  };
}

/** Per-agent breakdown (by instance) from the raw event log. */
export async function getAgentDetails(accId, fromTs, toTs) {
  const runs = await readScopedJsonl(accId, RUNS_PATH);
  const byInstance = new Map();
  for (const r of runs) {
    if (fromTs && r.ts < fromTs) continue;
    if (toTs && r.ts > toTs) continue;
    const id = r.instanceId || r.name || r.type;
    const entry =
      byInstance.get(id) ||
      {
        instanceId: id,
        name: r.name || id,
        type: r.type || "task",
        runs: 0,
        success: 0,
        failed: 0,
        tokensTotal: 0,
        lastActive: 0,
      };
    if (r.status !== "created") entry.runs += 1;
    if (r.status === "completed") entry.success += 1;
    if (r.status === "failed") entry.failed += 1;
    entry.tokensTotal += (Number(r.tokensInput) || 0) + (Number(r.tokensOutput) || 0);
    entry.lastActive = Math.max(entry.lastActive, r.ts);
    byInstance.set(id, entry);
  }
  return Array.from(byInstance.values())
    .map((e) => ({ ...e, successRate: e.runs > 0 ? e.success / e.runs : 0 }))
    .sort((a, b) => b.lastActive - a.lastActive);
}

/** CSV export of the daily rollup for the given range. */
export async function exportCsv(accId, fromDay, toDay) {
  const { trend } = await getOverview(accId, fromDay, toDay);
  const header = [
    "日期",
    "Token输入",
    "Token输出",
    "Token合计",
    "新增任务",
    "完成任务",
    "失败任务",
    "自动化执行",
    "自动化成功",
  ];
  const rows = trend.map((d) =>
    [
      d.day,
      d.tokensInput,
      d.tokensOutput,
      d.tokensTotal,
      d.tasksCreated,
      d.tasksCompleted,
      d.tasksFailed,
      d.automationRuns,
      d.automationSuccess,
    ].join(","),
  );
  return [header.join(","), ...rows].join("\n");
}
