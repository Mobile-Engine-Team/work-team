import { describe, expect, test } from "bun:test";
import { resolveDrainWait } from "./drain-wait";
import {
  beginSessionRun,
  idleSessionRun,
  markSessionRunAssistantCompleted,
  markSessionRunBusy,
  markSessionRunCompacting,
  markSessionRunEngineIdle,
  markSessionRunInterrupted,
  markSessionRunOutput,
  markSessionRunStopping,
  submitSessionRun,
} from "@/react-app/domains/session/status/session-run-machine";

const GEN = "msg_1";

const runningRun = () => markSessionRunBusy(beginSessionRun(GEN));

describe("resolveDrainWait —— run 相位派生的 drain 等待判定", () => {
  test("无本地 run（idle / 无 record 的兜底态）→ done（原 activity idle/缺省档）", () => {
    expect(resolveDrainWait(idleSessionRun())).toBe("done");
  });

  test("live 相位 preparing/submitted/running → wait（原 thinking 档）", () => {
    expect(resolveDrainWait(beginSessionRun(GEN))).toBe("wait");
    expect(resolveDrainWait(submitSessionRun(beginSessionRun(GEN), GEN))).toBe("wait");
    expect(resolveDrainWait(runningRun())).toBe("wait");
  });

  test("responding/stopping/finalizing → wait（原 responding 档）", () => {
    const running = runningRun();
    expect(resolveDrainWait(markSessionRunOutput(running))).toBe("wait");
    expect(resolveDrainWait(markSessionRunStopping(running, GEN, "user-stopped"))).toBe("wait");
    const finalizing = markSessionRunEngineIdle(markSessionRunAssistantCompleted(running, GEN));
    expect(finalizing.phase).toBe("finalizing");
    expect(resolveDrainWait(finalizing)).toBe("wait");
  });

  test("compacting（contextPhase 轴）→ wait（原 compacting 档）", () => {
    const compacting = markSessionRunCompacting(runningRun());
    expect(compacting.contextPhase).toBe("compacting");
    expect(resolveDrainWait(compacting)).toBe("wait");
  });

  test("HITL waiting 期间 run 相位保持非 idle → wait（与原 waiting 档一致）", () => {
    // waiting 不是 run 相位：权限/提问等待时引擎仍 busy，run 停在 responding/running。
    expect(resolveDrainWait(markSessionRunOutput(runningRun()))).toBe("wait");
  });

  test("interrupted 终局结算中（finalizing）→ wait；回 idle 后 → done，不置 error（与原一致）", () => {
    const interrupted = markSessionRunInterrupted(runningRun());
    expect(interrupted.outputOutcome).toBe("interrupted");
    expect(resolveDrainWait(interrupted)).toBe("wait");
    // 结算完成（completeSessionRun → idleSessionRun）后 drain 继续弹下一条。
    expect(resolveDrainWait(idleSessionRun())).toBe("done");
  });

  test("执行报错回 idle 后继续下一条；仍有本地 run 时继续等待", () => {
    expect(resolveDrainWait(runningRun())).toBe("wait");
    expect(resolveDrainWait(idleSessionRun())).toBe("done");
  });

  test("generation 为 null 的外部/legacy run（相位非 idle）→ done：drain 只等本地发起的 run", () => {
    // 与原 activity "thinking" 档的有意差异：旧映射会继续等。drain 只在自身
    // sendDraft 之后进入，此时 run 必带本地 generation；外部 run 由 drain 入口的
    // chatStreaming/liveStatus 闸门拦截，不依赖本判定。
    const legacy = markSessionRunBusy(idleSessionRun());
    expect(legacy.generation).toBeNull();
    expect(legacy.phase).toBe("running");
    expect(resolveDrainWait(legacy)).toBe("done");
  });
});
