// 本轮积分查询的轮次锚点：x-msg-id 必须与网关注入的轮次归属头同源，
// 即 assistant 消息的 parentID（引擎写入的当前轮用户消息 id）。

import { beforeEach, describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";

import type { OpencodeUIMessageFacts } from "../sync/opencode-message-metadata";
import {
  __setSettleReportDelayForTest,
  combinePointUsed,
  isFailedTurnOutcome,
  isInnerRound,
  readTurnMsgIds,
  readTurnProviderIds,
  resolveCompletedTurnSettlement,
  SETTLE_REPORT_DELAY_MS,
  settleTurn,
  turnSessionStatus,
  turnSettlement,
} from "./turn-points";

// 结算默认在任务结束后先等 1 秒给网关上报（见 SETTLE_REPORT_DELAY_MS）；
// 用例只验结算语义，不需要真等，逐个用例自行打开更长缓冲。
beforeEach(() => {
  __setSettleReportDelayForTest(0);
});

function message(role: UIMessage["role"], id: string, facts?: OpencodeUIMessageFacts): UIMessage {
  return {
    id,
    role,
    parts: [],
    ...(facts ? { metadata: { opencode: facts } } : {}),
  };
}

describe("readTurnMsgIds", () => {
  test("正常一轮：取 assistant 消息的 parentID，同一组内去重成一条", () => {
    expect(
      readTurnMsgIds([
        message("assistant", "msg_a1", { parentID: "msg_u1" }),
        message("assistant", "msg_a2", { parentID: "msg_u1" }),
      ]),
    ).toEqual(["msg_u1"]);
  });

  test("续跑轮：收集续跑段的第二个 parentID（output-length / 压缩后的 synthetic 用户消息）", () => {
    expect(
      readTurnMsgIds([
        message("assistant", "msg_a1", { parentID: "msg_u1" }),
        message("assistant", "msg_a2", { parentID: "msg_u1" }),
        message("assistant", "msg_a3", { parentID: "msg_u2_cont" }),
      ]),
    ).toEqual(["msg_u1", "msg_u2_cont"]);
  });

  test("跳过没有 parentID 的消息，有效值去掉首尾空白", () => {
    expect(
      readTurnMsgIds([
        message("assistant", "msg_synthetic", {}),
        message("assistant", "msg_a1", { parentID: "  msg_u1  " }),
      ]),
    ).toEqual(["msg_u1"]);
  });

  test("没有可用锚点时返回空数组（不猜、不发请求）", () => {
    expect(readTurnMsgIds([])).toEqual([]);
    expect(readTurnMsgIds([message("assistant", "msg_a1")])).toEqual([]);
    expect(readTurnMsgIds([message("assistant", "msg_a1", { parentID: "   " })])).toEqual([]);
    expect(readTurnMsgIds([message("user", "msg_u1")])).toEqual([]);
  });
});

describe("turnSessionStatus：接口 4 的 success/fail 分档", () => {
  test("成功与用户终止都算 success", () => {
    expect(turnSessionStatus("success", "completed")).toBe("success");
    expect(turnSessionStatus("stop", "user-stopped")).toBe("success");
  });

  test("失败、超时、安全拦截都算 fail（云端返还积分）", () => {
    expect(turnSessionStatus("fail", "interrupted")).toBe("fail");
    expect(turnSessionStatus("timeout", "interrupted")).toBe("fail");
    expect(turnSessionStatus("intercept", "policy-blocked")).toBe("fail");
  });

  test("拿不到消息事实时按 run 结局退化判定", () => {
    expect(turnSessionStatus(null, "completed")).toBe("success");
    expect(turnSessionStatus(null, "user-stopped")).toBe("success");
    expect(turnSessionStatus(null, "interrupted")).toBe("fail");
    expect(turnSessionStatus(null, "policy-blocked")).toBe("fail");
  });
});

describe("isFailedTurnOutcome：失败轮不查积分、展示 0", () => {
  test("失败三档为 true；成功/终止/无判决为 false", () => {
    expect(isFailedTurnOutcome("fail")).toBe(true);
    expect(isFailedTurnOutcome("timeout")).toBe(true);
    expect(isFailedTurnOutcome("intercept")).toBe(true);
    expect(isFailedTurnOutcome("success")).toBe(false);
    expect(isFailedTurnOutcome("stop")).toBe(false);
    expect(isFailedTurnOutcome(null)).toBe(false);
  });
});

describe("combinePointUsed", () => {
  test("多段 id 全部成功时求和（正常一轮只有一段）", () => {
    expect(combinePointUsed([{ ok: true, points: 44 }])).toBe(44);
    expect(
      combinePointUsed([
        { ok: true, points: 44 },
        { ok: true, points: 1.5 },
      ]),
    ).toBe(45.5);
  });

  test("任一段报错或没有数值就整体没有数字，不展示部分和", () => {
    expect(
      combinePointUsed([
        { ok: true, points: 44 },
        { ok: false, error: "HTTP 500" },
      ]),
    ).toBeNull();
    expect(
      combinePointUsed([
        { ok: true, points: 44 },
        { ok: true, points: null },
      ]),
    ).toBeNull();
  });
});

describe("resolveCompletedTurnSettlement：转写 → 结算输入", () => {
  test("最后一组包含本轮 generation：取组内全部 id 与 providerID，终态按组内消息判定", () => {
    // 正常收尾的消息带 finish 与 token，共享判决表判为成功（缺 finish 且零 token 会被判超时）。
    const succeeded = {
      finish: "stop",
      tokens: { input: 100, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    };
    expect(
      resolveCompletedTurnSettlement({
        transcript: [
          message("user", "msg_u1"),
          message("assistant", "msg_a1", { ...succeeded, parentID: "msg_u1", providerID: "mw-auto" }),
          message("assistant", "msg_a2", { ...succeeded, parentID: "msg_u1_cont", providerID: "mw-auto" }),
        ],
        generation: "msg_u1",
        outputOutcome: "completed",
        userStopped: false,
      }),
    ).toEqual({ msgIds: ["msg_u1", "msg_u1_cont"], status: "success", providerIds: ["mw-auto"] });
  });

  test("安全拦截轮按 fail 上报（云端返还积分）；providerID 供 inner 判定", () => {
    expect(
      resolveCompletedTurnSettlement({
        transcript: [
          message("user", "msg_u2"),
          message("assistant", "msg_a3", { parentID: "msg_u2", providerID: "custom-deepseek" }),
          message("assistant", "maf-notice:blocked"),
        ],
        generation: "msg_u2",
        outputOutcome: "policy-blocked",
        userStopped: false,
      }),
    ).toEqual({ msgIds: ["msg_u2"], status: "fail", providerIds: ["custom-deepseek"] });
  });

  test("最后一组不属于本轮（下一轮已开始 / 转写未落地）：退化为单 id + run 结局，无 providerID", () => {
    expect(
      resolveCompletedTurnSettlement({
        transcript: [
          message("user", "msg_u3"),
          message("assistant", "msg_a4", { parentID: "msg_u3" }),
        ],
        generation: "msg_u2",
        outputOutcome: "interrupted",
        userStopped: false,
      }),
    ).toEqual({ msgIds: ["msg_u2"], status: "fail", providerIds: [] });
  });

  test("空转写：单 id + run 结局（完成与用户终止算成功，其余算失败）", () => {
    const settle = (outputOutcome: "completed" | "user-stopped" | "policy-blocked") =>
      resolveCompletedTurnSettlement({
        transcript: [],
        generation: "msg_u4",
        outputOutcome,
        userStopped: false,
      });
    expect(settle("completed")).toEqual({ msgIds: ["msg_u4"], status: "success", providerIds: [] });
    expect(settle("user-stopped")).toEqual({ msgIds: ["msg_u4"], status: "success", providerIds: [] });
    expect(settle("policy-blocked")).toEqual({ msgIds: ["msg_u4"], status: "fail", providerIds: [] });
  });
});

describe("readTurnProviderIds：assistant providerID 去重收集", () => {
  test("收集 assistant 的 providerID 并去重；user 消息与非字符串跳过", () => {
    expect(
      readTurnProviderIds([
        message("user", "u1"),
        message("assistant", "a1", { providerID: "mw-auto" }),
        message("assistant", "a2", { providerID: "mw-auto" }),
        message("assistant", "a3", { providerID: "custom-x" }),
        message("assistant", "a4"),
      ]),
    ).toEqual(["mw-auto", "custom-x"]);
  });

  test("无 assistant 或全部缺失时为空数组", () => {
    expect(readTurnProviderIds([message("user", "u1")])).toEqual([]);
    expect(readTurnProviderIds([message("assistant", "a1")])).toEqual([]);
  });
});

describe("isInnerRound：inner/outer 判定（与上报 modelSource 同源）", () => {
  const innerIds = ["mw-auto", "moma-jiutian-*"];

  test("任一 providerID 命中官方集合即 inner（子代理混合轮按有记账的一侧算）", () => {
    expect(isInnerRound(["custom-x", "mw-auto"], innerIds)).toBe(true);
    expect(isInnerRound(["moma-jiutian-x1"], innerIds)).toBe(true);
  });

  test("全部未命中为 outer", () => {
    expect(isInnerRound(["custom-x"], innerIds)).toBe(false);
    expect(isInnerRound(["custom-x", "custom-y"], innerIds)).toBe(false);
  });

  test("集合取不到（null）保守按 inner：不能把「读不到」读成「外部模型」", () => {
    expect(isInnerRound(["custom-x"], null)).toBe(true);
  });

  test("无 providerID 元数据保守按 inner", () => {
    expect(isInnerRound([], innerIds)).toBe(true);
  });
});

describe("settleTurn：上报失败不伪装成已结算", () => {
  test("失败轮的上报失败时没有 0（界面「—」），重入复用同一份结果", async () => {
    // 测试环境没有桌面 bridge，checkMessage 必然失败：此时云端没有收到失败上报，
    // 也就没有返还，不能显示 0。
    const ids = ["msg_settle_fail_1"];
    const first = settleTurn(ids, "fail");
    const second = settleTurn(ids, "fail");
    expect(second).toBe(first);
    await expect(first).resolves.toBeNull();
    expect(turnSettlement(ids)).toBe(first);
  });

  test("成功轮的上报失败同样没有数值（不展示 0 或部分和）", async () => {
    await expect(settleTurn(["msg_settle_success_1"], "success")).resolves.toBeNull();
  });
});

describe("settleTurn：任务结束后先留 1s 再上报", () => {
  test("默认缓冲为 1 秒（给网关上报本轮模型调用留时间）", () => {
    expect(SETTLE_REPORT_DELAY_MS).toBe(1_000);
  });

  test("缓冲期间结算 promise 未完成（尾部消耗项显示「计算中...」），缓冲之后才上报", async () => {
    __setSettleReportDelayForTest(40);
    const ids = ["msg_settle_delay_1"];
    const task = settleTurn(ids, "fail");
    let resolved = false;
    void task.then(() => {
      resolved = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(resolved).toBe(false);
    await expect(task).resolves.toBeNull();
    expect(resolved).toBe(true);
    // 同一轮重入复用同一份（含缓冲的）结算，不再多等一次。
    expect(settleTurn(ids, "fail")).toBe(task);
  });
});
