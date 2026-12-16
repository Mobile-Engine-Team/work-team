// Unit tests for periodic token validation: ensureTokenValidationTimer,
// stopTokenValidationTimer, and validateSessionOrLogout.
//
// Post-refactor: token validation uses /gm/client/ping (code === 200),
// no refresh mechanism — invalid tokens trigger immediate logout.
//
// Tests cover:
// - Timer idempotency (ensureTokenValidationTimer called twice = one timer)
// - Timer cleanup (stopTokenValidationTimer clears the interval)
// - Timer callback triggers validateSessionOrLogout
// - validateSessionOrLogout: valid token -> no action
// - validateSessionOrLogout: invalid token -> logout
// - performLogout stops the timer

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import * as oidc from "./oidc.mjs";
import * as store from "./store.mjs";
import { setVaultKeyAdapter, _resetVaultKeyAdapter } from "./secret-vault.mjs";

const FAKE_DEK = Buffer.from("0123456789abcdef0123456789abcdef", "hex");

const TEST_CONFIG = {
  OIDC_BASE_URL: "http://test-idp.example.com/rbacmgr/api",
  OIDC_CLIENT_ID: "test-client-id",
};

const MOCK_ACCOUNT = {
  id: "7205db181158",
  username: "testuser",
  displayName: "Test User",
  role: "user",
  authType: "oidc",
};

function makeOidcSession(overrides = {}) {
  return {
    type: "oidc",
    accessToken: "old-at",
    refreshToken: null,
    idToken: "old-id",
    accessTokenExpiresAt: Date.now() + 3_600_000,
    claims: { sub: "10086", username: "testuser", displayName: "Test User" },
    updatedAt: Date.now(),
    ...overrides,
  };
}

function makeJsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function setGlobal(name, value) {
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
}

let _tempDir = "";
let _savedEnv = {};
let _savedFetch = null;
let _savedSetInterval = null;
let _savedClearInterval = null;
let _fetchCalls = [];

beforeEach(async () => {
  _tempDir = await mkdtemp(path.join(os.tmpdir(), "mobilework-oidc-timer-test-"));
  store._setConfigDir(_tempDir);
  setVaultKeyAdapter({ getDek: () => FAKE_DEK });

  _savedEnv = {};
  for (const [k, v] of Object.entries(TEST_CONFIG)) {
    _savedEnv[k] = process.env[k];
    process.env[k] = v;
  }

  _savedFetch = globalThis.fetch;
  _fetchCalls = [];
  _savedSetInterval = globalThis.setInterval;
  _savedClearInterval = globalThis.clearInterval;

  oidc.resetOidcProbeCacheForTest();
  oidc.stopTokenValidationTimer();
  oidc.setBeforeAutoLogout(null);
  oidc.setAutoLogoutCallback(null);
});

