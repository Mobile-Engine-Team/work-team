// 更新云客户端：与云侧更新服务交互的纯函数集合。
//
// 对齐最新云端 OTA 协议（《软件升级接口详细设计》修订版；baseUrl 为
// 网关 origin + 协议路径基准，由 endpoints.mjs#updateApiBaseUrl 派生）：
//   POST {baseUrl}/check-update        版本检测 → manifest（字段见下）
//   GET  {downloadUrl}                 下载（服务端 302 → nginx；downloadUrl 由 check 响应给出）
//   POST {baseUrl}/download/report     下载完成报告（释放下载名额）
//
// manifest 字段契约（最新云端协议，冻结，字段名不得改）：
//   hasUpdate: boolean       canDownload: boolean     latestVersion: string
//   packageMd5: string       packageSize: number      downloadUrl: string
//   updateDesc: string       message?: string         retryAfter?: number
//   isForceUpdate?: boolean（可选，缺省 false）  updateDate?: string（可选，缺省 null）
//   id?: string | number（可选：云端升级记录 id，客户端原样透传，下载完成后随
//     download/report 回传；缺省/非标量 → null）
//   releaseType?: number（可选：版本类型 1 内测 / 2 普通 / 3 内测和普通）。客户端
//     只在「明确为 1」时把完成提示标注成内测版（normalizeManifest 的 betaOnly），
//     2/3/缺省都不标注 —— 3 是同时面向内测与普通用户，标注会让普通用户误以为
//     自己拿到的是内测包
//
// 版本判定（云端已确认不返回 latestVersionCode）：只能按 latestVersion 与当前
// productVersion 的命名规则排序，见 @openwork/types/product-version。hasUpdate 只
// 表示服务端认为「有更新」，客户端仍会拒绝 latestVersion 不比当前版本新的响应，
// 防止服务端记录/渠道异常把低版本当成升级包下发。
//
// 设计约定：
//   - `fetch` 以参数注入（fetchImpl），不依赖全局，便于单测；运行期由调用方传入全局 fetch。
//   - 与 `identity.mjs` 解耦：请求体字段一律由调用方（coordinator 经 resolveRequester）组装
//     传入，本模块不 import identity，也不读 env / 文件。
//   - 网络错误、非 2xx、响应体非 JSON 一律抛带清晰消息的 Error，绝不吞掉；
//     「检查失败」与「没有更新」是两个概念，前者靠抛错表达，后者走 evaluateCheckResponse。

import {
  formatProductVersion,
  isProductVersionNewer,
  parseProductVersion,
} from "@openwork/types/product-version";

/**
 * 注入的 fetch：只声明本模块实际用到的最小结构，真实 fetch（返回 Response）与
 * 测试桩（返回 { ok, status, statusText, json, text }）都可赋值。
 * @typedef {(input: string | URL, init?: {
 *   method?: string,
 *   headers?: Record<string, string>,
 *   body?: string,
 *   signal?: AbortSignal,
 * }) => Promise<{
 *   ok: boolean,
 *   status: number,
 *   statusText: string,
 *   json(): Promise<any>,
 *   text(): Promise<string>,
 * }>} UpdateFetchImpl
 */

/**
 * 版本检测请求体（最新云端协议字段，由 identity.mjs#buildUpdateRequest 组装）。
 * @typedef {{
 *   userId: string | null,
 *   deviceId: string | null,
 *   appType: string,
 *   osPlatform: string,
 *   osArch: string,
 *   osVersion: string | null,
 *   packageType: string,
 *   currentVersion: string,
 * }} UpdateRequester
 */

/** canDownload=true 时下载字段的校验表（有新版且可下载，字段必须完整）。
 *  releaseType 属可选展示信息：缺省或非法值只是不标注内测版，不影响检查与下载。 */
const MANIFEST_FIELD_CHECKS = Object.freeze({
  latestVersion: (value) => typeof value === "string",
  canDownload: (value) => value === true,
  packageMd5: (value) => typeof value === "string",
  packageSize: (value) => typeof value === "number" && Number.isFinite(value) && value > 0,
  // downloadUrl 直接决定后续下载，空串按非法处理。
  downloadUrl: (value) => typeof value === "string" && value.length > 0,
  updateDesc: (value) => typeof value === "string",
});

function manifestFieldsValid(manifest) {
  return Object.entries(MANIFEST_FIELD_CHECKS).every(([key, check]) => check(manifest?.[key]));
}

/**
 * 升级记录 id 归一（协议 id 可为字符串或数字，客户端不解释其语义）：
 * 标量字符串/数字原样透传，缺省或非标量 → null。
 * 不进 MANIFEST_FIELD_CHECKS：旧服务端不下发该字段时，检查与下载照常，只在
 * download/report 里按 null 上报（下发与回传必须同一事实源，客户端不本地生成）。
 * @param {unknown} value
 * @returns {string | number | null}
 */
