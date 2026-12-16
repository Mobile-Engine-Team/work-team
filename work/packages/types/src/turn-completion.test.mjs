// 锁住「回合结束判定」公式——它是 run 结算（completed / interrupted）的唯一事实源，
// 渲染层与远控桥共用。事故形态：模型流无声中断（最后一条 assistant 无 finish、
// 无 time.completed、无 error），引擎照样推 session.idle；idle 事件区分不了正常
// 收尾与中断，必须回 transcript 看目标 user 消息下最后一条 assistant。任何一处
// 松动，用户看到的就是「已停止、可接受新任务」而不是「已中断」。

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  classifyCompactionSummaryOutcome,
  classifyRunOutcomeFromTranscript,
  isCompletedAssistantMessage,
  isCompletedAssistantTurn,
  isCompletedCompactionSummary,
  isAssistantContinuationToolPart,
  selectLastAssistantForRun,
} from "./turn-completion.mjs";

const USER_MSG = "msg_000000000001aaaaaaaaaaaaaa";

function assistantInfo(overrides = {}) {
  return {
    id: overrides.id ?? "msg_a1",
    role: "assistant",
    parentID: overrides.parentID ?? USER_MSG,
    time: {
      created: overrides.created ?? 100,
      ...(overrides.completed !== undefined ? { completed: overrides.completed } : {}),
    },
    ...(overrides.finish !== undefined ? { finish: overrides.finish } : {}),
    ...(overrides.error !== undefined ? { error: overrides.error } : {}),
  };
}

function userInfo(id = USER_MSG, created = 50) {
  return { id, role: "user", time: { created } };
}

function messagesOf(...infos) {
  return infos.map((info) => ({ info, parts: [] }));
}

describe("isCompletedAssistantMessage —— assistant 是否真正完成", () => {
  test("正常收尾（有 completed + finish=stop、无 error）→ 完成", () => {
    assert.equal(isCompletedAssistantMessage(assistantInfo({ completed: 200, finish: "stop" })), true);
  });

  test("finish=tool-calls 只是回合中段，不算完成", () => {
    assert.equal(isCompletedAssistantMessage(assistantInfo({ completed: 200, finish: "tool-calls" })), false);
  });

  test("finish=length 表示输出被截断，不算正常完成", () => {
    assert.equal(isCompletedAssistantMessage(assistantInfo({ completed: 200, finish: "length" })), false);
  });

  test("带 error 不算完成", () => {
    assert.equal(isCompletedAssistantMessage(assistantInfo({
      completed: 200,
      finish: "stop",
      error: { name: "UnknownError", data: { message: "boom" } },
    })), false);
  });

  test("事故形态的三无消息（无 completed / 无 finish / 无 error）→ 未完成", () => {
    assert.equal(isCompletedAssistantMessage(assistantInfo()), false);
  });

  test("有 finish 但无 completed → 未完成", () => {
    assert.equal(isCompletedAssistantMessage(assistantInfo({ finish: "stop" })), false);
  });

  test("user 消息 → 非完成", () => {
    assert.equal(isCompletedAssistantMessage(userInfo()), false);
  });

  test("null / undefined → 非完成（远控投影缺字段时不得抛错）", () => {
    assert.equal(isCompletedAssistantMessage(null), false);
    assert.equal(isCompletedAssistantMessage(undefined), false);
  });
});

describe("selectLastAssistantForRun —— 目标 user 消息下取最新 assistant", () => {
  test("多条 assistant 按 time.created 取最新", () => {
    const messages = messagesOf(
      userInfo(),
      assistantInfo({ id: "msg_a1", created: 100 }),
      assistantInfo({ id: "msg_a2", created: 200 }),
    );
    assert.equal(selectLastAssistantForRun(messages, USER_MSG)?.info.id, "msg_a2");
  });

  test("created 相同（同毫秒落库）时按 id 字典序决胜", () => {
    const messages = messagesOf(
      userInfo(),
      assistantInfo({ id: "msg_a2", created: 100 }),
      assistantInfo({ id: "msg_a9", created: 100 }),
    );
    assert.equal(selectLastAssistantForRun(messages, USER_MSG)?.info.id, "msg_a9");
  });

  test("只数 parentID 匹配的 assistant，其它 run 的不混进来", () => {
    const messages = messagesOf(
      userInfo(),
      assistantInfo({ id: "msg_a1", created: 100 }),
      assistantInfo({ id: "msg_b9", created: 999, parentID: "msg_other_user" }),
    );
    assert.equal(selectLastAssistantForRun(messages, USER_MSG)?.info.id, "msg_a1");
  });

  test("没有 assistant → undefined", () => {
    assert.equal(selectLastAssistantForRun(messagesOf(userInfo()), USER_MSG), undefined);
  });
});

