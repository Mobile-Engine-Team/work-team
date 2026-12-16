import test from "node:test";
import assert from "node:assert/strict";
import { stopOwnedChild } from "./owned-child.mjs";

test("TERM 已发但进程仍存活时继续 KILL，预算结束不丢失归属", async () => {
  const signals = [];
  const waits = [];
  const child = { pid: 42, killed: false, exitCode: null, signalCode: null,
    kill(signal) { signals.push(signal); this.killed = true; } };
  const state = { child, childExited: false };
  await assert.rejects(stopOwnedChild(state, { requestShutdown: async () => true, wait: async (ms) => waits.push(ms) }), /尚未退出/);
  assert.deepEqual(signals, ["SIGTERM", "SIGKILL"]);
  assert.deepEqual(waits, [750, 500]);
  assert.equal(state.child, child);
  assert.equal(state.childExited, false);
  child.signalCode = "SIGKILL";
  await stopOwnedChild(state);
  assert.equal(state.child, null);
  assert.equal(state.childExited, true);
});

test("旧进程等待退出时归属已更换，旧收尾不能释放新进程", async () => {
  const child = { pid: 42, exitCode: null, signalCode: null, kill() {} };
  const next = { ...child, pid: 43 };
  const state = { child, childExited: false };
  await stopOwnedChild(state, { wait: async () => { state.child = next; child.exitCode = 0; } });
  assert.equal(state.child, next);
  assert.equal(state.childExited, false);
});
