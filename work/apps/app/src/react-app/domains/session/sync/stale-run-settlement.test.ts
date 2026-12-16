// 完成帧丢失后的死锁与翻案 —— 端到端接线（event-router → finalizer → sync engine）。
//
// 事故形态：一次长 run 里 SSE 断了又重连（无 replay），最后那条 assistant 完成帧
// 正好落在断流窗口里。引擎照常推 session.idle，UI 却永远拿不到 outputOutcome：
// canFinalizeSessionRun 永假 → finalizer 永不执行 → 唯一能回 transcript 算出这个
// 事实的 settleOnIdle 又被挡在 finalizer 里面（循环门禁）。屏幕上的表现就是正文
// 已经完整渲染、底部还常驻「正在回复…」，发送框停在停止按钮。
//
// 这里锁住的是那道翻案必须被触发，且只在「引擎已 idle」时触发。

import { beforeEach, describe, expect, test } from "bun:test";

import { getReactQueryClient } from "../../../infra/query-client";
import type { OpencodeEvent } from "@/app/types";
import { useSessionActivityStore } from "../status/session-activity-store";
import { getSessionRecovery, useSessionRecoveryStore } from "../status/session-recovery-store";
import { applyEvent } from "./event-router";
import { makeSyncEntry } from "./sync-registry";
import type { SyncEntry, SyncRecoveryController } from "./sync-types";
import { installLocalStorageMock } from "../../../../test/helpers/mock-window";

// bun 测试环境没有 localStorage，而 message.updated 会顺路经 metrics-recorder
// 记录助手回合量化指标（web 回退分支直接写 localStorage）。用统一 mock 助手
// 补一个内存实现，让本文件能覆盖真实的完成帧路径。
installLocalStorageMock();

const workspaceId = "workspace-stale-settlement";
const sessionId = "session-stale-settlement";

beforeEach(() => {
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  useSessionRecoveryStore.getState().reset();
  getReactQueryClient().clear();
});

type StaleCall = { sessionId: string; generation: string };

/** 只记录调用的 recovery controller —— 断言接线，不跑真实对账。 */
function stubRecoveryController(calls: StaleCall[]): SyncRecoveryController {
  return {
    onSessionTracked: () => {},
    retryNow: async () => {},
    forceRetry: async () => false,
    stop: async () => false,
    settleOnIdle: async () => false,
    settleStaleRun: (id, generation) => { calls.push({ sessionId: id, generation }); },
  };
}

/** 一次已经产出可见输出、但完成帧还没到的 run。 */
function startRun(generation: string, calls: StaleCall[]): SyncEntry {
  const entry = makeSyncEntry({ workspaceId, baseUrl: "http://127.0.0.1:1" });
  entry.trackedSessionRefs.set(sessionId, 1);
  entry.recoveryController = stubRecoveryController(calls);
  const activity = useSessionActivityStore.getState();
  activity.beginRun(workspaceId, sessionId, generation);
  activity.markRunSubmitted(workspaceId, sessionId, generation);
  activity.markAssistantOutput(workspaceId, sessionId);
  activity.setRunStatus(workspaceId, sessionId, { type: "busy" });
  return entry;
}

const idleEvent: OpencodeEvent = {
  type: "session.idle",
  properties: { sessionID: sessionId },
} as unknown as OpencodeEvent;

function completedAssistantFrame(generation: string): OpencodeEvent {
  return {
    type: "message.updated",
    properties: {
      info: {
        id: "msg_assistant_done",
        role: "assistant",
        sessionID: sessionId,
        parentID: generation,
        time: { created: 100, completed: 200 },
        finish: "stop",
      },
    },
  } as unknown as OpencodeEvent;
}

/** 引擎在 run 中段插入的 user 消息（auto compaction 的 synthetic 续跑消息）。 */
function userMessageFrame(id: string): OpencodeEvent {
  return {
    type: "message.updated",
    properties: {
      info: { id, role: "user", sessionID: sessionId, time: { created: 150 } },
    },
  } as unknown as OpencodeEvent;
}

describe("完成帧丢失后的 run 结算", () => {
  test("引擎 idle 而本地没有终局 → 委派权威 transcript 翻案", async () => {
    const generation = "msg_0123456789abStaleAAAAAAAA";
    const calls: StaleCall[] = [];
    const entry = startRun(generation, calls);

    // 完成帧丢在断流窗口里，只有 idle 到达。
    applyEvent(entry, workspaceId, idleEvent);
    // idle 处理经 queueMicrotask 延迟（先让同批 HITL asked 落地，见 event-router
    // session.idle 分支），翻案委派发生在微任务之后，需先冲刷再断言。
    await new Promise((resolve) => setTimeout(resolve, 0));

    const run = useSessionActivityStore.getState().getRun(workspaceId, sessionId);
    expect(run.engineIdle).toBe(true);
    expect(run.outputOutcome).toBe("pending");
    // 状态机不许自己猜结局：仍然停在 responding，等权威结论回灌。
    expect(run.phase).toBe("responding");
    expect(calls).toEqual([{ sessionId, generation }]);
  });

  test("完成帧正常到达 → 直接结算，不发起翻案对账", async () => {
    const generation = "msg_0123456789abHealthyBBBBB";
    const calls: StaleCall[] = [];
    const entry = startRun(generation, calls);

    applyEvent(entry, workspaceId, completedAssistantFrame(generation));
    applyEvent(entry, workspaceId, idleEvent);
    // 结算屏障是异步的（先排空输出门控再收尾）。
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(calls).toEqual([]);
    expect(useSessionActivityStore.getState().getStatus(workspaceId, sessionId)).toBe("idle");
  });

  test("引擎仍 busy 时不翻案 —— 长工具调用期的安静不是卡死", () => {
    const generation = "msg_0123456789abBusyCCCCCCCC";
    const calls: StaleCall[] = [];
    const entry = startRun(generation, calls);

    applyEvent(entry, workspaceId, {
      type: "session.status",
      properties: { sessionID: sessionId, status: { type: "busy" } },
    } as unknown as OpencodeEvent);

    expect(calls).toEqual([]);
  });
});