afterEach(async () => {
  globalThis.fetch = _savedFetch;
  setGlobal("setInterval", _savedSetInterval);
  setGlobal("clearInterval", _savedClearInterval);
  oidc.stopTokenValidationTimer();
  oidc.setBeforeAutoLogout(null);
  oidc.setAutoLogoutCallback(null);
  for (const [k, v] of Object.entries(_savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  _resetVaultKeyAdapter();
  store._resetConfigDir();
  if (_tempDir) await rm(_tempDir, { recursive: true, force: true });
});

function mockFetch(handler) {
  globalThis.fetch = async (url, init) => {
    _fetchCalls.push({ url: String(url), init });
    return handler(url, init);
  };
}

function probeCallCount() {
  return _fetchCalls.filter((c) => c.url.endsWith("/gm/client/ping")).length;
}

// ---------------------------------------------------------------------------
// ensureTokenValidationTimer / stopTokenValidationTimer
// ---------------------------------------------------------------------------

describe("ensureTokenValidationTimer", () => {
  it("creates exactly one interval (idempotent on repeat calls)", () => {
    let setIntervalCalls = 0;
    let capturedCallback = null;
    let capturedInterval = null;
    setGlobal("setInterval", (fn, ms) => {
      setIntervalCalls++;
      capturedCallback = fn;
      capturedInterval = ms;
      return { unref: () => {} };
    });

    oidc.ensureTokenValidationTimer();
    oidc.ensureTokenValidationTimer();
    oidc.ensureTokenValidationTimer();

    assert.equal(setIntervalCalls, 1, "setInterval must be called exactly once");
    assert.equal(typeof capturedCallback, "function");
    assert.equal(capturedInterval, 10 * 60 * 1000, "interval must be 10 minutes");
  });

  it("recreates the timer after stopTokenValidationTimer", () => {
    let setIntervalCalls = 0;
    let clearIntervalCalls = 0;
    setGlobal("setInterval", () => {
      setIntervalCalls++;
      return { unref: () => {} };
    });
    setGlobal("clearInterval", () => {
      clearIntervalCalls++;
    });

    oidc.ensureTokenValidationTimer();
    oidc.stopTokenValidationTimer();
    oidc.ensureTokenValidationTimer();

    assert.equal(setIntervalCalls, 2, "timer should be recreated after stop");
    assert.equal(clearIntervalCalls, 1, "clearInterval called once");
  });
});

describe("stopTokenValidationTimer", () => {
  it("is a no-op when no timer is running", () => {
    let clearIntervalCalls = 0;
    setGlobal("clearInterval", () => {
      clearIntervalCalls++;
    });

    oidc.stopTokenValidationTimer();
    assert.equal(clearIntervalCalls, 0, "must not call clearInterval when no timer exists");
  });

  it("clears the active timer", () => {
    let clearIntervalCalls = 0;
    setGlobal("setInterval", () => ({ unref: () => {} }));
    setGlobal("clearInterval", () => {
      clearIntervalCalls++;
    });

    oidc.ensureTokenValidationTimer();
    oidc.stopTokenValidationTimer();
    assert.equal(clearIntervalCalls, 1);
  });
});

// ---------------------------------------------------------------------------
// Timer callback -> validateSessionOrLogout
// ---------------------------------------------------------------------------

describe("timer callback", () => {
  it("invokes validateSessionOrLogout (valid token -> no side effects)", async () => {
    /** @type {(() => Promise<void>) | null} */
    let capturedCallback = null;
    setGlobal("setInterval", (fn) => {
      capturedCallback = fn;
      return { unref: () => {} };
    });

    await store.saveOidcSession(MOCK_ACCOUNT, makeOidcSession());
    mockFetch(() => makeJsonResponse({ code: 200 }));

    oidc.ensureTokenValidationTimer();
    if (!capturedCallback) throw new Error("callback not captured");

    await capturedCallback();
    assert.equal(probeCallCount(), 1, "callback should trigger token validation");

    const session = await store.currentSession();
    assert.ok(session.oidc, "session must still exist for valid token");
  });

  it("logs out when timer fires and token is invalid", async () => {
    /** @type {(() => Promise<void>) | null} */
    let capturedCallback = null;
    setGlobal("setInterval", (fn) => {
      capturedCallback = fn;
      return { unref: () => {} };
    });

    await store.saveOidcSession(MOCK_ACCOUNT, makeOidcSession());
    mockFetch(() => makeJsonResponse({ code: 2, message: "未登录或token已过期" }));

    oidc.ensureTokenValidationTimer();
    if (!capturedCallback) throw new Error("callback not captured");
    await capturedCallback();

    const session = await store.currentSession();
    assert.equal(session.account, null, "session must be cleared after logout");
  });
});

// ---------------------------------------------------------------------------
// validateSessionOrLogout — now validate-only (no refresh), logout on invalid
// ---------------------------------------------------------------------------

describe("validateSessionOrLogout", () => {
  it("does nothing when token is valid (code === 200)", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, makeOidcSession());
    mockFetch(() => makeJsonResponse({ code: 200 }));

    await oidc.validateSessionOrLogout();

    assert.equal(probeCallCount(), 1, "must check token validity");
    const session = await store.currentSession();
    assert.ok(session.oidc, "session must persist");
    assert.equal(session.oidc.accessToken, "old-at", "token unchanged");
  });

  it("does nothing when token state is unknown (network error)", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, makeOidcSession());
    mockFetch(() => Promise.reject(new Error("ETIMEDOUT")));

    await oidc.validateSessionOrLogout();

    assert.equal(probeCallCount(), 1, "must attempt validation");
    const session = await store.currentSession();
    assert.ok(session.oidc, "session must persist on unknown state");
  });

  it("logs out when token is invalid (code !== 200)", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, makeOidcSession());
    mockFetch(() => makeJsonResponse({ code: 2, message: "未登录或token已过期" }));

    await oidc.validateSessionOrLogout();

    const session = await store.currentSession();
    assert.equal(session.account, null, "session must be cleared after invalid token");
  });

  it("logs out on any non-200 business code under HTTP 200 (strict per ping contract)", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, makeOidcSession());
    // 心跳接口文档 §5：code 200 之外的业务码一律说明认证无效，不设 unknown 从宽。
    mockFetch(() => makeJsonResponse({ code: 500, message: "服务异常" }));

    await oidc.validateSessionOrLogout();

    const session = await store.currentSession();
    assert.equal(session.account, null, "HTTP 200 + non-200 business code must log out");
  });

  it("returns early when no session exists", async () => {
    mockFetch(() => makeJsonResponse({ code: 200 }));

    await oidc.validateSessionOrLogout();

    assert.equal(probeCallCount(), 0, "must not validate when there is no session");
  });
});

