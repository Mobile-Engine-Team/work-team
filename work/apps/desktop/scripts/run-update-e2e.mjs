// ── Update full-flow e2e (no Electron) ───────────────────────────────────
// 无 Electron 的端侧更新全链路验证脚本：用真实 mock server + coordinator，
// 跑通「检查 → 下载 → 校验 → 重命名安装包 → 上报 → 提示手动安装」主链路及
// 两个失败分支（MD5 校验失败、下载前网络探测不通）。
//
// 运行：
//   node apps/desktop/scripts/run-update-e2e.mjs
//
// 覆盖链路（不含真实 Electron 进程；「去更新」在文件管理器中打开文件夹
// 由 reveal 注入桩验证，真实打开依赖 Electron shell）：
//   check → HEAD 网络探测 → download(Range) → verify(MD5) → rename →
//   download/report → downloaded
//
// 三条失败/主链路 + 一条强更链路 + 一条已下载重复检查链路 + 一条内测标注链路 +
// 一条下载主机闸门链路 + 一条鉴权链路：
//   A normal        下载校验成功 → downloaded + 上报 success + 安装包就位
//   B md5-changed   MD5 不匹配(重下一次仍失败) → failed + 上报 fail
//   C probe-fail    下载前网络探测不通 → network-unreachable + 不上报
//   D force         强更两段式：check 不带 apply → force-update-available(视图保留
//                   强更元数据、不写事务)；再 check({apply:true}) → 完整链路至
//                   downloaded + reveal + 上报 success
//   E already-downloaded  已下载后再 check：仍调检查接口，但跳过下载（安装包
//                   未变）直接上报 success → already-downloaded
//   G beta          内测版发布（releaseType=1）→ downloaded，视图与事务都带内测
//                   标注（卡片标题「新版本（内测版）更新就绪」的依据）；normal
//                   场景反向断言不带标注
//   H download-host-blocked  downloadUrl 主机不在允许集合 → 拒绝交付：只发一次
//                   check-update，无探测/下载/上报、不写事务
//   F auth-header   更新链路带登录身份：以 createAuthorizedFetch 包装 fetchImpl
//                   （auth-fetch.mjs 的真实用法），服务端侧断言 check-update /
//                   下载前 HEAD 探测 / 下载（含 302 到 /download 一跳）/
//                   download/report 四类请求都收到 Authorization: Bearer

