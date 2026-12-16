import assert from "node:assert/strict";
import test from "node:test";

import {
  RUNTIME_LIFECYCLE_EVENTS,
  RUNTIME_LIFECYCLE_STATES,
  RUNTIME_LIFECYCLE_TRANSITIONS,
  createRuntimeLifecycle,
  reduceLifecycle,
} from "./runtime-lifecycle.mjs";

function createRecorder() {
  const warnings = [];
  const lifecycle = createRuntimeLifecycle({
    onUnexpectedTransition: (details) => warnings.push(details),
  });
  return { lifecycle, warnings };
}

// 依据 runtime.mjs 现有行为逐项回放迁移序列。
function play(events) {
  const { lifecycle, warnings } = createRecorder();
  const visited = [lifecycle.state];
  for (const event of events) {
    visited.push(lifecycle.transition(event));
  }
  return { visited, warnings };
}

test("initial state is idle", () => {
  const { lifecycle } = createRecorder();
  assert.equal(lifecycle.state, "idle");
});

test("transition table covers every declared state as a target or source", () => {
  // 状态集合/事件集合与迁移表互相对应,防止改表时漏档。
  for (const event of RUNTIME_LIFECYCLE_EVENTS) {
    const transition = RUNTIME_LIFECYCLE_TRANSITIONS[event];
    assert.ok(transition, `missing transition for ${event}`);
    assert.ok(RUNTIME_LIFECYCLE_STATES.includes(transition.target), `${event} target not in states`);
    for (const from of transition.expectedFrom) {
      assert.ok(RUNTIME_LIFECYCLE_STATES.some((state) => state === from), `${event} source ${from} not in states`);
    }
  }
});

test("every registered transition applies without a warning", () => {
  for (const [event, transition] of Object.entries(RUNTIME_LIFECYCLE_TRANSITIONS)) {
    for (const from of transition.expectedFrom) {
      const result = reduceLifecycle(from, event);
      assert.deepEqual(result, { state: transition.target, expected: true }, `${from} --${event}`);
    }
  }
});

test("registered transition set matches the runtime.mjs write sites", () => {
  // runtime.mjs 的状态迁移点与事件一一对应;这里锁住事件→目标态映射,
  // 防止表被顺手改成「理想化」而非「如实」。
  const targets = Object.fromEntries(
    Object.entries(RUNTIME_LIFECYCLE_TRANSITIONS).map(([event, { target }]) => [event, target]),
  );
  assert.deepEqual(targets, {
    "cleanup-begin": "cleaning",
    "cleanup-done": "idle",
    "cleanup-failed": "error",
    "start-begin": "starting",
    "start-succeeded": "healthy",
    "start-failed": "error",
    "stop-begin": "stopping",
    "stop-done": "idle",
    "stop-failed": "error",
  });
});

test("unregistered transition warns and still applies the event target", () => {
  // 原代码对 lifecycleState 是无条件赋值:healthy 下直接 start-succeeded 照样会
  // 落到 healthy。状态机必须如实迁移并上报警告,不抛错。
  const { lifecycle, warnings } = createRecorder();
  lifecycle.transition("start-begin"); // idle -> starting(登记)
  lifecycle.transition("start-succeeded"); // starting -> healthy(登记)
  const next = lifecycle.transition("start-succeeded"); // healthy --start-succeeded:未登记
  assert.equal(next, "healthy");
  assert.equal(lifecycle.state, "healthy");
  assert.deepEqual(warnings, [{ from: "healthy", event: "start-succeeded", to: "healthy" }]);
});

test("unregistered transition from a mid-flight state warns and proceeds", () => {
  // starting 在原代码里不可能叠加 cleanup(操作串行化);一旦发生说明出现了真实
  // 异常路径,warn 暴露它,状态仍按原赋值语义前进到 cleaning。
  const { lifecycle, warnings } = createRecorder();
  lifecycle.transition("start-begin");
  const next = lifecycle.transition("cleanup-begin");
  assert.equal(next, "cleaning");
  assert.deepEqual(warnings, [{ from: "starting", event: "cleanup-begin", to: "cleaning" }]);
});

test("unknown event is a programmer error and throws", () => {
  const { lifecycle } = createRecorder();
  assert.throws(() => lifecycle.transition("start-begn"), /Unknown runtime lifecycle event/);
  assert.throws(() => reduceLifecycle("idle", "bogus"), TypeError);
  assert.equal(lifecycle.state, "idle");
});

