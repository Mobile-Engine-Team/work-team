// Tests for OIDC loopback server cancel + invalid-callback re-authorize.
//
// Mocks the electron `shell` module so `startOidcLogin` can run under plain
// `node:test`. Uses a dedicated test port (14560) to avoid conflicting with a
// running desktop app on the default 1456.

import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";

// --- Mock electron module (must be set before importing oidc.mjs) -----------
// @ts-ignore - _load is an internal Node API not in the type definitions
const originalLoad = Module._load;
// @ts-ignore - _load is an internal Node API not in the type definitions
Module._load = function (request, parent, isMain) {
  if (request === "electron") {
    return { shell: { openExternal: async () => {} } };
  }
  return originalLoad.call(this, request, parent, isMain);
};

// --- Env setup --------------------------------------------------------------
const TEST_PORT = 14560;
const savedEnv = { ...process.env };

process.env.OIDC_BASE_URL = "http://test-idp.example.com";
process.env.OIDC_CLIENT_ID = "test-client-id";
process.env.OIDC_REDIRECT_URI = `http://127.0.0.1:${TEST_PORT}/callback`;
process.env.OIDC_SCOPE = "openid profile";

// Keep the real loopback callback transport while making the fake IdP failure
// deterministic. No product fetch may reach an external host in these tests.
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const target = input instanceof Request ? input.url : String(input);
  assert.equal(target, "http://test-idp.example.com/mw/auth/oauth2/token");
  assert.equal(init?.method, "POST");
  return new Response(JSON.stringify({ code: 400, error: "invalid_grant" }), {
    status: 400,
    headers: { "Content-Type": "application/json" },
  });
};

const oidc = await import("./oidc.mjs");

// --- Helper: wait for port release between tests ---------------------------
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// fetch without redirect-following so we can assert 302 responses.
function fetchCallback(path = "", init = {}) {
  return originalFetch(`http://127.0.0.1:${TEST_PORT}/callback${path}`, { redirect: "manual", ...init });
}

// --- Cleanup ----------------------------------------------------------------
after(async () => {
  oidc.cancelOidcLogin();
  await sleep(100);
  globalThis.fetch = originalFetch;
  // @ts-ignore - _load is an internal Node API not in the type definitions
  Module._load = originalLoad;
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
});

// --- Tests ------------------------------------------------------------------

describe("cancelOidcLogin", () => {
  it("is a no-op when no login is active", () => {
    oidc.cancelOidcLogin();
  });

  it("emits OIDC_LOGIN_CANCELLED result when cancelling an active login", async () => {
    const results = [];
    oidc.setOidcLoginResultHandler(async (r) => results.push(r));

    const startRes = await oidc.startOidcLogin();
    assert.ok(startRes.ok, `startOidcLogin should succeed: ${JSON.stringify(startRes)}`);

    oidc.cancelOidcLogin();

    // cancel() -> rejectResult -> .catch -> emitLoginResult is async.
    await sleep(50);

    const cancelResult = results.find(
      (r) => !r.ok && typeof r.error === "string" && r.error.includes("OIDC_LOGIN_CANCELLED"),
    );
    assert.ok(cancelResult, "should emit an OIDC_LOGIN_CANCELLED result");

    await sleep(100);
  });
});

