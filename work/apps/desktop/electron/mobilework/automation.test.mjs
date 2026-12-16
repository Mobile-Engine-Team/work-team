import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import * as automation from "./automation.mjs";
import * as store from "./store.mjs";

let tempDir = "";

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(os.tmpdir(), "mobilework-automation-test-"));
  store._setConfigDir(tempDir);
});

afterEach(async () => {
  store._resetConfigDir();
  if (tempDir && existsSync(tempDir)) await rm(tempDir, { recursive: true, force: true });
});

describe("automation job runtime mutations", () => {
  it("preserves runtime workspace bindings through edits and patches", async () => {
    const accountId = "account-layout";
    const created = await automation.saveJob(accountId, { id: "new", name: "新自动化", useDefaultWorkspace: true });
    assert.equal(Object.hasOwn(created, "workspaceLayoutVersion"), false);
    await automation.patchJob(accountId, created.id, { executionWorkspaceId: "allocated", autoWorkspaceId: "allocated" });
    const edited = await automation.saveJob(accountId, { id: created.id, name: "改执行时间", useDefaultWorkspace: false });
    assert.equal(edited.executionWorkspaceId, "allocated");
    assert.equal(edited.autoWorkspaceId, "allocated");
    assert.equal(edited.useDefaultWorkspace, true);
    const rebound = await automation.saveJob(accountId, { ...edited, workspace: "user-chosen", useDefaultWorkspace: false });
    assert.equal(rebound.executionWorkspaceId, undefined);
    assert.equal(rebound.useDefaultWorkspace, false);
  });

  it("anchors a new interval at creation time instead of date-only midnight", async () => {
    const accountId = "account-schedule";
    const createdAt = Date.now();
    const midnight = new Date(createdAt);
    midnight.setHours(0, 0, 0, 0);
    const intervalMs = 30 * 60_000;
    await automation.saveJob(accountId, {
      id: "job-schedule",
      name: "半小时任务",
      cron: "",
      scheduleKind: "interval",
      intervalMs,
      startDate: midnight.getTime(),
      createdAt,
      enabled: true,
    });

    assert.equal(await automation.nextOccurrence(accountId, "job-schedule"), createdAt + intervalMs);
  });

  it("restarts an interval inside each day's start and end", async () => {
    const accountId = "account-window";
    const now = Date.now();
    const day = new Date(now);
    day.setHours(0, 0, 0, 0);
    await automation.saveJob(accountId, {
      id: "job-window",
      name: "工作时间",
      cron: "",
      scheduleKind: "interval",
      intervalMs: 2 * 3_600_000,
      intervalStartMinute: 9 * 60,
      intervalEndMinute: 17 * 60,
      startDate: day.getTime(),
      createdAt: now,
      enabled: true,
    });
    const end = new Date(day);
    end.setHours(17, 0, 0, 0);
    let cursor = new Date(day);
    cursor.setHours(9, 0, 0, 0);
    while (cursor.getTime() < now) cursor = new Date(cursor.getTime() + 2 * 3_600_000);
    if (cursor.getTime() > end.getTime()) {
      cursor = new Date(day);
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(9, 0, 0, 0);
    }
    assert.equal(await automation.nextOccurrence(accountId, "job-window"), cursor.getTime());
  });

  it("preserves independently patched scheduler and workspace fields", async () => {
    const accountId = "account-a";
    await automation.saveJob(accountId, {
      id: "job-1",
      name: "每 30 分钟任务",
      cron: "",
      scheduleKind: "interval",
      intervalMs: 30 * 60_000,
      enabled: true,
    });

    await Promise.all([
      automation.patchJob(accountId, "job-1", { lastRunAt: 1000 }),
      automation.patchJob(accountId, "job-1", { autoWorkspaceId: "ws-auto" }),
      automation.linkJobSession(accountId, "job-1", {
        sessionId: "ses-1",
        workspaceId: "ws-auto",
      }),
    ]);

    const [job] = await automation.listJobs(accountId);
    assert.equal(job.lastRunAt, 1000);
    assert.equal(job.autoWorkspaceId, "ws-auto");
    assert.deepEqual(job.sessionIds, [{ sessionId: "ses-1", workspaceId: "ws-auto" }]);

    await automation.saveJob(accountId, {
      id: "job-1",
      name: "编辑后的名称",
      cron: "",
      scheduleKind: "interval",
      intervalMs: 30 * 60_000,
      enabled: true,
    });
    const [editedJob] = await automation.listJobs(accountId);
    assert.equal(editedJob.name, "编辑后的名称");
    assert.equal(editedJob.lastRunAt, 1000);
    assert.equal(editedJob.autoWorkspaceId, "ws-auto");
    assert.deepEqual(editedJob.sessionIds, [{ sessionId: "ses-1", workspaceId: "ws-auto" }]);
  });

  it("deduplicates and removes session links without replacing other runtime fields", async () => {
    const accountId = "account-b";
    await automation.saveJob(accountId, {
      id: "job-2",
      name: "删除测试",
      cron: "",
      enabled: true,
      lastRunAt: 2000,
    });
    const link = { sessionId: "ses-2", workspaceId: "ws-2" };
    await automation.linkJobSession(accountId, "job-2", link);
    await automation.linkJobSession(accountId, "job-2", link);
    await automation.unlinkJobSession(accountId, "job-2", link.sessionId);

    const [job] = await automation.listJobs(accountId);
    assert.equal(job.lastRunAt, 2000);
    assert.deepEqual(job.sessionIds, []);
  });
});


