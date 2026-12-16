// ── Update coordinator ──────────────────────────────────────────────────
// 客户端更新的主进程编排器。客户端不自动安装,链路收敛为
//   check → 下载地址主机校验 → 网络探测 → download → verify(MD5) → 重命名安装包
//   → 下载完成上报 → downloaded(提示用户手动安装,渲染层「交付安装包」按钮按平台分叉:Windows
//   「重启更新」经 launch 登记「客户端退出后启动安装包」,macOS/Linux「打开安装包」
//   经 reveal 打开安装包所在文件夹;两者都在交接成功后由渲染层退出客户端,避免占用
//   安装进程)。
// 下载地址主机校验:清单里的 downloadUrl 只允许落在「更新接口自身主机(同源)+
// 预设白名单(装配层传入)」内,否则在写事务之前拒绝(policy:download-host-not-allowed
// / policy:invalid-download-url),不探测、不下载、不上报(判定见 download-hosts.mjs)。
// 检查时若本地已存在同一目标版本(版本号/MD5 一致)的安装包,则跳过下载
// 直接上报成功并恢复 downloaded 视图(already-downloaded),不重复下载。
// 版本目录保留策略:本地只保留最新一版——每轮进入 downloaded(新下载成功或
// already-downloaded)后清理安装包根下其余版本目录,历史版本不再逐版积累。
// 版本高低只按 productVersion 的命名规则比较（云端不返回 versionCode，规则见
// @openwork/types/product-version）：目标版本不比当前版本新时拒绝升级，重启恢复
// 时同样据此清掉旧任务，避免把已下载的低版本安装包重新提示安装。
// 强制更新(isForceUpdate):检查发现即停(check 不带 apply 时),回 idle 但视图保留
// 目标版本元数据 —— 渲染层据此弹不可关闭的「发现新版本」弹窗;用户点「去更新」
// 以 check({apply:true}) 进入同一条下载链路,完成后由渲染层交付安装包。
// 登录前强更分流:启动期 /notice/force-update/check 命中时经 injectForceUpdate
// 注入(forceSource="pre-login"),其「去更新」(check({apply:true})) 不调 OTA
// /check-update(该接口要求 userId 非空,未登录返回 HTTP 400),改调登录前
// getdownurl 接口(preloginCheckUrl,无需鉴权;请求不带 userId,响应下发
// userId/id,端侧原样透传给 download/report 释放队列);登录后强更
// (check-update 发现,forceSource="post-login")维持原链路。
// 用状态机驱动,事务文件为单一事实源(重启后恢复「已下载待安装」,强制更新据此
// 恢复阻断),并向 renderer 推送可序列化的视图状态。依赖全部注入,便于单测
// (不 import electron)。
//
// 视图状态(IPC 契约,renderer 消费):见 UpdateViewState JSDoc。
// 其中 betaOnly 表示「本轮目标版本是内测专用发布」（协议 releaseType 明确为 1，
// 判定见 cloud-client.mjs#normalizeManifest），渲染层据此给「升级就绪」提示加
// 内测标注；它随事务落盘，resume 恢复时按 txn.betaOnly 还原。

import { randomUUID } from "node:crypto";
import path from "node:path";
import { rename, rm } from "node:fs/promises";

import { createUpdateStateMachine } from "./state-machine.mjs";
import {
  clearTransaction,
  readTransaction,
  writeTransaction,
} from "./transaction.mjs";
import { resolveUpdateIdentity } from "./identity.mjs";
import {
  buildPreloginCheckBody,
  checkUpdate,
  checkUpdatePrelogin,
  evaluateCheckResponse,
  normalizeProductVersion,
  reportDownloadResult,
} from "./cloud-client.mjs";
import { downloadArtifact } from "./downloader.mjs";
import { emitEgressEvent } from "../mobilework/otel.mjs";
import { verifyArtifact } from "./verifier.mjs";
import {
  assertTrustedDownloadRoot,
  buildVersionDirName,
  isPackageInsideDownloadRoot,
  removeStaleVersionDirs,
} from "./recovery-paths.mjs";
import {
  createDownloadHostAllowlist,
  evaluateDownloadUrlPolicy,
  formatHostEntry,
} from "./download-hosts.mjs";
import { compareProductVersions, isProductVersionNewer } from "@openwork/types/product-version";

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 遥测事件属性里的空值过滤（OTel 属性不接受 undefined/null）。 */
function compactAttributes(attributes) {
  const result = {};
  for (const [key, value] of Object.entries(attributes ?? {})) {
    if (value === undefined || value === null || value === "") continue;
    result[key] = value;
  }
  return result;
}

/** 默认遥测出口：发一条 OTel log record（未启用 OTel 时 no-op）。 */
function emitUpdateTelemetryEvent(name, attributes) {
  void emitEgressEvent({
    body: name,
    attributes: { "event.name": name, ...compactAttributes(attributes) },
  });
}

/** 名额已满（download-throttled）时静默重试检查的最大次数，超过后回到 idle 由用户稍后触发。 */
const MAX_THROTTLE_RETRIES = 3;

/** check-update 请求的默认超时（毫秒）。网关不可达/无响应时按时返回，不阻塞主流程。 */
export const DEFAULT_CHECK_TIMEOUT_MS = 10_000;

/** 下载前网络探测（HEAD）的默认超时（毫秒）。 */
const DEFAULT_PROBE_TIMEOUT_MS = 8_000;

/** 安装包后缀（按平台；下载接口不返回文件名，客户端按平台推导）。 */
export const PACKAGE_EXTENSION_BY_PLATFORM = Object.freeze({
  darwin: "dmg",
  win32: "exe",
  linux: "deb",
});

/**
 * 安装包落盘文件名:MobileWork-<目标版本>-<OS名>.<后缀>。
 * 后缀以 packageType 为准（mac→dmg、win→exe、linux→deb/rpm/AppImage，见
 * package-type.mjs）；缺省回落平台映射（linux 回落 deb）。
 * @param {{ productVersion: string, platform: string, packageType?: string | null }} options
 * @returns {string}
 */
export function buildPackageFileName({ productVersion, platform, packageType = null }) {
  const extension = packageType ?? PACKAGE_EXTENSION_BY_PLATFORM[platform] ?? "bin";
  return `MobileWork-${productVersion}-${platform}.${extension}`;
}

