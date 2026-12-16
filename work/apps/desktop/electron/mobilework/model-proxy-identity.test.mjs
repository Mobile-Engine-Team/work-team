import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { setGatewayTokenResolver, setModelProxyExecutionBoundary, revokeModelProxyRequests,
  startModelProxy, stopModelProxy, upsertProxyProvider, removeProxyProvider, proxyBaseUrl } from "./model-proxy.mjs";

const gate = () => Promise.withResolvers();
let root, upstream, current, tokenCalls, received, resolver;
const envKeys = ["MOBILEWORK_DATA_DIR", "MW_REPORT_PLUGIN_ENABLED"];
let previous;
beforeEach(async () => {
  await mkdir("outputs", { recursive: true });
  root = await mkdtemp(path.resolve("outputs/model-proxy-identity-"));
  previous = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  process.env.MOBILEWORK_DATA_DIR = path.join(root, "A");
  process.env.MW_REPORT_PLUGIN_ENABLED = "true";
  current = "A"; tokenCalls = 0; received = [];
  resolver = async () => `test-token-${current}`;
  setGatewayTokenResolver(() => { tokenCalls++; return resolver(); });
  setModelProxyExecutionBoundary({ capture: () => current,
    assertCurrent: identity => assert.equal(identity, current, "请求身份已失效") });
  upstream = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    received.push({ body, auth: req.headers.authorization });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end('data: {"choices":[{"delta":{"content":"完成"}}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  await startModelProxy();
  const upstreamAddress = upstream.address();
  if (!upstreamAddress || typeof upstreamAddress === "string") throw new Error("upstream 没有监听端口");
  upsertProxyProvider("identity-test", { type: "gateway", appId: "test", appKey: "test",
    upstreamUrl: `http://127.0.0.1:${upstreamAddress.port}/v1` });
});
afterEach(async () => {
  revokeModelProxyRequests();
  await stopModelProxy();
  removeProxyProvider("identity-test");
  setModelProxyExecutionBoundary(null); setGatewayTokenResolver(null);
  upstream.closeAllConnections();
  await new Promise(resolve => upstream.close(resolve));
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  await rm(root, { recursive: true, force: true });
});
const body = JSON.stringify({ model: "test", messages: [{ role: "user", content: "A 的内容" }], stream: true });
const send = () => fetch(`${proxyBaseUrl("identity-test")}/chat/completions`, {
  method: "POST", headers: { "Content-Type": "application/json", "x-session-id": "identity-session" }, body,
});

test("未读完旧请求体时撤销，不解析新账号 token，也不向上游发送旧正文", async () => {
  const sent = gate();
  const client = request(`${proxyBaseUrl("identity-test")}/chat/completions`, {
    method: "POST", headers: { "Content-Length": Buffer.byteLength(body) },
  });
  const closed = new Promise(resolve => client.once("close", resolve));
  client.on("error", () => {});
  client.write(body.slice(0, 10), () => sent.resolve());
  await sent.promise;
  // 等待服务端进入读取正文；首个分片已发出，而 Content-Length 尚未满足。
  await new Promise(resolve => setTimeout(resolve, 20));
  revokeModelProxyRequests(); current = "B";
  client.end(body.slice(10));
  await closed;
  assert.equal(tokenCalls, 0);
  assert.deepEqual(received, []);
});

test("正在刷新 token 的旧请求可立即撤销，迟到新 token 不得用于旧正文", async () => {
  const entered = gate(), token = gate();
  resolver = () => { entered.resolve(); return token.promise; };
  const response = send().then(value => value.text(), () => "已关闭");
  await entered.promise;
  revokeModelProxyRequests(); current = "B";
  assert.equal(await response, "已关闭");
  token.resolve("test-token-B");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(received, []);
});

test("请求固定原账号上报目录，环境变更不会把终局写入新目录", async () => {
  const entered = gate(), token = gate();
  resolver = () => { entered.resolve(); return token.promise; };
  const response = send();
  await entered.promise;
  // 单独改变环境检验路径快照；生产换号还会同步撤销本请求。
  process.env.MOBILEWORK_DATA_DIR = path.join(root, "B");
  token.resolve("test-token-A");
  assert.equal((await response).status, 200);
  await (await response).text();
  assert.equal(received[0].auth, "Bearer test-token-A");
  const oldFiles = await readdir(path.join(root, "A", "plugin-reporting", "model-raw", "identity-session"));
  assert.equal(oldFiles.length, 1);
  await assert.rejects(readdir(path.join(root, "B")), { code: "ENOENT" });
});

test("客户端在 token 等待期间断开，处理器立即结束且迟到 token 不转发", { timeout: 3000 }, async t => {
  const entered = gate(), token = gate(), finished = gate();
  resolver = () => { entered.resolve(); return token.promise; };
  t.mock.method(console, "log", (...args) => {
    if (args[0] === "[model-proxy]" && args[1] === "request_failed") finished.resolve();
  });
  const client = request(`${proxyBaseUrl("identity-test")}/chat/completions`, { method: "POST" });
  client.on("error", () => {});
  client.end(body);
  try {
    await entered.promise;
    client.destroy();
    await finished.promise;
    assert.deepEqual(received, []);
    token.resolve("late-token");
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(received, []);
  } finally { client.destroy(); token.resolve("late-token"); }
});
