// Tests for the OIDC result buffer / replay patterns used by preload.mjs
// and main.mjs. These test the algorithm in isolation — preload.mjs depends on
// Electron's ipcRenderer / contextBridge and cannot be directly imported under
// plain node:test, but the pattern it implements is tested here verbatim.
//
// The main.mjs pattern is also covered by abstracting the Electron-specific
// `webContents.send()` / `webContents.isLoading()` into injectable callbacks.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

// ============================================================================
// Preload replay pattern (tested verbatim — same code as in preload.mjs)
// ============================================================================
//
// Pattern: buffer the most recent result; notify active subscribers; replay
// on late subscription; clear buffer after at least one subscriber consumed.

function createPreloadReplay() {
  let pending = null;
  const subscribers = new Set();

  // Called when ipcRenderer.on("mobilework:oidc:result") fires.
  function onEvent(payload) {
    pending = payload;
    for (const callback of subscribers) {
      callback(payload);
    }
    // Clear if at least one subscriber consumed the result.
    if (subscribers.size > 0) {
      pending = null;
    }
  }

  // Called when the renderer subscribes via onOidcResult(callback).
  function subscribe(callback) {
    subscribers.add(callback);
    if (pending) {
      callback(pending);
      pending = null; // consumed
    }
    // Return unsubscribe function.
    return () => {
      subscribers.delete(callback);
    };
  }

  // Expose for test assertion.
  function _getPending() {
    return pending;
  }
  function _subscriberCount() {
    return subscribers.size;
  }

  return { onEvent, subscribe, _getPending, _subscriberCount };
}

describe("preload OIDC replay pattern", () => {
  it("buffers result when no subscriber is active", () => {
    const replay = createPreloadReplay();
    replay.onEvent({ ok: true, account: { username: "u1" } });
    assert.equal(replay._getPending().ok, true);
    assert.equal(replay._getPending().account.username, "u1");
  });

  it("delivers result to active subscribers immediately", () => {
    const replay = createPreloadReplay();
    const received = [];
    replay.subscribe((r) => received.push(r));
    replay.onEvent({ ok: true, account: { username: "u1" } });

    assert.equal(received.length, 1);
    assert.equal(received[0].ok, true);
    assert.equal(received[0].account.username, "u1");
  });

  it("clears buffer after active subscriber consumed", () => {
    const replay = createPreloadReplay();
    replay.subscribe(() => {});
    replay.onEvent({ ok: true });
    assert.equal(replay._getPending(), null);
  });

  it("replays to late subscribers", () => {
    const replay = createPreloadReplay();
    // Event arrives before subscription.
    replay.onEvent({ ok: true, account: { username: "late" } });

    const received = [];
    replay.subscribe((r) => received.push(r));

    assert.equal(received.length, 1);
    assert.equal(received[0].account.username, "late");
    // Buffer is cleared after replay.
    assert.equal(replay._getPending(), null);
  });

  it("only replays to the first late subscriber", () => {
    const replay = createPreloadReplay();
    replay.onEvent({ ok: true });

    const r1 = [];
    const r2 = [];
    replay.subscribe((r) => r1.push(r));
    replay.subscribe((r) => r2.push(r));

    // First subscriber gets it via replay; second does not.
    assert.equal(r1.length, 1);
    assert.equal(r2.length, 0);
  });

  it("delivers to multiple active subscribers", () => {
    const replay = createPreloadReplay();
    const r1 = [];
    const r2 = [];
    replay.subscribe((r) => r1.push(r));
    replay.subscribe((r) => r2.push(r));

    replay.onEvent({ ok: true });
    assert.equal(r1.length, 1);
    assert.equal(r2.length, 1);
    assert.equal(replay._getPending(), null);
  });

  it("unsubscribe prevents further delivery", () => {
    const replay = createPreloadReplay();
    const received = [];
    const unsub = replay.subscribe((r) => received.push(r));
    unsub();

    replay.onEvent({ ok: true });
    assert.equal(received.length, 0);
    // No subscriber consumed the event → still pending for later replay.
    assert.ok(replay._getPending());
    assert.equal(replay._subscriberCount(), 0);
  });

  it("unsubscribe is idempotent", () => {
    const replay = createPreloadReplay();
    const unsub = replay.subscribe(() => {});
    unsub();
    unsub(); // should not throw
    assert.equal(replay._subscriberCount(), 0);
  });

  it("overwrites previous pending result", () => {
    const replay = createPreloadReplay();
    replay.onEvent({ ok: false, error: "first" });
    replay.onEvent({ ok: true, account: { username: "second" } });
    assert.equal(replay._getPending().ok, true);
    assert.equal(replay._getPending().account.username, "second");
  });

  it("handles ok:false result correctly", () => {
    const replay = createPreloadReplay();
    const received = [];
    replay.subscribe((r) => received.push(r));
    replay.onEvent({ ok: false, error: "callback failed" });

    assert.equal(received.length, 1);
    assert.equal(received[0].ok, false);
    assert.equal(received[0].error, "callback failed");
    assert.ok(!received[0].account);
  });
});

