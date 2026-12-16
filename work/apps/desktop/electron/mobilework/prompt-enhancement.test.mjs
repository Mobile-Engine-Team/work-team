import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { promptEnhancementError } from "@openwork/types/prompt-enhancement";
import { createMobileWorkIpcErrorBody } from "@openwork/types/ipc-errors";
import { invokeWithMobileWorkIpcBoundary } from "../ipc-error-boundary.mjs";
import { createPromptEnhancementCoordinator } from "./prompt-enhancement.mjs";

function sender(id) { return Object.assign(new EventEmitter(), { id, isDestroyed: () => false }); }
function request(requestId = randomUUID()) {
  return { requestId, model: { providerID: "test", modelID: "text" }, input: { text: "帮我写周报", protectedTokens: [] } };
}
function deferred() {
  /** @type {() => void} */
  let resolve = () => { throw new Error("Deferred has not initialized"); };
  const promise = new Promise((r) => { resolve = () => r(undefined); });
  return { promise, resolve };
}
function success(req) { return { ok: true, requestId: req.requestId, status: "enhanced", text: "请根据工作记录整理周报。" }; }

test("IPC cancellation is independent of a non-abortable model and late A cannot affect B", async () => {
  const a = deferred(), started = deferred(); const captured = { signal: new AbortController().signal, started: false };
  const manager = createPromptEnhancementCoordinator({ getIdentity: async () => "account",
    run: async (req, signal) => { if (!captured.started) { captured.started = true; captured.signal = signal; started.resolve(); await a.promise; } return success(req); } });
  const window = sender(1), reqA = request(), reqB = request();
  try {
    const pendingA = manager.enhance(reqA, window); await started.promise;
    assert.deepEqual(manager.cancel({ requestId: reqA.requestId }, window), { ok: true, requestId: reqA.requestId });
    assert.equal((await pendingA).status, "cancelled"); assert.equal(captured.signal.aborted, true);
    assert.equal((await manager.enhance(reqB, window)).requestId, reqB.requestId);
    a.resolve();
  } finally { manager.cancelAll(); }
});

test("early and repeated cancellation never start a model call", async () => {
  let calls = 0;
  const manager = createPromptEnhancementCoordinator({ getIdentity: async () => "a", run: async (req) => { calls++; return success(req); } });
  const window = sender(2), req = request();
  try {
    manager.cancel({ requestId: req.requestId }, window); manager.cancel({ requestId: req.requestId }, window);
    assert.equal((await manager.enhance(req, window)).status, "cancelled"); assert.equal(calls, 0);
  } finally { manager.cancelAll(); }
});

test("another window cannot cancel the originating window's request", async () => {
  const wait = deferred(), started = deferred(); let signal = new AbortController().signal;
  const manager = createPromptEnhancementCoordinator({ getIdentity: async () => "a", run: async (req, s) => { signal = s; started.resolve(); await wait.promise; return success(req); } });
  const first = sender(3), other = sender(4), req = request();
  try {
    const pending = manager.enhance(req, first); await started.promise;
    manager.cancel({ requestId: req.requestId }, other);
    assert.ok(signal); assert.equal(signal.aborted, false); wait.resolve(); assert.equal((await pending).status, "enhanced");
  } finally { manager.cancelAll(); }
});

test("duplicate requests and parallel requests in one window start only one model", async () => {
  const wait = deferred(), started = deferred(); let calls = 0;
  const manager = createPromptEnhancementCoordinator({ getIdentity: async () => "a", run: async (req) => { calls++; started.resolve(); await wait.promise; return success(req); } });
  const window = sender(5), req = request();
  try {
    const pending = manager.enhance(req, window); await started.promise;
    await assert.rejects(manager.enhance(req, window), { causeCode: "duplicate_request" });
    await assert.rejects(manager.enhance(request(), window), { causeCode: "duplicate_request" });
    wait.resolve(); await pending;
    await assert.rejects(manager.enhance(req, window), { causeCode: "duplicate_request" }); assert.equal(calls, 1);
  } finally { manager.cancelAll(); }
});

test("deadline ends waiting even when the dependency ignores AbortSignal", async () => {
  let signal = new AbortController().signal;
  const manager = createPromptEnhancementCoordinator({ timeoutMs: 15, getIdentity: async () => "a", run: async (_req, s) => { signal = s; return new Promise(() => {}); } });
  try { await assert.rejects(manager.enhance(request(), sender(6)), { causeCode: "timeout" }); assert.ok(signal); assert.equal(signal.aborted, true); }
  finally { manager.cancelAll(); }
});

for (const event of ["destroyed", "render-process-gone", "navigation", "logout"]) {
  test(`${event} aborts active work and removes window listeners`, async () => {
    const started = deferred(); let signal = new AbortController().signal;
    const manager = createPromptEnhancementCoordinator({ getIdentity: async () => "a", run: async (_req, s) => { signal = s; started.resolve(); return new Promise(() => {}); } });
    const window = sender(7);
    try {
      const pending = manager.enhance(request(), window); await started.promise;
      if (event === "logout") manager.cancelAll();
      else if (event === "navigation") window.emit("did-start-navigation", {}, "app://home", false, true);
      else window.emit(event);
      assert.equal((await pending).status, "cancelled"); assert.ok(signal); assert.equal(signal.aborted, true);
      assert.equal(window.listenerCount("destroyed"), 0); assert.equal(window.listenerCount("did-start-navigation"), 0);
    } finally { manager.cancelAll(); }
  });
}

test("identity change during generation suppresses the result", async () => {
  let identity = "a";
  const manager = createPromptEnhancementCoordinator({ getIdentity: async () => identity, run: async (req) => { identity = "b"; return success(req); } });
  try { assert.equal((await manager.enhance(request(), sender(8))).status, "cancelled"); }
  finally { manager.cancelAll(); }
});

test("missing identity or invalid IPC request cannot call the model", async () => {
  let calls = 0;
  const manager = createPromptEnhancementCoordinator({ getIdentity: async () => null, run: async () => { calls++; } });
  try {
    await assert.rejects(manager.enhance(request(), sender(9)), { causeCode: "authentication_required" });
    await assert.rejects(manager.enhance({ ...request(), apiKey: "untrusted" }, sender(9)), { causeCode: "invalid_input" });
    assert.equal(calls, 0);
  } finally { manager.cancelAll(); }
});

test("real preload error boundary preserves the enhancement semantic identity", async () => {
  const failure = createMobileWorkIpcErrorBody(promptEnhancementError("model_unavailable"), { causeCode: "prompt:enhance" });
  await assert.rejects(invokeWithMobileWorkIpcBoundary(async () => failure, "mobilework:invoke", "prompt:enhance"),
    { id: "promptEnhancementModelUnavailable", causeCode: "model_unavailable", action: "OPEN_SETTINGS" });
});
