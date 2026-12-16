// cloud-client.mjs：更新云客户端的纯函数测试。
//
// 全部用注入的 fetchImpl 桩验证（不 mock 全局 fetch）：
//   - checkUpdate 的 URL / 请求体（requester 字段） / 协议响应返回
//   - normalizeManifest 的字段映射
//   - evaluateCheckResponse 的 no-update / invalid-manifest / version-not-newer /
//     download-throttled / shouldUpdate 分支
//   - reportDownloadResult 的请求体与异常路径
//
// `updateApiBaseUrl` 的覆盖用例在 mobilework/endpoints.test.mjs（与既有端点一起测）。

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  checkUpdate,
  checkUpdatePrelogin,
  evaluateCheckResponse,
  normalizeManifest,
  reportDownloadResult,
} from "./cloud-client.mjs";

const BASE_URL = "http://gw.example.com/ota/management/api/v1/app";

/** 标准协议响应样本（与《软件升级接口 V1.0》契约一致；云端不返回 versionCode）。 */
const VALID_RESPONSE = {
  hasUpdate: true,
  canDownload: true,
  latestVersion: "MW-V1.0.2",
  downloadUrl: "https://download.yourdomain.com/ota/management/api/v1/app/download?userId=U10001",
  packageMd5: "d41d8cd98f00b204e9800998ecf8427e",
  packageSize: 838860800,
  updateDesc: "1. 修复已知问题\n2. 优化性能",
  id: 8801,
};

/** 当前安装版本（版本高低按 productVersion 命名规则比较）。 */
const CURRENT_VERSION = "MW-V1.0.1";

/** 标准 requester 样本（最新云端协议请求体字段）。 */
const VALID_REQUESTER = {
  userId: "U10001",
  deviceId: "DEV-ABC-123",
  appType: "pc_client",
  osPlatform: "macOS",
  osArch: "arm64",
  osVersion: "15.6.0",
  packageType: "dmg",
  currentVersion: CURRENT_VERSION,
};

/** 构造一个可用的 fetch 响应桩（够 postJson 用即可，不依赖全局 Response）。 */
function jsonResponse(body, { ok = true, status = 200, statusText = "OK" } = {}) {
  return {
    ok,
    status,
    statusText,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

/** 记录每次调用的 fetch 桩，respond 决定返回什么。 */
function recordFetchImpl(respond) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const call = { url, options };
    calls.push(call);
    return respond(call);
  };
  return { fetchImpl, calls };
}

describe("checkUpdate", () => {
  it("POST {baseUrl}/check-update，请求体为 requester 字段，返回协议响应", async () => {
    const { fetchImpl, calls } = recordFetchImpl(() => jsonResponse(VALID_RESPONSE));
    const manifest = await checkUpdate({ baseUrl: BASE_URL, fetchImpl, requester: VALID_REQUESTER });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `${BASE_URL}/check-update`);
    assert.equal(calls[0].options.method, "POST");
    assert.deepEqual(JSON.parse(calls[0].options.body), VALID_REQUESTER);
    assert.equal(calls[0].options.headers["content-type"], "application/json");
    assert.deepEqual(manifest, VALID_RESPONSE);
  });

  it("signal 透传给 fetch 桩", async () => {
    const controller = new AbortController();
    const { fetchImpl, calls } = recordFetchImpl(() => jsonResponse(VALID_RESPONSE));
    await checkUpdate({ baseUrl: BASE_URL, fetchImpl, requester: VALID_REQUESTER, signal: controller.signal });
    assert.equal(calls[0].options.signal, controller.signal);
  });

  it("非 2xx 抛错，消息带状态码与地址（HTTP 错误 ≠ 无更新）", async () => {
    const { fetchImpl } = recordFetchImpl(() =>
      jsonResponse({ error: "internal" }, { ok: false, status: 500, statusText: "Internal Server Error" }));
    await assert.rejects(
      checkUpdate({ baseUrl: BASE_URL, fetchImpl, requester: VALID_REQUESTER }),
      /update check failed: HTTP 500 Internal Server Error for http:\/\/gw\.example\.com\/ota\/management\/api\/v1\/app\/check-update/,
    );
  });

  it("网络错误抛清晰消息，不吞掉", async () => {
    const { fetchImpl } = recordFetchImpl(() => {
      throw new Error("ECONNREFUSED");
    });
    await assert.rejects(
      checkUpdate({ baseUrl: BASE_URL, fetchImpl, requester: VALID_REQUESTER }),
      /update check failed: cannot reach http:\/\/gw\.example\.com\/ota\/management\/api\/v1\/app\/check-update \(ECONNREFUSED\)/,
    );
  });

  it("响应体不是合法 JSON 时抛错", async () => {
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => {
        throw new SyntaxError("Unexpected token <");
      },
      text: async () => "<html>",
    });
    await assert.rejects(
      checkUpdate({ baseUrl: BASE_URL, fetchImpl, requester: VALID_REQUESTER }),
      /update check failed: response from .* is not valid JSON/,
    );
  });
});

