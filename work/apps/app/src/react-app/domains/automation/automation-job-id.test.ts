import { describe, expect, test } from "bun:test";

import { buildAutomationJobId, resolveAutomationJobId } from "./automation-job-id";

describe("自动化任务 id", () => {
  test("同一秒撞 id 时追加 -2", () => {
    const first = buildAutomationJobId(new Set());
    expect(buildAutomationJobId(new Set([first]))).toBe(`${first}-2`);
  });

  test("编辑沿用原 id", () => {
    expect(
      resolveAutomationJobId({ existingId: "auto-1", cachedId: "auto-2", existingIds: new Set() }),
    ).toBe("auto-1");
  });

  test("已缓存的 id 优先于按最新列表重新生成（连点/重试不会变成新任务）", () => {
    const cached = buildAutomationJobId(new Set());
    const existingIds = new Set([cached]);
    expect(resolveAutomationJobId({ cachedId: cached, existingIds })).toBe(cached);
    // 对照：旧逻辑按最新列表重新生成会得到另一个 id（同一秒是 -2，跨秒是新的时间戳），
    // 服务端按 id upsert，就会多出一条。
    expect(buildAutomationJobId(existingIds)).not.toBe(cached);
  });

  test("没有缓存时按当前列表生成", () => {
    expect(resolveAutomationJobId({ existingIds: new Set() })).toMatch(
      /^automation-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}$/,
    );
  });
});