describe("对话创建批次", () => {
  const draft = (id) => ({ id, name: id, prompt: "生成日报", model: "mw-auto/auto", cron: "0 9 * * *", mode: "craft", enabled: true });
  it("整批保存且重复请求不会重复创建", async () => {
    const input = { requestId: "r1", fingerprint: "f1", expectedJobs: [], drafts: [draft("a"), draft("b")] };
    const [first, second] = await Promise.all([automation.createJobs("batch", input), automation.createJobs("batch", input)]);
    assert.deepEqual(first, second);
    assert.equal((await automation.listJobs("batch")).length, 2);
    await assert.rejects(automation.createJobs("batch", { ...input, fingerprint: "changed" }));
  });
  it("并发变更后拒绝旧快照，不部分保存或覆盖任务", async () => {
    await automation.saveJob("batch", draft("existing"));
    await assert.rejects(automation.createJobs("batch", { requestId: "r2", fingerprint: "f2", expectedJobs: [], drafts: [draft("a")] }));
    assert.deepEqual((await automation.listJobs("batch")).map(j => j.id), ["existing"]);
  });
  it("超量或批次内部重复标识时整批不写入", async () => {
    for (const drafts of [Array.from({ length: 6 }, (_, i) => draft(String(i))), [draft("a"), draft("a")]]) {
      await assert.rejects(automation.createJobs("batch", { requestId: "r3", fingerprint: "f3", expectedJobs: [], drafts }));
      assert.deepEqual(await automation.listJobs("batch"), []);
    }
  });
});


it("手动保存与模型批次共同遵守同时间点上限，失败整批不写", async () => {
  const existing = Array.from({ length: 10 }, (_, i) => ({ id: "old-" + i, name: "旧任务", prompt: "日报", model: "mw-auto/auto", cron: "0 9 * * *", enabled: true }));
  await store.writeScoped("limit", "automations/registry.json", { jobs: existing });
  const draft = { ...existing[0], id: "new" };
  await assert.rejects(automation.saveJob("limit", draft), /同一时间点/);
  await assert.rejects(automation.createJobs("limit", { requestId: "limit-request", fingerprint: "limit", expectedJobs: existing, drafts: [draft] }), /同一时间点/);
  assert.equal((await automation.listJobs("limit")).length, 10);
  await automation.setJobEnabled("limit", "old-0", false);
  assert.equal((await automation.createJobs("limit", { requestId: "limit-request", fingerprint: "limit", expectedJobs: await automation.listJobs("limit"), drafts: [draft] })).length, 1);
});

it("运行中记录按同一次执行更新为终态，找不到时不新建", async () => {
  const accountId = "account-runs";
  const started = 1_700_000_000_000;
  await automation.recordRun(accountId, {
    jobId: "job-a",
    jobName: "日报",
    status: "running",
    ts: started,
    sessionId: "ses-1",
    workspaceId: "ws-1",
  });
  await automation.recordRun(accountId, {
    jobId: "job-b",
    jobName: "别的任务",
    status: "running",
    ts: started,
  });

  const updated = await automation.updateRun(accountId, "job-a", started, {
    status: "completed",
    durationMs: 1200,
    summary: "已生成",
    ts: started + 999,
    jobId: "job-other",
  });
  assert.equal(updated.ok, true);
  const runs = await automation.listRuns(accountId);
  assert.equal(runs.length, 2);
  const finished = runs.find((run) => run.jobId === "job-a");
  assert.equal(finished.status, "completed");
  assert.equal(finished.ts, started);
  assert.equal(finished.durationMs, 1200);
  assert.equal(finished.summary, "已生成");
  assert.equal(finished.sessionId, "ses-1");
  assert.equal(runs.find((run) => run.jobId === "job-b").status, "running");

  const missing = await automation.updateRun(accountId, "job-a", started + 1, { status: "failed", error: "丢失" });
  assert.equal(missing.ok, false);
  assert.equal((await automation.listRuns(accountId)).length, 2);
});

it("手动编辑保留创建请求标记，迟到重试不重复创建或覆盖修改", async () => {
  const input = { requestId: "edited-request", fingerprint: "original", expectedJobs: [], drafts: [{ id: "edited", prompt: "原任务", model: "provider/model", cron: "0 9 * * *" }] };
  await automation.createJobs("account-edited", input);
  await automation.saveJob("account-edited", { id: "edited", prompt: "用户已修改", model: "provider/model", cron: "0 10 * * *", enabled: true });
  const retry = await automation.createJobs("account-edited", input);
  assert.equal(retry.length, 1);
  assert.equal(retry[0].prompt, "用户已修改");
  assert.equal((await automation.listJobs("account-edited")).length, 1);
});