// ---------------------------------------------------------------------------
// performLogout stops the timer
// ---------------------------------------------------------------------------

describe("performLogout (via token validation)", () => {
  it("awaits pre-logout cleanup before clearing the session and notifies afterward", async () => {
    const order = [];
    await store.saveOidcSession(MOCK_ACCOUNT, makeOidcSession());
    oidc.setBeforeAutoLogout(async () => {
      const session = await store.currentSession();
      assert.equal(session.account?.id, MOCK_ACCOUNT.id);
      order.push("before");
    });
    oidc.setAutoLogoutCallback(async () => {
      const session = await store.currentSession();
      assert.equal(session.account, null);
      order.push("after");
    });

    await oidc.forceLogout("expired");

    assert.deepEqual(order, ["before", "after"]);
  });

  it("stops the validation timer on logout", async () => {
    let clearIntervalCalls = 0;
    setGlobal("setInterval", () => ({ unref: () => {} }));
    setGlobal("clearInterval", () => {
      clearIntervalCalls++;
    });

    await store.saveOidcSession(MOCK_ACCOUNT, makeOidcSession());

    oidc.ensureTokenValidationTimer();

    mockFetch(() => makeJsonResponse({}, 401));
    await oidc.validateSessionOrLogout();

    assert.ok(clearIntervalCalls >= 1, "performLogout must call clearInterval");
    const session = await store.currentSession();
    assert.equal(session.account, null, "session must be cleared");
  });

  it("fires autoLogoutCallback on auto-logout", async () => {
    let callbackFired = false;
    oidc.setAutoLogoutCallback(() => {
      callbackFired = true;
    });

    await store.saveOidcSession(MOCK_ACCOUNT, makeOidcSession());

    mockFetch(() => makeJsonResponse({}, 401));
    await oidc.validateSessionOrLogout();

    assert.equal(callbackFired, true, "autoLogoutCallback must fire on auto-logout");

    oidc.setAutoLogoutCallback(null);
  });

  it("suppresses autoLogoutCallback while a login is in progress", async () => {
    let callbackFired = false;
    oidc.setAutoLogoutCallback(() => {
      callbackFired = true;
    });

    await store.saveOidcSession(MOCK_ACCOUNT, makeOidcSession());

    mockFetch(() => makeJsonResponse({}, 401));

    /** @type {((value?: unknown) => void) | undefined} */
    let releaseLogin;
    const loginGate = new Promise((resolve) => { releaseLogin = resolve; });
    const loginSpan = oidc.withLoginInProgress(() => loginGate);

    // 登录进行中（如网页 SSO ticket 兑换）：过期会话仍被清理，但不广播，
    // 避免把渲染层拽离正在进行的登录流程。
    await oidc.validateSessionOrLogout();

    const session = await store.currentSession();
    assert.equal(session.account, null, "stale session is still cleared during an in-flight login");
    assert.equal(callbackFired, false, "autoLogoutCallback must be suppressed while a login is in progress");

    if (releaseLogin) releaseLogin();
    await loginSpan;
    oidc.setAutoLogoutCallback(null);
  });

  it("does not clear or announce logout when a newer login wins during the browser fence", async () => {
    /** @type {(value: unknown) => void} */
    let releaseFence;
    let markFenceStarted;
    const fenceStarted = new Promise((resolve) => {
      markFenceStarted = resolve;
    });
    oidc.setBeforeAutoLogout(() => {
      markFenceStarted();
      return new Promise((resolve) => {
        releaseFence = resolve;
      });
    });
    let callbackFired = false;
    oidc.setAutoLogoutCallback(() => {
      callbackFired = true;
    });

    await store.saveOidcSession(MOCK_ACCOUNT, makeOidcSession());
    mockFetch(() => makeJsonResponse({}, 401));
    const staleLogout = oidc.validateSessionOrLogout();
    await fenceStarted;

    const passwordAccount = {
      id: "password-user",
      username: "pwuser",
      displayName: "PW User",
      role: "user",
    };
    await store.saveSession(passwordAccount, true);
    releaseFence();
    await staleLogout;

    const current = await store.currentSession();
    assert.equal(current.account.id, passwordAccount.id);
    assert.equal(current.oidc, null);
    assert.equal(callbackFired, false);
  });

  it("does not fire autoLogoutCallback on valid session", async () => {
    let callbackFired = false;
    oidc.setAutoLogoutCallback(() => {
      callbackFired = true;
    });

    await store.saveOidcSession(MOCK_ACCOUNT, makeOidcSession());
    mockFetch(() => makeJsonResponse({ code: 200 }));

    await oidc.validateSessionOrLogout();

    assert.equal(callbackFired, false, "autoLogoutCallback must not fire when session is valid");

    oidc.setAutoLogoutCallback(null);
  });
});

