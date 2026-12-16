// coordinator.mjs：更新编排器的测试（全部依赖注入，无 electron）。
//
// 覆盖：check 全链路到 downloaded（下载完成上报 success）、无更新/版本不新/非法
// manifest/名额已满、强更发现即停(force-update-available，不写事务)与 apply:true
// 应用、下载失败（上报 fail）、MD5 校验失败重下一次（上报 fail）、下载前网络探测
// 失败（不上报）、已下载后重复检查跳过下载直接上报成功（already-downloaded，
// 安装包缺失/版本变化/MD5 变化时回落下载）、revealPackage（去安装）、resume（启动恢复）。

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  buildPackageFileName,
  createUpdateCoordinator,
  probeDownloadUrl,
} from "./coordinator.mjs";
import { buildVersionDirName } from "./recovery-paths.mjs";

function makeBuffer(size, seed = 0) {
  const buf = Buffer.alloc(size);
  for (let i = 0; i < size; i += 1) buf[i] = (i * 37 + seed * 13 + 11) % 256;
  return buf;
}
const md5Of = (buf) => createHash("md5").update(buf).digest("hex");

const IDENTITY = {
  appCode: "mobilework",
  productVersion: "MW-V1.0.2",
  versionCode: 7,
  platform: "linux",
  arch: "x64",
  packageType: "deb",
  env: "uat",
};

const REQUESTER = {
  userId: "U10001",
  deviceId: "DEV-ABC-123",
  appType: "pc_client",
  osPlatform: "Linux",
  osArch: "amd64",
  osVersion: "6.18.38",
  packageType: "deb",
  currentVersion: IDENTITY.productVersion,
};

const TARGET_VERSION = "MW-V1.0.3";

/** 历史版本样本:构造「过期版本目录」用(文件名形态与真实安装包一致)。 */
const STALE_VERSION = "MW-V1.0.0";
const STALE_PACKAGE_FILE = `MobileWork-${STALE_VERSION}-linux.deb`;

/** check-update 下发的升级记录 id（download/report 须原样回传）。 */
const RELEASE_ID = 8801;

/** check-update 响应样本（云端不返回 versionCode）。 */
function makeResponse(buffer, overrides = {}) {
  return {
    hasUpdate: true,
    canDownload: true,
    latestVersion: TARGET_VERSION,
    packageMd5: md5Of(buffer),
    packageSize: buffer.length,
    downloadUrl: "http://gw.example.com/ota/management/api/v1/app/download?userId=U10001",
    updateDesc: "test release",
    id: RELEASE_ID,
    ...overrides,
  };
}

