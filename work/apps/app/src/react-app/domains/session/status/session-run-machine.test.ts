import { describe, expect, test } from "bun:test";

import {
  beginSessionRun,
  canFinalizeSessionRun,
  completeSessionRun,
  idleSessionRun,
  markSessionRunAssistantCompleted,
  markSessionRunBusy,
  markSessionRunCompacted,
  markSessionRunCompacting,
  markSessionRunEngineIdle,
  markSessionRunFinalizing,
  markSessionRunInterrupted,
  markSessionRunOutput,
  markSessionRunPolicyBlocked,
  markSessionRunStopping,
  migrateSessionRunGeneration,
  observeSessionRunStatus,
  resumeInterruptedSessionRunFromOutput,
  seedSessionRunFromStatus,
  submitSessionRun,
} from "./session-run-machine";

describe("SessionRunState generation correlation", () => {
  test("a title-generation idle pulse cannot finish the prompt run", () => {
    const generation = "msg_prompt";
    const preparing = beginSessionRun(generation);
    const submitted = submitSessionRun(preparing, generation);
    const titleBusy = markSessionRunBusy(submitted);
    const titleIdle = markSessionRunEngineIdle(titleBusy);

    expect(titleIdle).toMatchObject({
      generation,
      phase: "running",
      engineIdle: true,
      outputOutcome: "pending",
    });
    expect(canFinalizeSessionRun(titleIdle)).toBe(false);

    const responding = markSessionRunOutput(markSessionRunBusy(titleIdle));
    expect(responding).toMatchObject({ phase: "responding", engineIdle: false });
  });

  test("only the assistant child of this generation can unlock finalization", () => {
    const generation = "msg_prompt";
    const running = markSessionRunBusy(submitSessionRun(beginSessionRun(generation), generation));
    const wrongAssistant = markSessionRunAssistantCompleted(running, "msg_previous_prompt");
    const engineIdle = markSessionRunEngineIdle(wrongAssistant);

    expect(canFinalizeSessionRun(engineIdle)).toBe(false);

    const completed = markSessionRunAssistantCompleted(engineIdle, generation);
    expect(canFinalizeSessionRun(completed)).toBe(true);
    expect(markSessionRunFinalizing(completed, generation).phase).toBe("finalizing");
    expect(completeSessionRun(completed, generation).phase).toBe("idle");
  });

  test("a stale generation cannot submit or complete a newer prompt", () => {
    const current = beginSessionRun("msg_new");

    expect(submitSessionRun(current, "msg_old")).toBe(current);
    expect(completeSessionRun(current, "msg_old")).toBe(current);
  });

  test("MAF termination supplies the assistant-side terminal fact", () => {
    const generation = "msg_prompt";
    const running = markSessionRunBusy(submitSessionRun(beginSessionRun(generation), generation));
    const terminated = markSessionRunPolicyBlocked(running);
    const idle = markSessionRunEngineIdle(terminated);

    expect(terminated.outputOutcome).toBe("policy-blocked");
    expect(canFinalizeSessionRun(idle)).toBe(true);
  });

  test("MAF stopping remains sticky until abort acknowledgement or engine idle", () => {
    const generation = "msg_prompt";
    const running = markSessionRunBusy(submitSessionRun(beginSessionRun(generation), generation));
    const stopping = markSessionRunStopping(running, generation);

    expect(markSessionRunBusy(stopping).phase).toBe("stopping");
    expect(markSessionRunOutput(stopping).phase).toBe("stopping");

    const confirmed = markSessionRunEngineIdle(stopping);
    expect(confirmed).toMatchObject({
      generation,
      phase: "finalizing",
      engineIdle: true,
      outputOutcome: "policy-blocked",
    });
    expect(canFinalizeSessionRun(confirmed)).toBe(true);
  });

  test("user stopping keeps its intent until a delayed realtime idle confirms it", () => {
    const generation = "msg_prompt";
    const running = markSessionRunBusy(submitSessionRun(beginSessionRun(generation), generation));
    const stopping = markSessionRunStopping(running, generation, "user-stopped");

    expect(stopping).toMatchObject({
      phase: "stopping",
      outputOutcome: "pending",
      terminationIntent: "user-stopped",
    });

    const confirmed = markSessionRunEngineIdle(stopping);
    expect(confirmed).toMatchObject({
      phase: "finalizing",
      outputOutcome: "user-stopped",
      terminationIntent: "user-stopped",
    });
    expect(canFinalizeSessionRun(confirmed)).toBe(true);
  });
});