// ---------------------------------------------------------------------------
// ensureValidOidcSession — always probes the IdP (no local accessTokenExpiresAt
// short-circuit). The ONLY logout condition is an explicit `invalid`; unknown
// (network/service errors) rides through with the session intact — same for
// startup/mount and runtime resolvers (2026-08-26 decision: clearing the
// session on a network blip costs more than it protects).
// ---------------------------------------------------------------------------

describe("ensureValidOidcSession (probe verdicts)", () => {
  it("admits an expired-timestamp session when the probe returns code:200 (short-circuit removed)", async () => {
    await store.saveOidcSession(
      MOCK_ACCOUNT,
      makeOidcSession({ accessTokenExpiresAt: Date.now() - 60_000 }),
    );
    const session = await store.currentSession();

    let setIntervalCalls = 0;
    setGlobal("setInterval", () => {
      setIntervalCalls++;
      return { unref: () => {} };
    });
    mockFetch(() => makeJsonResponse({ code: 200 }));

    const resolved = await oidc.ensureValidOidcSession(session);

    assert.equal(probeCallCount(), 1, "must always probe the IdP");
    assert.equal(resolved.account?.id, MOCK_ACCOUNT.id, "a valid probe admits the user");
    assert.deepEqual(resolved.oidcValidation, { state: "valid" });
    assert.equal(setIntervalCalls, 1, "the 10-minute revalidation timer must start");
  });

  it("logs out on the observed invalid envelope (code:401 暂未登录或token已经过期)", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, makeOidcSession());
    const session = await store.currentSession();
    mockFetch(() =>
      makeJsonResponse({
        code: 401,
        message: "暂未登录或token已经过期",
        transId: "2dd0ab3f4afc4628a3c66469d53c259c",
      }),
    );

    const resolved = await oidc.ensureValidOidcSession(session);

    assert.equal(probeCallCount(), 1);
    assert.equal(resolved.account, null);
    assert.deepEqual(resolved.oidcValidation, { state: "invalid" });
    const current = await store.currentSession();
    assert.equal(current.account, null, "persisted session must be cleared");
  });

  it("logs out on HTTP 401", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, makeOidcSession());
    const session = await store.currentSession();
    mockFetch(() => makeJsonResponse({ message: "unauthorized" }, 401));

    const resolved = await oidc.ensureValidOidcSession(session);

    assert.equal(resolved.account, null);
    assert.deepEqual(resolved.oidcValidation, { state: "invalid" });
  });

  it("rides through unknown (network error) without logging out", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, makeOidcSession());
    const session = await store.currentSession();
    let callbackFired = false;
    oidc.setAutoLogoutCallback(async () => {
      callbackFired = true;
    });
    mockFetch(() => Promise.reject(new Error("ETIMEDOUT")));

    const resolved = await oidc.ensureValidOidcSession(session);

    assert.equal(probeCallCount(), 1);
    assert.equal(resolved.account?.id, MOCK_ACCOUNT.id, "unknown must not log the user out");
    assert.deepEqual(resolved.oidcValidation, { state: "unknown" }, "verdict rides along");
    assert.equal(callbackFired, false, "no auto-logout broadcast for unknown");
    const current = await store.currentSession();
    assert.ok(current.oidc, "persisted session must survive");
  });
});

