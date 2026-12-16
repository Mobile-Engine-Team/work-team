import type { AutomationJob } from "../auth/mobilework-client";

/** 定时任务分类页签。 */
export type TaskCategory = "all" | "enabled" | "paused";

/**
 * 分类与搜索叠加过滤：先按分类过滤，再按关键词匹配任务名与任务描述（不区分大小写）。
 * 抽成纯函数，页面只负责状态，规则只有这一份、可单测。
 */
export function filterJobs(
  jobs: readonly AutomationJob[],
  category: TaskCategory,
  keyword: string,
): AutomationJob[] {
  const needle = keyword.trim().toLowerCase();
  return jobs.filter((job) => {
    if (category === "enabled" && !job.enabled) return false;
    if (category === "paused" && job.enabled) return false;
    if (!needle) return true;
    return (
      job.name.toLowerCase().includes(needle) || job.prompt.toLowerCase().includes(needle)
    );
  });
}