import { mkdtemp, rm, writeFile, readFile, mkdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { DEFAULT_RELEASE_ID, createUpdateMockServer } from "./fixtures/update-mock-server.mjs";
import { createUpdateCoordinator } from "../electron/update/coordinator.mjs";
import { registerInstallerLaunch } from "../electron/update/installer-launch.mjs";
import { createAuthorizedFetch, UPDATE_AUTH_HEADER_NAME } from "../electron/update/auth-fetch.mjs";
import { buildVersionDirName } from "../electron/update/recovery-paths.mjs";
import { readTransaction } from "../electron/update/transaction.mjs";

const APP_CODE = "com.mobilework.app.uat";
const CURRENT_VERSION_CODE = 90; // < mock DEFAULT_VERSION_CODE(100)
const CURRENT_PRODUCT_VERSION = "MW-V1.0.1";
const AUTH_TOKEN = "e2e-oidc-access-token";

/** 每条 download/report 上报体都应带的升级记录 id（由同一轮 check-update 下发）。 */
const REPORT_ID_FRAGMENT = `"id":${DEFAULT_RELEASE_ID}`;

const noSleep = async () => {};

async function runScenario(name, { scenario, fetchImplFactory = (realFetch) => realFetch, twoPhase = false, recheck = false, onRequest }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "mw-e2e-"));
  const artifactPath = path.join(root, "artifact", "pkg.bin");
  await mkdir(path.dirname(artifactPath), { recursive: true });
  await writeFile(artifactPath, Buffer.alloc(2048, 0xab)); // 固定 2KB 假包

  const reportFile = path.join(root, "reports", "report.jsonl");
  const mock = createUpdateMockServer({ artifactPath, scenario, reportFile });
  await new Promise((resolve) => mock.server.listen(0, "127.0.0.1", resolve));
  // 服务端侧观测：客户端包装层看不到重定向后的结果，只有服务端收到的才算数。
  if (onRequest) {
    mock.server.prependListener("request", (req) => {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
      onRequest({
        method: req.method,
        pathname: url.pathname,
        // Node 侧头部键一律小写（fetch 的头部名大小写不敏感）。
        authorization: req.headers[UPDATE_AUTH_HEADER_NAME.toLowerCase()] ?? null,
      });
    });
  }
  // close 收进 finally：任一场景中途抛错也要关掉 HTTP 句柄，否则事件循环被拖住、进程挂死。
  try {
    // updateApiBaseUrl 契约：base 末尾含 /ota/management/api/v1/app，cloud-client 再拼 /check-update /download/report。
    const baseUrl = `http://127.0.0.1:${mock.server.address().port}/ota/management/api/v1/app`;

    const dirs = {
      download: path.join(root, "download"),
      transaction: path.join(root, "control", "update-transaction.json"),
    };

    const fetchImpl = fetchImplFactory(fetch);
    let revealedPath = null;
    let launchedPath = null;
    const coordinator = createUpdateCoordinator({
      baseUrl,
      transactionPath: dirs.transaction,
      downloadDir: dirs.download,
      resolveIdentity: async () => ({
        appCode: APP_CODE,
        productVersion: CURRENT_PRODUCT_VERSION,
        versionCode: CURRENT_VERSION_CODE,
        platform: "linux",
        arch: "x64",
        packageType: "deb",
        env: "dev",
      }),
      resolveRequester: async () => ({
        userId: "U10001",
        deviceId: "DEV-1",
        appType: "pc_client",
        osPlatform: "Linux",
        osArch: "amd64",
        osVersion: "6.18.38",
        packageType: "deb",
        currentVersion: CURRENT_PRODUCT_VERSION,
      }),
      fetchImpl,
      sleep: noSleep,
      reveal: async (filePath) => {
        revealedPath = filePath;
        return { ok: true };
      },
      // 「重启更新」(Windows)走真实实现 registerInstallerLaunch，只把 app.relaunch
      // 换成记录桩 —— 覆盖「coordinator 解析出的安装包路径 → 登记 relaunch」这一段。
      launch: (filePath) =>
        registerInstallerLaunch({
          filePath,
          platform: "win32",
          relaunch: (options) => {
            launchedPath = options;
          },
        }),
    });

    // twoPhase（强更两段式）：第一段 check 不带 apply —— 发现强更即停；第二段
    // 以 apply:true 重查并走完整下载链路，模拟渲染层「去更新」按钮。
    let phase1 = null;
    let checkResult = await coordinator.check();
    if (twoPhase) {
      const viewAfterPhase1 = coordinator.getState();
      phase1 = {
        reason: checkResult.reason,
        state: viewAfterPhase1.state,
        force: viewAfterPhase1.force === true,
        targetVersion: viewAfterPhase1.targetProductVersion ?? null,
      };
      checkResult = await coordinator.check({ apply: true });
    }
    const revealResult = checkResult.reason === "downloaded" ? await coordinator.revealPackage() : null;
    // 「重启更新」与非强更/强更完成态的「打开安装包」共用同一份安装包解析，只是
    // 交接方式不同（启动包 / 打开所在文件夹）——下载完成后两条都跑一遍。
    const launchResult = checkResult.reason === "downloaded" ? await coordinator.launchInstaller() : null;

    const finalTxn = await readTransaction(dirs.transaction);
    const expectedFileName = `MobileWork-${mockVersion(scenario)}-linux.deb`;
    // 每个目标版本一个专属子目录：最终安装包落在 <安装包根>/<版本号缩写>/ 下。
    const finalPackagePath = path.join(
      dirs.download,
      buildVersionDirName(mockVersion(scenario)),
      expectedFileName,
    );
    let packageExists = false;
    try {
      const stats = await stat(finalPackagePath);
      packageExists = stats.isFile();
    } catch {
      packageExists = false; // 安装包不存在即视为未就位
    }

    // 已下载后再次点「检查更新」：仍调用检查接口，但跳过下载直接上报成功。
    // 用安装包 mtime 不变佐证未重新下载（重新下载会先 rm 再 rename 换新文件）。
    let recheckReason = null;
    let packageUnchangedOnRecheck = null;
    if (recheck) {
      let mtimeBefore = null;
      try {
        mtimeBefore = (await stat(finalPackagePath)).mtimeMs;
      } catch {
        mtimeBefore = null;
      }
      recheckReason = (await coordinator.check()).reason ?? null;
      if (mtimeBefore != null) {
        try {
          packageUnchangedOnRecheck = (await stat(finalPackagePath)).mtimeMs === mtimeBefore;
        } catch {
          packageUnchangedOnRecheck = false;
        }
      }
    }
    const reports = await readFile(reportFile, "utf8").catch(() => "");

    return {
      scenario: name,
      checkShouldUpdate: checkResult.shouldUpdate,
      checkReason: checkResult.reason,
      phase1,
      recheckReason,
      packageUnchangedOnRecheck,
      finalState: finalTxn?.state ?? null,
      packageExists,
      finalBetaOnly: coordinator.getState().betaOnly === true,
      finalTxnBetaOnly: finalTxn?.betaOnly === true,
      revealedPath,
      revealOk: revealResult?.ok ?? null,
      launchedPath: launchedPath?.execPath ?? null,
      launchArgs: launchedPath?.args ?? null,
      launchOk: launchResult?.ok ?? null,
      reportLines: reports.trim().split("\n").filter(Boolean),
      root,
    };
  } finally {
    await new Promise((resolve) => mock.server.close(() => resolve()));
  }
}