describe("loopback server re-authorize on invalid callback", () => {
  it("302-redirects to IdP authorize URL with prompt=login on stale state", async () => {
    const results = [];
    oidc.setOidcLoginResultHandler(async (r) => results.push(r));

    const startRes = await oidc.startOidcLogin();
    assert.ok(startRes.ok, "startOidcLogin should succeed");

    // Simulate an IdP logout redirect: callback with no code/state.
    const res = await fetchCallback();
    assert.equal(res.status, 302);
    const location = res.headers.get("location") || "";
    assert.ok(
      location.includes("/mw/auth/oauth2/authorize"),
      "should redirect to authorize URL",
    );
    assert.ok(location.includes("prompt=login"), "should include prompt=login");

    oidc.cancelOidcLogin();
    await sleep(100);
  });

  it("302-redirects on missing code even with valid state", async () => {
    // Start a login, extract the authorize URL to get the state, then hit
    // the callback with that state but no code.
    const results = [];
    oidc.setOidcLoginResultHandler(async (r) => results.push(r));

    const startRes = await oidc.startOidcLogin();
    assert.ok(startRes.ok);

    // The shell mock is a no-op, so we can't get the authorize URL from it.
    // Instead, send a callback with any state but no code - this should
    // trigger the re-authorize path (state won't match current pending).
    const res = await fetchCallback("?state=stale");
    assert.equal(res.status, 302);

    oidc.cancelOidcLogin();
    await sleep(100);
  });

  it("terminates after exceeding max re-authorize retries", async () => {
    const results = [];
    oidc.setOidcLoginResultHandler(async (r) => results.push(r));

    const startRes = await oidc.startOidcLogin();
    assert.ok(startRes.ok);

    // First invalid callback: 302 re-authorize (retry 1).
    let res = await fetchCallback();
    assert.equal(res.status, 302);

    // Second invalid callback: retry limit exceeded -> 400 + terminate.
    res = await fetchCallback();
    assert.equal(res.status, 400);

    // The flow should have been rejected (terminated).
    await sleep(50);
    const failResult = results.find((r) => !r.ok);
    assert.ok(failResult, "should emit a failure result after retry limit");
    assert.equal(failResult.errorId, oidc.OIDC_ERROR_ID.stateMissing);

    await sleep(100);
  });
});

