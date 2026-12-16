import { describe, expect, test } from "bun:test";

import type { AutomationJob } from "../auth/mobilework-client";
import { filterJobs } from "./task-filter";

function job(overrides: Partial<AutomationJob> & { id: string }): AutomationJob {
  return {
    name: overrides.id,
    prompt: "",
    cron: "0 9 * * *",
    mode: "craft",
    enabled: true,
    ...overrides,
  };
}

const jobs: AutomationJob[] = [
  job({ id: "a", name: "每日 AI 新闻推送", prompt: "关注当天 AI 领域动态", enabled: true }),
  job({ id: "b", name: "每周工作周报", prompt: "汇总 PR 与 Issue", enabled: false }),
  job({ id: "c", name: "父母联系提醒", prompt: "每周日提醒打电话", enabled: true }),
];

describe("filterJobs", () => {
  test("all 不做分类过滤", () => {
    expect(filterJobs(jobs, "all", "").map((item) => item.id)).toEqual(["a", "b", "c"]);
  });

  test("enabled / paused 只按开关状态过滤", () => {
    expect(filterJobs(jobs, "enabled", "").map((item) => item.id)).toEqual(["a", "c"]);
    expect(filterJobs(jobs, "paused", "").map((item) => item.id)).toEqual(["b"]);
  });

  test("关键词同时匹配任务名与描述，忽略大小写与首尾空格", () => {
    expect(filterJobs(jobs, "all", "ai").map((item) => item.id)).toEqual(["a"]);
    expect(filterJobs(jobs, "all", "  打电话 ").map((item) => item.id)).toEqual(["c"]);
    expect(filterJobs(jobs, "all", "issue").map((item) => item.id)).toEqual(["b"]);
  });

  test("分类与关键词叠加：先分类再过滤", () => {
    expect(filterJobs(jobs, "paused", "pr").map((item) => item.id)).toEqual(["b"]);
    // b 虽然命中关键词，但不是已启用 → 被分类挡掉。
    expect(filterJobs(jobs, "enabled", "issue")).toEqual([]);
  });

  test("没有命中返回空数组，不返回 undefined", () => {
    expect(filterJobs(jobs, "all", "不存在的关键词")).toEqual([]);
  });
});
