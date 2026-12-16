import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  UPDATE_STATES,
  UPDATE_EVENTS,
  UPDATE_TRANSITIONS,
  reduceUpdate,
  createUpdateStateMachine,
} from "./state-machine.mjs";

/** 状态集合(下载手动安装链路收敛后的 6 个)。 */
const EXPECTED_STATES = ["idle", "checking", "downloading", "verifying", "downloaded", "failed"];

const EXPECTED_EVENTS = [
  "check-begin",
  "check-idle",
  "download-begin",
  "download-done",
  "download-failed",
  "verify-done",
  "verify-failed",
];

describe("update state machine", () => {
  it("状态/事件集合与登记一致", () => {
    assert.deepEqual([...UPDATE_STATES], EXPECTED_STATES);
    assert.deepEqual([...UPDATE_EVENTS], EXPECTED_EVENTS);
    assert.deepEqual(Object.keys(UPDATE_TRANSITIONS).sort(), [...EXPECTED_EVENTS].sort());
  });

  it("主链路:check-begin → download-begin → download-done → verify-done → downloaded", () => {
    const machine = createUpdateStateMachine();
    assert.equal(machine.state, "idle");
    assert.equal(machine.transition("check-begin"), "checking");
    assert.equal(machine.transition("download-begin"), "downloading");
    assert.equal(machine.transition("download-done"), "verifying");
    assert.equal(machine.transition("verify-done"), "downloaded");
  });

  it("失败分支:download-failed / verify-failed → failed;check-begin 可从 failed 重试", () => {
    const machine = createUpdateStateMachine();
    machine.transition("check-begin");
    machine.transition("download-begin");
    assert.equal(machine.transition("download-failed"), "failed");
    assert.equal(machine.transition("check-begin"), "checking");
    assert.equal(machine.transition("download-begin"), "downloading");
    assert.equal(machine.transition("download-done"), "verifying");
    assert.equal(machine.transition("verify-failed"), "failed");
  });

  it("已登记迁移 expected=true;未登记组合 warn-and-proceed 仍按 target 迁移", () => {
    const warnings = [];
    const machine = createUpdateStateMachine({
      onUnexpectedTransition: (details) => warnings.push(details),
    });
    assert.deepEqual(reduceUpdate("idle", "check-begin"), { state: "checking", expected: true });
    // check-idle 只登记 checking → idle;从 downloaded 触发属未登记组合。
    assert.deepEqual(reduceUpdate("downloaded", "check-idle"), { state: "idle", expected: false });

    machine.restore("downloaded");
    assert.equal(machine.transition("check-idle"), "idle");
    assert.equal(warnings.length, 1);
    assert.deepEqual(warnings[0], { from: "downloaded", event: "check-idle", to: "idle" });
  });

  it("未知事件 throw(编程错误)", () => {
    const machine = createUpdateStateMachine();
    assert.throws(() => machine.transition("install-begin"), /Unknown update event/);
  });

  it("restore:合法状态可恢复,未知状态 throw", () => {
    const machine = createUpdateStateMachine();
    assert.equal(machine.restore("downloaded"), "downloaded");
    assert.equal(machine.state, "downloaded");
    assert.throws(() => machine.restore("installing"), /Unknown update state/);
  });
});
