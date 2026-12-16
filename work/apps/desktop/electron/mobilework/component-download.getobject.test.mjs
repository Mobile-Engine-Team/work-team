// getobject 下载通道：地址拼装、配置解析与单次请求行为。
//
// 2026-10-30 起组件下载只走文件服务的 getobject 接口（预签名直连 + 过期续签已删除），
// 这里守住三件事：
//   1. 地址拼装只依赖 objectKey + 全局 source/fileName；
//   2. 配置缺失（服务地址 / objectKey）必须明确报错，不能静默跳过；
//   3. 只有 2xx/206 算成功，其余状态与网络异常都抛错（调用方据此记失败）。

import assert from "node:assert/strict";
import test from "node:test";

import {
  buildGetObjectUrl,
  maskComponentUrl,
  openComponentDownload,
  resolveComponentAddress,
  resolveComponentConfigFromEnv,
} from "./component-download.mjs";

const DOWNLOAD_BASE = "http://172.21.143.82:9080/management/api/v1/download";
const OBJECT_KEY = "u-1001/sess-20260913-001/file-1";

test("buildGetObjectUrl 把 source / objectKey / fileName 放进 query", () => {
  const url = new URL(buildGetObjectUrl(DOWNLOAD_BASE, { source: "plugin", objectKey: OBJECT_KEY, fileName: "libreoffice.7z" }));
  assert.equal(url.pathname, "/management/api/v1/download/getobject");
  assert.equal(url.searchParams.get("source"), "plugin");
  assert.equal(url.searchParams.get("objectKey"), OBJECT_KEY);
  assert.equal(url.searchParams.get("fileName"), "libreoffice.7z");
});

test("buildGetObjectUrl 允许省略 fileName", () => {
  const url = new URL(buildGetObjectUrl(DOWNLOAD_BASE, { source: "plugin", objectKey: OBJECT_KEY }));
  assert.equal(url.searchParams.has("fileName"), false);
});

test("maskComponentUrl 去掉 query，日志里不留对象路径与参数", () => {
  const masked = maskComponentUrl(`${DOWNLOAD_BASE}/getobject?source=plugin&objectKey=${encodeURIComponent(OBJECT_KEY)}`);
  assert.equal(masked, `${DOWNLOAD_BASE}/getobject?<已隐藏>`);
  assert.equal(maskComponentUrl(""), "(empty)");
});

test("resolveComponentConfigFromEnv 读逐平台 objectKey，source/fileName 用全局默认", () => {
  const env = { MW_LIBREOFFICE_COMPONENT_OBJECT_KEY_WIN32_X64: ` ${OBJECT_KEY} ` };
  const config = resolveComponentConfigFromEnv(
    { platform: "win32", arch: "x64", distro: null },
    { readEnv: (key) => env[key] },
  );
  assert.equal(config.objectKey, OBJECT_KEY);
  assert.equal(config.source, "plugin");
  assert.equal(config.fileName, "libreoffice.7z");
  assert.equal(config.objectKeyKey, "MW_LIBREOFFICE_COMPONENT_OBJECT_KEY_WIN32_X64");
});

test("resolveComponentConfigFromEnv 允许全局覆盖 source / fileName", () => {
  const env = {
    MW_LIBREOFFICE_COMPONENT_SOURCE: "desktop",
    MW_LIBREOFFICE_COMPONENT_FILE_NAME: "lo.7z",
  };
  const config = resolveComponentConfigFromEnv(
    { platform: "darwin", arch: "arm64", distro: null },
    { readEnv: (key) => env[key] },
  );
  assert.equal(config.source, "desktop");
  assert.equal(config.fileName, "lo.7z");
  assert.equal(config.objectKey, "");
});

test("resolveComponentAddress 只透出 objectKey 三元组，不再有 url", async () => {
  const env = { MW_LIBREOFFICE_COMPONENT_OBJECT_KEY_DARWIN_ARM64: OBJECT_KEY };
  const resolved = await resolveComponentAddress(
    { platform: "darwin", arch: "arm64", distro: null },
    { readEnv: (key) => env[key] },
  );
  assert.equal(resolved.objectKey, OBJECT_KEY);
  assert.equal(resolved.source, "plugin");
  assert.equal(resolved.fileName, "libreoffice.7z");
  assert.equal("url" in resolved, false);
});

test("openComponentDownload：缺服务地址 → 抛错", async () => {
  await assert.rejects(
    openComponentDownload({ objectKey: OBJECT_KEY, fetchImpl: async () => new Response(""), downloadBaseUrl: null }),
    /未配置文件下载服务地址/,
  );
});

test("openComponentDownload：缺 objectKey → 抛错", async () => {
  await assert.rejects(
    openComponentDownload({ objectKey: "", fetchImpl: async () => new Response(""), downloadBaseUrl: DOWNLOAD_BASE }),
    /未配置本平台组件对象路径/,
  );
});

test("openComponentDownload：200 原样返回响应，地址是 getobject", async () => {
  const calls = [];
  const result = await openComponentDownload({
    objectKey: OBJECT_KEY,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response("payload", { status: 200 });
    },
    downloadBaseUrl: DOWNLOAD_BASE,
  });
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.pathname, "/management/api/v1/download/getobject");
  assert.equal(url.searchParams.get("objectKey"), OBJECT_KEY);
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.headers.Range, undefined);
  assert.equal(result.response.status, 200);
  assert.equal(result.url, calls[0].url);
});

test("openComponentDownload：206 视为成功，断点续传带 Range 头", async () => {
  /** @type {{ headers?: Record<string, string> } | undefined} */
  let seen;
  const result = await openComponentDownload({
    objectKey: OBJECT_KEY,
    fetchImpl: async (_url, init) => {
      seen = init;
      return new Response("tail", { status: 206 });
    },
    rangeFrom: 1024,
    downloadBaseUrl: DOWNLOAD_BASE,
  });
  assert.equal(seen?.headers?.Range, "bytes=1024-");
  assert.equal(result.response.status, 206);
});

test("openComponentDownload：404/500 → 抛 HTTP 状态，不再尝试其它通道", async () => {
  for (const status of [404, 500]) {
    let calls = 0;
    await assert.rejects(
      openComponentDownload({
        objectKey: OBJECT_KEY,
        fetchImpl: async () => {
          calls += 1;
          return new Response("", { status });
        },
        downloadBaseUrl: DOWNLOAD_BASE,
      }),
      new RegExp(`HTTP ${status}`),
    );
    assert.equal(calls, 1, `HTTP ${status} 只应请求一次`);
  }
});

test("openComponentDownload：网络异常原样抛出（不再回退）", async () => {
  const boom = new Error("fetch failed");
  await assert.rejects(
    openComponentDownload({
      objectKey: OBJECT_KEY,
      fetchImpl: async () => {
        throw boom;
      },
      downloadBaseUrl: DOWNLOAD_BASE,
    }),
    /fetch failed/,
  );
});

test("openComponentDownload：带过期参数的地址不再做过期判断，只按 objectKey 请求", async () => {
  const calls = [];
  await openComponentDownload({
    objectKey: `${OBJECT_KEY}?X-Amz-Expires=1`,
    fetchImpl: async (url) => {
      calls.push(url);
      return new Response("", { status: 200 });
    },
    downloadBaseUrl: DOWNLOAD_BASE,
  });
  assert.equal(calls.length, 1);
  // objectKey 原样进 query（编码后），不会被当成 URL 去解析过期时间
  assert.equal(new URL(calls[0]).searchParams.get("objectKey"), `${OBJECT_KEY}?X-Amz-Expires=1`);
});
