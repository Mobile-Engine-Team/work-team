/**
 * update-mock-server 的 node:test 单测（协议 V1.0 契约）。
 *
 * 运行：node --test apps/desktop/scripts/fixtures/update-mock-server.test.mjs
 *
 * 覆盖（对应任务验收点）：
 *   1. POST /ota/management/api/v1/app/check-update 返回协议响应且 packageMd5/packageSize 与实际文件一致
 *   2. GET /ota/management/api/v1/app/download 302 重定向到 /download/*（nginx 角色）
 *   3. GET /download/* 带 Range: bytes=N- 返回 206；无 Range 返回 200
 *   4. 分片下载拼接后 MD5 与 packageMd5 一致
 *   5. POST /ota/management/api/v1/app/download/report 追加 JSONL
 *   6. 全部场景开关（no-update / throttled / version-changed / size-changed /
 *      md5-changed / url-expired / download-throttled）行为正确
 *   + CLI 独立进程冒烟
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_RELEASE_ID,
  DEFAULT_VERSION,
  DEFAULT_VERSION_CODE,
  RESPONSE_FIELDS,
  buildCheckResponse,
  createUpdateMockServer,
  parseRange,
} from "./update-mock-server.mjs";

const ARTIFACT_SIZE = 256 * 1024; // 256 KiB 随机二进制，模拟安装包
const SERVER_MODULE = fileURLToPath(new URL("./update-mock-server.mjs", import.meta.url));

let dir;
let artifactPath;
let artifactBuffer;
let packageMd5;
let packageSize;
let reportFile;
let normalServer;
let baseUrl;
let normalResponse;

function md5Of(buffer) {
  return createHash("md5").update(buffer).digest("hex");
}

async function startServer(options) {
  const instance = createUpdateMockServer({ artifactPath, ...options });
  await new Promise((resolve) => instance.server.listen(0, "127.0.0.1", resolve));
  const port = instance.server.address().port;
  return {
    ...instance,
    baseUrl: `http://127.0.0.1:${port}`,
    async close() {
      await new Promise((resolve) => instance.server.close(resolve));
    },
  };
}

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "update-mock-test-"));
  artifactPath = path.join(dir, "mock-update.bin");
  artifactBuffer = randomBytes(ARTIFACT_SIZE);
  await writeFile(artifactPath, artifactBuffer);
  packageMd5 = md5Of(artifactBuffer);
  packageSize = artifactBuffer.length;
  reportFile = path.join(dir, "reports.jsonl");

  // 基线 normal 实例（临时端口），贯穿 check/download/分片/report 用例
  normalServer = await startServer({ scenario: "normal", reportFile });
  baseUrl = normalServer.baseUrl;
  const checkRes = await fetch(`${baseUrl}/ota/management/api/v1/app/check-update`, { method: "POST", body: "{}" });
  assert.equal(checkRes.status, 200);
  normalResponse = await checkRes.json();
});

after(async () => {
  if (normalServer) await normalServer.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test("POST /ota/management/api/v1/app/check-update 返回协议响应，packageMd5/packageSize 与实际文件一致", () => {
  for (const field of RESPONSE_FIELDS) {
    assert.ok(field in normalResponse, `响应缺少冻结字段 ${field}`);
  }
  assert.equal(normalResponse.hasUpdate, true);
  assert.equal(normalResponse.canDownload, true);
  assert.equal(normalResponse.latestVersion, DEFAULT_VERSION);
  assert.equal(normalResponse.id, DEFAULT_RELEASE_ID, "升级记录 id 由 check-update 下发");
  assert.equal(normalResponse.packageMd5, packageMd5);
  assert.equal(normalResponse.packageSize, packageSize);
  assert.ok(normalResponse.updateDesc.length > 0);

  const dl = new URL(normalResponse.downloadUrl);
  assert.equal(dl.origin, baseUrl, "downloadUrl 应指向本服务的下载接口");
  assert.equal(dl.pathname, "/ota/management/api/v1/app/download");
  assert.equal(dl.searchParams.get("userId"), "U10001");
  assert.equal(dl.searchParams.get("versionCode"), String(DEFAULT_VERSION_CODE));
  assert.ok(Number(dl.searchParams.get("expires")) > Date.now() / 1000, "normal 场景签名应在未来");
});

test("GET /ota/management/api/v1/app/download 302 重定向到 /download/*（nginx 角色）", async () => {
  const res = await fetch(normalResponse.downloadUrl, { redirect: "manual" });
  assert.equal(res.status, 302);
  const location = res.headers.get("location");
  assert.match(location, /^\/download\/mobilework-update-\d+\.deb$/);
});

test("GET /download 无 Range 返回 200 全量 + ETag + Accept-Ranges", async () => {
  const res = await fetch(`${baseUrl}/download/mock-update.bin`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("accept-ranges"), "bytes");
  assert.equal(res.headers.get("etag"), `"${packageMd5}"`);
  assert.equal(res.headers.get("content-length"), String(packageSize));
  const body = Buffer.from(await res.arrayBuffer());
  assert.equal(body.length, packageSize);
  assert.equal(md5Of(body), packageMd5);
});

test("GET /download 带 Range: bytes=N- 返回 206，Content-Range 起点为 N", async () => {
  const start = 12345;
  const res = await fetch(`${baseUrl}/download/mock-update.bin`, {
    headers: { Range: `bytes=${start}-` },
  });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("content-range"), `bytes ${start}-${packageSize - 1}/${packageSize}`);
  assert.equal(res.headers.get("content-length"), String(packageSize - start));
  const body = Buffer.from(await res.arrayBuffer());
  assert.deepEqual(body, artifactBuffer.subarray(start));
});

test("GET /download 支持封闭区间 / 后缀 Range，不可满足返回 416", async () => {
  const closed = await fetch(`${baseUrl}/download/pkg.bin`, { headers: { Range: "bytes=100-199" } });
  assert.equal(closed.status, 206);
  assert.equal(closed.headers.get("content-range"), `bytes 100-199/${packageSize}`);
  assert.deepEqual(Buffer.from(await closed.arrayBuffer()), artifactBuffer.subarray(100, 200));

  const suffix = await fetch(`${baseUrl}/download/pkg.bin`, { headers: { Range: "bytes=-4096" } });
  assert.equal(suffix.status, 206);
  assert.equal(
    suffix.headers.get("content-range"),
    `bytes ${packageSize - 4096}-${packageSize - 1}/${packageSize}`,
  );
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), artifactBuffer.subarray(packageSize - 4096));

  const beyond = await fetch(`${baseUrl}/download/pkg.bin`, {
    headers: { Range: `bytes=${packageSize + 1000}-` },
  });
  assert.equal(beyond.status, 416);
  assert.equal(beyond.headers.get("content-range"), `bytes */${packageSize}`);
});

test("下载接口 302 跟随重定向后返回完整包，MD5 与 packageMd5 一致", async () => {
  const res = await fetch(normalResponse.downloadUrl);
  assert.equal(res.status, 200);
  const body = Buffer.from(await res.arrayBuffer());
  assert.equal(body.length, packageSize);
  assert.equal(md5Of(body), packageMd5);
});

test("分片下载拼接后 MD5 与 packageMd5 一致", async () => {
  const ranges = [
    { start: 0, end: 32767 },
    { start: 32768, end: 65535 },
    { start: 65536, end: 131071 },
    { start: 131072 }, // 无上界 → bytes=N-
  ];
  const chunks = [];
  for (const r of ranges) {
    const header = r.end !== undefined ? `bytes=${r.start}-${r.end}` : `bytes=${r.start}-`;
    const res = await fetch(`${baseUrl}/download/mock-update.bin`, { headers: { Range: header } });
    assert.equal(res.status, 206);
    chunks.push(Buffer.from(await res.arrayBuffer()));
  }
  const joined = Buffer.concat(chunks);
  assert.equal(joined.length, packageSize);
  assert.equal(md5Of(joined), packageMd5);
});

test("POST /ota/management/api/v1/app/download/report 追加写入 JSONL（userId/deviceId/id/version/status/receivedAt）", async () => {
  const res1 = await fetch(`${baseUrl}/ota/management/api/v1/app/download/report`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userId: "U10001", deviceId: "DEV-1", id: DEFAULT_RELEASE_ID, version: DEFAULT_VERSION, status: "1" }),
  });
  assert.deepEqual(await res1.json(), { success: true, received: 1 });

  const res2 = await fetch(`${baseUrl}/ota/management/api/v1/app/download/report`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userId: "U10001", deviceId: "DEV-1", id: DEFAULT_RELEASE_ID, version: DEFAULT_VERSION, status: "0" }),
  });
  assert.deepEqual(await res2.json(), { success: true, received: 2 });

  const raw = await readFile(reportFile, "utf8");
  const lines = raw.trim().split("\n");
  assert.equal(lines.length, 2, "两条上报应追加为两行");

  const first = JSON.parse(lines[0]);
  assert.equal(first.userId, "U10001");
  assert.equal(first.deviceId, "DEV-1");
  assert.equal(first.id, DEFAULT_RELEASE_ID);
  assert.equal(first.version, DEFAULT_VERSION);
  assert.equal(first.status, "1");

  const second = JSON.parse(lines[1]);
  assert.equal(second.status, "0");
  assert.equal(second.id, DEFAULT_RELEASE_ID);

  for (const line of lines) {
    const entry = JSON.parse(line);
    assert.ok(typeof entry.receivedAt === "string" && !Number.isNaN(Date.parse(entry.receivedAt)));
  }
});

const SCENARIO_CASES = [
  { scenario: "no-update", check: (m) => assert.equal(m.hasUpdate, false) },
  {
    scenario: "throttled",
    check: (m) => {
      assert.equal(m.hasUpdate, true);
      assert.equal(m.canDownload, false);
      assert.equal(m.retryAfter, 60);
      assert.ok(typeof m.message === "string" && m.message.length > 0);
      assert.equal("downloadUrl" in m, false, "名额已满响应不应带 downloadUrl");
    },
  },
  {
    scenario: "version-changed",
    check: (m) => {
      assert.notEqual(m.latestVersion, normalResponse.latestVersion);
      assert.equal("latestVersionCode" in m, false, "云端不下发 versionCode");
      assert.notEqual(m.id, normalResponse.id, "新版本对应新的升级记录 id");
    },
  },
  { scenario: "size-changed", check: (m) => assert.equal(m.packageSize, packageSize + 1) },
  {
    scenario: "md5-changed",
    check: (m) => {
      assert.notEqual(m.packageMd5, packageMd5);
      assert.equal(m.packageSize, packageSize, "仅 MD5 失真，大小不变");
    },
  },
  {
    scenario: "force",
    check: (m) => {
      assert.equal(m.isForceUpdate, true);
      assert.equal(m.canDownload, true);
    },
  },
  {
    scenario: "download-host-blocked",
    check: (m) => {
      assert.equal(m.canDownload, true);
      assert.equal(new URL(m.downloadUrl).host, "download.example.com", "下载地址应指向白名单外主机");
    },
  },
];

for (const { scenario, check } of SCENARIO_CASES) {
  test(`场景 ${scenario}：check-update 行为正确`, async () => {
    const instance = await startServer({ scenario });
    try {
      const res = await fetch(`${instance.baseUrl}/ota/management/api/v1/app/check-update`, { method: "POST", body: "{}" });
      assert.equal(res.status, 200);
      check(await res.json());
    } finally {
      await instance.close();
    }
  });
}

test("场景 url-expired：downloadUrl 已过期，下载接口返回 403", async () => {
  const instance = await startServer({ scenario: "url-expired" });
  try {
    const checkRes = await fetch(`${instance.baseUrl}/ota/management/api/v1/app/check-update`, { method: "POST", body: "{}" });
    const response = await checkRes.json();
    assert.equal(response.hasUpdate, true);

    const expires = Number(new URL(response.downloadUrl).searchParams.get("expires"));
    assert.ok(expires < Date.now() / 1000, "url-expired 场景签名应为过去时间");

    const downloadRes = await fetch(response.downloadUrl, { redirect: "manual" });
    assert.equal(downloadRes.status, 403);
    const body = await downloadRes.json();
    assert.equal(body.error, "download_url_expired");
  } finally {
    await instance.close();
  }
});

test("场景 download-throttled：check 正常但下载接口返回 429", async () => {
  const instance = await startServer({ scenario: "download-throttled" });
  try {
    const checkRes = await fetch(`${instance.baseUrl}/ota/management/api/v1/app/check-update`, { method: "POST", body: "{}" });
    const response = await checkRes.json();
    assert.equal(response.hasUpdate, true);
    assert.equal(response.canDownload, true);

    const downloadRes = await fetch(response.downloadUrl, { redirect: "manual" });
    assert.equal(downloadRes.status, 429);
  } finally {
    await instance.close();
  }
});

test("场景 size-changed / md5-changed：下载字节不变，仅清单字段失真", async () => {
  for (const scenario of ["size-changed", "md5-changed"]) {
    const instance = await startServer({ scenario });
    try {
      const checkRes = await fetch(`${instance.baseUrl}/ota/management/api/v1/app/check-update`, { method: "POST", body: "{}" });
      const response = await checkRes.json();
      const downloadRes = await fetch(response.downloadUrl);
      assert.equal(downloadRes.status, 200);
      const body = Buffer.from(await downloadRes.arrayBuffer());
      assert.equal(md5Of(body), packageMd5, `${scenario}: 下载字节应与真实文件一致`);
    } finally {
      await instance.close();
    }
  }
});

/**
 * 以 CLI 子进程启动 mock server 并等待其打印监听端口。
 * 等待失败（超时 / spawn 错误 / 进程提前退出）时先 kill 子进程再 reject，
 * 避免泄漏仍在监听的进程拖住整个 node --test。
 */
async function spawnServerAndWaitForPort(extraEnv = {}) {
  const child = spawn(
    process.execPath,
    [SERVER_MODULE, "--artifact", artifactPath, "--port", "0"],
    { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...extraEnv } },
  );
  let stdout = "";
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });

  let resolvedPort = null;
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`等待监听超时\nstdout: ${stdout}\nstderr: ${stderr}`));
    }, 8000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      const match = stdout.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/);
      if (match && resolvedPort === null) {
        resolvedPort = Number(match[1]);
        clearTimeout(timer);
        resolve(resolvedPort);
      }
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      child.kill("SIGKILL");
      reject(err);
    });
    child.on("exit", (code) => {
      if (resolvedPort === null) {
        clearTimeout(timer);
        reject(new Error(`进程提前退出 code=${code}\nstdout: ${stdout}\nstderr: ${stderr}`));
      }
    });
  });
  return { child, port };
}

test("CLI：--artifact/--port 启动独立进程并可响应 /health", async () => {
  const { child, port } = await spawnServerAndWaitForPort();

  try {
    const healthRes = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.scenario, "normal");
    assert.equal(health.packageMd5, packageMd5);
    assert.equal(health.packageSize, packageSize);
  } finally {
    child.kill("SIGTERM");
    const [code, signal] = await once(child, "exit");
    assert.equal(signal, "SIGTERM");
    assert.equal(code, null);
  }
});

test("parseRange 解析 bytes=N- / bytes=N-M / bytes=-K / 无效 / 不可满足", () => {
  assert.deepEqual(parseRange("", 1000), { kind: "none" });
  assert.deepEqual(parseRange("bytes=100-", 1000), { kind: "ok", start: 100, end: 999 });
  assert.deepEqual(parseRange("bytes=100-199", 1000), { kind: "ok", start: 100, end: 199 });
  assert.deepEqual(parseRange("bytes=-50", 1000), { kind: "ok", start: 950, end: 999 });
  assert.deepEqual(parseRange("bytes=abc-", 1000), { kind: "invalid" });
  assert.deepEqual(parseRange("bytes=1000-", 1000), { kind: "unsatisfiable" });
  assert.deepEqual(parseRange("bytes=200-100", 1000), { kind: "unsatisfiable" });
  assert.deepEqual(parseRange("items=0-1", 1000), { kind: "invalid" });
});

test("buildCheckResponse 对未知场景抛错", () => {
  assert.throws(
    () => buildCheckResponse({ scenario: "bogus", origin: baseUrl, packageMd5, packageSize }),
    /unknown MOCK_UPDATE_SCENARIO "bogus"/,
  );
});

test("buildCheckResponse 支持 version 覆盖（normal 场景）；versionCode 只进下载 URL", () => {
  const response = buildCheckResponse({
    scenario: "normal",
    origin: baseUrl,
    packageMd5,
    packageSize,
    version: "MW-V1.0.3",
    versionCode: 9,
  });
  assert.equal(response.latestVersion, "MW-V1.0.3");
  assert.equal("latestVersionCode" in response, false);
  assert.equal(new URL(response.downloadUrl).searchParams.get("versionCode"), "9");
});

test("version-changed 场景使用专属最新版本", () => {
  const response = buildCheckResponse({
    scenario: "version-changed",
    origin: baseUrl,
    packageMd5,
    packageSize,
    version: "MW-V1.0.3",
    versionCode: 9,
  });
  assert.equal(response.latestVersion, "MW-V1.1.0");
  assert.equal("latestVersionCode" in response, false);
});

test("beta 场景下发 releaseType=1（内测专用发布）；normal 不下发该可选字段", () => {
  const beta = buildCheckResponse({ scenario: "beta", origin: baseUrl, packageMd5, packageSize });
  assert.equal(beta.releaseType, 1);
  assert.equal(beta.hasUpdate, true);
  assert.equal(beta.canDownload, true);

  const normal = buildCheckResponse({ scenario: "normal", origin: baseUrl, packageMd5, packageSize });
  assert.equal("releaseType" in normal, false, "普通场景不下发：客户端按不标注处理（2/3/缺省同口径）");
});

test("createUpdateMockServer 透传覆盖版本到 check-update", async () => {
  const instance = await startServer({ version: "MW-V1.0.3", versionCode: 9 });
  try {
    const res = await fetch(`${instance.baseUrl}/ota/management/api/v1/app/check-update`, { method: "POST", body: "{}" });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.latestVersion, "MW-V1.0.3");
    assert.equal("latestVersionCode" in body, false);
    assert.equal(new URL(body.downloadUrl).searchParams.get("versionCode"), "9");
  } finally {
    await instance.close();
  }
});

test("CLI：MOCK_UPDATE_VERSION / MOCK_UPDATE_VERSION_CODE 覆盖最新版本与下载 URL 占位参数", async () => {
  const { child, port } = await spawnServerAndWaitForPort({
    MOCK_UPDATE_VERSION: "MW-V1.0.3",
    MOCK_UPDATE_VERSION_CODE: "9",
  });

  try {
    const res = await fetch(`http://127.0.0.1:${port}/ota/management/api/v1/app/check-update`, { method: "POST", body: "{}" });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.latestVersion, "MW-V1.0.3");
    assert.equal("latestVersionCode" in body, false);
    assert.equal(new URL(body.downloadUrl).searchParams.get("versionCode"), "9");
  } finally {
    child.kill("SIGTERM");
    const [code, signal] = await once(child, "exit");
    assert.equal(signal, "SIGTERM");
    assert.equal(code, null);
  }
});