function normalizeReleaseId(value) {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

/**
 * 协议响应 → 内部 manifest（coordinator 消费的稳定字段名）。
 * latestVersion → version、updateDesc → releaseNote、
 * isForceUpdate → force（可选，缺省 false）、updateDate → updateDate（可选，缺省 null）、
 * id → id（可选：云端升级记录 id，原样透传，供 download/report 回传；缺省/非标量 → null）、
 * releaseType → betaOnly（严格按数字 1 判定：内测专用发布才标注内测版；2/3/缺省/字符串
 * "1" 等非数字值都是 false，判定口径与 force 的 isForceUpdate===true 一致）。
 * @param {object} response
 * @returns {{
 *   id: string | number | null,
 *   userId: string | null,
 *   version: string,
 *   packageMd5: string | null,
 *   packageSize: number | null,
 *   downloadUrl: string | null,
 *   releaseNote: string,
 *   force: boolean,
 *   betaOnly: boolean,
 *   updateDate: string | null,
 *   message: string | null,
 *   retryAfter: number,
 * }}
 */
/**
 * 把云端/强更接口下发的版本号规范成对外展示的 MW-Vx.y.z；无法解析时原样返回。
 * 云端门户可能录入 x.x.x 或 Vx.x.x，页面与下载链统一显示/使用 MW-V 前缀。
 * @param {unknown} value
 * @returns {string | null}
 */
export function normalizeProductVersion(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = parseProductVersion(trimmed);
  return parsed ? formatProductVersion(parsed) : trimmed;
}

export function normalizeManifest(response) {
  return {
    id: normalizeReleaseId(response.id),
    // userId：仅登录前 getdownurl 下发（服务端生成的队列/下载记录用户 ID，
    // download/report 必须原样回传）；OTA check-update 无此字段 → null。
    userId: typeof response.userId === "string" && response.userId.length > 0 ? response.userId : null,
    version: normalizeProductVersion(response.latestVersion) ?? String(response.latestVersion ?? ""),
    packageMd5: typeof response.packageMd5 === "string" ? response.packageMd5 : null,
    packageSize: typeof response.packageSize === "number" ? response.packageSize : null,
    downloadUrl: typeof response.downloadUrl === "string" ? response.downloadUrl : null,
    releaseNote: typeof response.updateDesc === "string" ? response.updateDesc : "",
    force: response.isForceUpdate === true,
    betaOnly: response.releaseType === 1,
    updateDate: typeof response.updateDate === "string" ? response.updateDate : null,
    message: typeof response.message === "string" ? response.message : null,
    retryAfter:
      typeof response.retryAfter === "number" && Number.isFinite(response.retryAfter)
        ? response.retryAfter
        : 0,
  };
}

/**
 * POST JSON 并返回解析后的响应体。网络错误 / 非 2xx / 响应体非 JSON 一律抛错。
 * @param {UpdateFetchImpl} fetchImpl
 * @param {string} url
 * @param {object} body
 * @param {{ signal?: AbortSignal, action: string }} options
 */
async function postJson(fetchImpl, url, body, { signal, action }) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      ...(signal === undefined ? {} : { signal }),
    });
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    throw new Error(`${action} failed: cannot reach ${url} (${cause})`);
  }
  if (!response.ok) {
    let detail = "";
    try {
      detail = await response.text();
    } catch {
      // 响应体不可读时忽略细节
    }
    const suffix = detail ? `: ${detail.slice(0, 200)}` : "";
    // httpStatus 附在错误对象上：调用方据此区分确定性失败（4xx，不重试）与
    // 可重试失败（5xx / 无 status 的网络错误）——download/report 的有限退避依赖它。
    throw Object.assign(
      new Error(`${action} failed: HTTP ${response.status} ${response.statusText} for ${url}${suffix}`),
      { httpStatus: response.status },
    );
  }
  try {
    return await response.json();
  } catch (error) {
    throw new Error(`${action} failed: response from ${url} is not valid JSON (${error instanceof Error ? error.message : error})`);
  }
}

/**
 * 版本检测：POST {baseUrl}/check-update。
 * @param {{ baseUrl: string, fetchImpl: UpdateFetchImpl, requester: UpdateRequester, signal?: AbortSignal }} options
 * @returns {Promise<object>} 原样协议响应对象（字段契约见文件头）。
 */
export async function checkUpdate({ baseUrl, fetchImpl, requester, signal }) {
  return postJson(fetchImpl, `${baseUrl}/check-update`, requester, { signal, action: "update check" });
}

/**
 * getdownurl 请求体组装（纯函数）：versionName（强更目标版本，必填）/osPlatform 必填，
 * Linux 另需 osArch/packageType，appType/osVersion/deviceId 可选；**不含 userId /
 * currentVersion**。coordinator 的请求日志也用它，保证日志与线上请求同一份事实。
 * @param {UpdateRequester} requester
 * @param {string} versionName 强更目标版本
 */