// ---------------------------------------------------------------------------
// ensureValidOidcSession — the passed-in session is a snapshot, so a verdict
// that lands after a newer login must not clear the newer identity.
// ---------------------------------------------------------------------------

describe("ensureValidOidcSession (identity generation guard)", () => {
  it("keeps a newer password login when a stale invalid verdict returns late", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, makeOidcSession());
    const staleSession = await store.currentSession();

    let markValidationStarted;
    const validationStarted = new Promise((resolve) => {
      markValidationStarted = resolve;
    });
    /** @type {(value: unknown) => void} */
    let releaseValidation;
    mockFetch(() => {
      markValidationStarted();
      return new Promise((resolve) => {
        releaseValidation = () => resolve(makeJsonResponse({ code: 2, message: "未登录" }));
      });
    });

    const pending = oidc.ensureValidOidcSession(staleSession);
    await validationStarted;

    const passwordAccount = {
      id: "password-user",
      username: "pwuser",
      displayName: "PW User",
      role: "user",
    };
    await store.saveSession(passwordAccount, true);
    releaseValidation();

    const resolved = await pending;
    assert.equal(resolved.account.id, passwordAccount.id, "must return the authoritative session");
    const current = await store.currentSession();
    assert.equal(current.account.id, passwordAccount.id, "the newer login must survive");
  });

  it("returns the authoritative session when the snapshot account is already gone", async () => {
    await store.saveOidcSession(MOCK_ACCOUNT, makeOidcSession());
    const staleSession = await store.currentSession();
    await store.logout();

    const resolved = await oidc.ensureValidOidcSession(staleSession);

    assert.equal(resolved.account, null);
    assert.equal(probeCallCount(), 0, "a superseded snapshot must not be validated remotely");
  });
});
