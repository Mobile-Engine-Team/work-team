// MobileWork automation backend (Phase 6).
//
// Local-first scheduler: jobs live under the account dir, runs are appended to
// a history file, and a lightweight cron evaluator computes upcoming occurrences
// for the calendar view. Mirrors lingxixiaoban's schedule口径 (cron + run
// history + missed-run tracking) but stays local JSON.
//
// NOTE: the actual job *execution* (spawning an agent task) is owned by the
// renderer/engine; this module owns scheduling math, persistence, and metrics.

import { MAX_AUTOMATION_BATCH, cronOccurrences, intervalAnchorTs as intervalAnchor, scheduleOccurrences, validateAutomationTaskCountLimits, windowIntervalOccurrences } from "@openwork/types/automation-schedule";
export { cronOccurrences } from "@openwork/types/automation-schedule";

import { readScoped, writeScoped, readScopedJsonl } from "./store.mjs";

function assertTaskLimits(jobs, candidate) {
  const violation = validateAutomationTaskCountLimits(jobs, candidate, Date.now());
  if (violation) throw new Error(violation.kind === "active-count" ? "并行任务数最多可创建50条" : "同一时间点最多可创建10条任务");
}

const JOBS_PATH = "automations/registry.json";
const RUNS_PATH = "automations/runs.json";

// All job mutations share one queue. The registry is a single JSON document,
// so concurrent read-modify-write operations otherwise lose unrelated fields.
let jobMutationTail = Promise.resolve();

/**
 * @template T
 * @param {() => Promise<T>} operation
 * @returns {Promise<T>}
 */
function mutateJobs(operation) {
  const result = jobMutationTail.then(operation, operation);
  jobMutationTail = result.then(() => undefined, () => undefined);
  return result;
}

export async function listJobs(accId) {
  const data = await readScoped(accId, JOBS_PATH, { jobs: [] });
  return Array.isArray(data?.jobs) ? data.jobs : [];
}

export async function saveJob(accId, job) {
  return mutateJobs(async () => {
    const jobs = await listJobs(accId);
    const idx = jobs.findIndex((j) => j.id === job.id);
    const now = Date.now();
    const current = idx >= 0 ? jobs[idx] : null;
    const next = {
      ...job,
      useDefaultWorkspace: current && current.workspace === job.workspace ? current.useDefaultWorkspace : job.useDefaultWorkspace,
      executionWorkspaceId: current?.workspace === job.workspace ? current?.executionWorkspaceId : undefined,
      ...(current?.lastRunAt !== undefined ? { lastRunAt: current.lastRunAt } : {}),
      ...(current?.autoWorkspaceId !== undefined ? { autoWorkspaceId: current.autoWorkspaceId } : {}),
      ...(current?.sessionIds !== undefined ? { sessionIds: current.sessionIds } : {}),
      ...(current?.creationRequestId ? { creationRequestId: current.creationRequestId, creationFingerprint: current.creationFingerprint } : {}),
      updatedAt: now,
      createdAt: job.createdAt || current?.createdAt || now,
    };
    assertTaskLimits(jobs, next);
    if (idx >= 0) jobs[idx] = next;
    else jobs.push(next);
    await writeScoped(accId, JOBS_PATH, { jobs });
    return next;
  });
}

/** 一批新任务只写一次；校验所依据的快照已变化时拒绝，避免覆盖并发编辑。 */
export async function createJobs(accId, input) {
  return mutateJobs(async () => {
    const jobs = await listJobs(accId);
    const { requestId, fingerprint, expectedJobs, drafts } = input;
    if (typeof requestId !== "string" || !requestId || typeof fingerprint !== "string" || !Array.isArray(drafts) || drafts.length < 1 || drafts.length > MAX_AUTOMATION_BATCH) throw new Error("自动化创建参数不合法。");
    const existing = jobs.filter((job) => job.creationRequestId === requestId);
    if (existing.length) {
      if (existing.some((job) => job.creationFingerprint !== fingerprint)) throw new Error("该创建请求已经完成，不能使用同一请求修改任务。");
      return existing;
    }
    if (JSON.stringify(jobs) !== JSON.stringify(expectedJobs)) throw new Error("任务列表已经变化，请重新尝试创建。");
    const ids = new Set(jobs.map((job) => job.id));
    for (const job of drafts) {
      if (!job.id || ids.has(job.id) || !job.prompt?.trim() || !job.model?.trim()) throw new Error("自动化任务参数不合法或标识重复。");
      ids.add(job.id);
    }
    const now = Date.now();
    const created = drafts.map((job) => ({ ...job, enabled: true, creationRequestId: requestId, creationFingerprint: fingerprint, createdAt: now, updatedAt: now }));
    const checked = [...jobs];
    for (const job of created) { assertTaskLimits(checked, job); checked.push(job); }
    await writeScoped(accId, JOBS_PATH, { jobs: checked });
    return created;
  });
}

