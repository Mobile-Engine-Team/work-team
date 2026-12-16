import { describe, expect, test } from "bun:test";

import { matchesTaskFilter, type TaskFilter } from "./task-filter";
import type { SessionListItem } from "./session-list";

const session = {
  id: "s1",
  title: "代码提交规范",
  time: { created: 1_000, updated: 2_000 },
} as SessionListItem;

const successFilter: TaskFilter = { status: "success", time: "all" };
const errorFilter: TaskFilter = { status: "error", time: "all" };

describe("matchesTaskFilter —— MAF 降级拦截", () => {
  test("idle 会话默认算执行成功", () => {
    expect(
      matchesTaskFilter(session, successFilter, {
        activityStatus: "idle",
        deliverable: undefined,
        viewedAt: undefined,
      }),
    ).toBe(true);
  });

  test("MAF 连接暂停不算执行成功，落入执行失败", () => {
    expect(
      matchesTaskFilter(session, successFilter, {
        activityStatus: "idle",
        deliverable: undefined,
        viewedAt: undefined,
        mafPaused: true,
      }),
    ).toBe(false);
    expect(
      matchesTaskFilter(session, errorFilter, {
        activityStatus: "idle",
        deliverable: undefined,
        viewedAt: undefined,
        mafPaused: true,
      }),
    ).toBe(true);
  });
});