describe("auto compaction 后 run 身份前移", () => {
  // 事故形态：长 run 触发自动压缩，引擎插入 synthetic user 续跑消息并以其为后续
  // assistant 的 parentID。generation 不跟随时完成帧永远匹配不上（parentID !==
  // generation），recovery 记录又已跟随新消息 id —— 所有结算路径身份全部分叉，
  // 正文跑完「正在回复…」常驻。
  test("synthetic user 消息到达后 generation 前移，完成帧按新身份直接结算", async () => {
    const generation = "msg_0123456789abRealPromptAAAA";
    const synthetic = "msg_0123456789abSyntheticBBBBB";
    const calls: StaleCall[] = [];
    const entry = startRun(generation, calls);

    applyEvent(entry, workspaceId, userMessageFrame(synthetic));

    const run = useSessionActivityStore.getState().getRun(workspaceId, sessionId);
    expect(run.generation).toBe(synthetic);
    expect(run.outputOutcome).toBe("pending");
    // recovery 登记（registerRun）与 run 状态机跟随的是同一个身份，
    // 翻案不再落入「有记录但 id 不匹配」的无记录旁路。
    expect(getSessionRecovery(workspaceId, sessionId)?.messageId).toBe(synthetic);

    applyEvent(entry, workspaceId, completedAssistantFrame(synthetic));
    applyEvent(entry, workspaceId, idleEvent);
    // 结算屏障是异步的（先排空输出门控再收尾）。
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(calls).toEqual([]);
    expect(useSessionActivityStore.getState().getStatus(workspaceId, sessionId)).toBe("idle");
  });

  test("迟到的旧 user 帧不回退 generation（新一轮身份不被改写）", () => {
    const generation = "msg_0123456789abRealPromptAAAA";
    const older = "msg_0123456789aaOlderMessageAA";
    const calls: StaleCall[] = [];
    const entry = startRun(generation, calls);

    applyEvent(entry, workspaceId, userMessageFrame(older));

    expect(useSessionActivityStore.getState().getRun(workspaceId, sessionId).generation).toBe(generation);
  });
});

describe("反向早结算后 run 身份继续前移（终局锁定 ≠ 正在收尾）", () => {
  // 事故形态（fix-record 2026-08-07-run-stuck-finalizing-generation-frozen-after-early-lock）：
  // 长 run 压缩多次。压缩插入下一条 synthetic user 消息时，引擎把上一段 assistant 以
  // finish=stop + time.completed 收尾，完成帧 parentID === 当时 generation ——
  // outputOutcome 在 run 中段就被提前锁成 completed。若 generation 就此冻结而
  // registerRun 继续跟随后续 synthetic 消息，finalizer 的 recovery 守卫
  // （recovery.messageId !== generation → return）永久空转，run 卡死 finalizing，
  // 「正在回复…」常驻。
  test("早锁后 synthetic 续跑消息仍前移 generation，idle 后正常结算", async () => {
    const realPrompt = "msg_0123456789abRealPromptAAAA";
    const synthetic1 = "msg_0123456789abSynthetic001AA";
    const synthetic2 = "msg_0123456789abSynthetic002AA";
    const calls: StaleCall[] = [];
    const entry = startRun(realPrompt, calls);

    // 第一次压缩：pending 期正常前移。
    applyEvent(entry, workspaceId, userMessageFrame(synthetic1));
    // 反向早结算：该 synthetic 段的 assistant 收尾帧把 outcome 锁成 completed，
    // 但 run 远未结束（引擎仍 busy，后面还有压缩）。
    applyEvent(entry, workspaceId, completedAssistantFrame(synthetic1));
    const earlyLocked = useSessionActivityStore.getState().getRun(workspaceId, sessionId);
    expect(earlyLocked.outputOutcome).toBe("completed");
    expect(earlyLocked.phase).toBe("responding");

    // 第二次压缩：终局已锁定但 run 仍存活，身份必须继续跟随 registerRun。
    applyEvent(entry, workspaceId, userMessageFrame(synthetic2));
    const migrated = useSessionActivityStore.getState().getRun(workspaceId, sessionId);
    expect(migrated.generation).toBe(synthetic2);
    expect(getSessionRecovery(workspaceId, sessionId)?.messageId).toBe(synthetic2);

    // 最终答复的完成帧 + 引擎 idle：recovery 与 generation 同身份，finalizer 直接结算。
    applyEvent(entry, workspaceId, {
      type: "message.updated",
      properties: {
        info: {
          id: "msg_assistant_final",
          role: "assistant",
          sessionID: sessionId,
          parentID: synthetic2,
          time: { created: 300, completed: 400 },
          finish: "stop",
        },
      },
    } as unknown as OpencodeEvent);
    applyEvent(entry, workspaceId, idleEvent);
    // 结算屏障是异步的（先排空输出门控再收尾）。
    await new Promise((resolve) => setTimeout(resolve, 0));

    const run = useSessionActivityStore.getState().getRun(workspaceId, sessionId);
    expect(run.phase).toBe("idle");
    expect(useSessionActivityStore.getState().getStatus(workspaceId, sessionId)).toBe("idle");
    expect(getSessionRecovery(workspaceId, sessionId)).toBeNull();
    expect(calls).toEqual([]);
  });
});