/**
 * 给单个网络请求包一层超时:超时即 abort,调用方在 catch 里按失败处理。
 * @param {number} timeoutMs
 * @returns {{ signal: AbortSignal, clear: () => void }}
 */
function withTimeoutSignal(timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

/** fetch 抛错时带出底层 cause（undici 的 "fetch failed" 本身不含根因）。 */
function formatProbeError(err) {
  const message = err instanceof Error ? err.message : String(err);
  const cause = err && typeof err === "object" ? err.cause : undefined;
  if (cause && typeof cause === "object" && (cause.code || cause.message)) {
    return `${message} (cause: ${[cause.code, cause.message].filter(Boolean).join(" ")})`;
  }
  return message;
}

/**
 * 下载前网络探测:对 downloadUrl 发 HEAD。任何 HTTP 响应(含 302/301/403/429/405 等)
 * 都说明网络可达、服务端在线,只有 fetch 抛错(断网/DNS 失败/超时)才算不可达;
 * 业务拒绝(版本无效/名额满)交给真实下载去报错。
 * redirect:"manual":探测只验证 download 接口本身可达,不跟随其 302 重定向 ——
 * 协议里 Location 常指向 nginx 占位主机,跟随它会把「跳转目标不可达」误判成
 * 「网络不通」;跳转链路由真实 GET 下载处理,失败时归为 download-failed。
 * HEAD 被部分服务端/网关异常处理(直接断连)时,用带 1 字节 Range 的 GET 复核:
 * fetch 在响应头到达即 resolve,不读 body、不实际下载内容。
 * @param {{ url: string, fetchImpl: typeof fetch, timeoutMs?: number }} options
 * @returns {Promise<{ reachable: boolean, status?: number | null, contentType?: string | null, usedGetFallback?: boolean, detail?: string }>}
 */
export async function probeDownloadUrl({ url, fetchImpl, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS }) {
  const pending = withTimeoutSignal(timeoutMs);
  try {
    const response = await fetchImpl(url, { method: "HEAD", redirect: "manual", signal: pending.signal });
    return {
      reachable: true,
      status: response?.status ?? null,
      contentType: response?.headers?.get("content-type") ?? null,
    };
  } catch (headError) {
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        headers: { Range: "bytes=0-0" },
        redirect: "manual",
        signal: pending.signal,
      });
      try {
        await response?.body?.cancel(); // 提前释放连接,不读内容
      } catch {
        /* 忽略 */
      }
      return {
        reachable: true,
        status: response?.status ?? null,
        contentType: response?.headers?.get("content-type") ?? null,
        usedGetFallback: true,
      };
    } catch (getError) {
      return { reachable: false, detail: formatProbeError(getError) };
    }
  } finally {
    pending.clear();
  }
}

/**
 * @typedef {{
 *   state: string,
 *   currentProductVersion: string | null,
 *   targetProductVersion: string | null,
 *   releaseNote: string | null,
 *   updateDate: string | null,
 *   message: string | null,
 *   force: boolean,
 *   forceSource: ("pre-login" | "post-login" | null),
 *   betaOnly: boolean,
 *   packageSize: number | null,
 *   packageMd5: string | null,
 *   packagePath: string | null,
 *   packageFileName: string | null,
 *   progress: { received: number, total: number } | null,
 *   error: { failReason: string, detail?: string } | null,
 *   checkSource: ("auto" | "manual") | null,
 * }} UpdateViewState
 */

/**
 * @param {{
 *   baseUrl: string,
 *   preloginCheckUrl?: string | null, // 登录前强更「去更新」取下载链接+占队列的 getdownurl 接口完整地址(无需鉴权);空串/null 视为未配置
 *   transactionPath: string,
 *   downloadDir: string, // 安装包根目录：每个目标版本在其下建专属子目录（<安装包根>/<版本号缩写>/）
 *   resolveIdentity?: () => Promise<{ appCode: string, productVersion: string, versionCode: number, platform: string, arch: string, packageType: string, env: string }>,
 *   resolveRequester?: (identity: { appCode: string, productVersion: string, versionCode: number, platform: string, arch: string, packageType: string, env: string }) => Promise<import("./cloud-client.mjs").UpdateRequester>,
 *   fetchImpl?: typeof fetch,
 *   emit?: (view: UpdateViewState) => void,
 *   log?: (message: string) => void,
 *   now?: () => Date,
 *   sleep?: (ms: number) => Promise<void>,
 *   reveal?: (filePath: string) => Promise<{ ok: boolean, detail?: string }>,
 *   launch?: (filePath: string) => { ok: boolean, detail?: string } | Promise<{ ok: boolean, detail?: string }>,
 *   checkTimeoutMs?: number,
 *   probeTimeoutMs?: number,
 *   allowedDownloadHosts?: readonly string[], // 预设下载主机白名单（host 或 host[:port]，见 download-hosts.mjs）;更新接口自身主机自动放行
 *   emitEvent?: (name: string, attributes: Record<string, unknown>) => void, // 遥测事件出口（测试注入用）
 *   assertTrustedRoot?: (args: { downloadDir: string, create?: boolean }) => unknown, // 安装包根可信校验（测试注入替身）
 * }} options
 */
