import assert from "node:assert/strict";
import test from "node:test";

import { checkInternetNetwork, checkOfficeNetwork } from "./network-check.mjs";

test("office check treats any HTTP status as reachable and probes the OIDC origin", async () => {
  const requested = [];
  const result = await checkOfficeNetwork({
    env: { OIDC_BASE_URL: "http://10.1.2.3:9070/mw2yunxi/api/rbacmgr/api" },
    request: async (url, init) => {
      requested.push({ url, method: init?.method });
      return new Response("gone", { status: 503 });
    },
  });
  assert.deepEqual(requested, [{ url: "http://10.1.2.3:9070", method: "GET" }]);
  assert.deepEqual(result, { reachable: true, skipped: false, target: "http://10.1.2.3:9070", status: 503 });
});

test("office check fails closed on request error and reports the reason", async () => {
  const result = await checkOfficeNetwork({
    env: { OIDC_BASE_URL: "http://10.1.2.3:9070/mw2yunxi/api/rbacmgr/api" },
    request: async () => {
      throw new Error("net::ERR_CONNECTION_REFUSED");
    },
  });
  assert.equal(result.reachable, false);
  assert.equal(result.skipped, false);
  assert.equal(result.target, "http://10.1.2.3:9070");
  assert.match(result.error ?? "", /ERR_CONNECTION_REFUSED/);
});

test("office check skips (fail-open) when no intranet endpoint is configured", async () => {
  let requested = false;
  const result = await checkOfficeNetwork({
    env: {},
    request: async () => {
      requested = true;
      return new Response();
    },
  });
  assert.deepEqual(result, { reachable: true, skipped: true, target: null });
  assert.equal(requested, false);
});

test("internet check trusts a definite system offline signal", async () => {
  let requested = false;
  const result = await checkInternetNetwork({
    systemOnline: false,
    request: async () => {
      requested = true;
      return new Response();
    },
  });
  assert.equal(result.reachable, false);
  assert.equal(requested, false);
});

test("internet check requires the canonical Windows probe response", async () => {
  const reachable = await checkInternetNetwork({
    request: async () => new Response("Microsoft Connect Test", { status: 200 }),
  });
  const captive = await checkInternetNetwork({
    request: async () => new Response("Sign in", { status: 200 }),
  });
  assert.equal(reachable.reachable, true);
  assert.equal(captive.reachable, false);
});

test("internet check times out even when the request ignores abort", async () => {
  const startedAt = Date.now();
  const result = await checkInternetNetwork({
    systemOnline: true,
    request: () => new Promise(() => {}),
    timeoutMs: 10,
  });

  assert.equal(result.reachable, false);
  assert.match(result.error ?? "", /timed out/);
  assert.ok(Date.now() - startedAt < 500);
});

test("internet check also bounds a response body that never finishes", async () => {
  const result = await checkInternetNetwork({
    systemOnline: true,
    request: async () => ({
      status: 200,
      text: () => new Promise(() => {}),
    }),
    timeoutMs: 10,
  });

  assert.equal(result.reachable, false);
  assert.match(result.error ?? "", /timed out/);
});