/** 构造注入 fetch：按 URL 后缀路由到 /check-update、/download/report、下载(与 HEAD 探测)。 */
function makeFetch(buffer, response, { downloadStatus = 200, onReport = /** @type {(body: object) => void} */ (() => {}) } = {}) {
  return async (url, options = {}) => {
    const u = String(url);
    if (u.endsWith("/check-update")) {
      return new Response(JSON.stringify(response), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (u.endsWith("/download/report")) {
      onReport?.(options.body ? JSON.parse(options.body) : {});
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(buffer, { status: downloadStatus });
  };
}

async function makeCoordinator(overrides = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mw-coord-"));
  const buffer = makeBuffer(80_000, overrides.seed ?? 0);
  const response = makeResponse(buffer, overrides.response ?? {});
  const emits = [];
  const logs = [];
  const reports = [];
  const events = [];
  const fetchImpl = overrides.fetchImpl ?? makeFetch(buffer, response, {
    downloadStatus: overrides.downloadStatus ?? 200,
    onReport: (body) => {
      reports.push(body);
    },
  });
  const coordinator = createUpdateCoordinator({
    baseUrl: "http://gw.example.com/ota/management/api/v1/app",
    preloginCheckUrl:
      overrides.preloginCheckUrl !== undefined
        ? overrides.preloginCheckUrl
        : "http://gw.example.com/ota/management/api/v1/webversion/client/getdownurl",
    transactionPath: path.join(dir, "control", "update-transaction.json"),
    downloadDir: path.join(dir, "download"),
    assertTrustedRoot: overrides.assertTrustedRoot ?? (async () => {}),
    resolveIdentity: async () => IDENTITY,
    resolveRequester: async () => REQUESTER,
    fetchImpl,
    emit: (view) => emits.push(view),
    log: (m) => logs.push(m),
    emitEvent: (name, attributes) => events.push({ name, attributes }),
    sleep: overrides.sleep ?? (async () => {}),
    checkTimeoutMs: overrides.checkTimeoutMs,
    allowedDownloadHosts: overrides.allowedDownloadHosts ?? [],
    reveal: overrides.reveal,
    launch: overrides.launch,
  });
  return { dir, buffer, response, coordinator, emits, logs, reports, events };
}

describe("buildPackageFileName / probeDownloadUrl", () => {
  it("按平台推导安装包文件名（缺省 packageType 回落平台映射）", () => {
    assert.equal(buildPackageFileName({ productVersion: TARGET_VERSION, platform: "linux" }), `MobileWork-${TARGET_VERSION}-linux.deb`);
    assert.equal(buildPackageFileName({ productVersion: TARGET_VERSION, platform: "darwin" }), `MobileWork-${TARGET_VERSION}-darwin.dmg`);
    assert.equal(buildPackageFileName({ productVersion: TARGET_VERSION, platform: "win32" }), `MobileWork-${TARGET_VERSION}-win32.exe`);
    assert.equal(buildPackageFileName({ productVersion: TARGET_VERSION, platform: "freebsd" }), `MobileWork-${TARGET_VERSION}-freebsd.bin`);
  });

  it("linux 后缀跟随 packageType（deb/rpm/AppImage 三种包型）", () => {
    assert.equal(
      buildPackageFileName({ productVersion: TARGET_VERSION, platform: "linux", packageType: "rpm" }),
      `MobileWork-${TARGET_VERSION}-linux.rpm`,
    );
    assert.equal(
      buildPackageFileName({ productVersion: TARGET_VERSION, platform: "linux", packageType: "AppImage" }),
      `MobileWork-${TARGET_VERSION}-linux.AppImage`,
    );
  });

  it("探测:HTTP 响应(任意状态码)即可达，返回状态码与 content-type", async () => {
    const fetchImpl = async () => new Response("", { status: 405, headers: { "content-type": "text/html" } });
    assert.deepEqual(await probeDownloadUrl({ url: "http://x/download", fetchImpl }), {
      reachable: true,
      status: 405,
      contentType: "text/html",
    });
  });

  it("探测:redirect=manual，302 重定向本身即视为可达（不跟随跳转目标）", async () => {
    /** @type {{ redirect?: string } | null} */
    let init = null;
    const fetchImpl = async (_url, options) => {
      init = options;
      return new Response("", {
        status: 302,
        headers: { location: "http://nginxA_url/installer.exe", "content-type": "application/octet-stream" },
      });
    };
    const result = await probeDownloadUrl({ url: "http://x/download", fetchImpl });
    assert.deepEqual(result, { reachable: true, status: 302, contentType: "application/octet-stream" });
    assert.equal(init?.redirect, "manual");
  });

  it("探测:fetch 抛错(断网)不可达", async () => {
    const fetchImpl = async () => {
      throw new Error("ECONNREFUSED");
    };
    const result = await probeDownloadUrl({ url: "http://x/download", fetchImpl });
    assert.equal(result.reachable, false);
    assert.match(result.detail, /ECONNREFUSED/);
  });

  it("探测:HEAD 被服务端断连时用 GET Range 复核,响应头到达即视为可达", async () => {
    const seen = [];
    const fetchImpl = async (url, options = {}) => {
      seen.push(options.method);
      if (options.method === "HEAD") {
        const err = new TypeError("fetch failed");
        err.cause = new Error("socket hang up");
        throw err;
      }
      return new Response("", { status: 302, headers: { "content-type": "text/html" } });
    };
    const result = await probeDownloadUrl({ url: "http://x/download", fetchImpl });
    assert.deepEqual(result, { reachable: true, status: 302, contentType: "text/html", usedGetFallback: true });
    assert.deepEqual(seen, ["HEAD", "GET"]);
  });

  it("探测:HEAD 与 GET 复核都失败 → 不可达,detail 带底层 cause", async () => {
    const fetchImpl = async () => {
      const err = new TypeError("fetch failed");
      err.cause = Object.assign(new Error("connect ECONNREFUSED ::1:8080"), { code: "ECONNREFUSED" });
      throw err;
    };
    const result = await probeDownloadUrl({ url: "http://x/download", fetchImpl });
    assert.equal(result.reachable, false);
    assert.match(result.detail, /fetch failed \(cause: ECONNREFUSED connect ECONNREFUSED ::1:8080\)/);
  });
});

describe("createUpdateCoordinator.check", () => {
  it("全链路到 downloaded:事务落盘、安装包重命名、上报 success", async () => {
    const { dir, buffer, response, coordinator, emits, reports, events } = await makeCoordinator();
    const result = await coordinator.check();

    assert.deepEqual(result, { shouldUpdate: true, reason: "downloaded" });
    const view = coordinator.getState();
    assert.equal(view.state, "downloaded");
    assert.equal(view.targetProductVersion, TARGET_VERSION);
    assert.equal(view.currentProductVersion, IDENTITY.productVersion);
    assert.equal(view.packageFileName, `MobileWork-${TARGET_VERSION}-linux.deb`);
    assert.ok(view.packagePath?.endsWith(`MobileWork-${TARGET_VERSION}-linux.deb`));
    // 每个目标版本一个专属子目录（隔离不同安装包，.part 与最终包同目录），
    // 目录名是目标版本缩写。
    assert.equal(path.dirname(view.packagePath), path.join(dir, "download", buildVersionDirName(TARGET_VERSION)));

    const txn = JSON.parse(
      await readFile(path.join(dir, "control", "update-transaction.json"), "utf8"),
    );
    assert.equal(txn.state, "downloaded");
    assert.equal(txn.artifact.packageMd5, response.packageMd5);
    assert.equal(txn.artifact.expectedSize, buffer.length);
    assert.equal(txn.artifact.fileName, `MobileWork-${TARGET_VERSION}-linux.deb`);
    assert.equal(txn.downloadUrl.includes("?"), false, "downloadUrl 落盘应剥离 query");

    // 安装包最终文件名在下载目录中(而非 package.part)。
    await readFile(view.packagePath, "utf8");

    // 下载完成报告 success(新协议:version 目标版本字符串,status 线格式 "success",
    // id 为本轮 check-update 下发的升级记录 id)。
    assert.equal(reports.length, 1);
    assert.equal(reports[0].status, "success");
    assert.equal(reports[0].version, TARGET_VERSION);
    assert.equal(reports[0].id, RELEASE_ID);
    assert.equal(reports[0].userId, "U10001");
    assert.equal(reports[0].deviceId, "DEV-ABC-123");

    const states = emits.map((e) => e.state);
    assert.ok(states.includes("downloading"));
    assert.ok(states.includes("verifying"));
    assert.ok(states.includes("downloaded"));

    // 结果事件（Loki 可见）：发现更新、下载成功、上报成功各一条。
    const eventNames = events.map((event) => event.name);
    assert.ok(eventNames.includes("ota.update_available"));
    const updateAvailable = events.find((event) => event.name === "ota.update_available");
    assert.equal(updateAvailable.attributes["ota.target_version"], TARGET_VERSION);
    assert.equal(updateAvailable.attributes["ota.should_update"], true);
    const downloadResult = events.find((event) => event.name === "ota.download_result");
    assert.equal(downloadResult.attributes["ota.status"], "success");
    assert.equal(downloadResult.attributes["ota.target_version"], TARGET_VERSION);
    const report = events.find((event) => event.name === "ota.download_report");
    assert.equal(report.attributes["ota.status"], "success");
  });

  it("无更新(hasUpdate=false)→ 回到 idle,不上报", async () => {
    const { coordinator, reports } = await makeCoordinator({ response: { hasUpdate: false } });
    const result = await coordinator.check();
    assert.deepEqual(result, { shouldUpdate: false, reason: "no-update" });
    assert.equal(coordinator.getState().state, "idle");
    assert.equal(reports.length, 0);
  });

  it("服务端未下发 id（旧服务端兼容）:检查/下载照常，上报按 null 回传", async () => {
    const { dir, coordinator, reports } = await makeCoordinator({
      response: { id: undefined },
    });
    const result = await coordinator.check();
    assert.deepEqual(result, { shouldUpdate: true, reason: "downloaded" });

    assert.equal(reports.length, 1);
    assert.equal(reports[0].status, "success");
    assert.ok("id" in reports[0], "上报体恒含 id 字段");
    assert.equal(reports[0].id, null);
    await rm(dir, { recursive: true, force: true });
  });

  it("releaseType=1（内测专用发布）→ 视图与事务都带 betaOnly，完成提示据此标注内测版", async () => {
    const { dir, coordinator } = await makeCoordinator({ response: { releaseType: 1 } });
    const result = await coordinator.check();
    assert.deepEqual(result, { shouldUpdate: true, reason: "downloaded" });
    assert.equal(coordinator.getState().betaOnly, true);

    const txn = JSON.parse(
      await readFile(path.join(dir, "control", "update-transaction.json"), "utf8"),
    );
    assert.equal(txn.betaOnly, true, "内测标注随事务落盘（重启恢复完成提示文案用）");
    await rm(dir, { recursive: true, force: true });
  });

  it("releaseType 缺省或为 3（内测和普通）→ betaOnly=false，普通文案不标注内测版", async () => {
    for (const response of [{}, { releaseType: 3 }]) {
      const { dir, coordinator } = await makeCoordinator({ response });
      const result = await coordinator.check();
      assert.deepEqual(result, { shouldUpdate: true, reason: "downloaded" });
      assert.equal(coordinator.getState().betaOnly, false);
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("内测版发布 + 安装包已在本地：重复检查恢复 downloaded 视图，内测标注不丢", async () => {
    const first = await makeCoordinator({ response: { releaseType: 1 } });
    assert.equal((await first.coordinator.check()).reason, "downloaded");

    const second = await makeCoordinatorAt(first.dir, { response: { releaseType: 1 } });
    const result = await second.coordinator.check({ trigger: "manual" });
    assert.deepEqual(result, { shouldUpdate: true, reason: "already-downloaded" });
    assert.equal(second.coordinator.getState().betaOnly, true);
    await rm(first.dir, { recursive: true, force: true });
  });

  it("latestVersion 不新于当前版本 → version-not-newer", async () => {
    for (const latestVersion of [IDENTITY.productVersion, "MW-V1.0.0"]) {
      const { coordinator } = await makeCoordinator({ response: { latestVersion } });
      const result = await coordinator.check();
      assert.deepEqual(result, { shouldUpdate: false, reason: "version-not-newer" });
    }
  });

  it("latestVersion 无法解析 → invalid-version（不当成有更新）", async () => {
    // "2026.01.03" 属合法公众版 x.x.x（跨格式按需规映射比较），这里须用两种格式都非法的样本。
    const { coordinator } = await makeCoordinator({ response: { latestVersion: "2026-01-03" } });
    const result = await coordinator.check();
    assert.deepEqual(result, { shouldUpdate: false, reason: "invalid-version" });
  });

  it("公众版 latestVersion 与内网版当前版本跨格式比较（需规映射）", async () => {
    // 存量内网客户端收到公众版目标：当前 MW-V1.0.2 映射 V1.1.2，
    // 目标 V1.2.2 映射后更高 → 判有更新并走完整下载流程到 downloaded（修复后缀不参与映射）。
    const { coordinator } = await makeCoordinator({ response: { latestVersion: "V1.2.2" } });
    const result = await coordinator.check();
    assert.deepEqual(result, { shouldUpdate: true, reason: "downloaded" });
  });

  it("响应字段非法 → invalid-manifest", async () => {
    const { coordinator } = await makeCoordinator({
      response: { packageMd5: null },
    });
    const result = await coordinator.check();
    assert.deepEqual(result, { shouldUpdate: false, reason: "invalid-manifest" });
  });

  it("downloadUrl 主机不在允许集合 → 拒绝交付：只发 check-update，不探测/下载/上报、不写事务", async () => {
    const buffer = makeBuffer(80_000);
    const response = makeResponse(buffer, { downloadUrl: "http://evil.example.com/pkg.deb" });
    const requestedUrls = [];
    const reports = [];
    const made = await makeCoordinator({
      response,
      fetchImpl: async (url, options = {}) => {
        const u = String(url);
        requestedUrls.push(`${options?.method ?? "GET"} ${u}`);
        if (u.endsWith("/check-update")) {
          return new Response(JSON.stringify(response), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (u.endsWith("/download/report")) {
          if (options?.body) reports.push(JSON.parse(options.body));
          return new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        throw new Error(`unexpected request after policy rejection: ${u}`);
      },
    });
    const result = await made.coordinator.check({ trigger: "manual" });

    assert.deepEqual(result, { shouldUpdate: false, reason: "download-host-not-allowed" });
    assert.deepEqual(requestedUrls, [
      "POST http://gw.example.com/ota/management/api/v1/app/check-update",
    ]);
    assert.equal(reports.length, 0, "拒绝时不得上报（未占名额）");
    assert.equal(made.coordinator.getState().state, "idle");
    assert.equal(made.coordinator.getState().error?.failReason, "policy:download-host-not-allowed");
    assert.ok(
      made.logs.some((m) => m.includes("download url rejected (download-host-not-allowed)")),
      "拒绝要落日志（含目标主机与允许集合）",
    );
    assert.ok(
      made.events.some(
        (e) =>
          e.name === "ota.failure" &&
          e.attributes["ota.fail_reason"] === "policy:download-host-not-allowed",
      ),
      "拒绝要进遥测",
    );
    await assert.rejects(
      readFile(path.join(made.dir, "control", "update-transaction.json"), "utf8"),
      /ENOENT/,
      "拒绝发生在写事务之前",
    );
    await rm(made.dir, { recursive: true, force: true });
  });

  it("预设白名单放行跨主机 downloadUrl（同源之外只认白名单）", async () => {
    const made = await makeCoordinator({
      response: { downloadUrl: "http://mirror.example.com/download/pkg.deb" },
      allowedDownloadHosts: ["mirror.example.com"],
    });
    const result = await made.coordinator.check();

    assert.deepEqual(result, { shouldUpdate: true, reason: "downloaded" });
    assert.equal(made.reports.length, 1);
    assert.equal(made.reports[0].status, "success");
    await rm(made.dir, { recursive: true, force: true });
  });

  it("downloadUrl 不是绝对 http(s) 地址 → policy:invalid-download-url", async () => {
    const made = await makeCoordinator({ response: { downloadUrl: "not a url" } });
    const result = await made.coordinator.check();

    assert.deepEqual(result, { shouldUpdate: false, reason: "invalid-download-url" });
    assert.equal(made.coordinator.getState().error?.failReason, "policy:invalid-download-url");
    assert.equal(made.reports.length, 0);
    await rm(made.dir, { recursive: true, force: true });
  });

  it("登录前强更同样受下载主机白名单约束（getdownurl 响应里的 downloadUrl）", async () => {
    const made = await makeCoordinator({
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.endsWith("/client/getdownurl")) {
          return new Response(
            JSON.stringify(
              makeResponse(makeBuffer(80_000), {
                isForceUpdate: true,
                downloadUrl: "http://evil.example.com/pkg.deb",
              }),
            ),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        throw new Error(`unexpected request after policy rejection: ${u}`);
      },
    });
    made.coordinator.injectForceUpdate({
      versionName: TARGET_VERSION,
      updateDesc: "test release",
      publishTime: "2026-10-12T00:00:00Z",
    });

    const result = await made.coordinator.check({ apply: true });

    assert.deepEqual(result, { shouldUpdate: false, reason: "download-host-not-allowed" });
    assert.equal(made.coordinator.getState().error?.failReason, "policy:download-host-not-allowed");
    await rm(made.dir, { recursive: true, force: true });
  });

  it("latestVersion 不可解析 → invalid-version,不落盘、不上报", async () => {
    const { dir, coordinator, reports } = await makeCoordinator({ response: { latestVersion: "   " } });
    const result = await coordinator.check();

    assert.deepEqual(result, { shouldUpdate: false, reason: "invalid-version" });
    const view = coordinator.getState();
    assert.equal(view.state, "idle");
    assert.equal(view.error, null, "属于检查阶段拒绝，不是下载失败");
    await assert.rejects(stat(path.join(dir, "download")), /ENOENT/, "安装包根目录不应被创建");
    assert.equal(reports.length, 0);
  });

  it("名额已满(canDownload=false 且 retryAfter=0)→ download-throttled + message", async () => {
    const { coordinator } = await makeCoordinator({
      response: {
        hasUpdate: true,
        canDownload: false,
        latestVersion: TARGET_VERSION,
        message: "当前下载人数已满，请稍后再试",
        retryAfter: 0,
      },
    });
    const result = await coordinator.check();
    assert.deepEqual(result, {
      shouldUpdate: false,
      reason: "download-throttled",
      retryAfter: 0,
      message: "当前下载人数已满，请稍后再试",
    });
    assert.equal(coordinator.getState().state, "idle");
  });

  it("名额已满且 retryAfter>0 → 自动检查静默重试后仍满,回到 idle", async () => {
    const sleeps = [];
    const { coordinator } = await makeCoordinator({
      response: {
        hasUpdate: true,
        canDownload: false,
        latestVersion: TARGET_VERSION,
        message: "当前下载人数已满，请稍后再试",
        retryAfter: 60,
      },
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    const result = await coordinator.check({ trigger: "auto" });
    assert.equal(result.shouldUpdate, false);
    assert.equal(result.reason, "download-throttled");
    assert.equal(result.retryAfter, 60);
    // 静默重试 MAX_THROTTLE_RETRIES-1 次,每次等 retryAfter 秒。
    assert.deepEqual(sleeps, [60_000, 60_000]);
    assert.equal(coordinator.getState().state, "idle");
  });

  it("名额已满 + 手动检查 → 不静默重试立即返回(用户在等反馈)", async () => {
    const sleeps = [];
    const { coordinator } = await makeCoordinator({
      response: {
        hasUpdate: true,
        canDownload: false,
        latestVersion: TARGET_VERSION,
        message: "当前下载人数已满，请稍后再试",
        retryAfter: 60,
      },
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    const result = await coordinator.check({ trigger: "manual" });
    assert.deepEqual(result, {
      shouldUpdate: false,
      reason: "download-throttled",
      retryAfter: 60,
      message: "当前下载人数已满，请稍后再试",
    });
    assert.deepEqual(sleeps, []);
    assert.equal(coordinator.getState().state, "idle");
  });

  it("下载进行中重复 check → already-in-progress,不污染在途状态", async () => {
    const made = await makeCoordinator();
    /** @type {(value: unknown) => void} */
    let releaseDownload;
    const gate = new Promise((resolve) => {
      releaseDownload = resolve;
    });    const base = makeFetch(made.buffer, made.response);
    /** @type {(url: string | URL, options?: object) => Promise<Response>} */
    const gatedFetch = async (url, options) => {
      const u = String(url);
      if (!u.endsWith("/check-update") && !u.endsWith("/download/report")) {
        await gate; // 挂起 HEAD 探测与 GET 下载,让首次 check 停在 downloading
      }
      return base(url, options);
    };
    // 用同一事务目录重建一个带闸门 fetch 的协调器。
    const coordinator = createUpdateCoordinator({
      baseUrl: "http://gw.example.com/ota/management/api/v1/app",
      transactionPath: path.join(made.dir, "control", "update-transaction.json"),
      downloadDir: path.join(made.dir, "download"),
      resolveIdentity: async () => IDENTITY,
      resolveRequester: async () => REQUESTER,
      fetchImpl: gatedFetch,
      emit: () => {},
      log: () => {},
    });

    const first = coordinator.check({ trigger: "manual" });
    const tick = () => new Promise((resolve) => setTimeout(resolve, 1));
    while (coordinator.getState().state !== "downloading") await tick();

    const second = await coordinator.check({ trigger: "manual" });
    assert.deepEqual(second, { shouldUpdate: true, reason: "already-in-progress" });
    assert.equal(coordinator.getState().state, "downloading");

    releaseDownload();
    assert.deepEqual(await first, { shouldUpdate: true, reason: "downloaded" });
    assert.equal(coordinator.getState().state, "downloaded");
    await rm(made.dir, { recursive: true, force: true });
  });

  it("下载失败(HTTP 500)→ failed 且上报下载完成 fail", async () => {
    const { coordinator, reports, events } = await makeCoordinator({ downloadStatus: 500 });
    const result = await coordinator.check();
    assert.deepEqual(result, { shouldUpdate: true, reason: "download-failed" });
    assert.equal(coordinator.getState().state, "failed");
    assert.equal(coordinator.getState().error.failReason, "download:download-failed");
    assert.equal(reports.length, 1);
    assert.equal(reports[0].status, "fail");
    assert.equal(reports[0].id, RELEASE_ID);

    // 失败事件带 stage/failReason；上报失败事件也可见。
    const failure = events.find((event) => event.name === "ota.failure");
    assert.equal(failure.attributes["ota.stage"], "download");
    assert.equal(failure.attributes["ota.fail_reason"], "download:download-failed");
    // 上报本身成功（HTTP 200），但上报内容是 status=fail。
    const reportEvent = events.find((event) => event.name === "ota.download_report");
    assert.equal(reportEvent.attributes["ota.status"], "success");
    assert.equal(reportEvent.attributes["ota.report_status"], "fail");
  });

  it("新一轮 check 开始时清空上一轮错误(重试失败 toast 可再次弹出)", async () => {
    const { dir, coordinator: first } = await makeCoordinator({ downloadStatus: 500 });
    await first.check();
    assert.equal(first.getState().error.failReason, "download:download-failed");

    // 同一事务目录下重试(成功):error 在 check 开始即被清空,下载完成后保持 null。
    const second = await makeCoordinatorAt(dir);
    const result = await second.coordinator.check();
    assert.deepEqual(result, { shouldUpdate: true, reason: "downloaded" });
    assert.equal(second.coordinator.getState().state, "downloaded");
    assert.equal(second.coordinator.getState().error, null);
    await rm(dir, { recursive: true, force: true });
  });

  it("校验失败(MD5 不符)→ 重下一次仍失败,上报 fail", async () => {
    const { coordinator, reports } = await makeCoordinator({
      response: { packageMd5: md5Of(makeBuffer(1, 99)) },
    });
    const result = await coordinator.check();
    assert.deepEqual(result, { shouldUpdate: true, reason: "verify-failed" });
    assert.equal(coordinator.getState().state, "failed");
    assert.equal(coordinator.getState().error.failReason, "verify:md5-mismatch");
    assert.equal(reports.length, 1);
    assert.equal(reports[0].status, "fail");
    assert.equal(reports[0].id, RELEASE_ID);
  });

  it("下载前网络探测失败(断网)→ network-unreachable,不发起下载、不上报", async () => {
    const { buffer, reports } = await makeCoordinator();
    const baseFetch = makeFetch(buffer, makeResponse(buffer), {
      onReport: (body) => {
        reports.push(body);
      },
    });
    const offlineFetch = async (url, options = {}) => {
      // 探测先 HEAD 后 GET 复核,断网模拟需两者都失败。
      if (options?.method === "HEAD" || options?.method === "GET") throw new Error("ECONNREFUSED");
      return baseFetch(url, options);
    };
    const { coordinator } = await makeCoordinator({ fetchImpl: offlineFetch });
    const result = await coordinator.check();
    assert.deepEqual(result, { shouldUpdate: true, reason: "network-unreachable" });
    assert.equal(coordinator.getState().state, "failed");
    assert.equal(coordinator.getState().error.failReason, "download:network-unreachable");
    assert.equal(reports.length, 0, "未发起下载不应上报");
  });

  it("check-update 请求超时(网关无响应)→ 按时返回 check-failed,不挂起", async () => {
    const hangingFetch = async (url, options = {}) => {
      const u = String(url);
      if (u.endsWith("/check-update")) {
        return new Promise((_, reject) => {
          options.signal?.addEventListener("abort", () => reject(new Error("aborted by timeout")));
        });
      }
      throw new Error(`unexpected url in hanging fetch: ${u}`);
    };
    const { coordinator } = await makeCoordinator({ fetchImpl: hangingFetch, checkTimeoutMs: 30 });
    const start = Date.now();
    const result = await coordinator.check();
    const elapsed = Date.now() - start;
    assert.deepEqual(result, { shouldUpdate: false, reason: "check-failed" });
    assert.equal(coordinator.getState().state, "idle");
    assert.ok(elapsed < 2_000, `应按时返回而非挂起，实际 ${elapsed}ms`);
  });

  it("check 失败 → 写 view.error 供设置页内联提示(自动/手动共用)", async () => {
    const rejectingFetch = async (url) => {
      const u = String(url);
      if (u.endsWith("/check-update")) throw new Error("ECONNREFUSED");
      throw new Error(`unexpected url in rejecting fetch: ${u}`);
    };
    const { coordinator } = await makeCoordinator({ fetchImpl: rejectingFetch });
    const result = await coordinator.check();
    assert.deepEqual(result, { shouldUpdate: false, reason: "check-failed" });
    assert.equal(coordinator.getState().state, "idle");
    assert.equal(coordinator.getState().error.failReason, "check:request-failed");
  });

  it("checkSource 记录触发来源:auto / manual / 缺省回落 manual", async () => {
    const { coordinator } = await makeCoordinator({ response: { hasUpdate: false } });

    await coordinator.check({ trigger: "auto" });
    assert.equal(coordinator.getState().checkSource, "auto");

    await coordinator.check({ trigger: "manual" });
    assert.equal(coordinator.getState().checkSource, "manual");

    // IPC 手动链路不带参数 → manual。
    await coordinator.check();
    assert.equal(coordinator.getState().checkSource, "manual");
  });

  it("强制更新(isForceUpdate=true)+apply:true → 全链路下载至 downloaded 且 view.force=true", async () => {
    const { coordinator } = await makeCoordinator({ response: { isForceUpdate: true } });
    const result = await coordinator.check({ apply: true });
    assert.equal(result.reason, "downloaded");
    assert.equal(coordinator.getState().force, true);
  });

  it("强更发现即停：check 不带 apply → force-update-available，视图保留元数据且不写事务", async () => {
    const { dir, coordinator } = await makeCoordinator({ response: { isForceUpdate: true } });
    const result = await coordinator.check();
    assert.equal(result.shouldUpdate, false);
    assert.equal(result.reason, "force-update-available");
    const view = coordinator.getState();
    assert.equal(view.state, "idle");
    assert.equal(view.force, true);
    assert.equal(view.targetProductVersion, TARGET_VERSION);
    assert.equal(view.releaseNote, "test release");
    // 中间态不持久化：重启后由 boot ready 自动检查重放再次发现强更。
    await assert.rejects(
      readFile(path.join(dir, "control", "update-transaction.json"), "utf8"),
      /ENOENT/,
    );
    await rm(dir, { recursive: true, force: true });
  });

  it("强更弹窗确认下载：先发现即停，再 check({apply:true}) 走完整链路", async () => {
    const { dir, coordinator } = await makeCoordinator({ response: { isForceUpdate: true } });
    const first = await coordinator.check();
    assert.equal(first.reason, "force-update-available");
    const second = await coordinator.check({ apply: true });
    assert.equal(second.reason, "downloaded");
    assert.equal(coordinator.getState().state, "downloaded");
    await rm(dir, { recursive: true, force: true });
  });

  it("强更待确认期间遇名额已满(download-throttled)：view.force 保留，弹窗不闪断", async () => {
    const buffer = makeBuffer(80_000, 3);
    let calls = 0;
    const made = await makeCoordinator({
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.endsWith("/check-update")) {
          calls += 1;
          const body =
            calls === 1
              ? makeResponse(buffer, { isForceUpdate: true })
              : makeResponse(buffer, { hasUpdate: true, canDownload: false, retryAfter: 1, message: "名额已满" });
          return new Response(JSON.stringify(body), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (u.endsWith("/download/report")) {
          return new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(buffer, { status: 200 });
      },
    });
    const first = await made.coordinator.check();
    assert.equal(first.reason, "force-update-available");
    const second = await made.coordinator.check();
    assert.equal(second.reason, "download-throttled");
    const view = made.coordinator.getState();
    assert.equal(view.state, "idle");
    assert.equal(view.force, true);
    await rm(made.dir, { recursive: true, force: true });
  });

  it("服务端撤包(hasUpdate=false)：清残留强更/内测元数据，渲染层不再弹窗也不标注", async () => {
    const buffer = makeBuffer(80_000, 4);
    let calls = 0;
    const made = await makeCoordinator({
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.endsWith("/check-update")) {
          calls += 1;
          const body =
            calls === 1
              ? makeResponse(buffer, { isForceUpdate: true, releaseType: 1 })
              : makeResponse(buffer, { hasUpdate: false });
          return new Response(JSON.stringify(body), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (u.endsWith("/download/report")) {
          return new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(buffer, { status: 200 });
      },
    });
    const first = await made.coordinator.check();
    assert.equal(first.reason, "force-update-available");
    assert.equal(made.coordinator.getState().betaOnly, true, "发现即停阶段视图已带内测标注");
    const second = await made.coordinator.check();
    assert.equal(second.reason, "no-update");
    const view = made.coordinator.getState();
    assert.equal(view.force, false);
    assert.equal(view.betaOnly, false);
    assert.equal(view.targetProductVersion, null);
    assert.equal(view.releaseNote, null);
    await rm(made.dir, { recursive: true, force: true });
  });

  it("只保留最新一版:下载成功后清理历史版本目录,当前版本目录与事务目录保留", async () => {
    const { dir, coordinator } = await makeCoordinator();
    // 预置历史版本目录(此前多轮更新积累)与 downloadDir 下的 control 事务目录
    // (生产布局中 control 与版本目录同在安装包根下)。
    const staleDir = path.join(dir, "download", buildVersionDirName(STALE_VERSION));
    await mkdir(staleDir, { recursive: true });
    await writeFile(path.join(staleDir, STALE_PACKAGE_FILE), "old pkg");
    const controlDir = path.join(dir, "download", "control");
    await mkdir(controlDir, { recursive: true });
    await writeFile(path.join(controlDir, "update-transaction.json"), "{}");

    const result = await coordinator.check();
    assert.equal(result.reason, "downloaded");

    await assert.rejects(stat(staleDir), { code: "ENOENT" }, "历史版本目录应被清理");
    await readFile(path.join(controlDir, "update-transaction.json"), "utf8");
    await readFile(coordinator.getState().packagePath, "utf8");
    await rm(dir, { recursive: true, force: true });
  });

  it("只保留最新一版:重复检查命中 already-downloaded 时同样清理历史版本目录", async () => {
    const { dir, coordinator } = await makeCoordinator();
    assert.equal((await coordinator.check()).reason, "downloaded");
    const pkgPath = coordinator.getState().packagePath;
    // 预置历史版本目录,模拟从无清理逻辑的旧版本客户端升级而来的磁盘残留。
    const staleDir = path.join(dir, "download", buildVersionDirName(STALE_VERSION));
    await mkdir(staleDir, { recursive: true });
    await writeFile(path.join(staleDir, STALE_PACKAGE_FILE), "old pkg");

    const made = await makeCoordinatorAt(dir);
    await made.coordinator.resume();
    const result = await made.coordinator.check();
    assert.equal(result.reason, "already-downloaded");

    await assert.rejects(stat(staleDir), { code: "ENOENT" }, "历史版本目录应被清理");
    assert.equal(made.coordinator.getState().packagePath, pkgPath, "当前版本安装包不动");
    await rm(dir, { recursive: true, force: true });
  });

  it("下载失败时不清理:旧版本安装包保留(仍可能是有效的待安装版本)", async () => {
    const { dir, coordinator } = await makeCoordinator({ downloadStatus: 500 });
    const stalePkg = path.join(dir, "download", buildVersionDirName(STALE_VERSION), STALE_PACKAGE_FILE);
    await mkdir(path.dirname(stalePkg), { recursive: true });
    await writeFile(stalePkg, "old pkg");

    const result = await coordinator.check();
    assert.equal(result.reason, "download-failed");

    await readFile(stalePkg, "utf8");
    await rm(dir, { recursive: true, force: true });
  });

  it("安装包已下载时再次检查：仍调检查接口但不重新下载，直接上报成功", async () => {
    const { dir, buffer, response, coordinator } = await makeCoordinator();
    const first = await coordinator.check();
    assert.equal(first.reason, "downloaded");
    const pkgPath = coordinator.getState().packagePath;

    // 同一事务目录重建（模拟重启恢复后再点「检查更新」），fetch 记录请求路由。
    const reports = [];
    const urlCalls = [];
    const fetchImpl = async (url, options = {}) => {
      const u = String(url);
      if (u.endsWith("/check-update")) urlCalls.push("check-update");
      else if (u.endsWith("/download/report")) {
        urlCalls.push("report");
        reports.push(options.body ? JSON.parse(options.body) : {});
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      } else urlCalls.push("download");
      return makeFetch(buffer, response)(url, options);
    };
    const restarted = createUpdateCoordinator({
      baseUrl: "http://gw.example.com/ota/management/api/v1/app",
      transactionPath: path.join(dir, "control", "update-transaction.json"),
      downloadDir: path.join(dir, "download"),
      resolveIdentity: async () => IDENTITY,
      resolveRequester: async () => REQUESTER,
      fetchImpl,
      emit: () => {},
      log: () => {},
    });
    const view = await restarted.resume();
    assert.equal(view.state, "downloaded");

    const result = await restarted.check({ trigger: "manual" });
    assert.deepEqual(result, { shouldUpdate: true, reason: "already-downloaded" });
    const state = restarted.getState();
    assert.equal(state.state, "downloaded");
    assert.equal(state.packagePath, pkgPath);
    assert.ok(urlCalls.includes("check-update"), "应再次调用检查接口");
    assert.ok(!urlCalls.includes("download"), "不应触发下载/网络探测");
    assert.equal(reports.length, 1);
    assert.equal(reports[0].status, "success");
    assert.equal(reports[0].version, TARGET_VERSION);
    assert.equal(reports[0].id, RELEASE_ID, "重复检查的上报同样带本轮检查下发的 id");
    await rm(dir, { recursive: true, force: true });
  });

  it("事务记录 downloaded 但安装包文件已缺失：判定不存在，走下载流程", async () => {
    const { dir, coordinator } = await makeCoordinator();
    assert.equal((await coordinator.check()).reason, "downloaded");
    await rm(coordinator.getState().packagePath, { force: true });

    const made = await makeCoordinatorAt(dir);
    const result = await made.coordinator.check();
    assert.deepEqual(result, { shouldUpdate: true, reason: "downloaded" });
    // 重新下载产出新安装包文件。
    await readFile(made.coordinator.getState().packagePath, "utf8");
    await rm(dir, { recursive: true, force: true });
  });

  it("服务端下发新目标版本：旧安装包视为不存在，走下载流程", async () => {
    const { dir, coordinator } = await makeCoordinator();
    assert.equal((await coordinator.check()).reason, "downloaded");

    const buffer = makeBuffer(80_000, 5);
    const nextVersion = "MW-V1.0.4";
    const made = await makeCoordinatorAt(dir, {
      buffer,
      response: makeResponse(buffer, {
        latestVersion: nextVersion,
      }),
    });
    await made.coordinator.resume();
    const result = await made.coordinator.check();
    assert.deepEqual(result, { shouldUpdate: true, reason: "downloaded" });
    assert.equal(made.coordinator.getState().targetProductVersion, nextVersion);
    const txn = JSON.parse(
      await readFile(path.join(dir, "control", "update-transaction.json"), "utf8"),
    );
    assert.equal(txn.targetProductVersion, nextVersion);
    await rm(dir, { recursive: true, force: true });
  });

  it("同版本但 MD5 变化（服务端重传）：视为不存在，重新下载", async () => {
    const { dir, coordinator } = await makeCoordinator();
    assert.equal((await coordinator.check()).reason, "downloaded");

    const buffer = makeBuffer(80_000, 7); // 同版本号，内容不同 → md5 不同
    const made = await makeCoordinatorAt(dir, { buffer, response: makeResponse(buffer) });
    await made.coordinator.resume();
    const result = await made.coordinator.check();
    assert.deepEqual(result, { shouldUpdate: true, reason: "downloaded" });
    await rm(dir, { recursive: true, force: true });
  });

  it("强更已下载完成后再检查：跳过下载直接上报成功，视图保持 force=downloaded", async () => {
    const { dir, coordinator } = await makeCoordinator({ response: { isForceUpdate: true } });
    assert.equal((await coordinator.check({ apply: true })).reason, "downloaded");

    const made = await makeCoordinatorAt(dir, { response: { isForceUpdate: true } });
    await made.coordinator.resume();
    const result = await made.coordinator.check();
    assert.deepEqual(result, { shouldUpdate: true, reason: "already-downloaded" });
    const view = made.coordinator.getState();
    assert.equal(view.state, "downloaded");
    assert.equal(view.force, true);
    assert.equal(view.targetProductVersion, TARGET_VERSION);
    await rm(dir, { recursive: true, force: true });
  });

  it("登录前强更（injectForceUpdate 注入）：check({apply:true}) 改调 getdownurl，请求不带 userId，上报回传服务端下发的 userId/id", async () => {
    const requestedUrls = [];
    const getdownurlBodies = [];
    const reportBodies = [];
    const PRELOGIN_USER_ID = "client-anon-7f3a";
    const made = await makeCoordinator({
      fetchImpl: async (url, options = {}) => {
        const u = String(url);
        requestedUrls.push({ url: u, method: options?.method ?? "GET" });
        if (u.endsWith("/client/getdownurl")) {
          if (options?.body) getdownurlBodies.push(JSON.parse(options.body));
          // 服务端生成 userId 并经响应下发,与记录 id 一起供 download/report 回传。
          return new Response(
            JSON.stringify(makeResponse(made.buffer, { isForceUpdate: true, userId: PRELOGIN_USER_ID })),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (u.endsWith("/download/report")) {
          if (options?.body) reportBodies.push(JSON.parse(options.body));
          return new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        // OTA /check-update 一旦被命中就视为测试失败（用抛错暴露）。
        if (u.endsWith("/check-update")) {
          throw new Error(`unexpected OTA /check-update call: ${u}`);
        }
        return new Response(made.buffer, { status: 200 });
      },
    });
    // 模拟启动期 /notice/force-update/check 命中：直接注入视图 + 切 forceSource。
    made.coordinator.injectForceUpdate({
      versionName: TARGET_VERSION,
      updateDesc: "test release",
      publishTime: "2026-10-12T00:00:00Z",
    });
    made.coordinator.getState().forceSource = "pre-login";

    const beforeCount = requestedUrls.length;
    const result = await made.coordinator.check({ apply: true });
    assert.equal(result.reason, "downloaded");
    const newUrls = requestedUrls.slice(beforeCount).map((r) => r.url);
    assert.ok(
      newUrls.some((u) => u.endsWith("/client/getdownurl")),
      "apply=true 时应调登录前 getdownurl 接口",
    );
    // getdownurl 请求体:不含 userId(服务端生成),含强更目标 versionName。
    assert.equal(getdownurlBodies.length, 1);
    assert.ok(!("userId" in getdownurlBodies[0]), "登录前请求不得携带 userId");
    assert.equal(getdownurlBodies[0].versionName, TARGET_VERSION);
    // 请求日志必须与线上请求同一份事实:打 versionName,不打 requester 的
    // currentVersion/userId(此前日志错打 requester,与实际上行报文不符)。
    const preloginLog = made.logs.find((m) => m.includes("prelogin force update check"));
    assert.ok(preloginLog, "应有登录前强更请求日志");
    assert.ok(preloginLog.includes(`"versionName":"${TARGET_VERSION}"`), "日志应含 versionName");
    assert.ok(!preloginLog.includes("currentVersion"), "日志不得含 currentVersion");
    assert.ok(!preloginLog.includes("userId"), "日志不得含 userId");
    // 上报必须原样回传服务端下发的 userId 与记录 id,否则 404、队列位置不释放。
    assert.equal(reportBodies.length, 1);
    assert.equal(reportBodies[0].userId, PRELOGIN_USER_ID);
    assert.equal(reportBodies[0].id, RELEASE_ID);
    assert.equal(reportBodies[0].status, "success");
    assert.equal(made.coordinator.getState().forceSource, "pre-login");
    await rm(made.dir, { recursive: true, force: true });
  });

  it("injectForceUpdate 字段映射契约:仅认 versionName,出现 currentVersion/lastestVersion 等别名时记录 unknownKeys", async () => {
    const made = await makeCoordinator();
    // 调用方误把当前安装包版本当作强更目标传上来 —— 常见踩坑来源。
    made.coordinator.injectForceUpdate({
      versionName: TARGET_VERSION,
      updateDesc: "desc",
      publishTime: "2026-10-12T00:00:00Z",
      currentVersion: "MW-V1.0.9",
      latestVersion: "MW-V1.0.10",
    });
    const log = made.logs.find((m) => m.includes("injectForceUpdate"));
    assert.ok(log, "应有 injectForceUpdate 字段映射日志");
    assert.ok(log.includes("unknownKeys=currentVersion,latestVersion"), "应记录未知字段名");
    assert.ok(log.includes(`targetVersion=${TARGET_VERSION}`), "目标版本应取自 versionName");
    // 强制更新视图里 targetProductVersion 必须等于 versionName,而非别名 currentVersion。
    assert.equal(made.coordinator.getState().targetProductVersion, TARGET_VERSION);
    await rm(made.dir, { recursive: true, force: true });
  });

  it("injectForceUpdate 目标旧于当前版本 → 拒绝注入；目标更新 → 正常注入", async () => {
    const made = await makeCoordinator();
    await made.coordinator.resume();

    const injectedOld = made.coordinator.injectForceUpdate({
      versionName: "MW-V1.0.0",
      updateDesc: "old",
      publishTime: null,
    });
    assert.equal(injectedOld, false);
    assert.equal(made.coordinator.getState().force, false);
    assert.ok(made.logs.some((m) => m.includes("injectForceUpdate ignored")));

    const injectedNew = made.coordinator.injectForceUpdate({
      versionName: "MW-V1.0.9",
      updateDesc: "new",
      publishTime: null,
    });
    assert.equal(injectedNew, true);
    assert.equal(made.coordinator.getState().force, true);
    assert.equal(made.coordinator.getState().targetProductVersion, "MW-V1.0.9");
    await rm(made.dir, { recursive: true, force: true });
  });

  it("injectForceUpdate 缺 versionName 时 targetProductVersion 置 null,getdownurl 路由不再发请求", async () => {
    let getdownurlCalled = 0;
    const made = await makeCoordinator({
      fetchImpl: async (url, options = {}) => {
        if (String(url).endsWith("/client/getdownurl")) {
          getdownurlCalled += 1;
          return new Response(JSON.stringify(makeResponse(made.buffer, { isForceUpdate: true })), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (String(url).endsWith("/download/report")) {
          return new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (String(url).endsWith("/check-update")) {
          return new Response(JSON.stringify(makeResponse(made.buffer)), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(made.buffer, { status: 200 });
      },
    });
    made.coordinator.injectForceUpdate({ updateDesc: "no version" });
    made.coordinator.getState().forceSource = "pre-login";
    const result = await made.coordinator.check({ apply: true });
    assert.equal(result.shouldUpdate, false);
    assert.equal(result.reason, "check-failed");
    assert.equal(getdownurlCalled, 0, "缺 versionName 时不应触发 getdownurl 请求");
    await rm(made.dir, { recursive: true, force: true });
  });

  it("登录后强更（OTA isForceUpdate=true）：check({apply:true}) 仍走 OTA /check-update", async () => {
    const requestedUrls = [];
    const made = await makeCoordinator({
      fetchImpl: async (url, options = {}) => {
        const u = String(url);
        requestedUrls.push({ url: u, method: options?.method ?? "GET" });
        if (u.endsWith("/check-update")) {
          return new Response(
            JSON.stringify(makeResponse(made.buffer, { isForceUpdate: true })),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (u.endsWith("/download/report")) {
          return new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (u.endsWith("/client/getdownurl")) {
          throw new Error(`unexpected prelogin call: ${u}`);
        }
        return new Response(made.buffer, { status: 200 });
      },
    });
    const first = await made.coordinator.check();
    assert.equal(first.reason, "force-update-available");
    // 登录后强更：forceSource="post-login"，apply=true 走 OTA。
    assert.equal(made.coordinator.getState().forceSource, "post-login");
    const beforeApplyCount = requestedUrls.length;
    const second = await made.coordinator.check({ apply: true });
    assert.equal(second.reason, "downloaded");
    const newUrls = requestedUrls.slice(beforeApplyCount).map((r) => r.url);
    assert.ok(
      newUrls.some((u) => u.endsWith("/check-update") && !u.endsWith("/client/getdownurl")),
      "登录后强更 apply=true 仍应调 OTA /check-update",
    );
    assert.equal(made.coordinator.getState().forceSource, "post-login");
    await rm(made.dir, { recursive: true, force: true });
  });

  it("preloginCheckUrl 未配置时登录前强更 apply=true → check-failed，不发起下载", async () => {
    const requestedUrls = [];
    const made = await makeCoordinator({
      preloginCheckUrl: "",
      fetchImpl: async (url, options = {}) => {
        const u = String(url);
        requestedUrls.push({ url: u, method: options?.method ?? "GET" });
        // 一旦走到 OTA /check-update 或 prelogin 任意接口都视为配置错误暴露。
        if (u.endsWith("/check-update") || u.endsWith("/client/getdownurl")) {
          throw new Error(`unexpected check call when preloginCheckUrl unset: ${u}`);
        }
        if (u.endsWith("/download/report")) {
          return new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(made.buffer, { status: 200 });
      },
    });
    // 模拟启动期强更注入 + forceSource=pre-login。
    made.coordinator.injectForceUpdate({
      versionName: TARGET_VERSION,
      updateDesc: "test release",
      publishTime: "2026-10-12T00:00:00Z",
    });
    made.coordinator.getState().forceSource = "pre-login";

    const result = await made.coordinator.check({ apply: true });
    assert.deepEqual(result, { shouldUpdate: false, reason: "check-failed" });
    const view = made.coordinator.getState();
    assert.equal(view.state, "idle");
    assert.equal(view.error?.failReason, "check:request-failed");
    assert.match(view.error?.detail ?? "", /prelogin check url not configured/);
    // 不应发起任何 check/download/report 请求。
    assert.equal(
      requestedUrls.filter((r) => r.method === "POST" || r.method === "GET").length,
      0,
    );
    assert.equal(made.reports.length, 0);
    await rm(made.dir, { recursive: true, force: true });
  });

  it("登录前强更视图缺 targetProductVersion → check-failed，不发残缺 getdownurl 请求", async () => {
    const requestedUrls = [];
    const made = await makeCoordinator({
      fetchImpl: async (url, options = {}) => {
        const u = String(url);
        requestedUrls.push({ url: u, method: options?.method ?? "GET" });
        if (u.endsWith("/check-update") || u.endsWith("/client/getdownurl")) {
          throw new Error(`unexpected check call when versionName missing: ${u}`);
        }
        return new Response(made.buffer, { status: 200 });
      },
    });
    // 只切 forceSource，不 injectForceUpdate → targetProductVersion 为 null。
    made.coordinator.getState().forceSource = "pre-login";

    const result = await made.coordinator.check({ apply: true });
    assert.deepEqual(result, { shouldUpdate: false, reason: "check-failed" });
    const view = made.coordinator.getState();
    assert.equal(view.error?.failReason, "check:request-failed");
    assert.match(view.error?.detail ?? "", /prelogin target versionName missing/);
    assert.equal(requestedUrls.length, 0);
    await rm(made.dir, { recursive: true, force: true });
  });

  it("download/report 5xx 按 1s/2s/4s 退避重试，成功后不再重试", async () => {
    const sleeps = [];
    let reportAttempts = 0;
    const made = await makeCoordinator({
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      fetchImpl: async (url, options = {}) => {
        const u = String(url);
        if (u.endsWith("/check-update")) {
          return new Response(JSON.stringify(makeResponse(made.buffer)), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (u.endsWith("/download/report")) {
          reportAttempts += 1;
          // 前两次 5xx（可重试），第三次成功。
          if (reportAttempts < 3) {
            return new Response("gateway error", { status: 502, statusText: "Bad Gateway" });
          }
          return new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(made.buffer, { status: 200 });
      },
    });
    const result = await made.coordinator.check();
    assert.equal(result.reason, "downloaded");
    assert.equal(reportAttempts, 3, "5xx 重试至成功为止");
    assert.deepEqual(sleeps, [1000, 2000], "退避间隔 1s→2s，成功后不再睡");
    await rm(made.dir, { recursive: true, force: true });
  });

  it("download/report 4xx 是确定性失败：不重试，主流程照常完成", async () => {
    const sleeps = [];
    let reportAttempts = 0;
    const made = await makeCoordinator({
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      fetchImpl: async (url, options = {}) => {
        const u = String(url);
        if (u.endsWith("/check-update")) {
          return new Response(JSON.stringify(makeResponse(made.buffer)), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (u.endsWith("/download/report")) {
          reportAttempts += 1;
          return new Response("record not found", { status: 404, statusText: "Not Found" });
        }
        return new Response(made.buffer, { status: 200 });
      },
    });
    const result = await made.coordinator.check();
    assert.equal(result.reason, "downloaded");
    assert.equal(reportAttempts, 1, "4xx 不重试");
    assert.deepEqual(sleeps, []);
    await rm(made.dir, { recursive: true, force: true });
  });

  it("download/report 重试耗尽（网络持续不可达）仍放行主流程，只记日志", async () => {
    const sleeps = [];
    let reportAttempts = 0;
    const made = await makeCoordinator({
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      fetchImpl: async (url, options = {}) => {
        const u = String(url);
        if (u.endsWith("/check-update")) {
          return new Response(JSON.stringify(makeResponse(made.buffer)), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (u.endsWith("/download/report")) {
          reportAttempts += 1;
          throw new Error("socket hang up");
        }
        return new Response(made.buffer, { status: 200 });
      },
    });
    const result = await made.coordinator.check();
    assert.equal(result.reason, "downloaded", "上报失败不阻塞主流程");
    assert.equal(reportAttempts, 4, "1 次首发 + 3 次退避重试");
    assert.deepEqual(sleeps, [1000, 2000, 4000]);
    await rm(made.dir, { recursive: true, force: true });
  });
});

describe("createUpdateCoordinator.revealPackage", () => {
  it("下载完成后 reveal 打开安装包所在文件夹(传入最终路径)", async () => {
    let revealedPath = null;
    const { coordinator } = await makeCoordinator({
      reveal: async (filePath) => {
        revealedPath = filePath;
        return { ok: true };
      },
    });
    await coordinator.check();
    const result = await coordinator.revealPackage();
    assert.equal(result.ok, true);
    const view = coordinator.getState();
    assert.ok(view.packagePath?.endsWith(`MobileWork-${TARGET_VERSION}-linux.deb`));
    assert.equal(revealedPath, view.packagePath);
  });

  it("无已下载安装包 → ok=false", async () => {
    const { coordinator } = await makeCoordinator({ reveal: async () => ({ ok: true }) });
    const result = await coordinator.revealPackage();
    assert.equal(result.ok, false);
  });

  it("安装包文件缺失 → ok=false", async () => {
    const { dir, coordinator } = await makeCoordinator({ reveal: async () => ({ ok: true }) });
    await coordinator.check();
    const pkgPath = coordinator.getState().packagePath;
    await rm(pkgPath, { force: true });
    const result = await coordinator.revealPackage();
    assert.equal(result.ok, false);
    await rm(dir, { recursive: true, force: true });
  });
});

describe("createUpdateCoordinator.launchInstaller", () => {
  it("下载完成后登记启动安装包(传入与 revealPackage 同一份解析出的最终路径)", async () => {
    let launchedPath = null;
    const { coordinator } = await makeCoordinator({
      launch: (filePath) => {
        launchedPath = filePath;
        return { ok: true };
      },
    });
    await coordinator.check();
    const revealed = await coordinator.getState();
    const result = await coordinator.launchInstaller();
    assert.equal(result.ok, true);
    assert.ok(revealed.packagePath?.endsWith(`MobileWork-${TARGET_VERSION}-linux.deb`));
    assert.equal(launchedPath, revealed.packagePath);
  });

  it("无已下载安装包 → ok=false", async () => {
    const { coordinator } = await makeCoordinator({ launch: () => ({ ok: true }) });
    const result = await coordinator.launchInstaller();
    assert.equal(result.ok, false);
    assert.equal(result.detail, "no downloaded package");
  });

  it("安装包文件缺失 → ok=false（不把缺失路径交给系统启动）", async () => {
    const { dir, coordinator } = await makeCoordinator({ launch: () => ({ ok: true }) });
    await coordinator.check();
    await rm(coordinator.getState().packagePath, { force: true });
    const result = await coordinator.launchInstaller();
    assert.equal(result.ok, false);
    assert.match(result.detail, /package file missing/);
    await rm(dir, { recursive: true, force: true });
  });

  it("launch 未接线 → ok=false", async () => {
    const { coordinator } = await makeCoordinator({});
    await coordinator.check();
    const result = await coordinator.launchInstaller();
    assert.equal(result.ok, false);
    assert.equal(result.detail, "launch is not wired");
  });

  it("launch 抛错 → ok=false 并带上原因（不向上抛）", async () => {
    const { coordinator } = await makeCoordinator({
      launch: () => {
        throw new Error("relaunch exploded");
      },
    });
    await coordinator.check();
    const result = await coordinator.launchInstaller();
    assert.equal(result.ok, false);
    assert.equal(result.detail, "relaunch exploded");
  });
});

describe("createUpdateCoordinator.resume", () => {
  async function makeDownloaded(overrides = {}) {
    const made = await makeCoordinator(overrides);
    // 强更场景也要落到磁盘上的 downloaded 事务：显式 apply 跳过「发现即停」。
    const result = await made.coordinator.check({ apply: true });
    assert.equal(result.reason, "downloaded");
    return made;
  }

  it("resume 恢复 downloaded 不清理磁盘:重启恢复无新事实,历史版本目录留待下一轮下载成功时收敛", async () => {
    const { dir } = await makeDownloaded();
    const staleDir = path.join(dir, "download", buildVersionDirName(STALE_VERSION));
    await mkdir(staleDir, { recursive: true });
    await writeFile(path.join(staleDir, STALE_PACKAGE_FILE), "old pkg");

    const second = await makeCoordinatorAt(dir);
    const view = await second.coordinator.resume();
    assert.equal(view.state, "downloaded");
    await readFile(path.join(staleDir, STALE_PACKAGE_FILE), "utf8");
    await rm(dir, { recursive: true, force: true });
  });

  it("重启后恢复 downloaded(含 force/版本/更新日志)", async () => {
    const { dir } = await makeDownloaded({ response: { isForceUpdate: true } });

    const second = await makeCoordinatorAt(dir);
    const view = await second.coordinator.resume();
    assert.equal(view.state, "downloaded");
    assert.equal(view.targetProductVersion, TARGET_VERSION);
    assert.equal(view.force, true);
    assert.equal(view.releaseNote, "test release");
    assert.ok(view.packagePath?.endsWith(`MobileWork-${TARGET_VERSION}-linux.deb`));
    await rm(dir, { recursive: true, force: true });
  });

  it("重启后恢复 downloaded 仍带内测标注（betaOnly 随事务跨重启）", async () => {
    const { dir } = await makeDownloaded({ response: { releaseType: 1 } });

    const second = await makeCoordinatorAt(dir);
    const view = await second.coordinator.resume();
    assert.equal(view.state, "downloaded");
    assert.equal(view.betaOnly, true);
    await rm(dir, { recursive: true, force: true });
  });

  it("身份解析失败但存在 downloaded 事务 → 不崩溃,仍恢复 downloaded", async () => {
    const { dir } = await makeDownloaded();

    const made = await makeCoordinatorAt(dir, {
      resolveIdentity: async () => {
        throw new Error("build-info missing");
      },
    });
    const view = await made.coordinator.resume();
    assert.equal(view.state, "downloaded");
    await rm(dir, { recursive: true, force: true });
  });

  it("当前版本已高于目标版本(手动安装后重启)→ 清记录回 idle", async () => {
    const { dir } = await makeDownloaded();

    const made = await makeCoordinatorAt(dir, {
      identity: { ...IDENTITY, productVersion: "MW-V1.0.10" },
    });
    const view = await made.coordinator.resume();
    assert.equal(view.state, "idle");
    await assert.rejects(
      readFile(path.join(dir, "control", "update-transaction.json"), "utf8"),
      /ENOENT/,
    );
    await rm(dir, { recursive: true, force: true });
  });

  it("回归：当前 1.10、事务目标 1.8 → 清掉旧任务，不再提示安装低版本", async () => {
    // 先以旧版本（1.2）下载 1.8，模拟升级前遗留的已下载事务。
    const { dir } = await makeDownloaded({ response: { latestVersion: "MW-V1.0.8" } });
    // 用户此后通过其他途径升到 1.10，重启时不得再恢复 1.8。
    const made = await makeCoordinatorAt(dir, {
      identity: { ...IDENTITY, productVersion: "MW-V1.0.10" },
    });
    const view = await made.coordinator.resume();
    assert.equal(view.state, "idle");
    assert.equal(view.targetProductVersion, null);
    await assert.rejects(
      readFile(path.join(dir, "control", "update-transaction.json"), "utf8"),
      /ENOENT/,
    );
    await rm(dir, { recursive: true, force: true });
  });

  it("当前版本等于目标版本 → 清记录回 idle（版本号命名规则下不重复安装）", async () => {
    const { dir } = await makeDownloaded();

    const made = await makeCoordinatorAt(dir, {
      identity: { ...IDENTITY, productVersion: TARGET_VERSION },
    });
    const view = await made.coordinator.resume();
    assert.equal(view.state, "idle");
    await assert.rejects(
      readFile(path.join(dir, "control", "update-transaction.json"), "utf8"),
      /ENOENT/,
    );
    await rm(dir, { recursive: true, force: true });
  });

  it("记录为 downloaded 但安装包缺失 → 清记录回 idle", async () => {
    const { dir, coordinator } = await makeDownloaded();
    await rm(coordinator.getState().packagePath, { force: true });

    const made = await makeCoordinatorAt(dir);
    const view = await made.coordinator.resume();
    assert.equal(view.state, "idle");
    await assert.rejects(
      readFile(path.join(dir, "control", "update-transaction.json"), "utf8"),
      /ENOENT/,
    );
    await rm(dir, { recursive: true, force: true });
  });

  it("无记录 → idle", async () => {
    const { dir, coordinator } = await makeCoordinator();
    const view = await coordinator.resume();
    assert.equal(view.state, "idle");
    await rm(dir, { recursive: true, force: true });
  });
});

/** 在同一目录上重建 coordinator(模拟重启后重新接线)。 */
async function makeCoordinatorAt(dir, overrides = {}) {
  const buffer = overrides.buffer ?? makeBuffer(80_000);
  const response = makeResponse(buffer, overrides.response ?? {});
  const coordinator = createUpdateCoordinator({
    baseUrl: "http://gw.example.com/ota/management/api/v1/app",
    transactionPath: path.join(dir, "control", "update-transaction.json"),
    downloadDir: path.join(dir, "download"),
    resolveIdentity: overrides.resolveIdentity ?? (async () => overrides.identity ?? IDENTITY),
    resolveRequester: async () => REQUESTER,
    fetchImpl: makeFetch(buffer, response),
    emit: () => {},
    log: () => {},
    sleep: async () => {},
  });
  return { dir, coordinator };
}

describe("更新目录信任与失败收口", () => {
  const txnPath = (dir) => path.join(dir, "control", "update-transaction.json");
  const readTxn = async (dir) => JSON.parse(await readFile(txnPath(dir), "utf8"));
  const blockControlDir = async (dir) => {
    await rm(path.join(dir, "control"), { recursive: true, force: true });
    await writeFile(path.join(dir, "control"), "occupied");
  };
  const forceResponse = { isForceUpdate: true };

  it("目录不可信时不读事务：resume 停在 idle，已有记录不被信任", async () => {
    const made = await makeCoordinator({});
    await made.coordinator.check();
    const restarted = createUpdateCoordinator({
      baseUrl: "http://gw.example.com/ota/management/api/v1/app",
      transactionPath: txnPath(made.dir),
      downloadDir: path.join(made.dir, "download"),
      assertTrustedRoot: async () => {
        throw new Error("owned by another user");
      },
      resolveIdentity: async () => IDENTITY,
    });
    const view = await restarted.resume();
    assert.equal(view.state, "idle");
    assert.equal(view.packagePath, null);
    await rm(made.dir, { recursive: true, force: true });
  });

  it("首次写事务前目录不可信：不写事务、不上报，返回新原因，可重试", async () => {
    let trusted = false;
    const made = await makeCoordinator({
      assertTrustedRoot: async ({ create }) => {
        if (create && !trusted) throw new Error("owned by another user");
      },
    });
    const result = await made.coordinator.check();
    assert.deepEqual(result, { shouldUpdate: false, reason: "download-root-untrusted" });
    assert.equal(made.coordinator.getState().state, "idle");
    assert.equal(made.coordinator.getState().error?.failReason, "download:download-root-untrusted");
    assert.deepEqual(made.reports, []);
    await assert.rejects(readFile(txnPath(made.dir), "utf8"));
    trusted = true;
    assert.equal((await made.coordinator.check()).reason, "downloaded");
    await rm(made.dir, { recursive: true, force: true });
  });

  it("control 在写事务前被占用（ENOTDIR）：不卡死、不上报、可重试", async () => {
    const made = await makeCoordinator({});
    await blockControlDir(made.dir);
    const result = await made.coordinator.check();
    assert.deepEqual(result, { shouldUpdate: false, reason: "transaction-write-failed" });
    assert.equal(made.coordinator.getState().state, "idle");
    assert.deepEqual(made.reports, []);
    await rm(path.join(made.dir, "control"), { force: true });
    assert.equal((await made.coordinator.check()).reason, "downloaded");
    await rm(made.dir, { recursive: true, force: true });
  });

  it("写事务后磁盘写失败：下载失败分支不卡死，只上报一次失败", async () => {
    const fetchState = { calls: 0 };
    const made = await makeCoordinator({
      fetchImpl: async (url, options = {}) => {
        const u = String(url);
        if (u.endsWith("/check-update")) {
          return new Response(JSON.stringify(makeResponse(made.buffer)), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (u.endsWith("/download/report")) {
          made.reports.push(JSON.parse(options.body));
          return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
        }
        if ((options.method ?? "GET") === "HEAD") return new Response(null, { status: 200 });
        fetchState.calls += 1;
        await blockControlDir(made.dir);
        return new Response("", { status: 500 });
      },
    });
    const result = await made.coordinator.check();
    assert.equal(result.reason, "download-failed");
    assert.equal(made.coordinator.getState().state, "failed");
    assert.equal(made.reports.length, 1);
    assert.equal(made.reports[0].status, "fail");
    await rm(made.dir, { recursive: true, force: true });
  });

  it("下载校验通过后写事务失败：走校验失败并上报一次，可重试", async () => {
    let block = true;
    const made = await makeCoordinator({
      fetchImpl: async (url, options = {}) => {
        const u = String(url);
        if (u.endsWith("/check-update")) {
          return new Response(JSON.stringify(makeResponse(made.buffer)), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (u.endsWith("/download/report")) {
          made.reports.push(JSON.parse(options.body));
          return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
        }
        if ((options.method ?? "GET") === "HEAD") return new Response(null, { status: 200 });
        if (block) {
          block = false;
          await blockControlDir(made.dir);
        }
        return new Response(made.buffer, { status: 200 });
      },
    });
    const result = await made.coordinator.check();
    assert.deepEqual(result, { shouldUpdate: true, reason: "transaction-write-failed" });
    assert.equal(made.coordinator.getState().state, "failed");
    assert.deepEqual(made.reports.map((report) => report.status), ["fail"]);
    await rm(path.join(made.dir, "control"), { force: true });
    assert.equal((await made.coordinator.check()).reason, "downloaded");
    await rm(made.dir, { recursive: true, force: true });
  });

  describe("交接前校验", () => {
    async function downloaded(overrides = {}) {
      const revealed = [];
      const made = await makeCoordinator({
        reveal: (filePath) => {
          revealed.push(filePath);
          return { ok: true };
        },
        ...overrides,
      });
      await made.coordinator.check(overrides.response ? { apply: true } : undefined);
      assert.equal(made.coordinator.getState().state, "downloaded");
      return { ...made, revealed };
    }

    async function assertHandoffFailed(made, detail) {
      const result = await made.coordinator.revealPackage();
      assert.equal(result.ok, false);
      assert.match(result.detail, detail);
      assert.deepEqual(made.revealed, []);
      const state = made.coordinator.getState();
      assert.equal(state.state, "failed");
      assert.equal(state.packagePath, null);
      assert.equal(state.error?.failReason, "handoff:package-unavailable");
      await assert.rejects(readFile(txnPath(made.dir), "utf8"));
      await rm(made.dir, { recursive: true, force: true });
    }

    const rewriteTxn = async (made, mutate) => {
      const txn = await readTxn(made.dir);
      mutate(txn);
      await writeFile(txnPath(made.dir), JSON.stringify(txn));
    };

    it("校验通过才交接", async () => {
      const made = await downloaded();
      const packagePath = made.coordinator.getState().packagePath;
      assert.deepEqual(await made.coordinator.revealPackage(), { ok: true });
      assert.deepEqual(made.revealed, [packagePath]);
      await rm(made.dir, { recursive: true, force: true });
    });

    it("安装包缺失：不交接，进入失败态", async () => {
      const made = await downloaded();
      await rm(made.coordinator.getState().packagePath, { force: true });
      await assertHandoffFailed(made, /package file missing/);
    });

    it("安装包内容被改：MD5 不一致时不交接", async () => {
      const made = await downloaded();
      const packagePath = made.coordinator.getState().packagePath;
      await writeFile(packagePath, Buffer.alloc(made.buffer.length, 7));
      await assertHandoffFailed(made, /md5/);
    });

    it("事务伪造根外路径：不交接", async () => {
      const made = await downloaded();
      const outside = path.join(made.dir, "evil.exe");
      await writeFile(outside, made.buffer);
      await rewriteTxn(made, (txn) => {
        txn.artifact.packagePath = outside;
      });
      await assertHandoffFailed(made, /package file missing/);
    });

    it("事务缺校验值：不交接", async () => {
      const made = await downloaded();
      await rewriteTxn(made, (txn) => {
        txn.artifact.packageMd5 = null;
      });
      await assertHandoffFailed(made, /checksum missing/);
    });

    it("事务损坏：不交接，不向上抛", async () => {
      const made = await downloaded();
      await writeFile(txnPath(made.dir), "{not json");
      const result = await made.coordinator.revealPackage();
      assert.equal(result.ok, false);
      assert.deepEqual(made.revealed, []);
      assert.equal(made.coordinator.getState().state, "failed");
      await rm(made.dir, { recursive: true, force: true });
    });

    it("强更交接失败：保留强更信息，可重新下载", async () => {
      const made = await downloaded({ response: forceResponse });
      await rm(made.coordinator.getState().packagePath, { force: true });
      await made.coordinator.revealPackage();
      const failed = made.coordinator.getState();
      assert.equal(failed.state, "failed");
      assert.equal(failed.force, true);
      assert.equal(failed.forceSource, "post-login");
      assert.equal(failed.targetProductVersion, TARGET_VERSION);
      assert.equal((await made.coordinator.check({ apply: true })).reason, "downloaded");
      await rm(made.dir, { recursive: true, force: true });
    });

    it("登录前强更交接失败：forceSource 不丢", async () => {
      const made = await downloaded({ response: forceResponse });
      made.coordinator.getState().forceSource = "pre-login";
      await rm(made.coordinator.getState().packagePath, { force: true });
      await made.coordinator.revealPackage();
      assert.equal(made.coordinator.getState().forceSource, "pre-login");
      await rm(made.dir, { recursive: true, force: true });
    });

    it("状态不是 downloaded 时不动状态", async () => {
      const made = await makeCoordinator({ reveal: () => ({ ok: true }) });
      const result = await made.coordinator.revealPackage();
      assert.equal(result.detail, "no downloaded package");
      assert.equal(made.coordinator.getState().state, "idle");
      assert.equal(made.coordinator.getState().error, null);
      await rm(made.dir, { recursive: true, force: true });
    });
  });
});