export function createUpdateCoordinator(options) {
  const {
    baseUrl,
    preloginCheckUrl = null,
    transactionPath,
    downloadDir,
    resolveIdentity = resolveUpdateIdentity,
    resolveRequester = async (identity) => {
      throw new Error("update coordinator: resolveRequester is required for check");
    },
    fetchImpl = globalThis.fetch,
    emit = () => {},
    log = () => {},
    now = () => new Date(),
    sleep = defaultSleep,
    reveal,
    launch,
    checkTimeoutMs = DEFAULT_CHECK_TIMEOUT_MS,
    probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
    allowedDownloadHosts = [],
    emitEvent = emitUpdateTelemetryEvent,
    assertTrustedRoot = assertTrustedDownloadRoot,
  } = options;

  // 下载主机允许集合只在这里构造一次：更新接口自身主机（同源）+ 预设白名单。
  // 清单里的 downloadUrl 必须落在集合内才允许探测/下载（策略见 download-hosts.mjs）。
  const downloadHostAllowlist = createDownloadHostAllowlist({
    endpointUrls: [baseUrl, preloginCheckUrl],
    hosts: allowedDownloadHosts,
  });
  log(
    `update: download host allowlist = ${JSON.stringify(downloadHostAllowlist.map(formatHostEntry))}` +
      (downloadHostAllowlist.length === 0 ? " (empty: all download urls will be rejected)" : ""),
  );

  const machine = createUpdateStateMachine({
    onUnexpectedTransition: (d) => log(`update: unexpected transition ${d.from} -> ${d.to} via ${d.event}`),
  });

  /** @type {UpdateViewState} */
  let view = {
    state: "idle",
    currentProductVersion: null,
    targetProductVersion: null,
    releaseNote: null,
    updateDate: null,
    message: null,
    force: false,
    forceSource: null,
    betaOnly: false,
    packageSize: null,
    packageMd5: null,
    packagePath: null,
    packageFileName: null,
    progress: null,
    error: null,
    checkSource: null,
  };

  function publish(overrides = {}) {
    view = { ...view, state: machine.state, ...overrides };
    emit(view);
  }

  function fail(stage, failReason, detail) {
    const code = `${stage}:${failReason}`;
    view = { ...view, error: { failReason: code, ...(detail ? { detail } : {}) } };
    publish();
    emitEvent("ota.failure", {
      "ota.stage": stage,
      "ota.fail_reason": code,
      "error.message": detail,
      "ota.target_version": view.targetProductVersion,
    });
  }

  /** 事务在共享的系统临时目录下：目录不可信或不存在时按没有事务处理，不读其内容。 */
  async function readTrustedTransaction() {
    try {
      await assertTrustedRoot({ downloadDir });
    } catch (err) {
      if (err?.code !== "ENOENT") {
        log(`update: download root is not trusted: ${err instanceof Error ? err.message : String(err)}`);
      }
      return null;
    }
    return readTransaction(transactionPath);
  }

  /** 读-改-写事务状态：合并上一份记录后覆盖 state/updatedAt（失败/成功落盘共用）。 */
  async function markTransaction(nextState, extra = {}) {
    await writeTransaction(transactionPath, {
      ...(await readTrustedTransaction()),
      ...extra,
      state: nextState,
      updatedAt: now().toISOString(),
    });
  }

  /** 失败分支落盘不能挡住后面的 fail() 和上报：临时目录写满时这里同样会失败。 */
  async function markTransactionFailed() {
    try {
      await markTransaction("failed");
    } catch (err) {
      log(`update: mark transaction failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** 清空视图并回到 idle（恢复失败 / 取消共用）。 */
  async function resetToIdle() {
    await clearTransaction(transactionPath);
    machine.restore("idle");
    view = {
      state: "idle",
      currentProductVersion: view.currentProductVersion,
      targetProductVersion: null,
      releaseNote: null,
      updateDate: null,
      message: null,
      force: false,
      forceSource: null,
      betaOnly: false,
      packageSize: null,
      packageMd5: null,
      packagePath: null,
      packageFileName: null,
      progress: null,
      error: null,
      checkSource: null,
    };
    publish();
  }

  /** 下载全量包到指定目标目录（供首次下载与校验首败重下复用）。 */
  async function runDownload(url, expectedSize, onProgress, targetDir) {
    return downloadArtifact({
      url,
      targetDir,
      expectedSize,
      fetchImpl,
      sleep,
      onProgress,
      log,
    });
  }

  /**
   * 本地进入 downloaded 后清理过期版本目录:安装包根下只保留 keepDir 这一版
   * (最新一版),历史版本目录删除。best-effort——清理失败只记日志,不影响
   * 下载完成的状态与上报;调用时机见 check 内两处(新下载成功 / 已下载跳过)。
   */
  async function cleanupStaleVersionDirs(keepDir) {
    const result = await removeStaleVersionDirs({ downloadDir, keepDir, log });
    if (!result.ok) {
      log(`update: stale version cleanup incomplete (${result.detail ?? "unknown"})`);
    }
  }

  /**
   * 校验 + 首败重下一次（协议只给 MD5，校验链见 verifier.mjs）。
   * @returns {Promise<{ ok: boolean, failReason?: string, detail?: string, size?: number, md5?: string }>}
   */
  async function verifyWithOneRedownload({ filePath, expectedSize, expectedMd5, redownload }) {
    let result;
    try {
      result = await verifyArtifact({ filePath, expectedSize, expectedMd5 });
      if (result.ok) return result;
      // 首败:删包从 0 重下一次再校验。
      await rm(filePath, { force: true });
      await redownload();
      result = await verifyArtifact({ filePath, expectedSize, expectedMd5 });
    } catch (err) {
      return {
        ok: false,
        failReason: "redownload-failed",
        detail: err instanceof Error ? err.message : String(err),
      };
    }
    return result;
  }

  /**
   * 取出「已下载安装包」的绝对路径并确认文件仍在（事务优先，回落视图状态）。
   * 「打开安装包」与「重启更新」只差最后一步交接方式，安装包解析共用这一份。
   * @returns {Promise<{ filePath: string } | { error: string }>}
   */
  async function resolveDownloadedPackage() {
    try {
      const txn = await readTrustedTransaction();
      const artifact = txn?.artifact;
      const filePath = artifact?.packagePath;
      if (!filePath) return failHandoff("no downloaded package");
      if (!(await isPackageInsideDownloadRoot({ downloadDir, packagePath: filePath }))) {
        return failHandoff(`package file missing: ${filePath}`);
      }
      if (!artifact.packageMd5) return failHandoff("package checksum missing");
      const verified = await verifyArtifact({
        filePath,
        expectedSize: artifact.expectedSize,
        expectedMd5: artifact.packageMd5,
      });
      if (!verified.ok) return failHandoff(verified.detail ?? "package verification failed");
      return { filePath };
    } catch (err) {
      return failHandoff(err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * 交接前发现安装包不可用：回到可重试的失败态。不能用 resetToIdle，它会清掉强更信息，
   * 不可关闭的弹窗消失，登录前强更也会丢失 getdownurl 路径。交接校验要读整个文件，
   * 期间可能已有新的检查在途，此时不动状态。
   */
  async function failHandoff(detail) {
    log(`update: package handoff failed: ${detail}`);
    if (machine.state === "downloaded") {
      try {
        await assertTrustedRoot({ downloadDir });
        await clearTransaction(transactionPath);
      } catch (err) {
        log(`update: clear transaction after handoff failure: ${err instanceof Error ? err.message : String(err)}`);
      }
      machine.restore("failed");
      view = { ...view, packagePath: null, packageFileName: null };
      fail("handoff", "package-unavailable", detail);
    }
    return { error: detail };
  }

  return {
    /** 当前视图状态（renderer 经 IPC 拉取/订阅）。 */
    getState() {
      return view;
    },

    /**
     * 检查更新并下载：check → 网络探测 → download → verify → 重命名 → 下载完成
     * 上报 → downloaded（提示用户手动安装）。
     * 强制更新（manifest.force）且 apply!==true：检查发现即停 —— 回 idle 但视图
     * 保留目标版本元数据，返回 force-update-available，由渲染层弹「发现新版本」
     * 弹窗等待用户确认；apply=true（强更弹窗「去更新」专用）跳过该暂停照常下载。
     * 登录前强更（injectForceUpdate 注入，forceSource="pre-login"）的
     * check({apply:true}) 改调登录前 getdownurl 接口（preloginCheckUrl，请求
     * 不带 userId，响应下发 userId/id 供上报回传），不调 OTA /check-update
     * （其要求 userId 非空）；getdownurl 未配置时按 check-failed 返回，不回落。
     * 此中间态不写事务文件、不跨重启持久化：重启后 boot ready 自动检查会重放。
     * 忙时守卫：已在 checking/downloading/verifying 时重复触发（如渲染层再次点
     * 「检查更新」唤起下载卡片）不重入，如实返回 already-in-progress —— 否则
     * warn-and-proceed 会把状态机从 downloading 拉回 checking，污染在途下载的状态展示。
     * 已下载时重复检查（用户再次点「检查更新」）：照常再调用一次检查接口（服务端
     * 权威），若事务记录为 downloaded、目标版本字符串一致、MD5 一致（两端都缺失时
     * 跳过比较）且安装包文件仍在磁盘上 ——
     * 跳过下载链路，直接上报下载成功并恢复 downloaded 视图，返回 already-downloaded；
     * 安装包缺失/版本变化/MD5 不一致则照常走下载流程重新下载。
     * 名额已满（download-throttled）：手动检查立即返回（用户在等反馈，由 UI 弹
     * 拥堵 toast）；自动检查维持按 retryAfter 静默重试，最多 MAX_THROTTLE_RETRIES 次。
     * 单次 check-update 请求带超时（checkTimeoutMs），网关不可达/无响应时按时返回，
     * 不长时间挂起阻塞调用方主流程。失败写 view.error（新一轮 check 开始时清空
     * 上一轮错误）。
     * @param {{ trigger?: "auto" | "manual", apply?: boolean }} [options]
     * @returns {Promise<{ shouldUpdate: boolean, reason?: string, retryAfter?: number, message?: string | null }>}
     */
    async check({ trigger = "manual", apply = false } = {}) {
      if (
        machine.state === "checking" ||
        machine.state === "downloading" ||
        machine.state === "verifying"
      ) {
        log(`update: check ignored (already in progress, state=${machine.state}, trigger=${trigger})`);
        return { shouldUpdate: true, reason: "already-in-progress" };
      }
      machine.transition("check-begin");
      // 新一轮检查开始即清空上一轮错误：重试失败时设置页内联提示可再次出现。
      // checkSource 记录本轮触发来源（auto=boot ready 信号 / manual=设置页按钮），
      // 供渲染层区分提示策略（仅 auto 的网络类失败弹全局 toast，会话内一次）。
      publish({
        error: null,
        checkSource: trigger === "auto" ? "auto" : "manual",
      });

      let identity;
      try {
        identity = await resolveIdentity();
      } catch (err) {
        log(`update: resolve identity failed: ${err instanceof Error ? err.message : err}`);
        machine.transition("check-idle");
        fail("identity", "resolve-failed", err instanceof Error ? err.message : String(err));
        return { shouldUpdate: false, reason: "identity-failed" };
      }

      let requester;
      try {
        requester = await resolveRequester(identity);
      } catch (err) {
        log(`update: resolve requester failed: ${err instanceof Error ? err.message : err}`);
        machine.transition("check-idle");
        fail("identity", "resolve-requester-failed", err instanceof Error ? err.message : String(err));
        return { shouldUpdate: false, reason: "identity-failed" };
      }
      publish({ currentProductVersion: identity.productVersion });

      // 登录前强更的上报 userId 来自 getdownurl 响应（服务端生成），决策成功后捕获，
      // reportDownload 原样回传——两次调用 userId 必须一致，否则服务端 404、队列位置
      // 无法释放。登录后路径保持 null，回落 requester.userId。
      let preloginReportUserId = null;
      // 下载上报统一入口：请求/响应都落日志（main.mjs 把 log 同时接到控制台与文件日志）。
      // 线格式 {userId, deviceId, id, version, status:"success"|"fail"}：id 是本轮
      // check-update/getdownurl 下发的升级记录 id，由 reportDownloadResult 原样回传。
      // 有限重试（不再 fail-open 一笔带过）：网络错误与 5xx 按 1s/2s/4s 退避最多 3 次——
      // 上报失败队列位置不释放，静默丢弃会让云端名额泄漏；4xx 是确定性失败
      // （404=记录不存在或已释放、400=版本不匹配）不重试。重试耗尽仍失败记日志放行，
      // 不阻塞主流程。
      const REPORT_RETRY_DELAYS_MS = [1000, 2000, 4000];
      const reportDownload = async (version, status, id) => {
        const effectiveUserId = preloginReportUserId ?? requester.userId;
        const body = { userId: effectiveUserId, deviceId: requester.deviceId, id, version, status };
        for (let attempt = 0; attempt <= REPORT_RETRY_DELAYS_MS.length; attempt += 1) {
          if (attempt > 0) {
            await sleep(REPORT_RETRY_DELAYS_MS[attempt - 1]);
          }
          log(`update: → POST ${baseUrl}/download/report body=${JSON.stringify(body)}${attempt > 0 ? ` (retry ${attempt}/${REPORT_RETRY_DELAYS_MS.length})` : ""}`);
          try {
            const response = await reportDownloadResult({ baseUrl, fetchImpl, requester, id, userId: effectiveUserId, version, status });
            log(`update: ← download/report response: ${JSON.stringify(response)}`);
            emitEvent("ota.download_report", {
              "ota.status": "success",
              "ota.report_status": status,
              "ota.target_version": version,
              "ota.attempt": attempt,
            });
            return;
          } catch (err) {
            const httpStatus = err && typeof err === "object" ? err.httpStatus : undefined;
            const retryable = typeof httpStatus !== "number" || httpStatus >= 500;
            log(`update: download/report failed${retryable ? " (retryable)" : " (permanent)"}: ${err instanceof Error ? err.message : String(err)}`);
            if (!retryable) {
              emitEvent("ota.download_report", {
                "ota.status": "failure",
                "ota.report_status": status,
                "ota.target_version": version,
                "ota.attempt": attempt,
                "http.response.status_code": httpStatus,
                "error.message": err instanceof Error ? err.message : String(err),
              });
              return;
            }
            if (attempt === REPORT_RETRY_DELAYS_MS.length) {
              emitEvent("ota.download_report", {
                "ota.status": "failure",
                "ota.report_status": status,
                "ota.target_version": version,
                "ota.attempt": attempt,
                "error.message": err instanceof Error ? err.message : String(err),
              });
            }
          }
        }
      };

      // 登录前强更分流:视图里的强更来自启动期 /notice/force-update/check 注入
      // (forceSource="pre-login")且本次为「去更新」(apply:true)时,不调 OTA
      // /check-update(其要求 userId 非空,未登录必返 HTTP 400),改调登录前
      // getdownurl 接口(无需鉴权,请求不带 userId,响应下发 userId/id 供上报回传)。
      const usePreloginCheck = apply === true && view.forceSource === "pre-login";
      if (usePreloginCheck && !(typeof preloginCheckUrl === "string" && preloginCheckUrl.length > 0)) {
        // getdownurl 未配置(如网关 origin 缺失):按检查失败处理,绝不带 userId:null
        // 回落 OTA /check-update(必返 400,徒增噪声)。
        machine.transition("check-idle");
        fail("check", "request-failed", "prelogin check url not configured");
        return { shouldUpdate: false, reason: "check-failed" };
      }
      if (usePreloginCheck && !(typeof view.targetProductVersion === "string" && view.targetProductVersion.length > 0)) {
        // getdownurl 必填 versionName(强更目标版本),来自 injectForceUpdate 注入的视图;
        // 缺失说明视图状态异常,短路为检查失败,不发残缺请求。
        machine.transition("check-idle");
        fail("check", "request-failed", "prelogin target versionName missing");
        return { shouldUpdate: false, reason: "check-failed" };
      }
      // 名额已满（download-throttled）时按 retryAfter 重试，超过上限回到 idle。
      let decision = null;
      for (let attempt = 0; attempt < MAX_THROTTLE_RETRIES; attempt += 1) {
        let manifest;
        const pending = withTimeoutSignal(checkTimeoutMs);
        log(
          usePreloginCheck
            ? `update: → POST ${preloginCheckUrl} (prelogin force update check) body=${JSON.stringify(buildPreloginCheckBody(requester, view.targetProductVersion))}`
            : `update: → POST ${baseUrl}/check-update body=${JSON.stringify(requester)}`,
        );
        try {
          manifest = usePreloginCheck
            ? await checkUpdatePrelogin({ url: preloginCheckUrl, fetchImpl, requester, versionName: view.targetProductVersion, signal: pending.signal })
            : await checkUpdate({ baseUrl, fetchImpl, requester, signal: pending.signal });
        } catch (err) {
          log(`update: check-update failed: ${err instanceof Error ? err.message : String(err)}`);
          machine.transition("check-idle");
          fail("check", "request-failed", err instanceof Error ? err.message : String(err));
          return { shouldUpdate: false, reason: "check-failed" };
        } finally {
          pending.clear();
        }
        log(`update: ← ${usePreloginCheck ? "prelogin check" : "check-update"} response: ${JSON.stringify(manifest)}`);

        decision = evaluateCheckResponse(manifest, identity.productVersion);
        log(`update: evaluateCheckResponse: shouldUpdate=${decision.shouldUpdate} reason=${decision.reason ?? "-"}`);
        emitEvent(decision.shouldUpdate ? "ota.update_available" : "ota.check_result", {
          "ota.trigger": trigger,
          "ota.check_source": usePreloginCheck ? "pre-login" : "post-login",
          "ota.should_update": decision.shouldUpdate,
          "ota.reason": decision.reason,
          "ota.current_version": identity.productVersion,
          "ota.current_version_code": identity.versionCode,
          "ota.target_version": decision.manifest?.version,
          "ota.force": decision.manifest?.force === true ? true : undefined,
        });
        if (decision.reason === "download-throttled") {
          const retryAfter = decision.manifest.retryAfter;
          publish({ message: decision.manifest.message });
          // 手动检查不静默重试（用户在等反馈，立即返回让 UI 弹拥堵 toast）；
          // 自动检查按 retryAfter 静默重试至多 MAX_THROTTLE_RETRIES 次。
          const retriesLeft = trigger === "manual" ? 0 : MAX_THROTTLE_RETRIES - 1;
          if (retryAfter > 0 && attempt < retriesLeft) {
            await sleep(retryAfter * 1000);
            continue;
          }
          machine.transition("check-idle");
          publish();
          return { shouldUpdate: false, reason: "download-throttled", retryAfter, message: decision.manifest.message };
        }
        break;
      }

      if (!decision.shouldUpdate) {
        machine.transition("check-idle");
        // 服务端权威判定无更新：清掉上一轮可能残留的目标版本/强更元数据，
        // 避免服务端撤包后渲染层仍弹「发现新版本」僵尸弹窗。
        publish({
          targetProductVersion: null,
          releaseNote: null,
          updateDate: null,
          message: null,
          force: false,
          forceSource: null,
          betaOnly: false,
          packageSize: null,
          packageMd5: null,
          progress: null,
        });
        return { shouldUpdate: false, reason: decision.reason };
      }

      const m = decision.manifest;
      // 下载地址主机闸门：清单属于不可信输入，downloadUrl 只允许落在「更新接口
      // 自身主机（同源）+ 预设白名单」内（判定见 download-hosts.mjs）。拒绝发生在
      // 写事务之前——不落事务、不探测、不下载、不上报，也不弹强更弹窗（强更发现即
      // 停与已下载短路都在下面）。
      const downloadPolicy = evaluateDownloadUrlPolicy(m.downloadUrl, downloadHostAllowlist);
      if (!downloadPolicy.ok) {
        log(`update: download url rejected (${downloadPolicy.reason}): ${downloadPolicy.detail}`);
        machine.transition("check-idle");
        fail("policy", downloadPolicy.reason, downloadPolicy.detail);
        return { shouldUpdate: false, reason: downloadPolicy.reason };
      }
      // 登录前强更:getdownurl 下发的 userId 是 download/report 的唯一合法身份
      // (服务端以它建下载记录/占队列),在此捕获供 reportDownload 原样回传;
      // 登录后路径保持 null,回落 requester.userId。
      preloginReportUserId = usePreloginCheck ? (m.userId ?? null) : null;

      // 安装包已下载判定（用户重复点「检查更新」时本地可能已有安装包）：事务记录
      // 为 downloaded、目标版本字符串一致、MD5 一致（两端都缺失时跳过比较；服务端
      // 同版本重传导致 MD5 变化视为不存在）且最终安装包文件仍在磁盘上。
      // 命中即跳过下载链路：恢复 downloaded 视图并直接上报下载成功，渲染层据此
      // 重新展示完成提示卡片/强更完成弹窗；不命中则照常走下面的下载流程。
      const previousTxn = await readTrustedTransaction().catch((err) => {
        log(
          `update: read transaction failed before downloaded check: ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
      });
      const sameTargetVersion =
        typeof m.version === "string" && m.version === previousTxn?.targetProductVersion;
      const samePackageMd5 =
        m.packageMd5 == null ||
        previousTxn?.artifact?.packageMd5 == null ||
        previousTxn.artifact.packageMd5 === m.packageMd5;
      const existingPackagePath =
        previousTxn?.state === "downloaded" ? (previousTxn.artifact?.packagePath ?? null) : null;
      let packageAlreadyDownloaded = false;
      if (existingPackagePath && sameTargetVersion && samePackageMd5) {
        packageAlreadyDownloaded = await isPackageInsideDownloadRoot({ downloadDir, packagePath: existingPackagePath });
      }
      if (packageAlreadyDownloaded) {
        // 事务刷新为最新清单元数据（releaseNote/force 可能变化），保持重启恢复口径一致。
        try {
          await markTransaction("downloaded", {
            targetProductVersion: m.version,
            releaseNote: m.releaseNote,
            updateDate: m.updateDate,
            force: m.force,
            betaOnly: m.betaOnly,
            artifact: {
              expectedSize: m.packageSize,
              packageMd5: m.packageMd5,
              packagePath: existingPackagePath,
              fileName: previousTxn?.artifact?.fileName ?? null,
            },
          });
        } catch (err) {
          log(`update: refresh downloaded transaction failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        machine.restore("downloaded");
        publish({
          targetProductVersion: m.version,
          releaseNote: m.releaseNote,
          updateDate: m.updateDate,
          message: null,
          force: m.force,
          forceSource: usePreloginCheck ? "pre-login" : m.force ? "post-login" : null,
          betaOnly: m.betaOnly,
          packageSize: m.packageSize,
          packageMd5: m.packageMd5,
          progress: null,
          packagePath: existingPackagePath,
          packageFileName: previousTxn?.artifact?.fileName ?? null,
        });
        log(`update: package already downloaded (${existingPackagePath}), skip download and report success`);
        // 只保留最新一版:确认已下载、恢复 downloaded 视图时同样清理历史版本目录。
        await cleanupStaleVersionDirs(path.dirname(existingPackagePath));
        emitEvent("ota.download_result", {
          "ota.status": "success",
          "ota.result": "already-downloaded",
          "ota.target_version": m.version,
          "ota.trigger": trigger,
        });
        await reportDownload(m.version, "success", m.id);
        return { shouldUpdate: true, reason: "already-downloaded" };
      }

      // 强制更新且本次未显式要求应用：发现即停。状态回 idle、不写事务文件，
      // 视图保留目标版本元数据供渲染层弹「发现新版本」弹窗。
      if (!apply && m.force) {
        machine.transition("check-idle");
        publish({
          targetProductVersion: m.version,
          releaseNote: m.releaseNote,
          updateDate: m.updateDate,
          message: null,
          force: true,
          forceSource: "post-login",
          betaOnly: m.betaOnly,
          packageSize: m.packageSize,
          packageMd5: m.packageMd5,
          progress: null,
        });
        return { shouldUpdate: false, reason: "force-update-available" };
      }

      // 每个目标版本一个专属子目录：不同版本的 .part 临时包与最终安装包互不
      // 干扰、可并存。目录名是目标版本的缩写（m.version，协议必填，推导规则见
      // recovery-paths.mjs）；downloadArtifact 会按需递归创建该目录。
      // 版本串来自云端 manifest，推不出可用目录名时按下载失败处理，不落盘。
      let packageDir;
      try {
        packageDir = path.join(downloadDir, buildVersionDirName(m.version));
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        log(`update: invalid target version: ${detail}`);
        machine.transition("check-idle");
        fail("download", "invalid-version", detail);
        return { shouldUpdate: true, reason: "invalid-version" };
      }

      // 校验和首次写事务放在下载之前：失败时什么都没开始，按其他下载前闸门处理，不上报名额。
      const rejectBeforeDownload = (reason, err) => {
        const detail = err instanceof Error ? err.message : String(err);
        log(`update: ${reason}: ${detail}`);
        machine.transition("check-idle");
        fail("download", reason, detail);
        return { shouldUpdate: false, reason };
      };
      try {
        await assertTrustedRoot({ downloadDir, create: true });
      } catch (err) {
        return rejectBeforeDownload("download-root-untrusted", err);
      }

      const transactionId = randomUUID();
      try {
        await writeTransaction(transactionPath, {
          transactionId,
          appCode: identity.appCode,
          targetProductVersion: m.version,
          state: "downloading",
          createdAt: now().toISOString(),
          updatedAt: now().toISOString(),
          downloadUrl: m.downloadUrl,
          force: m.force,
          betaOnly: m.betaOnly,
          releaseNote: m.releaseNote,
          updateDate: m.updateDate,
          artifact: { expectedSize: m.packageSize, packageMd5: m.packageMd5 },
        });
      } catch (err) {
        return rejectBeforeDownload("transaction-write-failed", err);
      }

      machine.transition("download-begin");
      publish({
        targetProductVersion: m.version,
        releaseNote: m.releaseNote,
        updateDate: m.updateDate,
        message: null,
        force: m.force,
        forceSource: usePreloginCheck ? "pre-login" : m.force ? "post-login" : null,
        betaOnly: m.betaOnly,
        packageSize: m.packageSize,
        packageMd5: m.packageMd5,
        progress: { received: 0, total: m.packageSize },
      });

      // 下载前网络探测:网络不通给出明确提示,不发起下载(也不上报,未占用名额)。
      log(`update: → HEAD ${m.downloadUrl} (network probe, timeout=${probeTimeoutMs}ms)`);
      const probe = await probeDownloadUrl({ url: m.downloadUrl, fetchImpl, timeoutMs: probeTimeoutMs });
      log(
        `update: ← probe reachable=${probe.reachable}${probe.status != null ? ` HTTP ${probe.status}` : ""}${probe.contentType ? `, content-type ${probe.contentType}` : ""}${probe.usedGetFallback ? " (GET fallback: HEAD failed)" : ""}${probe.detail ? ` (${probe.detail})` : ""}`,
      );
      if (!probe.reachable) {
        machine.transition("download-failed");
        await markTransactionFailed();
        fail("download", "network-unreachable", probe.detail);
        return { shouldUpdate: true, reason: "network-unreachable" };
      }

      let downloaded;
      log(`update: → GET ${m.downloadUrl} (expected=${m.packageSize} bytes, Range resume)`);
      try {
        downloaded = await runDownload(
          m.downloadUrl,
          m.packageSize,
          ({ received, total }) => {
            publish({ progress: { received, total } });
          },
          packageDir,
        );
      } catch (err) {
        log(`update: download failed: ${err instanceof Error ? err.message : String(err)}`);
        machine.transition("download-failed");
        await markTransactionFailed();
        fail("download", "download-failed", err instanceof Error ? err.message : String(err));
        await reportDownload(m.version, "fail", m.id);
        return { shouldUpdate: true, reason: "download-failed" };
      }
      log(`update: ← download done: ${downloaded.size} bytes (resumedFrom=${downloaded.resumedFrom}) → ${downloaded.filePath}`);

      machine.transition("download-done");
      publish();

      const verifyResult = await verifyWithOneRedownload({
        filePath: downloaded.filePath,
        expectedSize: m.packageSize,
        expectedMd5: m.packageMd5,
        redownload: async () => {
          await runDownload(m.downloadUrl, m.packageSize, undefined, packageDir);
        },
      });

      if (!verifyResult.ok) {
        machine.transition("verify-failed");
        await markTransactionFailed();
        fail("verify", verifyResult.failReason ?? "verify-failed", verifyResult.detail);
        await reportDownload(m.version, "fail", m.id);
        return { shouldUpdate: true, reason: "verify-failed" };
      }

      // 校验通过:重命名为可手动安装的最终文件名(下载器产出的是 package.part)。
      const fileName = buildPackageFileName({
        productVersion: m.version,
        platform: identity.platform,
        packageType: identity.packageType,
      });
      const finalPath = path.join(packageDir, fileName);
      try {
        await rm(finalPath, { force: true });
        await rename(downloaded.filePath, finalPath);
      } catch (err) {
        machine.transition("verify-failed");
        await markTransactionFailed();
        fail("verify", "rename-failed", err instanceof Error ? err.message : String(err));
        await reportDownload(m.version, "fail", m.id);
        return { shouldUpdate: true, reason: "rename-failed" };
      }

      try {
        await markTransaction("downloaded", {
          artifact: {
            expectedSize: m.packageSize,
            packageMd5: m.packageMd5,
            packagePath: finalPath,
            fileName,
          },
        });
      } catch (err) {
        machine.transition("verify-failed");
        fail("verify", "transaction-write-failed", err instanceof Error ? err.message : String(err));
        await reportDownload(m.version, "fail", m.id);
        return { shouldUpdate: true, reason: "transaction-write-failed" };
      }

      machine.transition("verify-done");
      publish({ progress: null, packagePath: finalPath, packageFileName: fileName });
      // 只保留最新一版:本轮下载成功后清理历史版本目录(下载/校验失败时不清——
      // 旧包可能仍是有效的待安装版本,不得因新一轮失败而被毁)。
      await cleanupStaleVersionDirs(packageDir);
      emitEvent("ota.download_result", {
        "ota.status": "success",
        "ota.result": "downloaded",
        "ota.target_version": m.version,
        "ota.trigger": trigger,
        "ota.bytes": downloaded.size,
      });
      // 下载+校验成功:上报下载完成,释放云端下载名额(上报失败不阻塞主流程)。
      await reportDownload(m.version, "success", m.id);
      return { shouldUpdate: true, reason: "downloaded" };
    },

    /**
     * 「打开安装包」(macOS/Linux):打开安装包所在文件夹并选中它(具体打开方式由
     * 调用方注入的 reveal 实现,见 reveal-package.mjs)。安装由用户手动完成。
     * @returns {Promise<{ ok: boolean, detail?: string }>}
     */
    async revealPackage() {
      const resolved = await resolveDownloadedPackage();
      if ("error" in resolved) {
        return { ok: false, detail: resolved.error };
      }
      if (typeof reveal !== "function") {
        return { ok: false, detail: "reveal is not wired" };
      }
      try {
        return (await reveal(resolved.filePath)) ?? { ok: true };
      } catch (err) {
        return { ok: false, detail: err instanceof Error ? err.message : String(err) };
      }
    },

    /**
     * 「重启更新」(Windows):登记「客户端退出后启动安装包」(注入的 launch 实现,
     * 见 installer-launch.mjs)。退出由渲染层在登记成功后执行 —— 与 revealPackage
     * 同构(交接成功才退出),只是交接方式从「打开所在文件夹」换成「启动安装包」。
     * @returns {Promise<{ ok: boolean, detail?: string }>}
     */
    async launchInstaller() {
      const resolved = await resolveDownloadedPackage();
      if ("error" in resolved) {
        return { ok: false, detail: resolved.error };
      }
      if (typeof launch !== "function") {
        return { ok: false, detail: "launch is not wired" };
      }
      try {
        return (await launch(resolved.filePath)) ?? { ok: true };
      } catch (err) {
        return { ok: false, detail: err instanceof Error ? err.message : String(err) };
      }
    },

    /**
     * 启动恢复:从事务文件恢复「已下载待安装」状态(强制更新据此恢复阻断)。
     * - 无记录 → idle;
     * - 目标版本不比当前版本新(相等/更旧/无法解析;用户手动安装或已升到更高
     *   版本后重启) → 清记录回 idle;
     * - 记录为 downloaded 且安装包仍在 → 恢复 downloaded;
     * - 其余(下载中断/校验失败/安装包缺失) → 清记录回 idle。
     * 版本高低只按 productVersion 命名规则比较（云端不返回 versionCode，见
     * @openwork/types/product-version）。
     * @returns {Promise<UpdateViewState>}
     */
    async resume() {
      let identity = null;
      try {
        identity = await resolveIdentity();
      } catch {
        /* 身份解析失败不阻塞启动：仅跳过「已装目标版本」判定，downloaded 记录仍照常恢复 */
      }
      if (identity) {
        publish({ currentProductVersion: identity.productVersion });
      }

      let txn = null;
      try {
        txn = await readTrustedTransaction();
      } catch (err) {
        log(`update: read transaction failed on resume: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (!txn) return view;

      const targetProductVersion = txn.targetProductVersion;
      // 已装目标版本判定：目标必须严格新于当前版本才恢复。相等、更旧或任一侧
      // 无法解析都视为过期事务 —— 继续恢复会把旧安装包重新提示安装（降级）。
      // identity 解析失败为 null 时不判定（下方 downloaded 恢复不依赖 identity）。
      const targetIsNewer =
        identity != null &&
        isProductVersionNewer(targetProductVersion, identity.productVersion) === true;
      if (identity != null && !targetIsNewer) {
        log(
          `update: resume cleared stale transaction (installed ${identity.productVersion}, target ${targetProductVersion ?? "<null>"})`,
        );
        await resetToIdle();
        return view;
      }

      const packagePath = txn.artifact?.packagePath;
      if (txn.state === "downloaded" && packagePath) {
        if (!(await isPackageInsideDownloadRoot({ downloadDir, packagePath }))) {
          log("update: resume cleared transaction (package file missing)");
          await resetToIdle();
          return view;
        }
        machine.restore("downloaded");
        publish({
          targetProductVersion: txn.targetProductVersion ?? null,
          releaseNote: txn.releaseNote ?? null,
          updateDate: txn.updateDate ?? null,
          force: txn.force === true,
          betaOnly: txn.betaOnly === true,
          packageSize: txn.artifact?.expectedSize ?? null,
          packageMd5: txn.artifact?.packageMd5 ?? null,
          packagePath,
          packageFileName: txn.artifact?.fileName ?? null,
          message: null,
          error: null,
        });
        log(`update: resumed downloaded transaction (target=${txn.targetProductVersion}, force=${txn.force === true})`);
        return view;
      }

      log(`update: resume cleared transaction in state ${txn.state ?? "unknown"}`);
      await resetToIdle();
      return view;
    },

    /**
     * 启动时强更检查注入：用 /notice/force-update/check 的结果直接设置
     * force-update-available 视图，不经过 OTA check-update API。
     * 与登录流程剥离，未登录也适用；用户点「去更新」时才走 OTA 链路拿
     * downloadUrl 并下载。此中间态不写事务文件、不跨重启持久化。
     * 目标版本明确旧于当前版本时不注入（返回 false），避免服务端记录异常把用户
     * 引向降级；相等或无法比较时保持服务端权威（同版本号不同构建无法区分，允许强更）。
     * 只读取这三个字段；测试会故意传入 currentVersion/latestVersion 等别名，必须被忽略。
     * @param {{ versionName?: string | null, updateDesc?: string | null, publishTime?: string | null } & Record<string, unknown>} meta
     * @returns {boolean} 是否已注入强更视图
     */
    injectForceUpdate(meta) {
      // 字段映射契约:启动期 /notice/force-update/check 命中后由调用方把响应
      // 强转为 { versionName, updateDesc, publishTime } 后传入;只认 versionName
      // 作为 getdownurl 的强更目标版本号,严禁用 currentVersion(target) / latestVersion
      // / targetVersion 等任何别名代替,避免把「当前安装包版本」错传到强更接口。
      const { unknownKeys, raw } = assertForceUpdateMeta(meta);
      if (
        view.currentProductVersion &&
        compareProductVersions(meta.versionName, view.currentProductVersion) === -1
      ) {
        log(
          `update: injectForceUpdate ignored (target=${meta.versionName ?? "<null>"} older than installed ${view.currentProductVersion})`,
        );
        return false;
      }
      view = {
        ...view,
        targetProductVersion: normalizeProductVersion(meta.versionName) ?? meta.versionName ?? null,
        releaseNote: meta.updateDesc ?? null,
        updateDate: meta.publishTime ?? null,
        message: null,
        force: true,
        forceSource: "pre-login",
        packageSize: null,
        packageMd5: null,
        packagePath: null,
        packageFileName: null,
        progress: null,
        error: null,
      };
      publish();
      // 透传原始注入参数与未知字段,便于排查上游协议变更;不影响强制更新路径。
      log(
        `update: injectForceUpdate targetVersion=${meta.versionName ?? "<null>"} ` +
          `desc=${meta.updateDesc ? "<set>" : "<null>"} ` +
          `publishTime=${meta.publishTime ?? "<null>"} ` +
          `unknownKeys=${unknownKeys.join(",") || "<none>"} ` +
          `rawKeys=${Object.keys(raw).join(",") || "<empty>"}`,
      );
      return true;
    },
  };
}

/**
 * 注入字段映射守卫:仅识别 { versionName, updateDesc, publishTime } 三个字段。
 * 命名规则:出现常见别名(latestVersion / targetVersion / currentVersion / version 等)
 * 视为调用方与上游协议错配,绝不静默回退 —— 把原值与未知字段一并回传供调用方
 * 调整映射。
 * @param {object} meta
 */
function assertForceUpdateMeta(meta) {
  const ALLOWED = new Set(["versionName", "updateDesc", "publishTime"]);
  const raw = (meta && typeof meta === "object" ? meta : {}) ?? {};
  const unknownKeys = Object.keys(raw).filter((k) => !ALLOWED.has(k));
  return { unknownKeys, raw };
}