describe("classifyRunOutcomeFromTranscript —— 从权威 transcript 派生本轮结局", () => {
  test("completed 工具步骤和压缩摘要都只完成一条消息，不能结清回合", () => {
    const info = assistantInfo({ completed: 200, finish: "stop" });
    for (const parts of [[{ type: "tool", state: { status: "completed" } }], [{ type: "tool", state: { status: "running" } }]]) {
      assert.equal(classifyRunOutcomeFromTranscript([{ info, parts }], USER_MSG), "unfinished");
    }
    assert.equal(isCompletedAssistantMessage({ ...info, summary: true }), true);
    assert.equal(isCompletedAssistantTurn({ ...info, summary: true }), false);
    assert.equal(classifyRunOutcomeFromTranscript([{ info: { ...info, summary: true }, parts: [] }], USER_MSG), "unfinished");
    assert.equal(isCompletedAssistantTurn(null), false);
  });

  test("provider 执行与中断清理孤儿工具不要求再续跑，后续最终assistant正常结清", () => {
    const info = assistantInfo({ completed: 200, finish: "stop" });
    for (const part of [
      { type: "tool", metadata: { providerExecuted: true }, state: { status: "completed" } },
      { type: "tool", state: { status: "error", metadata: { interrupted: true } } },
      { type: "text", text: "tool" }, null,
    ]) {
      assert.equal(isAssistantContinuationToolPart(part), false);
      assert.equal(classifyRunOutcomeFromTranscript([{ info, parts: [part] }], USER_MSG), "completed");
    }
    const ordinary = { type: "tool", state: { status: "completed" } };
    assert.equal(isAssistantContinuationToolPart(ordinary), true);
    assert.equal(classifyRunOutcomeFromTranscript([
      { info, parts: [ordinary] },
      { info: assistantInfo({ id: "msg_a2", created: 300, completed: 400, finish: "stop" }), parts: [] },
    ], USER_MSG), "completed");
  });
  test("最后一条 assistant 正常收尾 → completed", () => {
    const messages = messagesOf(
      userInfo(),
      assistantInfo({ id: "msg_a1", created: 100, completed: 150, finish: "tool-calls" }),
      assistantInfo({ id: "msg_a2", created: 200, completed: 250, finish: "stop" }),
    );
    assert.equal(classifyRunOutcomeFromTranscript(messages, USER_MSG), "completed");
  });

  test("最后一条停在 tool-calls（回合中段）→ unfinished", () => {
    const messages = messagesOf(
      userInfo(),
      assistantInfo({ id: "msg_a1", created: 100, completed: 150, finish: "tool-calls" }),
    );
    assert.equal(classifyRunOutcomeFromTranscript(messages, USER_MSG), "unfinished");
  });

  test("最后一条以 finish=length 截断 → unfinished", () => {
    const messages = messagesOf(
      userInfo(),
      assistantInfo({ id: "msg_a1", created: 100, completed: 150, finish: "length" }),
    );
    assert.equal(classifyRunOutcomeFromTranscript(messages, USER_MSG), "unfinished");
  });

  test("事故形态的三无消息 → unfinished（无声中断不得被当成正常完成）", () => {
    const messages = messagesOf(userInfo(), assistantInfo({ id: "msg_a1", created: 100 }));
    assert.equal(classifyRunOutcomeFromTranscript(messages, USER_MSG), "unfinished");
  });

  test("本轮没有任何 assistant → no-output（零产出，可整轮重放）", () => {
    assert.equal(classifyRunOutcomeFromTranscript(messagesOf(userInfo()), USER_MSG), "no-output");
  });

  test("别的 run 的完成消息不算本轮产出", () => {
    const messages = messagesOf(
      userInfo(),
      assistantInfo({ id: "msg_b9", created: 999, completed: 1000, finish: "stop", parentID: "msg_other_user" }),
    );
    assert.equal(classifyRunOutcomeFromTranscript(messages, USER_MSG), "no-output");
  });

  // 实测（真实 opencode 1.16.2 + mock provider）：上游缺 finish_reason 或给出规范外
  // 取值时，ai-sdk 一律映射成 "unknown"，而引擎的 agent loop 退出判据只排除
  // "tool-calls"——它会正常退出循环并推 session.idle。把 "unknown" 也当未完成，
  // 这一轮就永远拿不到终局，直接变成又一例「正在回复…」常驻。
  test("finish=unknown 是引擎认可的正常结束 → completed", () => {
    const messages = messagesOf(
      userInfo(),
      assistantInfo({ id: "msg_a1", created: 100, completed: 150, finish: "unknown" }),
    );
    assert.equal(classifyRunOutcomeFromTranscript(messages, USER_MSG), "completed");
  });
});


describe("压缩摘要完成判据", () => {
  test("summary 壳未完成 -> 不算完成；完成后才为 true", () => {
    assert.equal(isCompletedCompactionSummary({ ...assistantInfo({ created: 10 }), summary: true }), false);
    assert.equal(isCompletedCompactionSummary({ ...assistantInfo({ completed: 20, finish: "stop" }), summary: true }), true);
    assert.equal(isCompletedCompactionSummary({ ...assistantInfo({ completed: 20, finish: "stop" }), summary: false }), false);
  });

  test("摘要结果：error/finish error 判 failed，完成判 completed，其余 running", () => {
    assert.equal(classifyCompactionSummaryOutcome({ ...assistantInfo({ created: 10 }), summary: true }), "running");
    assert.equal(classifyCompactionSummaryOutcome({ ...assistantInfo({ completed: 20, finish: "stop" }), summary: true }), "completed");
    assert.equal(classifyCompactionSummaryOutcome({ ...assistantInfo({ finish: "error" }), summary: true }), "failed");
    assert.equal(classifyCompactionSummaryOutcome({ ...assistantInfo({ completed: 20, finish: "stop", error: { name: "X" } }), summary: true }), "failed");
  });
});
