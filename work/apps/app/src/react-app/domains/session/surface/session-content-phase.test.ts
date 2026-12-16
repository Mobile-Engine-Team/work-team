import { expect, test } from "bun:test";

import { canShowNewTaskWelcome, selectSessionContentPhase, type SessionContentPhaseInput } from "./session-content-phase";

function input(overrides: Partial<SessionContentPhaseInput> = {}): SessionContentPhaseInput {
  return {
    snapshotPhase: "present",
    rawMessageCount: 140,
    hasSeenRawMessages: true,
    renderedMessageCount: 0,
    history: { exhaustion: "has-more", failure: "none", capped: false, loading: false, reachedHardLimit: false },
    runtimeBusy: false,
    ...overrides,
  };
}

test("已有可展示内容永远是 ready，错误/上限只做行内提示", () => {
  expect(selectSessionContentPhase(input({ renderedMessageCount: 2 }))).toBe("ready");
  expect(selectSessionContentPhase(input({
    renderedMessageCount: 1,
    snapshotPhase: "error",
    history: { exhaustion: "unknown", failure: "retryable", capped: true, loading: false, reachedHardLimit: false },
  }))).toBe("ready");
});

test("无内容且快照失败是 error，快照未就绪是 initial-loading", () => {
  expect(selectSessionContentPhase(input({ snapshotPhase: "error" }))).toBe("error");
  expect(selectSessionContentPhase(input({ snapshotPhase: "pending" }))).toBe("initial-loading");
  expect(selectSessionContentPhase(input({ snapshotPhase: "paused" }))).toBe("initial-loading");
  // 有缓存内容时即使快照失败/未就绪也先展示内容
  expect(selectSessionContentPhase(input({ snapshotPhase: "pending", renderedMessageCount: 1 }))).toBe("ready");
});

test("运行态优先于补全态，不被空态抢占", () => {
  expect(selectSessionContentPhase(input({ runtimeBusy: true, history: { exhaustion: "has-more", failure: "none", capped: false, loading: true, reachedHardLimit: false } }))).toBe("running");
});

test("只有原始会话确实为空且从未见过 raw 才进入 empty（唯一允许欢迎页的阶段）", () => {
  const phase = selectSessionContentPhase(input({ rawMessageCount: 0, hasSeenRawMessages: false }));
  expect(phase).toBe("empty");
  expect(canShowNewTaskWelcome({ phase, welcomeAllowed: true })).toBe(true);
  expect(canShowNewTaskWelcome({ phase, welcomeAllowed: false })).toBe(false);
  // 原始消息非空但可展示为空，即使已穷尽也绝不欢迎
  expect(canShowNewTaskWelcome({
    phase: selectSessionContentPhase(input({ rawMessageCount: 140, history: { exhaustion: "exhausted", failure: "none", capped: false, loading: false, reachedHardLimit: false } })),
    welcomeAllowed: true,
  })).toBe(false);
});

test("补全中 / 失败 / 不支持 / 上限 / 无可展示内容各有独立阶段", () => {
  expect(selectSessionContentPhase(input({ history: { exhaustion: "has-more", failure: "none", capped: false, loading: true, reachedHardLimit: false } }))).toBe("backfilling");
  expect(selectSessionContentPhase(input({ history: { exhaustion: "has-more", failure: "retryable", capped: false, loading: false, reachedHardLimit: false } }))).toBe("error");
  expect(selectSessionContentPhase(input({ history: { exhaustion: "unsupported", failure: "unsupported", capped: false, loading: false, reachedHardLimit: false } }))).toBe("unsupported");
  expect(selectSessionContentPhase(input({ history: { exhaustion: "has-more", failure: "none", capped: true, loading: false, reachedHardLimit: false } }))).toBe("capped");
  expect(selectSessionContentPhase(input({ history: { exhaustion: "exhausted", failure: "none", capped: false, loading: false, reachedHardLimit: false } }))).toBe("no-renderable-content");
});

test("尚未探测到更早历史时停在 backfilling，而不是空任务", () => {
  expect(selectSessionContentPhase(input({ history: { exhaustion: "unknown", failure: "none", capped: false, loading: false, reachedHardLimit: false } }))).toBe("backfilling");
});

test("快照刷新瞬时返回空窗口但曾见过 raw 时，不再判成真空任务", () => {
  // 没有可补游标证据且补全不在飞：按无可展示内容收口，绝不回欢迎页
  expect(selectSessionContentPhase(input({ rawMessageCount: 0, hasSeenRawMessages: true }))).toBe("no-renderable-content");
  expect(selectSessionContentPhase(input({
    rawMessageCount: 0,
    hasSeenRawMessages: true,
    history: { exhaustion: "unknown", failure: "none", capped: false, loading: true, reachedHardLimit: false },
  }))).toBe("backfilling");
});

test("无内容已到可加载硬上限时进入 capped 说明（而不是永远补全中）", () => {
  expect(selectSessionContentPhase(input({
    history: { exhaustion: "has-more", failure: "none", capped: false, loading: false, reachedHardLimit: true },
  }))).toBe("capped");
});