describe("checkUpdatePrelogin", () => {
  it("POST 完整 url（getdownurl），请求体含 versionName+平台字段，不含 userId/currentVersion", async () => {
    const { fetchImpl, calls } = recordFetchImpl(() => jsonResponse(VALID_RESPONSE));
    const url = "http://gw.example.com/ota/management/api/v1/webversion/client/getdownurl";
    await checkUpdatePrelogin({
      url,
      fetchImpl,
      requester: VALID_REQUESTER,
      versionName: "MW-V1.0.3",
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, url, "url 由调用方组装，本模块原样使用");
    const body = JSON.parse(calls[0].options.body);
    assert.deepEqual(body, {
      versionName: "MW-V1.0.3",
      osPlatform: "macOS",
      osArch: "arm64",
      packageType: "dmg",
      deviceId: "DEV-ABC-123",
      appType: "pc_client",
      osVersion: "15.6.0",
    });
    assert.ok(!("userId" in body), "登录前无登录态，userId 由服务端生成下发，请求不得携带");
    assert.ok(!("currentVersion" in body), "getdownurl 按指定 versionName 精确取包，不需要当前版本");
  });
});

describe("normalizeManifest", () => {
  it("把协议字段映射为内部 manifest（latestVersion→version / updateDesc→releaseNote / isForceUpdate→force / releaseType→betaOnly / updateDate→updateDate / id→id）", () => {
    assert.deepEqual(normalizeManifest(VALID_RESPONSE), {
      id: 8801,
      userId: null,
      version: "MW-V1.0.2",
      packageMd5: "d41d8cd98f00b204e9800998ecf8427e",
      packageSize: 838860800,
      downloadUrl: "https://download.yourdomain.com/ota/management/api/v1/app/download?userId=U10001",
      releaseNote: "1. 修复已知问题\n2. 优化性能",
      force: false,
      betaOnly: false,
      updateDate: null,
      message: null,
      retryAfter: 0,
    });
  });

  it("latestVersion 展示规范化：V1.0.2 / 1.0.2 → MW-V1.0.2，无法解析时原样保留", () => {
    for (const value of ["MW-V1.0.2", "V1.0.2", "1.0.2", "  V1.0.2  "]) {
      assert.equal(normalizeManifest({ ...VALID_RESPONSE, latestVersion: value }).version, "MW-V1.0.2");
    }
    assert.equal(normalizeManifest({ ...VALID_RESPONSE, latestVersion: "beta" }).version, "beta");
  });

  it("userId：getdownurl 下发时提取（download/report 回传用），缺省/空串/非字符串 → null", () => {
    assert.equal(normalizeManifest({ ...VALID_RESPONSE, userId: "client-anon-7f3a" }).userId, "client-anon-7f3a");
    assert.equal(normalizeManifest(VALID_RESPONSE).userId, null);
    assert.equal(normalizeManifest({ ...VALID_RESPONSE, userId: "" }).userId, null);
    assert.equal(normalizeManifest({ ...VALID_RESPONSE, userId: 123 }).userId, null);
  });

  it("id（升级记录 id）原样透传：数字/字符串都保留，缺省或非标量 → null", () => {
    assert.equal(normalizeManifest(VALID_RESPONSE).id, 8801);
    assert.equal(normalizeManifest({ ...VALID_RESPONSE, id: "REL-8801" }).id, "REL-8801");
    const { id: _id, ...withoutId } = VALID_RESPONSE;
    assert.equal(normalizeManifest(withoutId).id, null);
    assert.equal(normalizeManifest({ ...VALID_RESPONSE, id: null }).id, null);
    assert.equal(normalizeManifest({ ...VALID_RESPONSE, id: Number.NaN }).id, null);
    assert.equal(normalizeManifest({ ...VALID_RESPONSE, id: { record: 8801 } }).id, null);
  });

  it("id 缺失不阻断更新（旧服务端兼容：检查与下载照常，只影响上报回传）", () => {
    const { id: _id, ...withoutId } = VALID_RESPONSE;
    const result = evaluateCheckResponse(withoutId, CURRENT_VERSION);
    assert.equal(result.shouldUpdate, true);
    assert.equal(result.manifest.id, null);
  });

  it("isForceUpdate=true → force=true；缺省/非 true → force=false", () => {
    assert.equal(normalizeManifest({ ...VALID_RESPONSE, isForceUpdate: true }).force, true);
    assert.equal(normalizeManifest(VALID_RESPONSE).force, false);
    assert.equal(normalizeManifest({ ...VALID_RESPONSE, isForceUpdate: "true" }).force, false);
  });

  it("releaseType=1（内测专用发布）→ betaOnly=true；2/3（普通 / 内测和普通）/缺省/非数字 → false", () => {
    assert.equal(normalizeManifest({ ...VALID_RESPONSE, releaseType: 1 }).betaOnly, true);
    assert.equal(normalizeManifest({ ...VALID_RESPONSE, releaseType: 2 }).betaOnly, false);
    assert.equal(normalizeManifest({ ...VALID_RESPONSE, releaseType: 3 }).betaOnly, false);
    assert.equal(normalizeManifest(VALID_RESPONSE).betaOnly, false);
    assert.equal(normalizeManifest({ ...VALID_RESPONSE, releaseType: null }).betaOnly, false);
    assert.equal(normalizeManifest({ ...VALID_RESPONSE, releaseType: "1" }).betaOnly, false);
  });

  it("releaseType 缺省/未知取值不阻断更新（展示性可选字段，同 id）", () => {
    const { releaseType: _releaseType, ...withoutReleaseType } = VALID_RESPONSE;
    for (const response of [withoutReleaseType, { ...VALID_RESPONSE, releaseType: 9 }]) {
      const result = evaluateCheckResponse(response, CURRENT_VERSION);
      assert.equal(result.shouldUpdate, true);
      assert.equal(result.manifest.betaOnly, false);
    }
  });

  it("updateDate 存在 → 原样透传；缺省/非 string → null", () => {
    assert.equal(normalizeManifest({ ...VALID_RESPONSE, updateDate: "2026/11/04" }).updateDate, "2026/11/04");
    assert.equal(normalizeManifest(VALID_RESPONSE).updateDate, null);
    assert.equal(normalizeManifest({ ...VALID_RESPONSE, updateDate: 42 }).updateDate, null);
  });

  it("message/retryAfter 缺省时归一为 null / 0", () => {
    const manifest = normalizeManifest({ latestVersion: "v" });
    assert.equal(manifest.message, null);
    assert.equal(manifest.retryAfter, 0);
  });

  it("retryAfter 非数字时归一为 0", () => {
    assert.equal(normalizeManifest({ latestVersion: "v", retryAfter: "60" }).retryAfter, 0);
  });
});

describe("evaluateCheckResponse", () => {
  it("hasUpdate=false → no-update（其余字段不做校验）", () => {
    assert.deepEqual(evaluateCheckResponse({ hasUpdate: false }, CURRENT_VERSION), {
      shouldUpdate: false,
      reason: "no-update",
    });
    // 无更新时即使字段残缺也不报 invalid-manifest
    assert.deepEqual(
      evaluateCheckResponse({ hasUpdate: false, latestVersion: undefined, packageMd5: null }, CURRENT_VERSION),
      { shouldUpdate: false, reason: "no-update" },
    );
  });

  it("响应为 null/undefined → no-update", () => {
    assert.deepEqual(evaluateCheckResponse(null, CURRENT_VERSION), { shouldUpdate: false, reason: "no-update" });
    assert.deepEqual(evaluateCheckResponse(undefined, CURRENT_VERSION), { shouldUpdate: false, reason: "no-update" });
  });

  it("canDownload=false → download-throttled，附规范化 manifest（含 message/retryAfter）", () => {
    const throttled = {
      hasUpdate: true,
      canDownload: false,
      latestVersion: "MW-V1.0.1",
      message: "当前下载人数已满，请稍后再试",
      retryAfter: 60,
    };
    assert.deepEqual(evaluateCheckResponse(throttled, CURRENT_VERSION), {
      shouldUpdate: false,
      reason: "download-throttled",
      manifest: {
        id: null,
        userId: null,
        version: "MW-V1.0.1",
        packageMd5: null,
        packageSize: null,
        downloadUrl: null,
        releaseNote: "",
        force: false,
        betaOnly: false,
        updateDate: null,
        message: "当前下载人数已满，请稍后再试",
        retryAfter: 60,
      },
    });
  });

  it("canDownload=true 时字段缺失或类型错 → invalid-manifest", () => {
    const cases = [
      { ...VALID_RESPONSE, latestVersion: undefined },
      { ...VALID_RESPONSE, latestVersion: 123 },
      { ...VALID_RESPONSE, canDownload: "true" },
      { ...VALID_RESPONSE, packageMd5: null },
      { ...VALID_RESPONSE, packageSize: "1024" },
      { ...VALID_RESPONSE, packageSize: Number.POSITIVE_INFINITY },
      { ...VALID_RESPONSE, downloadUrl: "" },
      { ...VALID_RESPONSE, downloadUrl: 42 },
      { ...VALID_RESPONSE, updateDesc: undefined },
    ];
    for (const response of cases) {
      assert.deepEqual(evaluateCheckResponse(response, CURRENT_VERSION), {
        shouldUpdate: false,
        reason: "invalid-manifest",
      });
    }
  });

  it("latestVersion 等于/低于当前版本 → version-not-newer（不依赖服务端 versionCode）", () => {
    assert.deepEqual(
      evaluateCheckResponse({ ...VALID_RESPONSE, latestVersion: CURRENT_VERSION }, CURRENT_VERSION),
      { shouldUpdate: false, reason: "version-not-newer" },
    );
    assert.deepEqual(
      evaluateCheckResponse({ ...VALID_RESPONSE, latestVersion: "MW-V1.0.0" }, CURRENT_VERSION),
      { shouldUpdate: false, reason: "version-not-newer" },
    );
    // patch +1 视为更新
    assert.equal(
      evaluateCheckResponse(
        { ...VALID_RESPONSE, latestVersion: "MW-V1.0.2" },
        CURRENT_VERSION,
      ).shouldUpdate,
      true,
    );
  });

  it("latestVersion 或当前版本无法解析 → invalid-version（不能当有更新）", () => {
    for (const [latestVersion, current] of [
      ["2026-01-03", CURRENT_VERSION],
      ["MW-V1.0.2", "not-a-version"],
      ["MW-V1.0.2-0803", CURRENT_VERSION],
    ]) {
      assert.deepEqual(evaluateCheckResponse({ ...VALID_RESPONSE, latestVersion }, current), {
        shouldUpdate: false,
        reason: "invalid-version",
      });
    }
  });

  it("旧 JZA-MW 版本线不再参与比较 → invalid-version", () => {
    assert.deepEqual(
      evaluateCheckResponse(
        { ...VALID_RESPONSE, latestVersion: "JZA-MW-2026.02.01" },
        CURRENT_VERSION,
      ),
      { shouldUpdate: false, reason: "invalid-version" },
    );
    assert.deepEqual(
      evaluateCheckResponse({ ...VALID_RESPONSE, latestVersion: "MW-V1.0.2" }, "JZA-MW-2026.02.01"),
      { shouldUpdate: false, reason: "invalid-version" },
    );
  });

  it("全部字段合法且版本更新 → shouldUpdate，返回规范化 manifest", () => {
    const result = evaluateCheckResponse(VALID_RESPONSE, CURRENT_VERSION);
    assert.equal(result.shouldUpdate, true);
    assert.deepEqual(result.manifest, normalizeManifest(VALID_RESPONSE));
    assert.equal(result.reason, undefined);
  });

  it("updateDesc 允许空字符串（无发布说明也视为合法）", () => {
    const result = evaluateCheckResponse({ ...VALID_RESPONSE, updateDesc: "" }, CURRENT_VERSION);
    assert.equal(result.shouldUpdate, true);
  });
});

describe("reportDownloadResult", () => {
  it("POST {baseUrl}/download/report，请求体含 userId/deviceId/id/version，status 字面量直送", async () => {
    const { fetchImpl, calls } = recordFetchImpl(() => jsonResponse({ success: true }));
    const body = await reportDownloadResult({
      baseUrl: BASE_URL,
      fetchImpl,
      requester: VALID_REQUESTER,
      id: 8801,
      version: "MW-V1.0.2",
      status: "success",
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `${BASE_URL}/download/report`);
    assert.equal(calls[0].options.method, "POST");
    assert.deepEqual(JSON.parse(calls[0].options.body), {
      userId: "U10001",
      deviceId: "DEV-ABC-123",
      id: 8801,
      version: "MW-V1.0.2",
      status: "success",
    });
    assert.deepEqual(body, { success: true });
  });

  it("id 字符串原样上报；缺省（旧服务端不下发）按 null 上报，字段恒在", async () => {
    const { fetchImpl, calls } = recordFetchImpl(() => jsonResponse({ success: true }));
    await reportDownloadResult({
      baseUrl: BASE_URL,
      fetchImpl,
      requester: VALID_REQUESTER,
      id: "REL-8801",
      version: "MW-V1.0.2",
      status: "success",
    });
    assert.equal(JSON.parse(calls[0].options.body).id, "REL-8801");

    await reportDownloadResult({
      baseUrl: BASE_URL,
      fetchImpl,
      requester: VALID_REQUESTER,
      version: "MW-V1.0.2",
      status: "success",
    });
    const body = JSON.parse(calls[1].options.body);
    assert.ok("id" in body, "请求体恒含 id 字段");
    assert.equal(body.id, null);
  });

  it("status=fail 线格式字面量 fail", async () => {
    const { fetchImpl, calls } = recordFetchImpl(() => jsonResponse({ success: true }));
    await reportDownloadResult({
      baseUrl: BASE_URL,
      fetchImpl,
      requester: VALID_REQUESTER,
      id: 8801,
      version: "MW-V1.0.2",
      status: "fail",
    });
    assert.deepEqual(JSON.parse(calls[0].options.body), {
      userId: "U10001",
      deviceId: "DEV-ABC-123",
      id: 8801,
      version: "MW-V1.0.2",
      status: "fail",
    });
  });

  it("userId 显式覆盖 requester.userId（登录前强更回传 getdownurl 下发的 userId）", async () => {
    const { fetchImpl, calls } = recordFetchImpl(() => jsonResponse({ success: true }));
    await reportDownloadResult({
      baseUrl: BASE_URL,
      fetchImpl,
      requester: VALID_REQUESTER,
      id: 8801,
      userId: "client-anon-7f3a",
      version: "MW-V1.0.2",
      status: "success",
    });
    assert.equal(JSON.parse(calls[0].options.body).userId, "client-anon-7f3a");
  });

  it("status 不是 success/fail → 抛错，不发请求", async () => {
    for (const status of /** @type {any[]} */ (["ok", 1, null, undefined, ""])) {
      let called = false;
      const fetchImpl = async () => {
        called = true;
        return jsonResponse({ success: true });
      };
      await assert.rejects(
        reportDownloadResult({ baseUrl: BASE_URL, fetchImpl, requester: VALID_REQUESTER, version: "v1", status }),
        /download report failed: status must be "success" or "fail"/,
      );
      assert.equal(called, false, `status=${String(status)} 不应发出请求`);
    }
  });

  it("非 2xx 抛错", async () => {
    const { fetchImpl } = recordFetchImpl(() =>
      jsonResponse({ error: "bad" }, { ok: false, status: 400, statusText: "Bad Request" }));
    await assert.rejects(
      reportDownloadResult({ baseUrl: BASE_URL, fetchImpl, requester: VALID_REQUESTER, version: "v1", status: "success" }),
      /download report failed: HTTP 400 Bad Request for http:\/\/gw\.example\.com\/ota\/management\/api\/v1\/app\/download\/report/,
    );
  });

  it("网络错误抛清晰消息", async () => {
    const { fetchImpl } = recordFetchImpl(() => {
      throw new Error("socket hang up");
    });
    await assert.rejects(
      reportDownloadResult({ baseUrl: BASE_URL, fetchImpl, requester: VALID_REQUESTER, version: "v1", status: "success" }),
      /download report failed: cannot reach http:\/\/gw\.example\.com\/ota\/management\/api\/v1\/app\/download\/report \(socket hang up\)/,
    );
  });
});