describe("engine status observation", () => {
  test("snapshot idle cannot terminate an identified local generation", () => {
    const running = markSessionRunBusy(beginSessionRun("prompt-1"));
    expect(seedSessionRunFromStatus(running, { type: "idle" }, false)).toEqual(running);
  });

  test("realtime idle records engine idle for the same generation", () => {
    const running = markSessionRunBusy(beginSessionRun("prompt-1"));
    const observed = observeSessionRunStatus(running, { type: "idle" });
    expect(observed.generation).toBe("prompt-1");
    expect(observed.engineIdle).toBe(true);
  });

  test("active snapshot can recover an external run and its output phase", () => {
    const seeded = seedSessionRunFromStatus(idleSessionRun(), { type: "busy" }, true);
    expect(seeded).toEqual({
      generation: null,
      phase: "responding",
      engineIdle: false,
      outputOutcome: "pending",
      contextPhase: "normal",
      terminationIntent: null,
    });
  });

  test("HITL waiting guards: engine idle with completed outcome but waiting for approval stays in current phase", () => {
    const generation = "msg_prompt";
    const running = markSessionRunBusy(submitSessionRun(beginSessionRun(generation), generation));
    // Simulate: previous step set outputOutcome to completed
    const completed = markSessionRunAssistantCompleted(running, generation);
    expect(completed.outputOutcome).toBe("completed");
    expect(completed.phase).toBe("running");

    // Engine reports idle, but we're waiting for user approval
    const waitingIdle = markSessionRunEngineIdle(completed, true);
    expect(waitingIdle.engineIdle).toBe(true);
    expect(waitingIdle.outputOutcome).toBe("completed");
    // Phase must NOT advance to finalizing — we're still waiting
    expect(waitingIdle.phase).toBe("running");
    expect(canFinalizeSessionRun(waitingIdle, true)).toBe(false);

    // After approval, engine becomes idle again without waiting → now finalize
    const approvedIdle = markSessionRunEngineIdle(waitingIdle, false);
    expect(approvedIdle.phase).toBe("finalizing");
    expect(canFinalizeSessionRun(approvedIdle)).toBe(true);
  });

  test("HITL waiting guards: observeSessionRunStatus propagates waitingForApproval", () => {
    const generation = "msg_prompt";
    let state = markSessionRunBusy(submitSessionRun(beginSessionRun(generation), generation));
    state = markSessionRunAssistantCompleted(state, generation);

    // Engine idle while waiting → phase stays in running
    const waiting = observeSessionRunStatus(state, { type: "idle" }, true);
    expect(waiting.phase).toBe("running");
    expect(waiting.engineIdle).toBe(true);

    // Engine busy again (user approved, tool resumed) → back to running
    const resumed = observeSessionRunStatus(waiting, { type: "busy" }, false);
    expect(resumed.phase).toBe("running");
    expect(resumed.engineIdle).toBe(false);

    // Engine idle again, no longer waiting → now finalize
    const finalized = observeSessionRunStatus(resumed, { type: "idle" }, false);
    expect(finalized.phase).toBe("finalizing");
  });

  test("HITL waiting guards: default behavior (no waiting) unchanged", () => {
    const generation = "msg_prompt";
    const running = markSessionRunBusy(submitSessionRun(beginSessionRun(generation), generation));
    const completed = markSessionRunAssistantCompleted(running, generation);

    // Default: waitingForApproval=false → same as old behavior
    const idle = markSessionRunEngineIdle(completed);
    expect(idle.phase).toBe("finalizing");
    expect(canFinalizeSessionRun(idle)).toBe(true);
  });
});

