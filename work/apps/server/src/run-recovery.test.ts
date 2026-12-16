import { describe, expect, test } from "bun:test";

import {
  canReplayInterruptedToolPrompt,
  canReplayPrompt,
  mergeRunRecoverySse,
  parsePromptRecoveryIdentity,
  resolvePromptMessageExistence,
  runRecoveryKey,
  RunRecoveryCoordinator,
  type PromptRecoverySnapshot,
  type RunRecoveryProgress,
} from "./run-recovery.js";

const idleSnapshot = (): PromptRecoverySnapshot => ({
  messageExists: false,
  messageCompleted: false,
  assistantStarted: false,
  assistantErrored: false,
  assistantProducedOutput: false,
  interruptedTool: false,
  sessionStatus: "idle",
  pendingPermission: false,
  pendingQuestion: false,
  activeTool: false,
  incompleteAssistant: false,
  trustworthy: true,
});

describe("RunRecoveryCoordinator", () => {
  test("skill application waits for accepted prompts before busy, and releases completed or stopped runs", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = { workspaceId: "ws", sessionId: "ses", messageId: "msg" };
    let snapshot = idleSnapshot();
    const run = () => coordinator.run({
      key: runRecoveryKey(context), context,
      inspect: async () => snapshot,
      send: async () => new Response(null, { status: 204 }),
    });
    await run();
    expect(await coordinator.hasActiveRuns()).toBe(true);
    expect(await coordinator.hasActiveRuns(new Set(["other-local-workspace"]))).toBe(false);
    snapshot = { ...idleSnapshot(), messageExists: true, messageCompleted: true };
    expect(await coordinator.hasActiveRuns()).toBe(false);
    snapshot = idleSnapshot();
    await run();
    coordinator.control(context, "stop");
    expect(await coordinator.hasActiveRuns()).toBe(false);
  });
  test("releases an accepted run whose assistant turn died without output once the engine is idle", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = { workspaceId: "ws", sessionId: "ses", messageId: "msg" };
    let snapshot = idleSnapshot();
    await coordinator.run({
      key: runRecoveryKey(context),
      context,
      inspect: async () => snapshot,
      send: async () => new Response(null, { status: 204 }),
    });
    // 刚受理、助手消息都还没创建：仍算活跃（等引擎起轮）。
    expect(await coordinator.hasActiveRuns()).toBe(true);

    const orphaned = {
      ...idleSnapshot(),
      messageExists: true,
      assistantStarted: true,
      incompleteAssistant: true,
    };
    for (const blocked of [
      { ...orphaned, sessionStatus: "busy" as const },
      { ...orphaned, activeTool: true },
      { ...orphaned, pendingPermission: true },
      { ...orphaned, pendingQuestion: true },
      // 有产出（哪怕没结束）也不能当作已死。
      { ...orphaned, assistantProducedOutput: true },
    ]) {
      snapshot = blocked;
      expect(await coordinator.hasActiveRuns()).toBe(true);
    }

    // 零产出 + 引擎空闲 + 无在跑步骤/待应答 = prompt 阶段被打断的残影，放行。
    snapshot = orphaned;
    expect(await coordinator.hasActiveRuns()).toBe(false);
  });
  test("abandonWorkspace drops only that workspace's in-flight runs so busy can go false", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const mine = { workspaceId: "ws_mine", sessionId: "ses_a", messageId: "msg_a" };
    const other = { workspaceId: "ws_other", sessionId: "ses_b", messageId: "msg_b" };
    const releases: Array<() => void> = [];
    // 卡住的 send = 真有在途 run（用户点了「立即终止并生效」的那个）。
    const hangingSend = async () => {
      await new Promise<void>((resolve) => releases.push(resolve));
      return new Response(null, { status: 204 });
    };
    const stopped: RunRecoveryProgress[] = [];
    coordinator.subscribe((progress) => { if (progress.phase === "stopped") stopped.push(progress); });

    // 不 await：send 故意卡住，run 一直处于在途状态（用户点「立即终止并生效」的时刻）。
    const running = [
      coordinator.run({ key: runRecoveryKey(mine), context: mine, inspect: async () => idleSnapshot(), send: hangingSend }),
      coordinator.run({ key: runRecoveryKey(other), context: other, inspect: async () => idleSnapshot(), send: hangingSend }),
    ];
    const deadline = Date.now() + 1_000;
    while (!(await coordinator.hasActiveRuns()) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(await coordinator.hasActiveRuns()).toBe(true);

    expect(coordinator.abandonWorkspace("ws_mine")).toEqual([runRecoveryKey(mine)]);
    expect(await coordinator.hasActiveRuns(new Set(["ws_mine"]))).toBe(false);
    expect(await coordinator.hasActiveRuns()).toBe(true); // 别的工作区照常在跑

    expect(coordinator.abandonWorkspace("")).toEqual([]);
    expect(coordinator.abandonWorkspace("ws_other")).toEqual([runRecoveryKey(other)]);
    expect(await coordinator.hasActiveRuns()).toBe(false);
    // 每个工作区都上报过 stopped（放弃时一次；被 stop() 唤醒的 run 循环收尾可能再报一次，
    // 与既有 control(…, "stop") 路径同形，故只断言集合）。
    expect([...new Set(stopped.map((progress) => progress.workspaceId))]).toEqual(["ws_mine", "ws_other"]);

    // 被放弃的 run 稍后结算也不得复活 busy（否则技能应用又落不了地）。
    const drainDeadline = Date.now() + 2_000;
    let settled = false;
    while (!settled && Date.now() < drainDeadline) {
      for (const release of releases.splice(0)) release();
      settled = await Promise.race([
        Promise.allSettled(running).then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20)),
      ]);
    }
    expect(settled).toBe(true);
    expect(await coordinator.hasActiveRuns()).toBe(false);
  });

  test("abandonSession drops only the deleted session's runs so it cannot pin busy", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const deleted = { workspaceId: "ws", sessionId: "ses_deleted", messageId: "msg_deleted" };
    const sibling = { workspaceId: "ws", sessionId: "ses_sibling", messageId: "msg_sibling" };
    const otherWorkspace = { workspaceId: "ws_other", sessionId: "ses_other", messageId: "msg_other" };
    const releases: Array<() => void> = [];
    const hangingSend = async () => {
      await new Promise<void>((resolve) => releases.push(resolve));
      return new Response(null, { status: 204 });
    };
    const stopped: RunRecoveryProgress[] = [];
    coordinator.subscribe((progress) => { if (progress.phase === "stopped") stopped.push(progress); });

    const running = [
      coordinator.run({ key: runRecoveryKey(deleted), context: deleted, inspect: async () => idleSnapshot(), send: hangingSend }),
      coordinator.run({ key: runRecoveryKey(sibling), context: sibling, inspect: async () => idleSnapshot(), send: hangingSend }),
      coordinator.run({ key: runRecoveryKey(otherWorkspace), context: otherWorkspace, inspect: async () => idleSnapshot(), send: hangingSend }),
    ];
    const deadline = Date.now() + 1_000;
    while (!(await coordinator.hasActiveRuns()) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(await coordinator.hasActiveRuns()).toBe(true);

    expect(coordinator.abandonSession("ws", "ses_deleted")).toEqual([runRecoveryKey(deleted)]);
    // 同工作区的另一个会话照常在跑：只按会话精确清理，不误伤。
    expect(await coordinator.hasActiveRuns(new Set(["ws"]))).toBe(true);
    expect(coordinator.abandonSession("", "ses_deleted")).toEqual([]);
    expect(coordinator.abandonSession("ws", "  ")).toEqual([]);

    expect(coordinator.abandonSession("ws", "ses_sibling")).toEqual([runRecoveryKey(sibling)]);
    expect(coordinator.abandonSession("ws_other", "ses_other")).toEqual([runRecoveryKey(otherWorkspace)]);
    expect(await coordinator.hasActiveRuns()).toBe(false);
    expect([...new Set(stopped.map((progress) => progress.sessionId))])
      .toEqual(["ses_deleted", "ses_sibling", "ses_other"]);

    // 被放弃的 run 稍后结算（删除触发的 abort）也不得复活 busy。
    const drainDeadline = Date.now() + 2_000;
    let settled = false;
    while (!settled && Date.now() < drainDeadline) {
      for (const release of releases.splice(0)) release();
      settled = await Promise.race([
        Promise.allSettled(running).then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20)),
      ]);
    }
    expect(settled).toBe(true);
    expect(await coordinator.hasActiveRuns()).toBe(false);
  });

  test("releases an accepted run whose session was already deleted", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = { workspaceId: "ws", sessionId: "ses_deleted", messageId: "msg" };
    // 受理时快照可信；删除后引擎只能给出失败/空快照 → inspectSafely 记 trustworthy:false，
    // `hasActiveRuns` 因此把这条 run 永远算作活跃（删除时必须台账一起放弃）。
    let sessionDeleted = false;
    await coordinator.run({
      key: runRecoveryKey(context),
      context,
      inspect: async () => {
        if (sessionDeleted) throw new Error("Session not found");
        return idleSnapshot();
      },
      send: async () => new Response(null, { status: 204 }),
    });
    sessionDeleted = true;
    expect(await coordinator.hasActiveRuns()).toBe(true);

    expect(coordinator.abandonSession("ws", "ses_deleted")).toEqual([runRecoveryKey(context)]);
    expect(await coordinator.hasActiveRuns()).toBe(false);
  });

  test("allows replay after a provider connection error produced no output", () => {    expect(canReplayPrompt({
      ...idleSnapshot(),
      messageExists: true,
      assistantStarted: true,
      assistantErrored: true,
    })).toBe(true);
    expect(canReplayPrompt({
      ...idleSnapshot(),
      messageExists: true,
      assistantStarted: true,
      assistantErrored: true,
      assistantProducedOutput: true,
    })).toBe(false);
  });

  test("deduplicates concurrent requests for one logical message", async () => {
    const coordinator = new RunRecoveryCoordinator();
    let sends = 0;
    let releaseSend = () => {};
    const gate = new Promise<void>((resolve) => { releaseSend = resolve; });
    const options = {
      key: "workspace:session:message",
      inspect: async () => idleSnapshot(),
      send: async () => {
        sends += 1;
        await gate;
        return new Response(null, { status: 204 });
      },
    };

    const first = coordinator.run(options);
    const second = coordinator.run(options);
    releaseSend();
    expect((await first).status).toBe(204);
    expect((await second).status).toBe(204);
    expect(sends).toBe(1);
  });

  test("gives concurrent callers independent fatal response bodies", async () => {
    const coordinator = new RunRecoveryCoordinator();
    let sends = 0;
    let releaseSend = () => {};
    const gate = new Promise<void>((resolve) => { releaseSend = resolve; });
    const options = {
      key: "workspace:session:fatal-message",
      inspect: async () => idleSnapshot(),
      send: async () => {
        sends += 1;
        await gate;
        return Response.json({ code: "invalid_model" }, { status: 400 });
      },
    };

    const first = coordinator.run(options);
    const second = coordinator.run(options);
    releaseSend();
    const [firstResponse, secondResponse] = await Promise.all([first, second]);
    expect(await firstResponse.json()).toEqual({ code: "invalid_model" });
    expect(await secondResponse.json()).toEqual({ code: "invalid_model" });
    expect(sends).toBe(1);
  });

  test("reattaches when the stable message id already exists", async () => {
    const coordinator = new RunRecoveryCoordinator();
    let sends = 0;
    const response = await coordinator.run({
      key: "existing",
      inspect: async () => ({ ...idleSnapshot(), messageExists: true, messageCompleted: true }),
      send: async () => {
        sends += 1;
        return new Response(null, { status: 204 });
      },
    });

    expect(response.status).toBe(204);
    expect(response.headers.get("x-openwork-run-recovery")).toBe("reattached");
    expect(sends).toBe(0);
  });

  test("does not replay a stable message with an incomplete assistant", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const progress: RunRecoveryProgress[] = [];
    coordinator.subscribe((item) => progress.push(item));
    let sends = 0;
    const response = await coordinator.run({
      key: "incomplete-existing",
      context: {
        workspaceId: "workspace-a",
        sessionId: "session-a",
        messageId: "msg_018bcfe568001234567890ABCD",
      },
      inspect: async () => ({ ...idleSnapshot(), messageExists: true, incompleteAssistant: true }),
      send: async () => {
        sends += 1;
        return new Response(null, { status: 204 });
      },
    });

    expect(response.headers.get("x-openwork-run-recovery")).toBe("paused-interrupted");
    expect(progress.at(-1)?.phase).toBe("paused");
    expect(progress.at(-1)?.pauseReason).toBe("interrupted");
    expect(sends).toBe(0);
  });

  test("retries retryable failures with bounded exponential delays", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const delays: number[] = [];
    let sends = 0;
    const response = await coordinator.run({
      key: "retry",
      inspect: async () => idleSnapshot(),
      retryDelaysMs: [1_000, 2_000, 4_000, 8_000, 16_000],
      sleep: async (delay) => { delays.push(delay); },
      send: async () => {
        sends += 1;
        return new Response(null, { status: sends === 6 ? 204 : 503 });
      },
    });

    expect(response.status).toBe(204);
    expect(sends).toBe(6);
    expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000]);
  });

  test("honors Retry-After and does not retry validation failures", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const delays: number[] = [];
    let sends = 0;
    const retried = await coordinator.run({
      key: "retry-after",
      inspect: async () => idleSnapshot(),
      sleep: async (delay) => { delays.push(delay); },
      send: async () => {
        sends += 1;
        return sends === 1
          ? new Response(null, { status: 429, headers: { "Retry-After": "3" } })
          : new Response(null, { status: 204 });
      },
    });
    expect(retried.status).toBe(204);
    expect(delays).toEqual([3_000]);

    sends = 0;
    const rejected = await coordinator.run({
      key: "validation",
      inspect: async () => idleSnapshot(),
      send: async () => {
        sends += 1;
        return Response.json({ message: "invalid model" }, { status: 400 });
      },
    });
    expect(rejected.status).toBe(400);
    expect(sends).toBe(1);
  });

  test("never replays while a run, HITL request, or tool is active", async () => {
    for (const { snapshot, reason } of [
      { snapshot: { ...idleSnapshot(), sessionStatus: "busy" as const }, reason: "active-run" },
      { snapshot: { ...idleSnapshot(), pendingPermission: true }, reason: "permission" },
      { snapshot: { ...idleSnapshot(), pendingQuestion: true }, reason: "question" },
      { snapshot: { ...idleSnapshot(), activeTool: true }, reason: "tool" },
      { snapshot: { ...idleSnapshot(), incompleteAssistant: true }, reason: "interrupted" },
    ]) {
      const coordinator = new RunRecoveryCoordinator();
      let sends = 0;
      const response = await coordinator.run({
        key: JSON.stringify(snapshot),
        inspect: async () => (sends === 0 ? idleSnapshot() : snapshot),
        sleep: async () => {},
        send: async () => {
          sends += 1;
          throw new TypeError("stream EOF");
        },
      });
      expect(response.status).toBe(204);
      expect(response.headers.get("x-openwork-run-recovery")).toBe(`paused-${reason}`);
      expect(sends).toBe(1);
      expect(canReplayPrompt(snapshot)).toBe(false);
    }
  });

  test("resumes one queued unsent prompt on the bound session idle signal", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = {
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
    };
    let snapshot: PromptRecoverySnapshot = { ...idleSnapshot(), sessionStatus: "busy" };
    let sends = 0;
    const paused = await coordinator.run({
      key: runRecoveryKey(context),
      context,
      inspect: async () => snapshot,
      send: async () => {
        sends += 1;
        return new Response(null, { status: 204 });
      },
    });
    expect(paused.headers.get("x-openwork-run-recovery")).toBe("paused-active-run");

    const resumed = coordinator.resumeQueuedPromptOnSessionIdle(context, 1_000);
    await Promise.resolve();
    expect(sends).toBe(0);
    snapshot = idleSnapshot();
    coordinator.observeEvent(context.workspaceId, {
      type: "session.idle",
      properties: { sessionID: context.sessionId },
    });

    expect((await resumed)?.status).toBe(204);
    expect(sends).toBe(1);
  });

  test("does not auto-resume a queued prompt blocked by HITL or an interrupted assistant", async () => {
    for (const { snapshot, pauseReason } of [
      { snapshot: { ...idleSnapshot(), pendingQuestion: true }, pauseReason: "question" },
      {
        snapshot: { ...idleSnapshot(), messageExists: true, incompleteAssistant: true },
        pauseReason: "interrupted",
      },
    ]) {
      const coordinator = new RunRecoveryCoordinator();
      const context = {
        workspaceId: "workspace-a",
        sessionId: "session-a",
        messageId: "msg_018bcfe568001234567890ABCD",
      };
      const paused = await coordinator.run({
        key: runRecoveryKey(context),
        context,
        inspect: async () => snapshot,
        send: async () => new Response(null, { status: 204 }),
      });

      expect(paused.headers.get("x-openwork-run-recovery")).toBe(`paused-${pauseReason}`);
      expect(await coordinator.resumeQueuedPromptOnSessionIdle(context, 1)).toBeNull();
    }
  });

  test("refuses replay when reconciliation is unreachable", async () => {
    const coordinator = new RunRecoveryCoordinator();
    let sends = 0;
    const response = await coordinator.run({
      key: "unreachable",
      inspect: async () => {
        if (sends === 0) return idleSnapshot();
        throw new Error("offline");
      },
      send: async () => {
        sends += 1;
        throw new TypeError("network error");
      },
    });
    expect(response.status).toBe(503);
    expect(sends).toBe(1);
  });

  test("never sends when the initial reconciliation is untrustworthy", async () => {
    const coordinator = new RunRecoveryCoordinator();
    let sends = 0;
    const response = await coordinator.run({
      key: "initially-unreachable",
      inspect: async () => { throw new Error("offline"); },
      send: async () => {
        sends += 1;
        return new Response(null, { status: 204 });
      },
    });

    expect(response.status).toBe(503);
    expect(sends).toBe(0);
  });

  test("broadcasts retry timing to the workspace event stream", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const source = new ReadableStream<Uint8Array>({ start() {} });
    const merged = mergeRunRecoverySse(source, "workspace-a", coordinator);
    const reader = merged.getReader();
    let sends = 0;

    const run = coordinator.run({
      key: "workspace-a:session-a:message-a",
      context: {
        workspaceId: "workspace-a",
        sessionId: "session-a",
        messageId: "msg_018bcfe568001234567890ABCD",
      },
      inspect: async () => idleSnapshot(),
      retryDelaysMs: [1_000],
      sleep: async () => {},
      send: async () => {
        sends += 1;
        return new Response(null, { status: sends === 1 ? 503 : 204 });
      },
    });

    const firstProgress = await reader.read();
    expect(new TextDecoder().decode(firstProgress.value)).toContain('"phase":"waiting"');
    expect(new TextDecoder().decode(firstProgress.value)).toContain('"nextAttempt":1');
    expect((await run).status).toBe(204);
    await reader.cancel();
    expect(coordinator.__listenerCountForTest()).toBe(0);
  });

  test("classifies a model rejection without exposing its body", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const progress: RunRecoveryProgress[] = [];
    const unsubscribe = coordinator.subscribe((item) => progress.push(item));
    let sends = 0;
    const response = await coordinator.run({
      key: "invalid-model",
      context: {
        workspaceId: "workspace-a",
        sessionId: "session-a",
        messageId: "msg_018bcfe568001234567890ABCD",
      },
      inspect: async () => idleSnapshot(),
      retryDelaysMs: [0],
      sleep: async () => {},
      send: async () => {
        sends += 1;
        return sends === 1
          ? new Response(null, { status: 503 })
          : Response.json({ code: "invalid_model", message: "provider model missing" }, { status: 400 });
      },
    });
    unsubscribe();

    expect(response.status).toBe(400);
    expect(progress.at(-1)).toEqual({
      phase: "fatal",
      errorCategory: "invalid-model",
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
      failedAttempts: 1,
      nextAttempt: 1,
      nextRetryAt: null,
      maxAttempts: 1,
    });
    expect(JSON.stringify(progress)).not.toContain("provider model missing");
  });

  test("filters workspaces and removes SSE listeners on cancel", async () => {
    const coordinator = new RunRecoveryCoordinator();
    let enqueueA = (_chunk: Uint8Array) => {};
    const sourceA = new ReadableStream<Uint8Array>({
      start(controller) {
        enqueueA = (chunk) => controller.enqueue(chunk);
      },
    });
    const sourceB = new ReadableStream<Uint8Array>({ start() {} });
    const readerA = mergeRunRecoverySse(sourceA, "workspace-a", coordinator).getReader();
    const readerB = mergeRunRecoverySse(sourceB, "workspace-b", coordinator).getReader();
    let sends = 0;
    const run = coordinator.run({
      key: "workspace-b:session-b:message-b",
      context: {
        workspaceId: "workspace-b",
        sessionId: "session-b",
        messageId: "msg_018bcfe568001234567890ABCD",
      },
      inspect: async () => idleSnapshot(),
      retryDelaysMs: [0],
      sleep: async () => {},
      send: async () => {
        sends += 1;
        return new Response(null, { status: sends === 1 ? 503 : 204 });
      },
    });

    const workspaceB = new TextDecoder().decode((await readerB.read()).value);
    expect(workspaceB).toContain('"workspaceId":"workspace-b"');
    enqueueA(new TextEncoder().encode('data: {"type":"heartbeat"}\n\n'));
    const workspaceA = new TextDecoder().decode((await readerA.read()).value);
    expect(workspaceA).toContain('"type":"heartbeat"');
    expect(workspaceA).not.toContain("openwork.run.recovery");
    await run;
    await readerA.cancel();
    await readerB.cancel();
    expect(coordinator.__listenerCountForTest()).toBe(0);
  });

  test("replays an in-flight waiting deadline to a new SSE subscriber", async () => {
    const coordinator = new RunRecoveryCoordinator();
    let releaseSleep = () => {};
    const sleepGate = new Promise<void>((resolve) => { releaseSleep = resolve; });
    let resolveWaiting = () => {};
    const waiting = new Promise<void>((resolve) => { resolveWaiting = resolve; });
    const unsubscribe = coordinator.subscribe((progress) => {
      if (progress.phase === "waiting") resolveWaiting();
    });
    let sends = 0;
    const run = coordinator.run({
      key: "replay-waiting",
      context: {
        workspaceId: "workspace-a",
        sessionId: "session-a",
        messageId: "msg_018bcfe568001234567890ABCD",
      },
      inspect: async () => idleSnapshot(),
      retryDelaysMs: [1_000],
      sleep: async () => sleepGate,
      send: async () => {
        sends += 1;
        return new Response(null, { status: sends === 1 ? 503 : 204 });
      },
    });
    await waiting;
    unsubscribe();

    const source = new ReadableStream<Uint8Array>({ start() {} });
    const reader = mergeRunRecoverySse(source, "workspace-a", coordinator).getReader();
    const replayed = new TextDecoder().decode((await reader.read()).value);
    expect(replayed).toContain('"phase":"waiting"');
    expect(replayed).toContain('"nextRetryAt":');
    releaseSleep();
    await run;
    await reader.cancel();
    expect(coordinator.__listenerCountForTest()).toBe(0);
  });

  test("retry-now wakes the server retry delay without creating a second run", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = {
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
    };
    let resolveWaiting = () => {};
    const waiting = new Promise<void>((resolve) => { resolveWaiting = resolve; });
    const unsubscribe = coordinator.subscribe((progress) => {
      if (progress.phase === "waiting") resolveWaiting();
    });
    let sends = 0;
    const run = coordinator.run({
      key: runRecoveryKey(context),
      context,
      inspect: async () => idleSnapshot(),
      retryDelaysMs: [60_000],
      sleep: async () => new Promise<void>(() => {}),
      send: async () => {
        sends += 1;
        return new Response(null, { status: sends === 1 ? 503 : 204 });
      },
    });

    await waiting;
    expect(sends).toBe(1);
    expect(coordinator.control(context, "retry-now")).toEqual({ status: "accepted", source: "active" });
    expect((await run).status).toBe(204);
    expect(sends).toBe(2);
    unsubscribe();
  });

  test("stop cancels a waiting retry and is isolated by workspace and session", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = {
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
    };
    let resolveWaiting = () => {};
    const waiting = new Promise<void>((resolve) => { resolveWaiting = resolve; });
    coordinator.subscribe((progress) => {
      if (progress.phase === "waiting") resolveWaiting();
    });
    let sends = 0;
    const run = coordinator.run({
      key: runRecoveryKey(context),
      context,
      inspect: async () => idleSnapshot(),
      retryDelaysMs: [60_000],
      sleep: async () => new Promise<void>(() => {}),
      send: async () => {
        sends += 1;
        return new Response(null, { status: 503 });
      },
    });

    await waiting;
    expect(coordinator.control({ ...context, sessionId: "session-b" }, "stop")).toEqual({ status: "not-found" });
    expect(coordinator.control(context, "stop")).toEqual({ status: "accepted", source: "active" });
    const response = await run;
    expect(response.headers.get("x-openwork-run-recovery")).toBe("stopped");
    expect(sends).toBe(1);
  });

  test("stop during an in-flight send prevents every later retry", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = {
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
    };
    let releaseSend = () => {};
    const sendGate = new Promise<void>((resolve) => { releaseSend = resolve; });
    let resolveStarted = () => {};
    const started = new Promise<void>((resolve) => { resolveStarted = resolve; });
    let sends = 0;
    let aborted = false;
    const run = coordinator.run({
      key: runRecoveryKey(context),
      context,
      inspect: async () => idleSnapshot(),
      retryDelaysMs: [0, 0],
      sleep: async () => {},
      send: async (signal) => {
        sends += 1;
        resolveStarted();
        await Promise.race([
          sendGate,
          new Promise<void>((_, reject) => signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          }, { once: true })),
        ]);
        return new Response(null, { status: 503 });
      },
    });

    await started;
    expect(coordinator.control(context, "stop").status).toBe("accepted");
    expect((await run).headers.get("x-openwork-run-recovery")).toBe("stopped");
    releaseSend();
    expect(aborted).toBe(true);
    expect(sends).toBe(1);
  });

  test("retry-now restarts an exhausted run with the same stable identity", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = {
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
    };
    const progress: RunRecoveryProgress[] = [];
    let resolveReconnected = () => {};
    const reconnected = new Promise<void>((resolve) => { resolveReconnected = resolve; });
    coordinator.subscribe((item) => {
      progress.push(item);
      if (item.phase === "reconnected") resolveReconnected();
    });
    let sends = 0;
    let admissions = 0;
    let resolveReplaySent = () => {};
    const replaySent = new Promise<void>((resolve) => { resolveReplaySent = resolve; });
    const response = await coordinator.run({
      key: runRecoveryKey(context),
      context,
      admit: async (launch) => {
        expect(await coordinator.hasActiveRuns()).toBe(false);
        admissions += 1;
        return launch();
      },
      inspect: async () => idleSnapshot(),
      retryDelaysMs: [0],
      sleep: async () => {},
      send: async () => {
        sends += 1;
        if (sends === 3) resolveReplaySent();
        return new Response(null, { status: sends < 3 ? 503 : 204 });
      },
    });
    expect(response.status).toBe(503);
    expect(sends).toBe(2);
    expect(admissions).toBe(1);

    expect(coordinator.control(context, "retry-now")).toEqual({ status: "accepted", source: "retained" });
    await replaySent;
    expect(progress.at(-1)?.phase).toBe("reconnecting");
    coordinator.observeEvent(context.workspaceId, {
      type: "message.updated",
      properties: {
        info: {
          id: "msg_018bcfe568011234567890ABCD",
          sessionID: context.sessionId,
          parentID: context.messageId,
          role: "assistant",
          finish: "stop",
          time: { created: 1, completed: 2 },
        },
      },
    });
    await reconnected;
    expect(sends).toBe(3);
    expect(admissions).toBe(2);
    expect(JSON.stringify(progress)).not.toContain("prompt body");
    expect(progress.every((item) => item.messageId === context.messageId)).toBe(true);
  });

  test("accepted runs do not replay a persisted user message that produced no assistant", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = {
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
    };
    let snapshot = idleSnapshot();
    let sends = 0;
    await coordinator.run({
      key: runRecoveryKey(context),
      context,
      inspect: async () => snapshot,
      send: async () => {
        sends += 1;
        return new Response(null, { status: 204 });
      },
    });
    snapshot = { ...idleSnapshot(), messageExists: true };
    let resolveInterrupted = () => {};
    const interrupted = new Promise<void>((resolve) => { resolveInterrupted = resolve; });
    coordinator.subscribe((progress) => {
      if (progress.phase === "paused" && progress.pauseReason === "interrupted") resolveInterrupted();
    });

    expect(coordinator.control(context, "retry-now")).toEqual({ status: "accepted", source: "accepted" });
    await interrupted;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(sends).toBe(1);
    expect(coordinator.control(context, "retry-now")).toEqual({ status: "not-found" });
  });

  test("an accepted async prompt retries after a provider connection error and waits for a final event", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = {
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
    };
    let snapshot = idleSnapshot();
    let sends = 0;
    let resolveReplaySent = () => {};
    const replaySent = new Promise<void>((resolve) => { resolveReplaySent = resolve; });
    const progress: RunRecoveryProgress[] = [];
    coordinator.subscribe((item) => progress.push(item));
    await coordinator.run({
      key: runRecoveryKey(context),
      context,
      inspect: async () => snapshot,
      retryDelaysMs: [60_000],
      send: async () => {
        sends += 1;
        if (sends === 2) resolveReplaySent();
        return new Response(null, { status: 204 });
      },
    });
    snapshot = {
      ...idleSnapshot(),
      messageExists: true,
      assistantStarted: true,
      assistantErrored: true,
    };

    const connectionErrorEvent = {
      type: "message.updated",
      properties: {
        info: {
          id: "msg_018bcfe568011234567890ABCD",
          sessionID: context.sessionId,
          parentID: context.messageId,
          role: "assistant",
          error: { name: "UnknownError", data: { message: "unknown certificate verification error" } },
        },
      },
    };
    coordinator.observeEvent(context.workspaceId, connectionErrorEvent);
    coordinator.observeEvent(context.workspaceId, connectionErrorEvent);

    expect(progress.at(-1)?.phase).toBe("waiting");
    expect(coordinator.control(context, "retry-now")).toEqual({ status: "accepted", source: "accepted" });
    await replaySent;
    expect(sends).toBe(2);
    expect(progress.map((item) => item.phase)).toEqual(["waiting", "reconnecting"]);

    coordinator.observeEvent(context.workspaceId, {
      type: "message.updated",
      properties: {
        info: {
          id: "msg_018bcfe568021234567890ABCD",
          sessionID: context.sessionId,
          parentID: context.messageId,
          role: "assistant",
          finish: "stop",
          time: { created: 1, completed: 2 },
        },
      },
    });
    expect(progress.at(-1)?.phase).toBe("reconnected");
  });

  test.each(["stop", "delete"])("%s cancels an async model recovery's scheduled replay", async (action) => {
    const coordinator = new RunRecoveryCoordinator();
    const context = {
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
    };
    let sends = 0;
    await coordinator.run({
      key: runRecoveryKey(context),
      context,
      inspect: async () => idleSnapshot(),
      retryDelaysMs: [60_000],
      send: async () => {
        sends += 1;
        return new Response(null, { status: 204 });
      },
    });
    coordinator.observeEvent(context.workspaceId, {
      type: "message.updated",
      properties: {
        info: {
          id: "msg_018bcfe568011234567890ABCD",
          sessionID: context.sessionId,
          parentID: context.messageId,
          role: "assistant",
          error: { data: { message: "unknown certificate verification error" } },
        },
      },
    });

    if (action === "stop") {
      expect(coordinator.control(context, "stop")).toEqual({ status: "accepted", source: "accepted" });
    } else {
      expect(coordinator.abandonSession(context.workspaceId, context.sessionId)).toEqual([runRecoveryKey(context)]);
    }
    expect(sends).toBe(1);
    expect(coordinator.control(context, "retry-now")).toEqual({ status: "not-found" });
  });

  test("a tool or provider configuration error does not start model connection recovery", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = {
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
    };
    const progress: RunRecoveryProgress[] = [];
    coordinator.subscribe((item) => progress.push(item));
    await coordinator.run({
      key: runRecoveryKey(context),
      context,
      inspect: async () => idleSnapshot(),
      send: async () => new Response(null, { status: 204 }),
    });

    coordinator.observeEvent(context.workspaceId, {
      type: "message.updated",
      properties: {
        info: {
          id: "msg_018bcfe568011234567890ABCD",
          sessionID: context.sessionId,
          parentID: context.messageId,
          role: "assistant",
          error: { data: { message: "ProviderModelNotFoundError" } },
        },
      },
    });
    expect(progress).toEqual([]);
  });

  test("accepted runs never replay an incomplete assistant turn", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = {
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
    };
    let snapshot = idleSnapshot();
    let sends = 0;
    await coordinator.run({
      key: runRecoveryKey(context),
      context,
      inspect: async () => snapshot,
      send: async () => {
        sends += 1;
        return new Response(null, { status: 204 });
      },
    });
    snapshot = { ...idleSnapshot(), messageExists: true, incompleteAssistant: true };
    let resolvePaused = () => {};
    const paused = new Promise<void>((resolve) => { resolvePaused = resolve; });
    coordinator.subscribe((progress) => {
      if (progress.phase === "paused" && progress.pauseReason === "interrupted") resolvePaused();
    });

    expect(coordinator.control(context, "retry-now")).toEqual({ status: "accepted", source: "accepted" });
    await paused;
    expect(sends).toBe(1);
  });

  test("accepted runs never replay a tool-calls assistant without a final answer", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = {
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
    };
    let snapshot = idleSnapshot();
    let sends = 0;
    await coordinator.run({
      key: runRecoveryKey(context),
      context,
      inspect: async () => snapshot,
      send: async () => {
        sends += 1;
        return new Response(null, { status: 204 });
      },
    });
    snapshot = { ...idleSnapshot(), messageExists: true, assistantStarted: true };
    let resolvePaused = () => {};
    const paused = new Promise<void>((resolve) => { resolvePaused = resolve; });
    coordinator.subscribe((progress) => {
      if (progress.phase === "paused" && progress.pauseReason === "interrupted") resolvePaused();
    });

    expect(coordinator.control(context, "retry-now").status).toBe("accepted");
    await paused;
    expect(sends).toBe(1);
  });

  test("force-retry waits for an explicitly interrupted tool to settle before replaying", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = {
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
    };
    let snapshot = idleSnapshot();
    let sends = 0;
    let resolveReplaySent = () => {};
    const replaySent = new Promise<void>((resolve) => { resolveReplaySent = resolve; });
    const settleDelays: number[] = [];
    await coordinator.run({
      key: runRecoveryKey(context),
      context,
      interruptedToolSettleDelaysMs: [1, 2, 4],
      sleep: async (delayMs) => {
        settleDelays.push(delayMs);
        if (settleDelays.length === 2) {
          snapshot = {
            ...idleSnapshot(),
            messageExists: true,
            assistantStarted: true,
            interruptedTool: true,
          };
        }
      },
      inspect: async () => snapshot,
      send: async () => {
        sends += 1;
        if (sends === 2) resolveReplaySent();
        return new Response(null, { status: 204 });
      },
    });

    snapshot = {
      ...idleSnapshot(),
      messageExists: true,
      assistantStarted: true,
      activeTool: true,
      sessionStatus: "busy",
    };
    let resolvePaused = () => {};
    const paused = new Promise<void>((resolve) => { resolvePaused = resolve; });
    let resolveReconnected = () => {};
    const reconnected = new Promise<void>((resolve) => { resolveReconnected = resolve; });
    coordinator.subscribe((progress) => {
      if (progress.phase === "paused" && progress.pauseReason === "tool") resolvePaused();
      if (progress.phase === "reconnected") resolveReconnected();
    });
    expect(coordinator.control(context, "retry-now")).toEqual({ status: "accepted", source: "accepted" });
    await paused;

    expect(coordinator.control(context, "force-retry").status).toBe("accepted");
    await replaySent;
    coordinator.observeEvent(context.workspaceId, {
      type: "message.updated",
      properties: {
        info: {
          id: "msg_018bcfe568011234567890ABCD",
          sessionID: context.sessionId,
          parentID: context.messageId,
          role: "assistant",
          finish: "stop",
          time: { created: 1, completed: 2 },
        },
      },
    });
    await reconnected;
    expect(canReplayInterruptedToolPrompt(snapshot)).toBe(true);
    expect(settleDelays).toEqual([1, 2]);
    expect(sends).toBe(2);
  });

  test("force-retry is bounded and never replays while the aborted tool is still active", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = {
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
    };
    let snapshot = idleSnapshot();
    let sends = 0;
    const settleDelays: number[] = [];
    await coordinator.run({
      key: runRecoveryKey(context),
      context,
      interruptedToolSettleDelaysMs: [1, 2, 4],
      sleep: async (delayMs) => { settleDelays.push(delayMs); },
      inspect: async () => snapshot,
      send: async () => {
        sends += 1;
        return new Response(null, { status: 204 });
      },
    });
    snapshot = {
      ...idleSnapshot(),
      messageExists: true,
      assistantStarted: true,
      activeTool: true,
      sessionStatus: "busy",
    };
    let pausedCount = 0;
    let resolveSecondPause = () => {};
    const secondPause = new Promise<void>((resolve) => { resolveSecondPause = resolve; });
    coordinator.subscribe((progress) => {
      if (progress.phase !== "paused" || progress.pauseReason !== "tool") return;
      pausedCount += 1;
      if (pausedCount === 2) resolveSecondPause();
    });
    expect(coordinator.control(context, "retry-now").status).toBe("accepted");
    while (pausedCount < 1) await Promise.resolve();

    expect(coordinator.control(context, "force-retry").status).toBe("accepted");
    await secondPause;
    expect(settleDelays).toEqual([1, 2, 4]);
    expect(sends).toBe(1);
  });

  test("force-retry requires a server-verified paused tool", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = {
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
    };
    let sends = 0;
    await coordinator.run({
      key: runRecoveryKey(context),
      context,
      inspect: async () => idleSnapshot(),
      send: async () => {
        sends += 1;
        return new Response(null, { status: 204 });
      },
    });

    expect(coordinator.control(context, "force-retry")).toEqual({ status: "not-found" });
    expect(sends).toBe(1);
  });

  test("a final assistant event clears retained recovery even when it arrives before the prompt response", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = {
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
    };
    let releaseSend = () => {};
    const sendGate = new Promise<void>((resolve) => { releaseSend = resolve; });
    let resolveSendStarted = () => {};
    const sendStarted = new Promise<void>((resolve) => { resolveSendStarted = resolve; });
    const run = coordinator.run({
      key: runRecoveryKey(context),
      context,
      inspect: async () => idleSnapshot(),
      send: async () => {
        resolveSendStarted();
        await sendGate;
        return new Response(null, { status: 204 });
      },
    });
    await sendStarted;
    coordinator.observeEvent(context.workspaceId, {
      type: "message.updated",
      properties: {
        info: {
          id: "msg_018bcfe568011234567890ABCD",
          sessionID: context.sessionId,
          parentID: context.messageId,
          role: "assistant",
          finish: "stop",
          time: { created: 1, completed: 2 },
        },
      },
    });
    releaseSend();
    expect((await run).status).toBe(204);
    expect(coordinator.control(context, "retry-now")).toEqual({ status: "not-found" });
  });

  test("observes a final assistant event from an unterminated SSE frame", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = {
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
    };
    await coordinator.run({
      key: runRecoveryKey(context),
      context,
      inspect: async () => idleSnapshot(),
      send: async () => new Response(null, { status: 204 }),
    });
    const event = {
      type: "message.updated",
      properties: {
        info: {
          id: "msg_018bcfe568011234567890ABCD",
          sessionID: context.sessionId,
          parentID: context.messageId,
          role: "assistant",
          finish: "stop",
          time: { created: 1, completed: 2 },
        },
      },
    };
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}`));
        controller.close();
      },
    });
    const reader = mergeRunRecoverySse(source, context.workspaceId, coordinator).getReader();
    while (!(await reader.read()).done) {
      // Drain the forwarded event stream so the terminal frame is observed.
    }
    expect(coordinator.control(context, "retry-now")).toEqual({ status: "not-found" });
  });

  test("a truncated assistant event settles the delivery transaction instead of lingering", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = {
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
    };
    await coordinator.run({
      key: runRecoveryKey(context),
      context,
      inspect: async () => idleSnapshot(),
      send: async () => new Response(null, { status: 204 }),
    });
    coordinator.observeEvent(context.workspaceId, {
      type: "message.updated",
      properties: {
        info: {
          id: "msg_018bcfe568011234567890ABCD",
          sessionID: context.sessionId,
          parentID: context.messageId,
          role: "assistant",
          finish: "length",
          tokens: { output: 100 },
          time: { created: 1, completed: 2 },
        },
      },
    });
    // finish=length still proves the prompt reached the engine and produced
    // output: the transport transaction must settle, not retain until TTL.
    expect(coordinator.control(context, "retry-now")).toEqual({ status: "not-found" });
  });

  test("a truncated assistant with output still refuses blind replay", () => {
    const snapshot: PromptRecoverySnapshot = {
      ...idleSnapshot(),
      messageExists: true,
      assistantStarted: true,
      assistantProducedOutput: true,
    };
    expect(canReplayPrompt(snapshot)).toBe(false);
  });

  test("does not retain an oversized accepted replay envelope", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = {
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
    };
    await coordinator.run({
      key: runRecoveryKey(context),
      context,
      retentionBytes: 17 * 1024 * 1024,
      inspect: async () => idleSnapshot(),
      send: async () => new Response(null, { status: 204 }),
    });

    expect(coordinator.control(context, "retry-now")).toEqual({ status: "not-found" });
  });

  test("aborts a half-open upstream send at the configured deadline", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const context = {
      workspaceId: "workspace-a",
      sessionId: "session-a",
      messageId: "msg_018bcfe568001234567890ABCD",
    };
    let aborted = false;
    let sends = 0;
    const response = await coordinator.run({
      key: runRecoveryKey(context),
      context,
      inspect: async () => idleSnapshot(),
      retryDelaysMs: [],
      sendTimeoutMs: 5,
      send: async (signal) => new Promise<Response>((_, reject) => {
        sends += 1;
        signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        }, { once: true });
      }),
    });

    expect(response.status).toBe(503);
    expect(aborted).toBe(true);
    expect(sends).toBe(1);
  });
});

describe("parsePromptRecoveryIdentity", () => {
  test("requires a stable message id and stable ids for every part", () => {
    const valid = new TextEncoder().encode(JSON.stringify({
      messageID: "msg_018bcfe568001234567890ABCD",
      parts: [{ id: "prt_018bcfe568011234567890ABCD", type: "text", text: "hello" }],
    })).buffer;
    expect(parsePromptRecoveryIdentity(valid)).toEqual({
      messageId: "msg_018bcfe568001234567890ABCD",
      partIds: ["prt_018bcfe568011234567890ABCD"],
    });

    const noReply = new TextEncoder().encode(JSON.stringify({
      messageID: "msg_018bcfe568001234567890ABCD",
      parts: [{ id: "prt_018bcfe568011234567890ABCD", type: "text", text: "blocked" }],
      noReply: true,
    })).buffer;
    expect(parsePromptRecoveryIdentity(noReply)).toBeNull();

    const missingPartId = new TextEncoder().encode(JSON.stringify({
      messageID: "msg_018bcfe568001234567890ABCD",
      parts: [{ type: "text", text: "hello" }],
    })).buffer;
    expect(parsePromptRecoveryIdentity(missingPartId)).toBeNull();
  });
});

describe("resolvePromptMessageExistence", () => {
  test("treats only an exact 404 as trustworthy absence", () => {
    expect(resolvePromptMessageExistence({ exactFound: false, exactStatus: 404, listed: false })).toBe(false);
    expect(resolvePromptMessageExistence({ exactFound: false, exactStatus: 503, listed: false })).toBeNull();
    expect(resolvePromptMessageExistence({ exactFound: false, exactStatus: 500, listed: true })).toBeNull();
    expect(resolvePromptMessageExistence({ exactFound: false, exactStatus: 404, listed: true })).toBe(true);
    expect(resolvePromptMessageExistence({ exactFound: true, exactStatus: 200, listed: false })).toBe(true);
  });
});

describe("RunRecoveryCoordinator overall deadline (R8)", () => {
  test("stops the replay loop at the deadline with a visible exhausted failure", async () => {
    const coordinator = new RunRecoveryCoordinator();
    const progress: RunRecoveryProgress[] = [];
    coordinator.subscribe((item) => progress.push(item));
    let sends = 0;
    const response = await coordinator.run({
      key: "deadline",
      context: { workspaceId: "w", sessionId: "s", messageId: "m" },
      inspect: async () => idleSnapshot(),
      retryDelaysMs: [1_000, 2_000, 4_000],
      sleep: async () => {},
      overallDeadlineMs: 0,
      send: async () => {
        sends += 1;
        return new Response(null, { status: 503 });
      },
    });

    expect(response.status).toBe(503);
    // 首次 send 已执行，但总预算耗尽后不再重放。
    expect(sends).toBe(1);
    const body = await response.json() as { code?: string; causeCode?: string; category?: string };
    expect(body.code).toBe("MW109030010");
    expect(body.causeCode).toBe("run_recovery_unavailable");
    expect(body.category).toBe("deadline-exceeded");
    expect(progress.at(-1)?.phase).toBe("exhausted");
  });

  test("per-send timeout is clamped by the overall deadline", async () => {
    const coordinator = new RunRecoveryCoordinator();
    let observedAbortReason: unknown = null;
    const response = await coordinator.run({
      key: "deadline-clamp",
      inspect: async () => idleSnapshot(),
      sendTimeoutMs: 300_000,
      overallDeadlineMs: 20,
      send: async (signal) => {
        await new Promise<void>((resolve) => {
          signal?.addEventListener("abort", () => {
            observedAbortReason = signal.reason;
            resolve();
          }, { once: true });
        });
        return new Response(null, { status: 503 });
      },
    });

    // 300s 的 send 预算被 20ms 总预算截断而提前 abort。
    expect(observedAbortReason).not.toBeNull();
    expect(response.status).toBe(503);
  });
});