/** Merge scheduler-owned runtime fields without replacing the editor-owned job. */
export async function patchJob(accId, jobId, patch) {
  return mutateJobs(async () => {
    const jobs = await listJobs(accId);
    const idx = jobs.findIndex((job) => job.id === jobId);
    if (idx < 0) return null;
    const runtimePatch = {
      ...(Object.hasOwn(patch, "lastRunAt") ? { lastRunAt: patch.lastRunAt } : {}),
      ...(Object.hasOwn(patch, "autoWorkspaceId") ? { autoWorkspaceId: patch.autoWorkspaceId } : {}),
      ...(Object.hasOwn(patch, "executionWorkspaceId") ? { executionWorkspaceId: patch.executionWorkspaceId } : {}),
    };
    const next = { ...jobs[idx], ...runtimePatch, id: jobId, updatedAt: Date.now() };
    jobs[idx] = next;
    await writeScoped(accId, JOBS_PATH, { jobs });
    return next;
  });
}

export async function linkJobSession(accId, jobId, link) {
  return mutateJobs(async () => {
    const jobs = await listJobs(accId);
    const idx = jobs.findIndex((job) => job.id === jobId);
    if (idx < 0) return null;
    const current = Array.isArray(jobs[idx].sessionIds) ? jobs[idx].sessionIds : [];
    const sessionIds = current.some(
      (entry) => entry.sessionId === link.sessionId && entry.workspaceId === link.workspaceId,
    )
      ? current
      : [...current, link];
    const next = { ...jobs[idx], sessionIds, updatedAt: Date.now() };
    jobs[idx] = next;
    await writeScoped(accId, JOBS_PATH, { jobs });
    return next;
  });
}

export async function unlinkJobSession(accId, jobId, sessionId) {
  return mutateJobs(async () => {
    const jobs = await listJobs(accId);
    const idx = jobs.findIndex((job) => job.id === jobId);
    if (idx < 0) return null;
    const current = Array.isArray(jobs[idx].sessionIds) ? jobs[idx].sessionIds : [];
    const next = {
      ...jobs[idx],
      sessionIds: current.filter((entry) => entry.sessionId !== sessionId),
      updatedAt: Date.now(),
    };
    jobs[idx] = next;
    await writeScoped(accId, JOBS_PATH, { jobs });
    return next;
  });
}

export async function deleteJob(accId, jobId) {
  return mutateJobs(async () => {
    const jobs = (await listJobs(accId)).filter((j) => j.id !== jobId);
    await writeScoped(accId, JOBS_PATH, { jobs });
    return { ok: true };
  });
}

export async function setJobEnabled(accId, jobId, enabled) {
  return mutateJobs(async () => {
    const jobs = await listJobs(accId);
    const idx = jobs.findIndex((j) => j.id === jobId);
    if (idx < 0) return { ok: false, error: "任务不存在" };
    if (enabled) assertTaskLimits(jobs, { ...jobs[idx], enabled });
    jobs[idx] = { ...jobs[idx], enabled, updatedAt: Date.now() };
    await writeScoped(accId, JOBS_PATH, { jobs });
    return { ok: true };
  });
}

export async function recordRun(accId, run) {
  const record = { ...run, ts: run.ts || Date.now() };
  const runs = await listRuns(accId);
  runs.push(record);
  await writeScoped(accId, RUNS_PATH, { runs });
  return { ok: true };
}

/** 同一次执行的终态写回原记录。身份是 jobId + ts，不改这两项，避免运行中和结束后变成两条。 */
export async function updateRun(accId, jobId, runTs, patch) {
  const runs = await listRuns(accId);
  const idx = runs.findIndex((run) => run.jobId === jobId && run.ts === runTs);
  if (idx < 0) return { ok: false };
  const next = { ...runs[idx] };
  for (const key of ["jobName", "status", "durationMs", "error", "summary", "artifacts", "modelLabel", "sessionId", "workspaceId"]) {
    if (patch && Object.prototype.hasOwnProperty.call(patch, key) && patch[key] !== undefined) next[key] = patch[key];
  }
  runs[idx] = next;
  await writeScoped(accId, RUNS_PATH, { runs });
  return { ok: true };
}