test("reduceLifecycle is pure", () => {
  const before = reduceLifecycle("idle", "start-begin");
  const after = reduceLifecycle("idle", "start-begin");
  assert.deepEqual(before, after);
  assert.deepEqual(before, { state: "starting", expected: true });
});

test("boot happy path: idle -> starting -> healthy", () => {
  const { visited, warnings } = play(["start-begin", "start-succeeded"]);
  assert.deepEqual(visited, ["idle", "starting", "healthy"]);
  assert.deepEqual(warnings, []);
});

test("restart from healthy: healthy -> cleaning -> idle -> starting -> healthy", () => {
  // engineStart(不可复用) = prepareFreshRuntime + start。
  const { visited, warnings } = play([
    "start-begin",
    "start-succeeded",
    "cleanup-begin",
    "cleanup-done",
    "start-begin",
    "start-succeeded",
  ]);
  assert.deepEqual(visited, ["idle", "starting", "healthy", "cleaning", "idle", "starting", "healthy"]);
  assert.deepEqual(warnings, []);
});

test("start failure then retry: error -> cleaning -> idle -> starting -> healthy", () => {
  const { visited, warnings } = play([
    "start-begin",
    "start-failed",
    "cleanup-begin",
    "cleanup-done",
    "start-begin",
    "start-succeeded",
  ]);
  assert.deepEqual(visited, ["idle", "starting", "error", "cleaning", "idle", "starting", "healthy"]);
  assert.deepEqual(warnings, []);
});

test("stop from healthy: healthy -> stopping -> idle", () => {
  const { visited, warnings } = play(["start-begin", "start-succeeded", "stop-begin", "stop-done"]);
  assert.deepEqual(visited, ["idle", "starting", "healthy", "stopping", "idle"]);
  assert.deepEqual(warnings, []);
});

test("stop while idle is a registered no-op-ish cycle", () => {
  // 渲染层在引擎未启动时也可能调 engineStop;idle -> stopping -> idle 是登记路径。
  const { visited, warnings } = play(["stop-begin", "stop-done"]);
  assert.deepEqual(visited, ["idle", "stopping", "idle"]);
  assert.deepEqual(warnings, []);
});

test("cleanup 中途抛错迁 error,再 cleanup-begin 恢复(项2:不再有滞留态)", () => {
  // prepareFreshRuntime 已加 try/catch:失败经 cleanup-failed → error;
  // error → cleanup-begin 是登记路径,重试可正常推进。
  const { visited, warnings } = play(["cleanup-begin", "cleanup-failed", "cleanup-begin", "cleanup-done"]);
  assert.deepEqual(visited, ["idle", "cleaning", "error", "cleaning", "idle"]);
  assert.deepEqual(warnings, []);
});

test("stop 中途抛错迁 error,再 stop-begin/stop-done 恢复", () => {
  const { visited, warnings } = play(["stop-begin", "stop-failed", "stop-begin", "stop-done"]);
  assert.deepEqual(visited, ["idle", "stopping", "error", "stopping", "idle"]);
  assert.deepEqual(warnings, []);
});

test("旧滞留态来源现在是未登记迁移(cleaning/stopping 自循环与交叉,warn-and-proceed)", () => {
  // 修复前从滞留 cleaning/stopping 再进入 cleanup/stop 是登记路径;修复后这些
  // 来源不再真实发生,降级为未登记迁移——告警暴露,仍按原赋值语义前进。
  const { lifecycle, warnings } = createRecorder();
  lifecycle.transition("cleanup-begin"); // idle -> cleaning(登记)
  lifecycle.transition("cleanup-begin"); // cleaning --cleanup-begin:未登记
  lifecycle.transition("stop-begin"); // cleaning --stop-begin:未登记
  lifecycle.transition("cleanup-begin"); // stopping --cleanup-begin:未登记
  lifecycle.transition("stop-begin"); // 上一步已迁回 cleaning,cleaning --stop-begin:未登记
  assert.deepEqual(warnings, [
    { from: "cleaning", event: "cleanup-begin", to: "cleaning" },
    { from: "cleaning", event: "stop-begin", to: "stopping" },
    { from: "stopping", event: "cleanup-begin", to: "cleaning" },
    { from: "cleaning", event: "stop-begin", to: "stopping" },
  ]);
  assert.equal(lifecycle.state, "stopping");
});