/** mock 场景对应的 latestVersion（重命名后的安装包文件名依据）。 */
function mockVersion(scenario) {
  return scenario === "version-changed" ? "MW-V1.1.0" : "MW-V1.0.2";
}

async function main() {
  const normal = await runScenario("A-normal", { scenario: "normal" });
  const md5Changed = await runScenario("B-md5-changed", { scenario: "md5-changed" });
  const probeFail = await runScenario("C-probe-fail", {
    scenario: "normal",
    fetchImplFactory: (realFetch) => async (url, init) => {
      // 下载前网络探测(HEAD,失败后 GET Range 复核)模拟断网;其余请求走真实 fetch。
      if (init?.method === "HEAD" || init?.method === "GET") throw new Error("ECONNREFUSED: simulated offline");
      return realFetch(url, init);
    },
  });

  const forceFlow = await runScenario("D-force", { scenario: "force", twoPhase: true });
  const alreadyDownloaded = await runScenario("E-already-downloaded", { scenario: "normal", recheck: true });
  // G：内测版发布（协议 releaseType=1）——视图与事务都要带上内测标注，
  // 渲染层据此把「升级就绪」卡片标题标成「新版本（内测版）更新就绪」。
  const betaFlow = await runScenario("G-beta", { scenario: "beta" });

  // H：downloadUrl 指向白名单外主机 —— 客户端在探测/下载之前拒绝交付，
  // 服务端只应观测到 check-update 一次请求，没有任何探测/下载/上报。
  const hostBlockedRequests = [];
  const hostBlocked = await runScenario("H-download-host-blocked", {
    scenario: "download-host-blocked",
    onRequest: (request) => hostBlockedRequests.push(`${request.method} ${request.pathname}`),
  });

  // F：走 auth-fetch.mjs 的真实用法（与 main.mjs 接线同一条路径），在服务端侧
  // 检查四类更新请求是否都带 Authorization。
  const authRequests = [];
  const authFlow = await runScenario("F-auth-header", {
    scenario: "normal",
    fetchImplFactory: (realFetch) =>
      createAuthorizedFetch({ fetchImpl: realFetch, resolveAccessToken: async () => AUTH_TOKEN }),
    onRequest: (request) => authRequests.push(request),
  });
  const authPath = "/ota/management/api/v1/app";
  const authKinds = new Set(authRequests.map((r) => `${r.method} ${r.pathname}`));
  const auth = {
    total: authRequests.length,
    kinds: [...authKinds],
    allBearer: authRequests.length > 0 && authRequests.every((r) => r.authorization === `Bearer ${AUTH_TOKEN}`),
    coversCheckUpdate: authKinds.has(`POST ${authPath}/check-update`),
    coversProbe: authKinds.has(`HEAD ${authPath}/download`),
    coversDownloadApi: authKinds.has(`GET ${authPath}/download`),
    coversArtifact: authRequests.some((r) => r.method === "GET" && r.pathname.startsWith("/download/")),
    coversReport: authKinds.has(`POST ${authPath}/download/report`),
  };

  const results = [normal, md5Changed, probeFail, forceFlow, alreadyDownloaded, betaFlow, hostBlocked, authFlow];
  for (const r of results) {
    console.log(`\n=== ${r.scenario} ===`);
    if (r.phase1) {
      console.log(
        `  phase1(check 无 apply): reason=${r.phase1.reason} state=${r.phase1.state} force=${r.phase1.force} target=${r.phase1.targetVersion}`,
      );
    }
    console.log(`  check: shouldUpdate=${r.checkShouldUpdate} reason=${r.checkReason}`);
    if (r.recheckReason) {
      console.log(`  recheck: reason=${r.recheckReason} packageUnchanged=${r.packageUnchangedOnRecheck}`);
    }
    console.log(`  finalState: ${r.finalState}`);
    console.log(`  packageExists: ${r.packageExists}`);
    console.log(`  betaOnly(内测标注): view=${r.finalBetaOnly} txn=${r.finalTxnBetaOnly}`);
    console.log(`  reveal: ok=${r.revealOk} path=${r.revealedPath}`);
    console.log(
      `  launch(重启更新): ok=${r.launchOk} execPath=${r.launchedPath} args=${JSON.stringify(r.launchArgs)}`,
    );
    console.log(`  reportLines: ${r.reportLines.length}`);
    for (const line of r.reportLines) console.log(`    report: ${line}`);
  }

  console.log("\n=== F-auth-header（服务端侧观测到的请求）===");
  console.log(`  requests: ${auth.total}, 全部带 Bearer: ${auth.allBearer}`);
  for (const kind of auth.kinds) console.log(`    ${kind}`);

  const pass =
    normal.checkShouldUpdate === true &&
    normal.checkReason === "downloaded" &&
    normal.finalState === "downloaded" &&
    normal.packageExists === true &&
    normal.revealOk === true &&
    normal.revealedPath !== null &&
    normal.launchOk === true &&
    normal.launchedPath === normal.revealedPath &&
    JSON.stringify(normal.launchArgs) === "[]" &&
    normal.reportLines.some((l) => l.includes('"status":"success"') && l.includes(REPORT_ID_FRAGMENT)) &&
    md5Changed.checkShouldUpdate === true &&
    md5Changed.checkReason === "verify-failed" &&
    md5Changed.finalState === "failed" &&
    md5Changed.reportLines.some((l) => l.includes('"status":"fail"') && l.includes(REPORT_ID_FRAGMENT)) &&
    probeFail.checkShouldUpdate === true &&
    probeFail.checkReason === "network-unreachable" &&
    probeFail.finalState === "failed" &&
    probeFail.reportLines.length === 0 &&
    forceFlow.phase1 !== null &&
    forceFlow.phase1.reason === "force-update-available" &&
    forceFlow.phase1.state === "idle" &&
    forceFlow.phase1.force === true &&
    forceFlow.checkShouldUpdate === true &&
    forceFlow.checkReason === "downloaded" &&
    forceFlow.finalState === "downloaded" &&
    forceFlow.packageExists === true &&
    forceFlow.revealOk === true &&
    forceFlow.reportLines.some((l) => l.includes('"status":"success"') && l.includes(REPORT_ID_FRAGMENT)) &&
    alreadyDownloaded.checkReason === "downloaded" &&
    alreadyDownloaded.recheckReason === "already-downloaded" &&
    alreadyDownloaded.packageUnchangedOnRecheck === true &&
    alreadyDownloaded.finalState === "downloaded" &&
    alreadyDownloaded.packageExists === true &&
    alreadyDownloaded.reportLines.filter((l) => l.includes('"status":"success"') && l.includes(REPORT_ID_FRAGMENT)).length === 2 &&
    normal.finalBetaOnly === false &&
    normal.finalTxnBetaOnly === false &&
    betaFlow.checkShouldUpdate === true &&
    betaFlow.checkReason === "downloaded" &&
    betaFlow.finalState === "downloaded" &&
    betaFlow.packageExists === true &&
    betaFlow.finalBetaOnly === true &&
    betaFlow.finalTxnBetaOnly === true &&
    hostBlocked.checkShouldUpdate === false &&
    hostBlocked.checkReason === "download-host-not-allowed" &&
    hostBlocked.finalState === null &&
    hostBlocked.packageExists === false &&
    hostBlocked.reportLines.length === 0 &&
    hostBlockedRequests.length === 1 &&
    hostBlockedRequests[0] === "POST /ota/management/api/v1/app/check-update" &&
    auth.allBearer === true &&
    auth.coversCheckUpdate === true &&
    auth.coversProbe === true &&
    auth.coversDownloadApi === true &&
    auth.coversArtifact === true &&
    auth.coversReport === true;

  for (const r of results) await rm(r.root, { recursive: true, force: true }).catch(() => {});
  console.log(`\nE2E RESULT: ${pass ? "PASS" : "FAIL"}`);
  process.exitCode = pass ? 0 : 1;
}

main().catch((err) => {
  console.error("e2e crashed:", err);
  process.exitCode = 1;
});