export async function listRuns(accId) {
  const data = await readScoped(accId, RUNS_PATH, null);
  if (data && Array.isArray(data.runs)) return data.runs;
  const legacy = await readScopedJsonl(accId, "automations/runs.jsonl");
  if (legacy.length) {
    await writeScoped(accId, RUNS_PATH, { runs: legacy });
    return legacy;
  }
  return [];
}

export async function deleteRun(accId, jobId, runTs) {
  const data = await readScoped(accId, RUNS_PATH, { runs: [] });
  const runs = Array.isArray(data?.runs) ? data.runs : [];
  const filtered = runs.filter((r) => !(r.jobId === jobId && r.ts === runTs));
  await writeScoped(accId, RUNS_PATH, { runs: filtered });
  return { ok: true };
}

/**
 * 删除某个任务的全部运行历史。删除任务时调用 —— 否则 runs.json 里会残留指向已删除
 * 会话的记录,「跳转至任务」点开只会提示任务已被删除。
 */
export async function deleteRunsForJob(accId, jobId) {
  const data = await readScoped(accId, RUNS_PATH, { runs: [] });
  const runs = Array.isArray(data?.runs) ? data.runs : [];
  await writeScoped(accId, RUNS_PATH, { runs: runs.filter((r) => r.jobId !== jobId) });
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Minimal cron evaluator. Supports standard 5-field cron
// (minute hour day-of-month month day-of-week) plus our simple presets stored
// as cron strings. Used to compute upcoming occurrences for the calendar.
// ---------------------------------------------------------------------------

function intervalOccurrences(job, fromTs, toTs, cap = 500) {
  const out = [];
  const ms = job.intervalMs;
  if (!ms || ms <= 0) return out;
  const windowed = windowIntervalOccurrences(job, fromTs, toTs, cap);
  if (windowed) return windowed;
  const anchor = intervalAnchor(job, fromTs);
  let first = anchor + ms;
  if (first < fromTs) first = anchor + Math.ceil((fromTs - anchor) / ms) * ms;
  for (let t = first; t <= toTs && out.length < cap; t += ms) out.push(t);
  return out;
}

/** Planned occurrences for any job — interval jobs off intervalMs, others off cron. */
function jobOccurrences(job, fromTs, toTs, cap = 500) {
  if (job.scheduleKind === "interval" && job.intervalMs > 0) return intervalOccurrences(job, fromTs, toTs, cap);
  return scheduleOccurrences(job, fromTs, toTs, cap);
}

/**
 * Calendar data: merge planned occurrences (from each enabled job's schedule) with
 * actual run history for a date range. Returns events grouped for the UI.
 */
export async function calendarEvents(accId, fromTs, toTs) {
  const jobs = await listJobs(accId);
  const runs = await listRuns(accId);
  const events = [];

  for (const job of jobs) {
    if (!job.cron && !(job.scheduleKind === "interval" && job.intervalMs > 0)) continue;
    // Planned occurrences (only future ones are "planned"; past handled by runs).
    const now = Date.now();
    const planFrom = Math.max(fromTs, now);
    if (job.enabled !== false) {
      for (const ts of jobOccurrences(job, planFrom, toTs)) {
        events.push({ type: "planned", jobId: job.id, jobName: job.name, ts, status: "planned" });
      }
    }
  }

  for (const run of runs) {
    if (run.ts < fromTs || run.ts > toTs) continue;
    events.push({
      type: "run",
      jobId: run.jobId,
      jobName: run.jobName,
      ts: run.ts,
      status: run.status || "completed",
      durationMs: run.durationMs,
      error: run.error,
    });
  }

  return events.sort((a, b) => a.ts - b.ts);
}

/** Next upcoming occurrence timestamp for a job, or null. */
export async function nextOccurrence(accId, jobId) {
  const jobs = await listJobs(accId);
  const job = jobs.find((j) => j.id === jobId);
  if (!job) return null;
  const now = Date.now();
  const found = jobOccurrences(job, now, now + 1000 * 60 * 60 * 24 * 60, 1);
  return found[0] ?? null;
}