// ============================================================================
// Main process buffer pattern (abstracted from main.mjs queueOidcResult /
// flushPendingOidcResult — injects sendFn + isLoadingFn as callbacks so
// Electron APIs are not needed).
// ============================================================================

function createMainProcessBuffer({ isLoaded, send }) {
  let pending = null;
  const sent = [];

  function queue(result) {
    pending = result;
    if (isLoaded()) {
      send(result);
      sent.push(result);
      pending = null;
    }
  }

  function flush() {
    if (!pending) return;
    send(pending);
    sent.push(pending);
    pending = null;
  }

  function _getPending() {
    return pending;
  }
  function _sent() {
    return sent;
  }

  return { queue, flush, _getPending, _sent };
}

describe("main process OIDC buffer pattern", () => {
  it("sends immediately when window is loaded", () => {
    let loaded = true;
    const sent = [];
    const buffer = createMainProcessBuffer({
      isLoaded: () => loaded,
      send: (r) => sent.push(r),
    });

    buffer.queue({ ok: true, account: { username: "u1" } });
    assert.equal(sent.length, 1);
    assert.equal(buffer._getPending(), null);
    assert.equal(sent[0].ok, true);
  });

  it("buffers when window is not loaded", () => {
    let loaded = false;
    const sent = [];
    const buffer = createMainProcessBuffer({
      isLoaded: () => loaded,
      send: (r) => sent.push(r),
    });

    buffer.queue({ ok: true, account: { username: "cold" } });
    assert.equal(sent.length, 0, "should not send when not loaded");
    assert.ok(buffer._getPending(), "should buffer result");
    assert.equal(buffer._getPending().account.username, "cold");
  });

  it("flush sends buffered result and clears buffer", () => {
    let loaded = false;
    const sent = [];
    const buffer = createMainProcessBuffer({
      isLoaded: () => loaded,
      send: (r) => sent.push(r),
    });

    buffer.queue({ ok: true, account: { username: "cold" } });
    buffer.flush();

    assert.equal(sent.length, 1);
    assert.equal(sent[0].account.username, "cold");
    assert.equal(buffer._getPending(), null);
  });

  it("flush is a no-op when nothing is buffered", () => {
    const sent = [];
    const buffer = createMainProcessBuffer({
      isLoaded: () => false,
      send: (r) => sent.push(r),
    });

    buffer.flush();
    assert.equal(sent.length, 0);
  });

  it("does not double-send: loaded → buffered → loaded again", () => {
    let loaded = false;
    const sent = [];
    const buffer = createMainProcessBuffer({
      isLoaded: () => loaded,
      send: (r) => sent.push(r),
    });

    buffer.queue({ ok: true, account: { username: "x" } });
    assert.equal(sent.length, 0);

    loaded = true;
    buffer.flush();
    assert.equal(sent.length, 1);

    // Flush again — no-op since pending was cleared.
    buffer.flush();
    assert.equal(sent.length, 1);
  });

  it("handles error result in both paths", () => {
    // Not loaded → buffer
    const sent = [];
    const buffer = createMainProcessBuffer({
      isLoaded: () => false,
      send: (r) => sent.push(r),
    });
    buffer.queue({ ok: false, error: "oops" });
    assert.equal(sent.length, 0);
    assert.equal(buffer._getPending().error, "oops");

    buffer.flush();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].ok, false);
    assert.equal(sent[0].error, "oops");
  });
});
