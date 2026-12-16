import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { runNetworkDiagnostics } from "./network-diagnostics.mjs";

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

/** 显式空串覆盖进程环境里的代理变量（envValue 会回落 process.env）。 */
const NO_PROXY_ENV = {
  HTTP_PROXY: "",
  http_proxy: "",
  HTTPS_PROXY: "",
  https_proxy: "",
  ALL_PROXY: "",
  all_proxy: "",
};

test("本地端点可达时五项检测齐全，服务与 TCP 通过", async () => {
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end("{}");
  });
  const port = await listen(server);
  try {
    const report = await runNetworkDiagnostics({
      env: NO_PROXY_ENV,
      endpoint: `http://127.0.0.1:${port}/`,
    });
    assert.equal(report.target.host, "127.0.0.1");
    assert.equal(report.target.port, port);
    assert.deepEqual(report.target.proxy, { kind: "none", address: null });
    assert.equal(report.items.length, 5);
    const byId = Object.fromEntries(report.items.map((item) => [item.id, item]));
    assert.equal(byId.service.status, "pass");
    assert.equal(byId.tcp.status, "pass");
    assert.equal(byId.proxy.status, "pass");
    assert.equal(byId.hosts.status, "pass");
    assert.equal(report.overall, "pass");
    assert.equal(byId.service.observed, "HTTP 200");
    assert.equal(byId.proxy.observed, null);
  } finally {
    server.close();
  }
});

test("端点不可达时整体判失败，保留实际观测", async () => {
  const report = await runNetworkDiagnostics({
    env: NO_PROXY_ENV,
    endpoint: "http://127.0.0.1:1/",
  });
  const byId = Object.fromEntries(report.items.map((item) => [item.id, item]));
  assert.equal(byId.service.status, "fail");
  assert.equal(byId.tcp.status, "fail");
  assert.equal(report.overall, "fail");
  assert.ok(byId.service.diagnostic);
  assert.ok(byId.tcp.diagnostic);
});

test("只接受 http/https 与安全主机名：其他协议、空主机与可注入主机名按无效端点收口", async () => {
  for (const endpoint of ["file:///etc/passwd", "ftp://example.com/", "http://-f.example/", "http:///"]) {
    const report = await runNetworkDiagnostics({ env: NO_PROXY_ENV, endpoint });
    assert.equal(report.overall, "fail", endpoint);
    assert.equal(report.items.length, 1, endpoint);
    assert.equal(report.items[0].id, "service", endpoint);
    assert.equal(report.items[0].diagnostic, "invalid-endpoint", endpoint);
  }
});
