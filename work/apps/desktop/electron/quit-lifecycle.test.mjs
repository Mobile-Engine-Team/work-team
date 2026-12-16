import assert from "node:assert/strict";
import test from "node:test";

import {
  QUIT_LIFECYCLE_EVENTS,
  QUIT_LIFECYCLE_PHASES,
  QUIT_LIFECYCLE_TRANSITIONS,
  createQuitLifecycle,
  reduceQuitLifecycle,
} from "./quit-lifecycle.mjs";

function createRecorder() {
  const warnings = [];
  const quit = createQuitLifecycle({
    onUnexpectedTransition: (details) => warnings.push(details),
  });
  return { quit, warnings };
}

test("initial phase is running with empty payload", () => {
  const { quit } = createRecorder();
  assert.equal(quit.phase, "running");
  assert.equal(quit.isQuitting, false);
  assert.equal(quit.confirmationPending, false);
  assert.equal(quit.disposeInProgress, false);
  assert.equal(quit.disposed, false);
  assert.equal(quit.shutdownDocumentUrl, null);
});

test("迁移表覆盖全部事件，所有来源和目标均为有效阶段", () => {
  assert.deepEqual(Object.keys(QUIT_LIFECYCLE_TRANSITIONS), QUIT_LIFECYCLE_EVENTS);
  for (const transitions of Object.values(QUIT_LIFECYCLE_TRANSITIONS)) {
    for (const [from, to] of Object.entries(transitions)) {
      assert.ok(QUIT_LIFECYCLE_PHASES.some((phase) => phase === from));
      assert.ok(QUIT_LIFECYCLE_PHASES.includes(to));
    }
  }
});

test("重复退出不会倒退，强退后的迟到清理结果也不反转终态", () => {
  const { quit, warnings } = createRecorder();
  quit.requestQuit();
  quit.beginDispose();
  quit.requestQuit();
  assert.equal(quit.phase, "disposing");
  assert.equal(quit.beginDispose(), "in-progress");
  quit.hardExit();
  quit.finishDispose();
  quit.requestQuit();
  assert.equal(quit.phase, "exited");
  assert.equal(quit.beginDispose(), "done");
  assert.deepEqual(warnings, []);
});

test("close-quit 确认路径:确认后退出(quit-confirming → quitting → disposing → exited)", () => {
  const { quit, warnings } = createRecorder();
  assert.equal(quit.requestCloseConfirmation(), true);
  assert.equal(quit.phase, "quit-confirming");
  assert.equal(quit.confirmationPending, true);
  // 在途不重发(原 !windowCloseConfirmationPending 防守)。
  assert.equal(quit.requestCloseConfirmation(), false);
  assert.equal(quit.isQuitting, false); // 确认期间 isQuitting 为 false(与原语义一致)
  assert.equal(quit.resolveCloseConfirmation(true), true);
  assert.equal(quit.phase, "quitting");
  assert.equal(quit.isQuitting, true);
  assert.equal(quit.beginDispose(), "started");
  quit.setShutdownDocumentUrl("data:text/html,shutdown");
  assert.equal(quit.disposeInProgress, true);
  quit.finishDispose();
  assert.equal(quit.phase, "exited");
  assert.equal(quit.disposed, true);
  assert.equal(quit.shutdownDocumentUrl, "data:text/html,shutdown");
  assert.deepEqual(warnings, []);
});

test("close-quit 确认-取消路径:取消回 running,可再次发起", () => {
  const { quit, warnings } = createRecorder();
  assert.equal(quit.requestCloseConfirmation(), true);
  assert.equal(quit.resolveCloseConfirmation(false), true);
  assert.equal(quit.phase, "running");
  assert.equal(quit.isQuitting, false);
  assert.equal(quit.confirmationPending, false);
  // 取消后可再次发起确认。
  assert.equal(quit.requestCloseConfirmation(), true);
  assert.equal(quit.phase, "quit-confirming");
  assert.deepEqual(warnings, []);
});

test("不在确认在途时 window-close-response 一律忽略", () => {
  const { quit, warnings } = createRecorder();
  assert.equal(quit.resolveCloseConfirmation(true), false);
  assert.equal(quit.phase, "running");
  quit.requestQuit();
  assert.equal(quit.resolveCloseConfirmation(false), false);
  assert.equal(quit.phase, "quitting");
  assert.deepEqual(warnings, []);
});

test("二次信号强退路径:hard-exit 从任意阶段直接 exited", () => {
  for (const seed of QUIT_LIFECYCLE_PHASES) {
    const result = reduceQuitLifecycle(seed, "hard-exit");
    assert.deepEqual(result, { state: "exited", expected: true }, `${seed} --hard-exit`);
  }
  const { quit } = createRecorder();
  quit.requestQuit();
  quit.hardExit();
  assert.equal(quit.phase, "exited");
  assert.equal(quit.disposed, true);
});

test("recovery-failure 触发的 quit 序列:requestQuit 幂等后 dispose", () => {
  // shell-recovery 的 setQuitting 注入点 → requestQuit;before-quit dispose 链随后。
  const { quit, warnings } = createRecorder();
  quit.requestQuit();
  quit.requestQuit(); // 幂等(已登记,不告警)
  assert.equal(quit.phase, "quitting");
  assert.equal(quit.beginDispose(), "started");
  assert.equal(quit.beginDispose(), "in-progress"); // dispose 在途守卫
  quit.finishDispose();
  assert.equal(quit.phase, "exited");
  assert.equal(quit.beginDispose(), "done"); // disposed 守卫
  assert.deepEqual(warnings, []);
});

test("退出完成后的重复意图保持终态", () => {
  const { quit, warnings } = createRecorder();
  quit.requestQuit();
  quit.beginDispose();
  quit.finishDispose();
  assert.equal(quit.phase, "exited");
  quit.requestQuit();
  assert.equal(quit.phase, "exited");
  assert.deepEqual(warnings, []);
});

test("没有退出意图不能启动清理；非法迁移保持原阶段", () => {
  const { quit } = createRecorder();
  assert.throws(() => quit.beginDispose(), /Cannot dispose/);
  assert.equal(quit.phase, "running");
  assert.deepEqual(reduceQuitLifecycle("running", "dispose-done"), { state: "running", expected: false });
});

test("unknown event is a programmer error and throws", () => {
  const { quit } = createRecorder();
  assert.throws(() => quit.hardExit && reduceQuitLifecycle("running", "bogus"), TypeError);
  assert.equal(quit.phase, "running");
});