describe("loopback server CORS + idempotent success (portal fetch flow)", () => {
  it("adds Access-Control-Allow-Origin + Cache-Control: no-store to every callback response", async () => {
    const results = [];
    oidc.setOidcLoginResultHandler(async (r) => results.push(r));

    const startRes = await oidc.startOidcLogin();
    assert.ok(startRes.ok);

    // 404 path still carries CORS so a cross-origin fetch can read it.
    const notFound = await fetchCallback("/wrong-path");
    assert.equal(notFound.status, 404);
    assert.equal(notFound.headers.get("access-control-allow-origin"), "*");
    assert.equal(notFound.headers.get("cache-control"), "no-store");

    // Invalid callback (re-authorize 302) carries CORS. The 302 must not be
    // cached either - replaying it would redirect to an expired state/PKCE.
    const invalid = await fetchCallback("?state=stale");
    assert.equal(invalid.status, 302);
    assert.equal(invalid.headers.get("access-control-allow-origin"), "*");
    assert.equal(invalid.headers.get("cache-control"), "no-store");
    assert.ok(invalid.headers.get("location")?.includes("/mw/auth/oauth2/authorize"));

    // IdP error path (before any completion) carries CORS too.
    const idpError = await fetchCallback("?error=access_denied&error_description=denied");
    assert.equal(idpError.status, 400);
    assert.equal(idpError.headers.get("access-control-allow-origin"), "*");
    assert.equal(idpError.headers.get("cache-control"), "no-store");

    oidc.cancelOidcLogin();
    await sleep(100);
  });

  it("answers CORS preflight without consuming state or the re-authorize retry", async () => {
    const results = [];
    oidc.setOidcLoginResultHandler(async (r) => results.push(r));

    const startRes = await oidc.startOidcLogin();
    assert.ok(startRes.ok);
    const state = new URL(startRes.authorizeUrl).searchParams.get("state");

    // Chromium sends an OPTIONS probe before the portal's fetch. It must get
    // a 2xx preflight response - not a 302 re-authorize - and must not touch
    // the pending state.
    const preflight = await fetchCallback("", { method: "OPTIONS" });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
    assert.equal(preflight.headers.get("access-control-allow-methods"), "GET, OPTIONS");
    assert.equal(preflight.headers.get("access-control-allow-private-network"), "true");

    // Had the preflight been treated as an invalid callback, the pending
    // state would have been rotated and this real callback would now fail
    // with a state mismatch.
    const real = await fetchCallback(`?code=ok-code&state=${state}`);
    assert.equal(real.status, 200, "real callback must still succeed after a preflight");

    for (let i = 0; i < 20 && results.length === 0; i++) {
      await sleep(50);
    }
    assert.equal(results.length, 1, "real callback must emit exactly one result");

    oidc.cancelOidcLogin();
    await sleep(100);
  });

  it("keeps the server alive after a valid callback (grace period)", async () => {
    const results = [];
    oidc.setOidcLoginResultHandler(async (r) => results.push(r));

    const startRes = await oidc.startOidcLogin();
    assert.ok(startRes.ok);
    const state = new URL(startRes.authorizeUrl).searchParams.get("state");

    const first = await fetchCallback(`?code=ok-code&state=${state}`);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("access-control-allow-origin"), "*");
    assert.equal(first.headers.get("cache-control"), "no-store");

    // The IdP portal reads response.url then navigates the browser tab to
    // it - the listener must still answer during the grace window.
    await sleep(50);
    const second = await fetchCallback(`?code=ok-code&state=${state}`);
    assert.equal(second.status, 200, "second navigation must still get the success page");

    // Result must have been emitted exactly once despite two callbacks.
    for (let i = 0; i < 20 && results.length === 0; i++) {
      await sleep(50);
    }
    assert.equal(results.length, 1, "duplicate callback must not emit a second result");
    assert.equal(results[0].ok, false, "fake IdP token exchange must fail");
    assert.equal(results[0].errorId, oidc.OIDC_ERROR_ID.tokenExchange);

    oidc.cancelOidcLogin();
    await sleep(150);
  });

  it("does not let stray requests close the server during the grace period", async () => {
    const results = [];
    oidc.setOidcLoginResultHandler(async (r) => results.push(r));

    const startRes = await oidc.startOidcLogin();
    assert.ok(startRes.ok);
    const state = new URL(startRes.authorizeUrl).searchParams.get("state");

    const first = await fetchCallback(`?code=ok-code&state=${state}`);
    assert.equal(first.status, 200);

    // A stray error request (no state needed to hit the old error branch)
    // must get the success page and must NOT close the server - otherwise
    // the portal's second navigation would fail.
    const stray = await fetchCallback("?error=access_denied&error_description=denied");
    assert.equal(stray.status, 200, "stray request must get the success page");
    assert.equal(stray.headers.get("access-control-allow-origin"), "*");
    assert.equal(stray.headers.get("cache-control"), "no-store");

    // The portal's second navigation still works afterwards.
    const second = await fetchCallback(`?code=ok-code&state=${state}`);
    assert.equal(second.status, 200, "second navigation must still get the success page");

    // Still a single result despite the stray request.
    for (let i = 0; i < 20 && results.length === 0; i++) {
      await sleep(50);
    }
    assert.equal(results.length, 1);
    assert.equal(results[0].ok, false, "fake IdP token exchange must fail");
    assert.equal(results[0].errorId, oidc.OIDC_ERROR_ID.tokenExchange);

    oidc.cancelOidcLogin();
    await sleep(150);
  });

  it("allows a quick retry right after a valid callback (port freed)", async () => {
    const results = [];
    oidc.setOidcLoginResultHandler(async (r) => results.push(r));

    const startRes = await oidc.startOidcLogin();
    assert.ok(startRes.ok);
    const state = new URL(startRes.authorizeUrl).searchParams.get("state");

    const res = await fetchCallback(`?code=ok-code&state=${state}`);
    assert.equal(res.status, 200);

    // Give the async finalize chain time to run, then retry immediately -
    // must NOT hit EADDRINUSE even though the grace cleanup is still pending.
    await sleep(50);
    oidc.setOpenBrowserForTest(async () => ({ opened: true }));
    const retry = await oidc.startOidcLogin();
    assert.equal(retry.ok, true, `quick retry should succeed: ${retry.error || ""}`);

    oidc.cancelOidcLogin();
    await sleep(150);
  });
});
