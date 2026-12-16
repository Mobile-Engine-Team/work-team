import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { fetchManualCompaction } from "../dist/manual-compaction-fetch.js";

test("手动压缩独立等待策略：慢响应、取消、真实失败与普通请求隔离", async () => {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => {
      requests.push({ path: req.url, body: Buffer.concat(chunks).toString(), contentLength: req.headers["content-length"], directory: req.headers["x-opencode-directory"] });
      if (req.url === "/failure") { res.writeHead(502); res.end("engine failed"); return; }
      if (req.url === "/body") { res.writeHead(200); res.flushHeaders(); }
      const timer = setTimeout(() => res.end("true"), 2500);
      res.on("close", () => clearTimeout(timer));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  const original = getGlobalDispatcher();
  // 加速默认策略，真实运行 HTTP 解析器；不是 mock fetch 或等待整整五分钟。
  const ordinary = new Agent({ headersTimeout: 50, bodyTimeout: 50 });
  setGlobalDispatcher(ordinary);
  try {
    const normal = assert.rejects(fetch(base + "/headers"), e => e.cause?.code === "UND_ERR_HEADERS_TIMEOUT");
    const payload = JSON.stringify({ providerID: "p", modelID: "m", auto: false });
    const bytes = new TextEncoder().encode(payload);
    const slow = await fetchManualCompaction(new URL(base + "/headers"), {
      method: "POST", body: bytes.buffer,
      headers: new Headers({ "Content-Type": "application/json", "Content-Length": String(bytes.byteLength), "Connection": "keep-alive", "x-opencode-directory": "C:/tasks/actual" }),
    });
    assert.equal(await slow.text(), "true");
    await normal;
    assert.deepEqual(requests.find(item => item.body === payload), { path: "/headers", body: payload, contentLength: String(bytes.byteLength), directory: "C:/tasks/actual" });
    const body = await fetchManualCompaction(new URL(base + "/body"), { method: "POST" });
    assert.equal(await body.text(), "true");
    const cancel = new AbortController();
    const pending = fetchManualCompaction(new URL(base + "/headers"), { method: "POST", signal: cancel.signal });
    cancel.abort();
    await assert.rejects(pending, { name: "AbortError" });
    const failure = await fetchManualCompaction(new URL(base + "/failure"), { method: "POST" });
    assert.equal(failure.status, 502);
    assert.equal(await failure.text(), "engine failed");
    assert.equal(getGlobalDispatcher(), ordinary);
  } finally {
    setGlobalDispatcher(original);
    await ordinary.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
