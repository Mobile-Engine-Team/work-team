// Tests for the OIDC browser auto-open fallback.
//
// When opening the browser fails (typical on Windows when the default-browser
// association is broken — ERROR_NO_ASSOCIATION 0x483), `startOidcLogin` must
// keep the login pending and return `browserOpenFailed: true` so the renderer
// can surface the manual "copy login link" fallback — the loopback callback
// server must stay alive for a manually completed sign-in.
//
// Uses a dedicated test port (14561) to avoid conflicting with a running
// desktop app on the default 1456. The browser opener is replaced via the
// `setOpenBrowserForTest` hook so no real browser / platform command runs.

import { describe, it, after, afterEach } from "node:test";
import assert from "node:assert/strict";

// --- Env setup --------------------------------------------------------------
const TEST_PORT = 14561;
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

// --- Helpers ----------------------------------------------------------------
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function fetchCallback(path = "") {
  return originalFetch(`http://127.0.0.1:${TEST_PORT}/callback${path}`, { redirect: "manual" });
}

// --- Cleanup ----------------------------------------------------------------
afterEach(async () => {
  oidc.cancelOidcLogin();
  await sleep(150);
});

after(async () => {
  oidc.cancelOidcLogin();
  await sleep(100);
  globalThis.fetch = originalFetch;
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
});

// --- Tests ------------------------------------------------------------------

describe("startOidcLogin browser auto-open failure", () => {
  it("keeps login pending and returns browserOpenFailed when auto-open fails", async () => {
    oidc.setOpenBrowserForTest(async () => ({ opened: false }));

    const startRes = await oidc.startOidcLogin();
    assert.equal(startRes.ok, true, "should still be a success (manual login possible)");
    assert.equal(startRes.browserOpenFailed, true, "should flag the failed auto-open");
    assert.ok(
      typeof startRes.authorizeUrl === "string" && startRes.authorizeUrl.length > 0,
      "should return the authorize URL for the manual copy-link fallback",
    );
  });

  it("keeps the loopback callback server alive for manual sign-in", async () => {
    oidc.setOpenBrowserForTest(async () => ({ opened: false }));

    const startRes = await oidc.startOidcLogin();
    assert.equal(startRes.browserOpenFailed, true);

    // The loopback server must still respond so a manually completed browser
    // login can finish (302 re-authorize on a callback without a valid code).
    const res = await fetchCallback();
    assert.equal(res.status, 302);
    const location = res.headers.get("location") || "";
    assert.ok(
      location.includes("/mw/auth/oauth2/authorize"),
      "loopback should re-authorize on a stale/invalid callback",
    );
  });

  it("emits a login result when the user completes sign-in manually", async () => {
    oidc.setOpenBrowserForTest(async () => ({ opened: false }));
    const results = [];
    oidc.setOidcLoginResultHandler(async (r) => results.push(r));

    const startRes = await oidc.startOidcLogin();
    assert.equal(startRes.browserOpenFailed, true);

    // Simulate the user pasting the authorize URL into a browser and
    // completing the IdP redirect back to the loopback callback.
    const state = new URL(startRes.authorizeUrl).searchParams.get("state");
    assert.ok(state, "authorize URL should carry the state for the callback");

    const res = await fetchCallback(`?code=fake-code&state=${state}`);
    assert.equal(res.status, 200);

    // finalizeOidcLogin runs async after the deterministic fake IdP rejection;
    // poll until the result is emitted.
    for (let i = 0; i < 20 && results.length === 0; i++) {
      await sleep(50);
    }
    assert.equal(results.length, 1, "manual sign-in must produce a login result");
    assert.equal(results[0].ok, false, "fake IdP token exchange must fail");
    assert.ok(results[0].errorId, "result should carry an error id");
    assert.equal(results[0].errorId, oidc.OIDC_ERROR_ID.tokenExchange);
  });

  it("resolves without browserOpenFailed when auto-open succeeds", async () => {
    oidc.setOpenBrowserForTest(async () => ({ opened: true }));

    const startRes = await oidc.startOidcLogin();
    assert.equal(startRes.ok, true);
    assert.equal(startRes.browserOpenFailed, undefined);
  });
});
