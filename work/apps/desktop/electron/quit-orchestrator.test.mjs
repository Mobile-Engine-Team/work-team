import assert from "node:assert/strict";
import test from "node:test";
import { createQuitLifecycle } from "./quit-lifecycle.mjs";
import { createBeforeQuitHandler } from "./quit-orchestrator.mjs";

const tick = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  /** @type {(value?: unknown) => void} */
  let resolve = () => {};
  let reject = (_error) => {};
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
function harness() {
  const service = deferred();
  const telemetry = deferred();
  const calls = [];
  const lifecycle = createQuitLifecycle({ onUnexpectedTransition: () => calls.push("unexpected") });
  const handler = createBeforeQuitHandler({ lifecycle,
    prepare: () => calls.push("prepare"),
    stopServices: () => { calls.push("stop"); return service.promise; },
    flush: () => { calls.push("flush"); return telemetry.promise; },
    quit: () => { calls.push("quit"); handler({ preventDefault: () => calls.push("unexpected-prevent") }); },
    onError: () => calls.push("error"),
  });
  return { lifecycle, handler, calls, service, telemetry, event: { preventDefault: () => calls.push("prevent") } };
}

test("重入退出只停止一次；服务停止后仍等待遥测，最终 app.quit 可通过", async () => {
  const h = harness();
  h.handler(h.event);
  h.handler(h.event);
  await tick();
  assert.equal(h.lifecycle.phase, "disposing");
  assert.deepEqual(h.calls, ["prevent", "prevent", "prepare", "stop"]);
  h.service.resolve();
  await tick();
  h.handler(h.event);
  assert.equal(h.lifecycle.phase, "disposing");
  h.telemetry.resolve();
  await tick();
  assert.equal(h.lifecycle.phase, "exited");
  assert.deepEqual(h.calls, ["prevent", "prevent", "prepare", "stop", "flush", "prevent", "quit"]);
});

test("停止或遥测失败仍结算退出并记录错误，二次信号保持终态", async () => {
  const h = harness();
  h.handler(h.event);
  await tick();
  h.service.reject(new Error("stop failed"));
  await tick();
  h.lifecycle.hardExit();
  h.telemetry.reject(new Error("flush failed"));
  await tick();
  assert.equal(h.lifecycle.phase, "exited");
  assert.deepEqual(h.calls, ["prevent", "prepare", "stop", "error", "flush", "error", "quit"]);
});