export function buildPreloginCheckBody(requester, versionName) {
  return {
    versionName,
    osPlatform: requester.osPlatform,
    osArch: requester.osArch,
    packageType: requester.packageType,
    deviceId: requester.deviceId,
    appType: requester.appType,
    osVersion: requester.osVersion,
  };
}

/**
 * 登录前版本检测（getdownurl）：POST 完整接口地址 url（由调用方组装，本模块不管拼接）。
 * 登录前强更「去更新」专用 —— OTA /check-update 要求 userId 非空（未登录返回
 * HTTP 400「userId不能为空」），登录前场景改调此无需鉴权的接口。
 * 请求体**不含 userId**：versionName（强更目标版本，必填）/osPlatform 必填，Linux 另需
 * osArch/packageType，appType/osVersion/deviceId 可选；服务端生成 userId 与记录 id 经
 * 响应下发，端侧由 normalizeManifest 提取后原样透传给 download/report 释放队列。
 * 响应体无 code/message/data 外层，直读 CheckUpdateResp（字段契约见文件头 + userId）。
 * @param {{ url: string, fetchImpl: UpdateFetchImpl, requester: UpdateRequester,
 *   versionName: string, signal?: AbortSignal }} options
 * @returns {Promise<object>} 原样协议响应对象（字段契约见文件头）。
 */
export async function checkUpdatePrelogin({ url, fetchImpl, requester, versionName, signal }) {
  return postJson(fetchImpl, url, buildPreloginCheckBody(requester, versionName), { signal, action: "prelogin update check" });
}

/**
 * 拒升判定（纯函数）：对 checkUpdate 返回的协议响应做防御性校验。
 * 版本高低只按 latestVersion 与当前 productVersion 的命名规则比较（云端不下发
 * versionCode）；latestVersion 不比当前版本新、或任一侧无法解析时都不升级。
 * 产品版本统一为 MW-Vx.y.z（见 @openwork/types/product-version），旧 JZA-MW 版本线
 * 不再参与比较。
 * @param {object|null|undefined} response
 * @param {string} currentProductVersion 当前安装版本（MW-Vx.y.z）
 * @returns {{ shouldUpdate: boolean, reason?: string, manifest?: object }}
 *   reason 取值：no-update | invalid-manifest | invalid-version | version-not-newer |
 *   download-throttled；通过时附规范化的内部 manifest（字段名见 normalizeManifest）。
 */
export function evaluateCheckResponse(response, currentProductVersion) {
  if (!response || response.hasUpdate !== true) return { shouldUpdate: false, reason: "no-update" };
  // 有新版但暂不可下载（下载人数已满）：协议该响应无 downloadUrl/md5/size，
  // 不能走 manifestFieldsValid 校验，单独分流为 download-throttled。
  if (response.canDownload === false) {
    return { shouldUpdate: false, reason: "download-throttled", manifest: normalizeManifest(response) };
  }
  if (!manifestFieldsValid(response)) return { shouldUpdate: false, reason: "invalid-manifest" };
  const newer = isProductVersionNewer(response.latestVersion, currentProductVersion);
  if (newer === null) return { shouldUpdate: false, reason: "invalid-version" };
  if (!newer) return { shouldUpdate: false, reason: "version-not-newer" };
  return { shouldUpdate: true, manifest: normalizeManifest(response) };
}

/**
 * 下载完成报告：POST {baseUrl}/download/report（释放下载名额）。
 * 最新协议请求体（version 为目标版本字符串，status 为字面量 "success"/"fail"——
 * 服务端兼容旧数字串 "1"/"2"，新调用方统一用文字值；id 为 check-update/getdownurl
 * 下发的升级记录 id）：
 *   { userId, deviceId, id, version, status }
 * 登录前强更的 userId/id 必须原样回传 getdownurl 响应下发的值，否则服务端找不到
 * 下载记录（404），队列位置无法释放。
 * 内部语义仍用 success/fail，线格式即字面量直送。
 * @param {{ baseUrl: string, fetchImpl: UpdateFetchImpl, requester: UpdateRequester,
 *   id?: string | number | null, userId?: string | null, version: string, status: "success" | "fail", signal?: AbortSignal }} options
 *   id 传规范化后的 manifest.id（见 normalizeManifest）；缺省/为 null 时按 null 上报。
 *   userId 显式覆盖 requester.userId（登录前强更传 getdownurl 下发的 userId）；缺省用 requester.userId。
 * @returns {Promise<object>} 服务端响应体（如 { success: true }）。
 */
export async function reportDownloadResult({ baseUrl, fetchImpl, requester, id = null, userId, version, status, signal }) {
  if (status !== "success" && status !== "fail") {
    throw new Error(`download report failed: status must be "success" or "fail", got ${JSON.stringify(status)}`);
  }
  return postJson(
    fetchImpl,
    `${baseUrl}/download/report`,
    {
      userId: userId ?? requester.userId,
      deviceId: requester.deviceId,
      id,
      version,
      status,
    },
    { signal, action: "download report" },
  );
}