describe("context compaction as an orthogonal run axis", () => {
  test("compaction rides along with the run phase instead of replacing it", () => {
    const running = markSessionRunBusy(submitSessionRun(beginSessionRun("g1"), "g1"));
    const compacting = markSessionRunCompacting(running);

    expect(compacting.contextPhase).toBe("compacting");
    // 关键:phase / generation / outputOutcome 一个都不能变 —— 压缩不是另一个阶段,
    // 它和当前阶段同时成立,压缩结束后要能原样回到 responding 而不是重建 run。
    expect(compacting.phase).toBe(running.phase);
    expect(compacting.generation).toBe("g1");
    expect(compacting.outputOutcome).toBe(running.outputOutcome);

    expect(markSessionRunCompacted(compacting)).toEqual(running);
  });

  test("a late compaction.started cannot light up a finished run", () => {
    // SSE 重连补发 / 迟到帧:run 已经结束,此时点亮压缩态后没有任何事件会来清它。
    const idle = idleSessionRun();
    expect(markSessionRunCompacting(idle)).toBe(idle);
    expect(markSessionRunCompacting(idle).contextPhase).toBe("normal");
  });

  test("every terminal transition clears compaction without the call site remembering", () => {
    const compacting = markSessionRunCompacting(
      markSessionRunBusy(submitSessionRun(beginSessionRun("g1"), "g1")),
    );

    expect(completeSessionRun(compacting).contextPhase).toBe("normal");
    expect(beginSessionRun("g2").contextPhase).toBe("normal");
    // 外部启动的 run(无 generation)以引擎 idle 为终态,同样归零。
    expect(markSessionRunEngineIdle({ ...compacting, generation: null }).contextPhase).toBe("normal");
  });
});

describe("SessionRunState 中断终态", () => {
  const responding = () =>
    markSessionRunOutput(markSessionRunBusy(submitSessionRun(beginSessionRun("g1"), "g1")));

  test("中断的 run 不必等引擎 idle 也能结算", () => {
    // 走到「中断」这一步往往正是因为引擎侧不会再有 idle 可等（流断了 / 重试耗尽）。
    // 少了这一条，run 会永远停在 pending，会话带着「运行中」标识僵在侧栏里。
    const running = responding();
    expect(canFinalizeSessionRun(running)).toBe(false);

    const interrupted = markSessionRunInterrupted(running);
    expect(interrupted).toMatchObject({
      generation: "g1",
      phase: "finalizing",
      engineIdle: false,
      outputOutcome: "interrupted",
    });
    expect(canFinalizeSessionRun(interrupted)).toBe(true);
  });

  test("已有终局的 run 不被迟到的中断判定改写", () => {
    const completed = markSessionRunAssistantCompleted(responding(), "g1");
    expect(completed.outputOutcome).toBe("completed");
    expect(markSessionRunInterrupted(completed)).toBe(completed);

    const blocked = markSessionRunPolicyBlocked(responding());
    expect(markSessionRunInterrupted(blocked)).toBe(blocked);
  });

  test("空闲会话不会被中断判定点亮", () => {
    const idle = idleSessionRun();
    expect(markSessionRunInterrupted(idle)).toBe(idle);
  });

  test("中断后 completeRun 归零", () => {
    const interrupted = markSessionRunInterrupted(responding());
    expect(completeSessionRun(interrupted, "g1")).toEqual(idleSessionRun());
  });

  test("同一 generation 的新输出撤销尚未结算的中断终态", () => {
    const interrupted = markSessionRunInterrupted(responding());

    expect(resumeInterruptedSessionRunFromOutput(interrupted, "g1")).toMatchObject({
      generation: "g1",
      phase: "responding",
      engineIdle: false,
      outputOutcome: "pending",
      terminationIntent: null,
    });
  });

  test("中断已结算为 idle 后，同一 generation 的新输出恢复本轮", () => {
    const idle = idleSessionRun();
    expect(markSessionRunOutput(idle)).toBe(idle);

    const resumed = resumeInterruptedSessionRunFromOutput(idle, "g1");

    expect(resumed).toMatchObject({
      generation: "g1",
      phase: "responding",
      engineIdle: false,
      outputOutcome: "pending",
      terminationIntent: null,
    });
  });

  test("run 已前移 generation 后，旧 recovery 的新输出只归当前 generation，不复活旧轮", () => {
    const running = submitSessionRun(beginSessionRun("g2"), "g2");
    const resumed = resumeInterruptedSessionRunFromOutput(running, "g1");

    expect(resumed).toMatchObject({
      generation: "g2",
      phase: "responding",
      outputOutcome: "pending",
    });
  });

  test("已 completed 的 run 不会被同 generation 的输出复活", () => {
    const completed = markSessionRunAssistantCompleted(
      markSessionRunEngineIdle(submitSessionRun(beginSessionRun("g1"), "g1")),
      "g1",
    );
    expect(completed.outputOutcome).toBe("completed");

    const resumed = resumeInterruptedSessionRunFromOutput(completed, "g1");

    expect(resumed).toMatchObject({
      generation: "g1",
      phase: "responding",
      outputOutcome: "completed",
    });
  });
});

