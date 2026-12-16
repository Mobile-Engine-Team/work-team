import { expect, test, describe } from "bun:test";
import {
  formatEndTime,
  resolveSidebarSessionState,
  type ResolveSidebarSessionStateInput,
} from "./session-status-state";

const base: ResolveSidebarSessionStateInput = {
  activityStatus: "idle",
  deliverable: undefined,
  viewedAt: undefined,
  updatedAt: 1_000,
  now: 10_000,
};

describe("resolveSidebarSessionState —— 5 态优先级", () => {
  test("error 最高优先,即便有交付物/未读也判报错", () => {
    const state = resolveSidebarSessionState({
      ...base,
      activityStatus: "error",
      deliverable: { count: 2, lastAt: 5_000 },
    });
    expect(state.kind).toBe("error");
  });

  test("waiting 高于执行中/结束态", () => {
    expect(resolveSidebarSessionState({ ...base, activityStatus: "waiting" }).kind).toBe("waiting");
  });

  test("thinking / responding / compacting 归为执行中", () => {
    for (const status of ["thinking", "responding", "compacting"]) {
      expect(resolveSidebarSessionState({ ...base, activityStatus: status }).kind).toBe("running");
    }
  });
});

describe("resolveSidebarSessionState —— ④/⑤ 边界", () => {
  test("有交付物且从未查看 → 已完成未查看", () => {
    const state = resolveSidebarSessionState({
      ...base,
      activityStatus: "idle",
      deliverable: { count: 1, lastAt: 5_000 },
      viewedAt: undefined,
    });
    expect(state.kind).toBe("done_unseen");
  });

  test("有交付物且已在完成后查看 → 已查看(带结束时间)", () => {
    const state = resolveSidebarSessionState({
      ...base,
      deliverable: { count: 1, lastAt: 5_000 },
      viewedAt: 6_000,
    });
    expect(state.kind).toBe("done_seen");
    expect(state.endTime).toBe(formatEndTime(5_000));
  });

  test("查看后又重跑产出新交付物(completedAt 前移超过 viewedAt)→ 回到未查看", () => {
    const state = resolveSidebarSessionState({
      ...base,
      deliverable: { count: 2, lastAt: 8_000 },
      viewedAt: 6_000,
    });
    expect(state.kind).toBe("done_unseen");
  });

  test("无交付物正常结束 → 已查看,结束时间取 updatedAt", () => {
    const state = resolveSidebarSessionState({
      ...base,
      deliverable: undefined,
      updatedAt: 3_000,
    });
    expect(state.kind).toBe("done_seen");
    expect(state.endTime).toBe(formatEndTime(3_000));
  });

  test("completedAt 优先取 deliverable.lastAt,回退 updatedAt", () => {
    const withLastAt = resolveSidebarSessionState({
      ...base,
      deliverable: { count: 1, lastAt: 7_000 },
      viewedAt: 9_000,
    });
    expect(withLastAt.endTime).toBe(formatEndTime(7_000));
  });

  test("count 为 0 视为无交付物", () => {
    const state = resolveSidebarSessionState({
      ...base,
      deliverable: { count: 0, lastAt: 5_000 },
      viewedAt: undefined,
    });
    expect(state.kind).toBe("done_seen");
  });
});

describe("resolveSidebarSessionState —— 报错兜底(deliverable.errored)", () => {
  test("非选中工作区:idle + errored → 报错", () => {
    const state = resolveSidebarSessionState({
      ...base,
      activityStatus: "idle",
      deliverable: { count: 0, lastAt: 5_000, errored: true },
    });
    expect(state.kind).toBe("error");
  });

  test("errored 优先于已完成未查看/已查看", () => {
    const state = resolveSidebarSessionState({
      ...base,
      activityStatus: "idle",
      deliverable: { count: 2, lastAt: 5_000, errored: true },
      viewedAt: undefined,
    });
    expect(state.kind).toBe("error");
  });

  test("实时忙碌(执行中/待确认)高于 settled errored —— 重跑中不显示报错", () => {
    expect(resolveSidebarSessionState({
      ...base,
      activityStatus: "thinking",
      deliverable: { count: 0, lastAt: 5_000, errored: true },
    }).kind).toBe("running");
    expect(resolveSidebarSessionState({
      ...base,
      activityStatus: "waiting",
      deliverable: { count: 0, lastAt: 5_000, errored: true },
    }).kind).toBe("waiting");
  });

  test("errored 为 false/缺省时不影响原有判定", () => {
    expect(resolveSidebarSessionState({
      ...base,
      deliverable: { count: 1, lastAt: 5_000, errored: false },
      viewedAt: undefined,
    }).kind).toBe("done_unseen");
  });
});

describe("resolveSidebarSessionState —— MAF 连接暂停", () => {
  test("idle + mafPaused 记为 error，不落入执行成功", () => {
    expect(resolveSidebarSessionState({
      ...base,
      activityStatus: "idle",
      mafPaused: true,
    }).kind).toBe("error");
  });

  test("忙碌态优先于 mafPaused", () => {
    expect(resolveSidebarSessionState({
      ...base,
      activityStatus: "thinking",
      mafPaused: true,
    }).kind).toBe("running");
  });

  test("实时 error 优先于 mafPaused", () => {
    expect(resolveSidebarSessionState({
      ...base,
      activityStatus: "error",
      mafPaused: true,
    }).kind).toBe("error");
  });
});

describe("formatEndTime", () => {
  test("无效时间戳返回空串", () => {
    expect(formatEndTime(0)).toBe("");
    expect(formatEndTime(null)).toBe("");
    expect(formatEndTime(undefined)).toBe("");
    expect(formatEndTime(Number.NaN)).toBe("");
  });

  test("有效时间戳格式化为 HH:mm(零填充)", () => {
    const ms = new Date(2026, 0, 2, 3, 5).getTime();
    expect(formatEndTime(ms)).toBe("03:05");
  });
});
