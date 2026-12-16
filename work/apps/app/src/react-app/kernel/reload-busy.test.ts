import { expect, test, describe } from "bun:test";
import { localStoreBusyForReload, reloadWouldInterruptRun } from "./reload-busy";

describe("reloadWouldInterruptRun —— 引擎是唯一真相源", () => {
  test("引擎可读且空闲:不拒绝(即使本地 store 仍标忙 —— 陈旧态)", () => {
    expect(reloadWouldInterruptRun({ engineBusySessionIds: new Set(), localStoreBusy: true })).toBe(false);
  });

  test("引擎可读且有在忙会话:拒绝(即使本地 store 为空)", () => {
    // 关键回归:S2 在引擎里真实运行,但不在本地 store(App 重启后 store 为空 /
    // 另一客户端 / 自动化)。旧的「本地∩引擎」交集逻辑此处为空 → 会误放行打断 S2。
    expect(reloadWouldInterruptRun({ engineBusySessionIds: new Set(["ses_S2"]), localStoreBusy: false })).toBe(true);
  });

  test("引擎可读且有在忙会话:拒绝(与本地忙碌会话不相交也拒绝)", () => {
    // 本地只有陈旧 S1,引擎里在跑的是 S2 —— 不相交,仍必须拒绝。
    expect(reloadWouldInterruptRun({ engineBusySessionIds: new Set(["ses_S2"]), localStoreBusy: true })).toBe(true);
  });

  test("引擎不可读(null):退回本地 store 兜底,标忙则拒绝", () => {
    expect(reloadWouldInterruptRun({ engineBusySessionIds: null, localStoreBusy: true })).toBe(true);
  });

  test("引擎不可读(null)且本地空闲:不拒绝", () => {
    expect(reloadWouldInterruptRun({ engineBusySessionIds: null, localStoreBusy: false })).toBe(false);
  });
});

describe("localStoreBusyForReload —— 本地 busy 兜底判定（含排除语义）", () => {
  const statuses = {
    ws_1: { ses_a: "thinking", ses_b: "idle" },
    ws_2: { ses_c: "waiting" },
  } as const;

  test("工作区有 busy 会话 → true；全 idle / 空表 → false", () => {
    expect(localStoreBusyForReload(statuses, "ws_1")).toBe(true);
    expect(localStoreBusyForReload(statuses, "ws_2")).toBe(true);
    expect(localStoreBusyForReload({ ws_1: { ses_a: "idle" } }, "ws_1")).toBe(false);
    expect(localStoreBusyForReload({}, "ws_1")).toBe(false);
  });

  test("excludeSessionId：当前会话不拦自己的 reload", () => {
    expect(localStoreBusyForReload(statuses, "ws_1", "ses_a")).toBe(false);
    expect(localStoreBusyForReload(statuses, "ws_2", "ses_other")).toBe(true);
  });

  test("waiting/compacting 计入（与 isBusySessionActivityStatus 同口径）", () => {
    expect(localStoreBusyForReload({ ws: { s1: "waiting" } }, "ws")).toBe(true);
    expect(localStoreBusyForReload({ ws: { s1: "compacting" } }, "ws")).toBe(true);
    expect(localStoreBusyForReload({ ws: { s1: "error" } }, "ws")).toBe(false);
  });
});