describe("generation 随引擎插入的 user 消息前移（auto compaction）", () => {
  const responding = (generation: string) =>
    markSessionRunOutput(markSessionRunBusy(submitSessionRun(beginSessionRun(generation), generation)));

  test("pending 的 run 前移到更新的 user 消息，完成帧按新身份解锁结算", () => {
    const running = responding("msg_a");
    const migrated = migrateSessionRunGeneration(running, "msg_b_synthetic");

    expect(migrated).toMatchObject({
      generation: "msg_b_synthetic",
      phase: running.phase,
      engineIdle: running.engineIdle,
      outputOutcome: "pending",
    });
    // 旧 parentID 的完成帧不再匹配（那一帧属于压缩前的中断中段），新身份可以解锁。
    expect(markSessionRunAssistantCompleted(migrated, "msg_a").outputOutcome).toBe("pending");
    const completed = markSessionRunAssistantCompleted(migrated, "msg_b_synthetic");
    expect(completed.outputOutcome).toBe("completed");
    expect(canFinalizeSessionRun(markSessionRunEngineIdle(completed))).toBe(true);
  });

  test("只前移不回退：迟到的旧 user 帧不能改写新一轮身份", () => {
    const running = responding("msg_b");
    expect(migrateSessionRunGeneration(running, "msg_a")).toBe(running);
    expect(migrateSessionRunGeneration(running, "msg_b")).toBe(running);
    expect(migrateSessionRunGeneration(running, "")).toBe(running);
  });

  test("空闲 run 不被迁移点亮", () => {
    const idle = idleSessionRun();
    expect(migrateSessionRunGeneration(idle, "msg_b")).toBe(idle);
  });

  test("终局提前锁定（反向早结算）但 run 仍存活时继续前移，与 registerRun 同口径", () => {
    // 压缩插入下一条 synthetic user 消息时，上一段 assistant 以 finish=stop 收尾，
    // 完成帧 parentID === 当时 generation → outputOutcome 在 run 中段锁成 completed。
    // 后续 synthetic 续跑消息仍必须前移，否则 recovery 跟随、run 冻结，finalizer 的
    // recovery 守卫永久空转（fix-record 2026-08-07-run-stuck-finalizing-…）。
    const earlyLocked = markSessionRunAssistantCompleted(responding("msg_a"), "msg_a");
    expect(earlyLocked.outputOutcome).toBe("completed");
    expect(earlyLocked.phase).toBe("responding");

    const migrated = migrateSessionRunGeneration(earlyLocked, "msg_b_synthetic");
    expect(migrated.generation).toBe("msg_b_synthetic");
    expect(migrated.outputOutcome).toBe("completed");
    expect(migrated.phase).toBe("responding");
  });

  test("finalizing / stopping 的 run 不被迟到的 synthetic 帧劫持", () => {
    // 防劫持语义由 phase 承担：收尾中的 run 不得跟随进更新一轮的身份，
    // 否则旧 finalizer 会碰到新 run 的 recovery。
    const finalizing = markSessionRunEngineIdle(
      markSessionRunAssistantCompleted(responding("msg_a"), "msg_a"),
    );
    expect(finalizing.phase).toBe("finalizing");
    expect(migrateSessionRunGeneration(finalizing, "msg_b")).toBe(finalizing);

    const stopping = markSessionRunStopping(responding("msg_a"), "msg_a", "user-stopped");
    expect(stopping.phase).toBe("stopping");
    expect(migrateSessionRunGeneration(stopping, "msg_b")).toBe(stopping);

    const interrupted = markSessionRunInterrupted(responding("msg_a"));
    expect(interrupted.phase).toBe("finalizing");
    expect(migrateSessionRunGeneration(interrupted, "msg_b")).toBe(interrupted);
  });
});
