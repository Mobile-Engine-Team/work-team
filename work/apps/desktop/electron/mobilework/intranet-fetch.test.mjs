import assert from "node:assert/strict";
import test from "node:test";

import { requestIntranet, setIntranetFetchForTest } from "./intranet-fetch.mjs";

test("intranet fetch entry honors the test injection and restores the default", async (t) => {
  const calls = [];
  setIntranetFetchForTest(async (url, init) => {
    calls.push({ url, init });
    return new Response("stub", { status: 200 });
  });

  const res = await requestIntranet("http://10.1.2.3:9070/x", { method: "POST", body: "q" });

  assert.equal(res.status, 200);
  assert.equal(await res.text(), "stub");
  assert.deepEqual(calls, [{ url: "http://10.1.2.3:9070/x", init: { method: "POST", body: "q" } }]);

  // 恢复默认后走默认入口:plain node 下即全局 fetch(桩掉以保持离线、可断言)。
  const originalFetch = globalThis.fetch;
  const defaultCalls = [];
  globalThis.fetch = async (url, init) => {
    defaultCalls.push({ url, init });
    return new Response(null, { status: 204 });
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    setIntranetFetchForTest(undefined);
  });

  setIntranetFetchForTest(undefined);
  const restored = await requestIntranet("http://10.1.2.3:9070/y");

  assert.equal(restored.status, 204);
  assert.deepEqual(defaultCalls, [{ url: "http://10.1.2.3:9070/y", init: undefined }]);
  assert.equal(calls.length, 1);
});
