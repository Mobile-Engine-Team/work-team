import { describe, expect, it } from "bun:test";

import type { AutomationRun } from "../auth/mobilework-client";
import {
  automationRunKey,
  automationRunsForSession,
  automationRunsInWorkspace,
  filterAutomationRuns,
  isAutomationRunDeletable,
  latestRunWithSessionByJob,
  recentJobsForRunFilter,
  RUN_LIST_PAGE_SIZE,
  shouldAppendRunPage,
  sortRunsByTsDesc,
} from "./automation-run-listing";

function makeRun(jobId: string, ts: number, extra: Partial<AutomationRun> = {}): AutomationRun {
  return { jobId, jobName: jobId, status: "completed", ts, ...extra };
}

describe("sortRunsByTsDesc", () => {
  it("按时间倒序排列(最新在前)", () => {
    const runs = [makeRun("a", 100), makeRun("b", 300), makeRun("c", 200)];
    expect(sortRunsByTsDesc(runs).map((r) => r.jobId)).toEqual(["b", "c", "a"]);
  });

  it("不改动传入数组(纯函数)", () => {
    const runs = [makeRun("a", 100), makeRun("b", 300)];
    sortRunsByTsDesc(runs);
    expect(runs.map((r) => r.ts)).toEqual([100, 300]);
  });
});

describe("latestRunWithSessionByJob", () => {
  it("每个任务取最新一条带会话的运行", () => {
    const runs = [
      makeRun("a", 100, { sessionId: "s1" }),
      makeRun("a", 300, { sessionId: "s2" }),
      makeRun("b", 200, { sessionId: "s3" }),
    ];
    const map = latestRunWithSessionByJob(runs);
    expect(map.get("a")?.sessionId).toBe("s2");
    expect(map.get("b")?.sessionId).toBe("s3");
  });

  it("无会话的运行不参与取值(即使时间最新)", () => {
    const runs = [makeRun("a", 100, { sessionId: "s1" }), makeRun("a", 300)];
    expect(latestRunWithSessionByJob(runs).get("a")?.sessionId).toBe("s1");
  });

  it("排在显示窗口之外的旧运行仍参与取值(回归:高频任务刷屏导致低频任务跳转丢失)", () => {
    // bug 背景:ListView 曾只喂前 20 条截断数据,低频任务的会话运行被挤出窗口后
    // 「已安排」区丢失整条点击跳转。本函数契约 = 按调用方传入的全量计算。
    const runs = [
      ...Array.from({ length: 30 }, (_, i) => makeRun("b", 1000 + i, { sessionId: `sb${i}` })),
      makeRun("a", 500, { sessionId: "sa" }),
    ];
    expect(latestRunWithSessionByJob(runs).get("a")?.sessionId).toBe("sa");
  });
});

describe("RUN_LIST_PAGE_SIZE", () => {
  it("初始窗口恒为 20(bug 单口径,防止无意识变更)", () => {
    expect(RUN_LIST_PAGE_SIZE).toBe(20);
  });
});

describe("shouldAppendRunPage", () => {
  it("接近底部才追加，页签隐藏时不追加", () => {
    expect(shouldAppendRunPage({ scrollHeight: 800, scrollTop: 0, clientHeight: 400 })).toBe(false);
    expect(shouldAppendRunPage({ scrollHeight: 800, scrollTop: 330, clientHeight: 400 })).toBe(true);
    expect(shouldAppendRunPage({ scrollHeight: 400, scrollTop: 0, clientHeight: 400 })).toBe(true);
    expect(shouldAppendRunPage({ scrollHeight: 0, scrollTop: 0, clientHeight: 0 })).toBe(false);
  });
});

describe("filterAutomationRuns", () => {
  it("保留传入的倒序，并按状态和任务筛选", () => {
    const runs = [
      makeRun("new", 300, { jobName: "每日AI新闻推送", status: "running" }),
      makeRun("mid", 200, { jobName: "提交出差申请", status: "failed" }),
      makeRun("old", 100, { jobName: "周末周报", status: "completed" }),
    ];
    expect(filterAutomationRuns(runs, { status: "all" }).map((run) => run.jobId)).toEqual(["new", "mid", "old"]);
    expect(filterAutomationRuns(runs, { status: "failed" }).map((run) => run.jobId)).toEqual(["mid"]);
    expect(filterAutomationRuns(runs, { status: "all", jobId: "old" }).map((run) => run.jobId)).toEqual(["old"]);
  });
});

describe("recentJobsForRunFilter", () => {
  it("默认只取最近创建的 10 条，搜索时在全部标题里匹配", () => {
    const jobs = Array.from({ length: 12 }, (_, index) => ({
      id: `job-${index}`,
      name: index === 0 ? "父母联系提醒" : `任务${index}`,
      createdAt: index,
    }));
    expect(recentJobsForRunFilter(jobs, "").map((job) => job.id)).toEqual(
      Array.from({ length: 10 }, (_, index) => `job-${11 - index}`),
    );
    expect(recentJobsForRunFilter(jobs, "父母").map((job) => job.id)).toEqual(["job-0"]);
  });
});

describe("批量删除的运行记录口径", () => {
  it("只有已结束的记录可删：运行中与排队中一律不可删", () => {
    expect(isAutomationRunDeletable(makeRun("a", 1, { status: "completed" }))).toBe(true);
    expect(isAutomationRunDeletable(makeRun("a", 1, { status: "failed" }))).toBe(true);
    expect(isAutomationRunDeletable(makeRun("a", 1, { status: "missed" }))).toBe(true);
    expect(isAutomationRunDeletable(makeRun("a", 1, { status: "skipped" }))).toBe(true);
    expect(isAutomationRunDeletable(makeRun("a", 1, { status: "running" }))).toBe(false);
    expect(isAutomationRunDeletable(makeRun("a", 1, { status: "waiting" }))).toBe(false);
  });

  it("同一任务的不同时间点各有唯一键，用于批量勾选", () => {
    expect(automationRunKey(makeRun("job-1", 100))).toBe("job-1:100");
    expect(automationRunKey(makeRun("job-1", 200))).toBe("job-1:200");
    expect(automationRunKey(makeRun("job-2", 100))).toBe("job-2:100");
  });
});

describe("删除侧栏对话时的运行记录清理", () => {
  it("只挑出指向这条对话的记录，其它对话和没有对话的记录都不动", () => {
    const runs = [
      makeRun("a", 1, { sessionId: "s1" }),
      makeRun("b", 2, { sessionId: "s2" }),
      makeRun("a", 3, { sessionId: "s1" }),
      makeRun("c", 4),
    ];
    expect(automationRunsForSession(runs, "s1").map((run) => run.ts)).toEqual([1, 3]);
    expect(automationRunsForSession(runs, "s2").map((run) => run.jobId)).toEqual(["b"]);
    expect(automationRunsForSession(runs, "")).toEqual([]);
  });
});

describe("删除空间时的运行记录清理", () => {
  it("只挑出属于该空间的记录，别的空间与无空间的记录都不动", () => {
    const runs = [
      makeRun("a", 1, { workspaceId: "w1" }),
      makeRun("b", 2, { workspaceId: "w2" }),
      makeRun("c", 3, { workspaceId: "w1" }),
      makeRun("d", 4),
    ];
    expect(automationRunsInWorkspace(runs, "w1").map((run) => run.jobId)).toEqual(["a", "c"]);
    expect(automationRunsInWorkspace(runs, "w2").map((run) => run.jobId)).toEqual(["b"]);
    expect(automationRunsInWorkspace(runs, "")).toEqual([]);
  });
});
