// 组件按需下发：随包归档里没有的组件（当前是 LibreOffice）在用户真正要用预览/解析时
// 就地下载安装包、解压到组件目录，完成后由调用方刷新内嵌 server 的 officeConverterBin
// ——用户不需要重启 app，也不需要等：下载/解压都在后台跑，失败只回一个终态不影响其它功能。
//
// 下载方式（2026-10-30 起）：固定走文件服务的 getobject 接口
//   {MOBILEWORK_FILE_SERVICE_BASE}/management/api/v1/download/getobject?source=&objectKey=&fileName=
// 不再使用后端签发的预签名直连地址，也不再做「过期续签」——原 TEMP-PRESIGN 那套已整体删除。
// 文件服务要求登录令牌（2026-11-03 起）：请求带 `Authorization: Bearer`，令牌取自登录态
// （resolveOidcAccessToken，与 knowledge-cloud-sync.mjs 同一口径）；未登录时按无令牌请求，
// 由服务端的 400/401 转成「请先登录」提示。
//
// 配置来自环境文件（apps/desktop/.env.<env>），按「平台（Linux 再分国产化发行版）+ 架构」
// 各配一条 objectKey（对象在桶内的路径）；source / fileName 有全局默认值。
// 同一份 .env 会打进 mac/win/linux 三平台，运行期只认自己那一条（不回落到通用键，
// 避免把 A 平台的组件包下给 B 平台）。版本比对的口径见 component-version.mjs。
// 国产化分类口径对齐 MOA 客户端：/etc/os-release 是 uos（或全文含 uos）→ 统信，其余 → 麒麟。
//
// 进度：下载（0-90）→ 解压（90-96）→ 就位（98-100），整数百分比、单调不减，
// 经 onProgress 回调交给主进程广播给渲染层（需求 4.2「展示整数进度信息与进度条」）。
//
// 断点续传：半成品留在 .download/libreoffice.7z.partial，失败后下次带 Range 从断点续；
// 服务端回 200（不支持 Range）则从头重下；校验失败会删掉半成品，避免在坏数据上继续累加。

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { cp, mkdir, rename as renamePath, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { nodeReadableFromWeb } from "./web-stream.mjs";

import { isVersionOutdated, readInstalledVersion, writeInstalledVersion } from "./component-version.mjs";
import { fileDownloadBaseUrl, readRuntimeEnv } from "./endpoints.mjs";
import { resolveOidcAccessToken } from "./oidc.mjs";
import { readOsRelease, readOsReleaseText } from "./os-release.mjs";
import { ARCHIVE_FORMAT_7Z, extractArchive } from "./sidecar-archives.mjs";

/** 组件配置键名前缀（键名权威只在这里；env 文件按它填值）。 */
export const COMPONENT_ENV_PREFIX = "MW_LIBREOFFICE_COMPONENT";
/** getobject 的 `source` 默认值（桶名 `mobilework-file-plugin` 去掉前缀）。 */
const DEFAULT_COMPONENT_SOURCE = "plugin";
/** getobject 的 `fileName` 默认值（只影响响应的 Content-Disposition）。 */
const DEFAULT_COMPONENT_FILE_NAME = "libreoffice.7z";

/**
 * 组件配置键名：`<PREFIX>_<OBJECT_KEY|SHA256|VERSION>_<PLATFORM>[_<DISTRO>]_<ARCH>`。
 * Linux 带国产化发行版段（对齐 MOA：麒麟/统信），其余平台不带：
 *   `MW_LIBREOFFICE_COMPONENT_OBJECT_KEY_LINUX_KYLIN_X64`
 *   `MW_LIBREOFFICE_COMPONENT_OBJECT_KEY_LINUX_UOS_ARM64`
 *   `MW_LIBREOFFICE_COMPONENT_OBJECT_KEY_DARWIN_ARM64`
 *   `MW_LIBREOFFICE_COMPONENT_OBJECT_KEY_WIN32_X64`
 *   `MW_LIBREOFFICE_COMPONENT_VERSION_WIN32_X64`
 * @param {"OBJECT_KEY" | "SHA256" | "VERSION"} kind
 * @param {{ platform: string, arch: string, distro?: string | null }} target
 */
export function componentEnvKey(kind, { platform, arch, distro }) {
  const segments = [COMPONENT_ENV_PREFIX, kind, platform.toUpperCase()];
  if (platform === "linux") {
    if (!distro) throw new Error("Linux 组件键名缺少发行版（distro）");
    segments.push(distro.toUpperCase());
  }
  segments.push(arch.toUpperCase());
  return segments.join("_");
}

/**
 * 国产化发行版判定，口径对齐 MOA 客户端（MOA3.0/src/renderer/common/config.js:44-60）：
 * MOA 是「os-release 全文含 "uos" → 统信，否则一律按麒麟」。这里在本机 ID 可信时先用 ID
 * 精确判定（更准），ID 判不出再按 MOA 的全文匹配兜底，最后落到麒麟 —— 因此**永远有值**，
 * 不存在“识别不出发行版 → 不下载”的分支。
 * @returns {"UOS" | "KYLIN"}
 */
export function resolveLinuxDistro({ osRelease = readOsRelease(), osReleaseText = readOsReleaseText() } = {}) {
  const id = String(osRelease?.ID ?? "").trim().toLowerCase();
  if (id === "uos") return "UOS";
  if (id.includes("kylin")) return "KYLIN";
  return String(osReleaseText ?? "").toLowerCase().includes("uos") ? "UOS" : "KYLIN";
}


/** 进度日志的百分比刻度。 */
export const PROGRESS_MARKS = Object.freeze([30, 60, 90, 100]);

/**
 * 本机的组件目标（平台 + 国产化发行版 + 架构）—— 地址查询的唯一入参形态。
 * 单独抽出来是因为将来换接口下发时，接口大概率也是按这个键去问服务端。
 * @param {{ platform?: string, arch?: string, distro?: string | null }} [target]
 * @returns {{ platform: string, arch: string, distro: string | null }}
 */
export function resolveComponentTarget({
  platform = process.platform,
  arch = process.arch,
  distro = platform === "linux" ? resolveLinuxDistro() : null,
} = {}) {
  return { platform, arch, distro };
}

/**
 * 【来源实现①·当前在用】从打包进安装包的 .env 配置里读对象路径、校验和与版本。
 *
 * 键名规则见 componentEnvKey（`MW_LIBREOFFICE_COMPONENT_OBJECT_KEY_<平台>[_<发行版>]_<架构>`）。
 * readEnv 由调用方注入（主进程传 endpoints.readRuntimeEnv：process.env 优先、回落 env 文件），
 * 本函数不自己读文件，好处是测试可以直接塞桩，不必碰真实配置。
 *
 * @param {{ platform?: string, arch?: string, distro?: string | null }} target
 * @param {{ readEnv?: (key: string) => string | undefined | null }} [options]
 * @returns {{ objectKey: string, source: string, fileName: string, sha256: string, version: string, objectKeyKey: string, sha256Key: string, versionKey: string, configSource: "env" }}
 */
export function resolveComponentConfigFromEnv(target = {}, { readEnv } = {}) {
  const { platform, arch, distro } = resolveComponentTarget(target);
  const objectKeyKey = componentEnvKey("OBJECT_KEY", { platform, arch, distro });
  const sha256Key = componentEnvKey("SHA256", { platform, arch, distro });
  const versionKey = componentEnvKey("VERSION", { platform, arch, distro });
  // 版本允许一条通用键兜底（MW_LIBREOFFICE_COMPONENT_VERSION）：同一发版各平台组件版本一致，
  // 逐平台重复填容易漏填；objectKey 与校验和仍严格逐平台，避免下错包。
  const version = (readEnv?.(versionKey) ?? "").trim() || (readEnv?.(COMPONENT_ENV_PREFIX + "_VERSION") ?? "").trim();
  // source / fileName 是接口的固定参数（各平台一致），允许全局覆盖，不逐平台重复填。
  const source = (readEnv?.(COMPONENT_ENV_PREFIX + "_SOURCE") ?? "").trim() || DEFAULT_COMPONENT_SOURCE;
  const fileName = (readEnv?.(COMPONENT_ENV_PREFIX + "_FILE_NAME") ?? "").trim() || DEFAULT_COMPONENT_FILE_NAME;
  return {
    objectKey: (readEnv?.(objectKeyKey) ?? "").trim(),
    source,
    fileName,
    sha256: (readEnv?.(sha256Key) ?? "").trim(),
    version,
    objectKeyKey,
    sha256Key,
    versionKey,
    configSource: "env",
  };
}

/**
 * 【唯一扩展点】解析本机要下载的组件对象路径、校验和与「云端版本」。
 *
 * 现在读的是打包进包的 .env（见 resolveComponentConfigFromEnv）；下一期若要改成
 * “登录后由接口下发”（按设备/租户返回不同的组件地址与版本），只需二选一：
 *   a) 新写一个来源函数 `(target) => ({ objectKey, source, fileName, sha256, version })`，通过 configSource 传进来；
 *   b) 直接把本函数体换成接口调用。
 * 调用方（main.mjs#provisionLibreofficeComponent）、下载与解压逻辑都不需要改。
 *
 * ⚠️ 本函数刻意声明为 async：接口实现必然是异步的，签名先留成 Promise，
 * 以后换实现时不用再改一遍调用方（env 实现内部是同步的，await 一次开销可忽略）。
 *
 * @param {{ platform?: string, arch?: string, distro?: string | null }} target
 * @param {{
 *   readEnv?: (key: string) => string | undefined | null,
 *   configSource?: (target: object, deps: { readEnv?: Function }) => object | Promise<object>,
 * }} [options]
 * @returns {Promise<{ objectKey: string, source: string, fileName: string, sha256: string, version: string, objectKeyKey: string | null, sha256Key: string | null, versionKey: string | null, configSource: string }>}
 */
export async function resolveComponentAddress(target = {}, {
  readEnv,
  configSource = resolveComponentConfigFromEnv,
} = {}) {
  const config = await configSource(target, { readEnv });
  return {
    objectKey: String(config?.objectKey ?? "").trim(),
    source: String(config?.source ?? "").trim() || DEFAULT_COMPONENT_SOURCE,
    fileName: String(config?.fileName ?? "").trim() || DEFAULT_COMPONENT_FILE_NAME,
    sha256: String(config?.sha256 ?? "").trim(),
    version: String(config?.version ?? "").trim(),
    objectKeyKey: config?.objectKeyKey ?? null,
    sha256Key: config?.sha256Key ?? null,
    versionKey: config?.versionKey ?? null,
    configSource: config?.configSource ?? "unknown",
  };
}

/** 组件的平台入口（与 runtime.resolveSofficeBin 的 sidecar 入口保持一致）。 */
export function componentEntryPath(componentsRoot, platform = process.platform) {
  const entry =
    platform === "darwin"
      ? join("LibreOffice.app", "Contents", "MacOS", "soffice")
      : platform === "win32"
        ? join("program", "soffice.exe")
        : join("program", "soffice");
  return join(componentsRoot, "libreoffice", entry);
}

/** 组件是否已装好：入口二进制存在即可（与 resolveSofficeBin 的判定同口径）。 */
export function isComponentInstalled(componentsRoot, platform = process.platform) {
  return Boolean(componentsRoot) && existsSync(componentEntryPath(componentsRoot, platform));
}

/**
 * 按 30/60/90/100 记录下载进度；percent 需单调不减。
 * @returns {(percent: number) => void}
 */
export function createProgressReporter(log) {
  let index = 0;
  return (percent) => {
    while (index < PROGRESS_MARKS.length && percent >= PROGRESS_MARKS[index]) {
      log(`下载 ${PROGRESS_MARKS[index]}%`);
      index += 1;
    }
  };
}

/** 下发阶段（渲染层按它选文案：下载中 / 版本过低更新中 / 失败）。
 * @type {{ downloading: "downloading", extracting: "extracting", installing: "installing", done: "done", failed: "failed" }}
 */
export const COMPONENT_PROVISION_PHASES = Object.freeze({
  downloading: "downloading",
  extracting: "extracting",
  installing: "installing",
  done: "done",
  failed: "failed",
});

/** 各阶段在总进度里的区间：下载吃满 0-90，解压/就位只占尾部 10。 */
const DOWNLOAD_PROGRESS_SPAN = 90;

/**
 * 进度上报：日志按 30/60/90/100 打点，渲染层拿到的是整数百分比 + 阶段。
 *
 * 规则：
 * - 百分比单调不减（回退会让进度条往回跳，用户会以为卡住）；
 * - 同一个百分比只在阶段变化时再发一次（阶段切换正是文案要换的时候）；
 * - percent 为 null 表示总长度未知（服务端没给 content-length），此时只发阶段。
 *
 * @param {{ log?: (line: string) => void, onProgress?: (event: {phase: string, percent: number | null, mode: string}) => void, mode?: string }} [options]
 * @returns {(phase: string, percent?: number | null) => void}
 */
export function createProvisionProgress({ log = () => {}, onProgress = () => {}, mode = "install" } = {}) {
  const marks = createProgressReporter(log);
  let lastPercent = -1;
  let lastPhase = null;
  return (phase, percent = null) => {
    const clamped = Number.isFinite(percent) ? Math.max(0, Math.min(100, Math.floor(Number(percent)))) : null;
    if (clamped !== null) {
      if (clamped < lastPercent) return;
      if (clamped === lastPercent && phase === lastPhase) return;
      lastPercent = clamped;
      marks(clamped);
    } else if (phase === lastPhase) {
      return;
    }
    lastPhase = phase;
    onProgress({ phase, percent: clamped, mode });
  };
}

/**
 * 把响应体流式写入文件，边写边报进度并算 sha256。
 *
 * 支持断点续传：`append=true` 时以追加方式写（续传），`alreadyBytes` 是已落盘的字节数，
 * `prefixHash` 是已落盘部分的 sha256（续传时必须传，否则整文件摘要算不出来）。
 *
 * @param {{ headers?: { get?: (name: string) => string | null }, body: ReadableStream<Uint8Array> }} response
 * @param {string} filePath
 * @param {{
 *   report?: (phase: string, percent: number) => void,
 *   expectedSha256?: string,
 *   append?: boolean,
 *   alreadyBytes?: number,
 *   totalBytes?: number,
 *   prefixHash?: import("node:crypto").Hash | null,
 * }} [options]
 */
async function downloadToFile(response, filePath, {
  report = () => {},
  expectedSha256,
  append = false,
  alreadyBytes = 0,
  totalBytes = 0,
  prefixHash = null,
} = {}) {
  const remaining = Number(response.headers?.get?.("content-length") ?? 0);
  const total = totalBytes > 0 ? totalBytes : alreadyBytes + remaining;
  const hash = prefixHash ?? createHash("sha256");
  let written = alreadyBytes;
  const stream = createWriteStream(filePath, append ? { flags: "a" } : {});
  try {
    for await (const chunk of nodeReadableFromWeb(response.body)) {
      hash.update(chunk);
      if (!stream.write(chunk)) {
        await new Promise((done) => { stream.once("drain", () => { done(null); }); });
      }
      written += chunk.length;
      if (total > 0) {
        report(COMPONENT_PROVISION_PHASES.downloading, (written / total) * DOWNLOAD_PROGRESS_SPAN);
      }
    }
  } finally {
    await new Promise((done) => { stream.end(() => { done(null); }); });
  }
  if (total > 0 && written !== total) {
    throw new Error(`下载字节数不匹配（收到 ${written} / 期望 ${total}）`);
  }
  const digest = hash.digest("hex");
  if (expectedSha256 && digest !== expectedSha256.toLowerCase()) {
    // 半成品留着的话，下次续传会在坏数据上继续累加摘要，永远对不上，所以直接删掉重来。
    await rm(filePath, { force: true });
    throw new Error(`sha256 校验失败（实际 ${digest} / 期望 ${expectedSha256}）`);
  }
  return { bytes: written, digest };
}

/** 算已落盘文件的 sha256（续传时用它接着往后续算，避免重下）。 */
async function hashExistingFile(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash;
}

/**
 * 把 URL 变成可以安全写进日志的形式：去掉 query（预签名 URL 的签名、凭据都在 query 里）。
 * @param {string} rawUrl
 */
export function maskComponentUrl(rawUrl) {
  const text = String(rawUrl ?? "").trim();
  if (!text) return "(empty)";
  try {
    const parsed = new URL(text);
    const query = parsed.search ? "?<已隐藏>" : "";
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}${query}`;
  } catch {
    return "(无法解析的地址)";
  }
}

/**
 * 取出被代理地址包裹的真实预签名 URL：下载服务的 `/download/desktop?presignedUrl=…`
 * 形态里，真正的 S3 地址在 query 的 `presignedUrl` 参数里（URL 编码过）。
 * 没有包裹时原样返回。
 * @param {string} rawUrl
 * @returns {string}
 */

/**
 * 读预签名 URL 的过期时间（毫秒时间戳）。不是预签名 URL 或字段缺失 → null。
 * @param {string} rawUrl
 * @returns {number | null}
 */

/**
 * 预签名地址是否已过期（含 60 秒余量）。判断不出过期时间时返回 false（按可用处理）。
 * @param {string} rawUrl
 * @param {{ now?: number, skewMs?: number }} [options]
 */

/**
 * 从 URL 拆出下载服务需要的对象标识。
 * 形如 `http://host:8333/mobilework-file-plugin/u-1001/sess-x/<fileId>?...`：
 * bucket = `mobilework-file-plugin` → source = `plugin`；objectKey = 后两段。
 * @param {string} rawUrl
 * @returns {{ source: string, objectKey: string, userId: string, fileId: string, fileName: string } | null}
 */

/**
 * 拼 getobject 直连地址（`source` + `objectKey` 走 query；`S3 GetObject` 支持 Range）。
 * @param {string} baseUrl
 * @param {{ source: string, objectKey: string, fileName?: string }} target
 */
/**
 * 截断过长的调试文本（排障日志只保留前 N 字符）。
 * @param {string} text
 * @param {number} limit
 */
function truncateForLog(text, limit) {
  const value = typeof text === "string" ? text : String(text ?? "");
  return value.length > limit ? `${value.slice(0, limit)}…（共 ${value.length} 字符，已截断）` : value;
}

export function buildGetObjectUrl(baseUrl, target) {
  const url = new URL(`${String(baseUrl).replace(/\/+$/, "")}/getobject`);
  url.searchParams.set("source", target.source);
  url.searchParams.set("objectKey", target.objectKey);
  if (target.fileName) url.searchParams.set("fileName", target.fileName);
  return url.toString();
}

/** getobject 非 2xx/206 的响应错误（带状态码，调用方按 416 单独处理）。 */
export class ComponentDownloadHttpError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   */
  constructor(status, message) {
    super(message);
    this.name = "ComponentDownloadHttpError";
    /** @type {number} */
    this.status = status;
  }
}

/**
 * 探测远端对象的完整大小（`Range: bytes=0-0` 读 `content-range` 的 total）。
 *
 * 用来判断本地 `.partial` 是不是"上次下载成功、但解压/就位失败"留下的完整包：
 * 大小一致就跳过下载直接解压，既不白拉整包，也不会以"续传起点=文件末尾"去撞 416。
 * 探测失败（服务端不支持 Range、网络抖动）返回 0，调用方按保守路径处理。
 *
 * @param {{ objectKey: string, source?: string, fileName?: string, fetchImpl: Function, downloadBaseUrl: string | null, accessToken?: string }} input
 * @returns {Promise<number>}
 */
export async function probeRemoteTotalBytes({
  objectKey,
  source = DEFAULT_COMPONENT_SOURCE,
  fileName = DEFAULT_COMPONENT_FILE_NAME,
  fetchImpl,
  downloadBaseUrl,
  accessToken = "",
}) {
  if (!downloadBaseUrl || !objectKey) return 0;
  // 与 openComponentDownload 同一条鉴权规则：显式传入优先，否则读登录态。文件服务要求带 token，
  // 不带只会拿 400，探测就白做。
  const explicitToken = typeof accessToken === "string" ? accessToken.trim() : "";
  const token = explicitToken || (await resolveOidcAccessToken().catch(() => "")) || "";
  try {
    const response = await fetchImpl(buildGetObjectUrl(downloadBaseUrl, { source, objectKey, fileName }), {
      method: "GET",
      headers: {
        Range: "bytes=0-0",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    // 探测只要响应头：服务端可能忽略 Range 直接回 200 全量，必须把 body 取消掉，
    // 否则连接和缓冲区会被一个我们根本不用的响应占住。
    try {
      await response?.body?.cancel?.();
    } catch {
      /* 取消失败不影响结论 */
    }
    const total = Number(String(response?.headers?.get?.("content-range") ?? "").split("/")[1] ?? 0);
    return Number.isFinite(total) && total > 0 ? total : 0;
  } catch {
    return 0;
  }
}

/** 目录改名/删除时表示「被别的进程临时占用」的错误码：值得退避重试。 */
const TRANSIENT_FS_CODES = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY", "EEXIST"]);

/**
 * 这个文件系统错误是否属于「临时占用」（Windows 上杀毒软件/索引器扫描刚解压出来的
 * 几千个文件时句柄没释放，目录改名就会 EPERM）。
 * @param {unknown} error
 */
export function isTransientFsError(error) {
  return TRANSIENT_FS_CODES.has(String(/** @type {{ code?: string }} */ (error)?.code ?? ""));
}

/** 人类可读的字节数（日志用）。 @param {number} bytes */
function formatMB(bytes) {
  return `${(Number(bytes) / 1048576).toFixed(1)}MB`;
}

/** 人类可读的耗时。 @param {number} ms */
function formatElapsed(ms) {
  return `${(Number(ms) / 1000).toFixed(1)}s`;
}

/** @param {number} ms */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 把暂存目录就位到目标目录。
 *
 * Windows 允许改名目录的前提是「目录里没有任何文件被别的进程打开」；刚解压出来的几千个
 * 可执行文件正好会被杀毒软件实时扫描，于是 rename 抛 EPERM。这类占用通常几秒内释放，
 * 所以先退避重试；仍失败则退化成逐项拷贝（不做原子替换，但能绕开占用）。
 *
 * @param {string} from
 * @param {string} to
 * @param {{
 *   log?: (line: string) => void,
 *   attempts?: number,
 *   delayMs?: number,
 *   renameImpl?: (from: string, to: string) => Promise<void>,
 *   copyImpl?: (from: string, to: string) => Promise<void>,
 *   removeImpl?: (path: string) => Promise<void>,
 * }} [options]
 * @returns {Promise<"renamed" | "copied">}
 */
export async function moveDirectoryIntoPlace(from, to, {
  log = () => {},
  attempts = 6,
  delayMs = 400,
  renameImpl = renamePath,
  copyImpl = (source, target) => cp(source, target, { recursive: true, force: true }),
  removeImpl = (path) => rm(path, { recursive: true, force: true }),
} = {}) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await renameImpl(from, to);
      return "renamed";
    } catch (error) {
      if (!isTransientFsError(error)) throw error;
      if (attempt === attempts) {
        log(`阶段=就位 占用 code=${error.code} 重试=${attempts}/${attempts} 结论=放弃改名-改用逐项拷贝兜底`);
        break;
      }
      log(`阶段=就位 占用 code=${error.code} 重试=${attempt}/${attempts} 等待=${delayMs * attempt}ms`);
      await delay(delayMs * attempt);
    }
  }
  await copyImpl(from, to);
  try {
    await removeImpl(from);
  } catch (cleanupError) {
    // 目标目录已经就位；暂存清不掉只是留垃圾，不该让整次下发失败。
    log(`阶段=就位 清理暂存失败 code=${/** @type {{ code?: string }} */ (cleanupError)?.code ?? "无"} 目标已就位`);
  }
  return "copied";
}

/**
 * 删目录，遇到临时占用同样退避重试（旧组件目录可能残留 soffice 进程句柄）。
 * @param {string} path
 * @param {{ log?: (line: string) => void, attempts?: number, delayMs?: number, removeImpl?: (path: string) => Promise<void> }} [options]
 */
async function removeDirectoryWithRetry(path, {
  log = () => {},
  attempts = 4,
  delayMs = 300,
  removeImpl = (target) => rm(target, { recursive: true, force: true }),
} = {}) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await removeImpl(path);
      return;
    } catch (error) {
      if (!isTransientFsError(error) || attempt === attempts) throw error;
      log(`阶段=就位 清理旧目录占用 code=${error.code} 重试=${attempt}/${attempts} 等待=${delayMs * attempt}ms`);
      await delay(delayMs * attempt);
    }
  }
}

/**
 * 下载组件包：固定走文件服务的 getobject 接口。
 *   GET {downloadBaseUrl}/getobject?source=&objectKey=&fileName=
 * 需要登录令牌（`Authorization: Bearer`）：文件服务对无令牌请求回 400「token不能为空」。
 * 支持 Range（断点续传）；非 2xx/206 或网络异常直接抛错，由调用方记失败。
 *
 * @param {{
 *   objectKey: string,
 *   source?: string,
 *   fileName?: string,
 *   fetchImpl: Function,
 *   rangeFrom?: number,
 *   downloadBaseUrl?: string | null,
 *   accessToken?: string,
 *   log?: (line: string) => void,
 * }} input
 * @returns {Promise<{ response: any, url: string }>}
 */
export async function openComponentDownload({
  objectKey,
  source = DEFAULT_COMPONENT_SOURCE,
  fileName = DEFAULT_COMPONENT_FILE_NAME,
  fetchImpl,
  rangeFrom = 0,
  downloadBaseUrl = null,
  accessToken = "",
  log = () => {},
}) {
  if (!downloadBaseUrl) throw new Error("未配置文件下载服务地址（MOBILEWORK_FILE_SERVICE_BASE）");
  if (!objectKey) throw new Error("未配置本平台组件对象路径（objectKey）");

  const target = buildGetObjectUrl(downloadBaseUrl, { source, objectKey, fileName });
  // 显式传入优先（测试/特殊场景）；否则读登录态，未登录时为空串 → 服务端 400/401 走登录提示。
  const token = (typeof accessToken === "string" ? accessToken.trim() : "") || (await resolveOidcAccessToken().catch(() => "")) || "";
  const headers = {
    ...(rangeFrom > 0 ? { Range: `bytes=${rangeFrom}-` } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  log(`阶段=下载 请求 地址=${maskComponentUrl(target)} range=${rangeFrom > 0 ? `bytes=${rangeFrom}-` : "无"}${rangeFrom > 0 ? `（从 ${formatMB(rangeFrom)} 续传）` : ""} 鉴权=${token ? "已带" : "未带"}`);

  const response = await fetchImpl(target, { method: "GET", headers });
  const status = Number(response?.status ?? 0);
  // TEMP-DEBUG（排障用，验证完删除）：MW_COMPONENT_DOWNLOAD_DEBUG=1 时把完整请求头与响应体
  // 打进日志。默认关闭——凭据不得进宿主日志，这是仓库硬约束，只在本地排障时临时打开。
  if (readRuntimeEnv("MW_COMPONENT_DOWNLOAD_DEBUG") === "1") {
    log(`调试请求头：${JSON.stringify(headers)}`);
    log(`调试响应：${status} ${JSON.stringify([...(response?.headers?.entries?.() ?? [])])}`);
    try {
      const bodyText = truncateForLog(await response.clone().text(), 2000);
      log(`调试响应体：${bodyText}`);
    } catch (bodyError) {
      log(`调试响应体读取失败：${bodyError?.message ?? bodyError}`);
    }
  }
  if (!response?.ok && status !== 206) {
    // 无令牌时服务端只会回 400/401，给出可操作提示而不是干巴巴的状态码。
    const hint = !token && (status === 400 || status === 401) ? "（下载组件包需要登录，请先登录后重试）" : "";
    throw new ComponentDownloadHttpError(status, `接口下载失败：HTTP ${status || "unknown"}${hint}`);
  }
  log(`阶段=下载 响应 状态=${status || 200} 长度=${formatMB(response?.headers?.get?.("content-length") ?? 0)} 地址=${maskComponentUrl(target)}`);
  return { response, url: target };
}

/**
 * 缺失（或版本低于云端）则下载并解压组件。
 *
 * status：installed（新装好或刚更新）/ present（本来就有且不落后）/ skipped（未配置地址、
 * 组件目录未知）/ failed（下载、校验或解压失败，可重试）。
 * mode：install（本来没有）/ update（本地版本低于云端版本）。
 * @param {{
 *   componentsRoot: string | null | undefined,
 *   objectKey: string,
 *   source?: string,
 *   fileName?: string,
 *   sha256?: string,
 *   version?: string,
 *   log?: (line: string) => void,
 *   onProgress?: (event: { phase: string, percent: number | null, mode: string }) => void,
 *   fetchImpl?: (url: string, init?: { headers?: Record<string, string> }) => Promise<{ ok?: boolean, status?: number, headers?: { get?: (name: string) => string | null }, body: ReadableStream<Uint8Array> }>,
 *   platform?: NodeJS.Platform,
 *   extract?: (format: string, archivePath: string, targetDir: string) => Promise<void>,
 * }} input
 * @returns {Promise<{status: string, mode: string, reason?: string, url?: string, bytes?: number, version?: string | null, localVersion?: string | null}>}
 */
export async function provisionComponent({
  componentsRoot,
  objectKey,
  source = DEFAULT_COMPONENT_SOURCE,
  fileName = DEFAULT_COMPONENT_FILE_NAME,
  sha256,
  version = "",
  log = () => {},
  onProgress = () => {},
  fetchImpl = globalThis.fetch,
  platform = process.platform,
  extract = extractArchive,
}) {
  if (!componentsRoot) return { status: "skipped", mode: "install", reason: "组件目录未知" };

  const targetDir = join(componentsRoot, "libreoffice");
  const installed = isComponentInstalled(componentsRoot, platform);
  const localVersion = installed ? await readInstalledVersion(targetDir) : null;
  // 版本未知（预置组件没有版本文件）不倒向"必须更新"，见 component-version.mjs 的取舍说明。
  const outdated = installed && isVersionOutdated(localVersion, version);
  if (installed && !outdated) {
    log(`阶段=检查 结论=已安装且不落后-跳过下载 入口=${componentEntryPath(componentsRoot, platform)} 本地版本=${localVersion ?? "未知"} 云端版本=${version || "未配置"}`);
    return { status: "present", mode: "install", reason: "组件已存在", version: localVersion };
  }

  const mode = outdated ? "update" : "install";
  const report = createProvisionProgress({ log, onProgress, mode });
  if (!objectKey) {
    log(`阶段=检查 结论=缺少本平台组件对象路径-objectKey 无法下发${outdated ? "（本地版本低于云端）" : ""}`);
    return { status: "skipped", mode, reason: "未配置本平台组件对象路径", version: localVersion };
  }

  const downloadDir = join(componentsRoot, ".download");
  // 断点续传：半成品单独放 .partial，失败时保留、下次带 Range 从断点续；成功后连目录一起删。
  const archivePath = join(downloadDir, "libreoffice.7z.partial");
  const stagingDir = join(downloadDir, "staging");
  const startedAt = Date.now();
  let succeeded = false;
  /** 当前所处环节（失败日志用，便于定位卡在哪一步）。 */
  let stage = "检查";
  // 实际使用的下载地址（由 objectKey 拼出的 getobject 地址），失败/成功回报都用它。
  let downloadUrl = "";
  try {
    // 全链路异步：下载、解压、就位都不能占住主进程事件循环，否则界面会点不动。
    await mkdir(downloadDir, { recursive: true });
    await rm(stagingDir, { recursive: true, force: true });

    let resumeFrom = 0;
    try {
      resumeFrom = (await stat(archivePath)).size;
    } catch {
      resumeFrom = 0;
    }
    stage = "探测";
    // 半成品可能已经是完整的包（上次下载成功、但解压或就位失败留下的）：先探测远端大小，
    // 一致就直接解压，避免白拉整包、也避免"续传起点=文件末尾"必撞 416。
    let archiveIsComplete = false;
    if (resumeFrom > 0) {
      const remoteTotal = await probeRemoteTotalBytes({
        objectKey,
        source,
        fileName,
        fetchImpl,
        downloadBaseUrl: fileDownloadBaseUrl(),
      });
      if (remoteTotal > 0 && resumeFrom === remoteTotal) {
        archiveIsComplete = true;
        log(`阶段=探测 半成品=${formatMB(resumeFrom)} 远端=${formatMB(remoteTotal)} 结论=完整-跳过下载直接重试解压`);
      } else if (remoteTotal > 0 && resumeFrom > remoteTotal) {
        log(`阶段=探测 半成品=${formatMB(resumeFrom)} 远端=${formatMB(remoteTotal)} 结论=半成品超出远端-删掉后从头下载`);
        await rm(archivePath, { force: true });
        resumeFrom = 0;
      } else {
        log(`阶段=探测 半成品=${formatMB(resumeFrom)} 远端=${remoteTotal > 0 ? formatMB(remoteTotal) : "未知"} 结论=断点续传`);
      }
    }

    const openOnce = (from) =>
      openComponentDownload({
        objectKey,
        source,
        fileName,
        fetchImpl,
        rangeFrom: from,
        downloadBaseUrl: fileDownloadBaseUrl(),
        log,
      });

    let downloaded = { bytes: resumeFrom, digest: "" };
    let resumed = false;
    // 循环外声明：返回值要用（循环内 const 解构会出块作用域）。
    let bytes = 0;
    let digest = "";
    // 自动恢复预算：整次下发内只允许一次「删掉坏包后从头重下」。
    // 解压失败（包损坏）归它管；有上限是为了在服务端对象本身坏掉时快速失败，
    // 而不是对着坏对象反复拉整包。
    let recoveryUsed = false;
    for (;;) {
      // 固定走文件服务 getobject：objectKey + source/fileName 拼地址，逻辑都在 openComponentDownload 里。
      if (!archiveIsComplete) {
        log(`阶段=下载 开始 动作=${outdated ? "更新" : "安装"} 本地版本=${localVersion ?? "未知"} 云端版本=${version || "未配置"} objectKey=${objectKey} 组件根=${componentsRoot} 校验和=${sha256 ? "已配置" : "未配置"}`);
      }
      stage = "下载";
      report(COMPONENT_PROVISION_PHASES.downloading, archiveIsComplete ? DOWNLOAD_PROGRESS_SPAN : 0);
      const downloadStartedAt = Date.now();
      if (!archiveIsComplete) {
        const opened = await openOnce(resumeFrom).catch(async (downloadError) => {
          // 半成品起点越界（416）：删掉后从头重下一次，而不是把用户卡在死循环里。
          if (downloadError?.status === 416 && resumeFrom > 0) {
            log(`阶段=下载 结论=HTTP 416 续传起点越界（半成品已到文件末尾） 处理=删除半成品后从头重下 半成品=${formatMB(resumeFrom)}`);
            await rm(archivePath, { force: true });
            resumeFrom = 0;
            return openOnce(0);
          }
          throw downloadError;
        });
        const response = opened.response;
        downloadUrl = opened.url;
        const status = response?.status ?? 0;
        // 服务端不认 Range（回 200）时只能从头下，先把半成品清掉，避免写进旧数据。
        let resuming = resumeFrom > 0 && status === 206;
        if (resumeFrom > 0 && !resuming) {
          log(`阶段=下载 结论=服务端不支持断点续传（状态 200） 处理=清掉半成品后从头下载 半成品=${formatMB(resumeFrom)}`);
          await rm(archivePath, { force: true });
          resumeFrom = 0;
          resuming = false;
        }
        resumed = resuming;
        const totalBytes = resuming
          ? resumeFrom + Number(response.headers?.get?.("content-length") ?? 0)
          : Number(response.headers?.get?.("content-length") ?? 0);
        downloaded = await downloadToFile(response, archivePath, {
          report,
          expectedSha256: sha256,
          append: resuming,
          alreadyBytes: resuming ? resumeFrom : 0,
          totalBytes,
          prefixHash: resuming ? await hashExistingFile(archivePath) : null,
        });
      }
      bytes = downloaded.bytes;
      digest = downloaded.digest;
      report(COMPONENT_PROVISION_PHASES.downloading, DOWNLOAD_PROGRESS_SPAN);
      log(
        `阶段=下载 完成 字节=${bytes} 大小=${formatMB(bytes)} 方式=${resumed ? "断点续传" : digest ? "整包" : "跳过下载"} 耗时=${formatElapsed(Date.now() - downloadStartedAt)} sha256=${digest ? `${digest.slice(0, 12)}…` : "未计算"}${sha256 ? "（已校验）" : "（未配置校验和）"}`,
      );

      stage = "解压";
      report(COMPONENT_PROVISION_PHASES.extracting, 92);
      const extractStartedAt = Date.now();
      log(`阶段=解压 开始 归档=${archivePath} 目标=${stagingDir}`);
      try {
        await rm(stagingDir, { recursive: true, force: true });
        await mkdir(stagingDir, { recursive: true });
        await extract(ARCHIVE_FORMAT_7Z, archivePath, stagingDir);
        // 归档根就是 sidecars/libreoffice/ 的内容，解压后应直接看到平台目录。
        const expectedTop = platform === "darwin" ? "LibreOffice.app" : "program";
        if (!existsSync(join(stagingDir, expectedTop))) {
          throw new Error(`解压结果里找不到 ${expectedTop}（包结构异常）`);
        }
      } catch (extractError) {
        // 坏包没有续传价值：留着只会在下次以"续传"起手，继续 416 / 继续坏。
        await rm(archivePath, { force: true });
        await rm(stagingDir, { recursive: true, force: true });
        if (recoveryUsed) {
          throw new Error(`组件包已损坏（重新下载后仍解压失败）：${extractError?.message ?? extractError}`);
        }
        log(
          `阶段=解压 失败 耗时=${formatElapsed(Date.now() - extractStartedAt)} 原因=${extractError?.message ?? extractError} 处理=删除损坏的包后重新下载一次`,
        );
        resumeFrom = 0;
        archiveIsComplete = false;
        recoveryUsed = true;
        continue;
      }
      const entryRel = platform === "darwin" ? join("LibreOffice.app", "Contents", "MacOS", "soffice") : join("program", platform === "win32" ? "soffice.exe" : "soffice");
      log(`阶段=解压 完成 耗时=${formatElapsed(Date.now() - extractStartedAt)} 入口=${entryRel} 暂存=${stagingDir}`);
      break;
    }
    report(COMPONENT_PROVISION_PHASES.extracting, 96);
    // 版本文件写进暂存目录，随目录一起改名就位——不出现"目录换了版本没换"。
    const writtenVersion = await writeInstalledVersion(stagingDir, version);

    // 就位：先清掉旧的（半成品/旧版本），再把暂存目录原子改名到目标目录。
    report(COMPONENT_PROVISION_PHASES.installing, 98);
    // 就位：Windows 上刚解压出来的几千个文件会被杀毒软件扫描占用，改名/删旧目录都可能
    // EPERM，所以这两步都带退避重试，改名彻底不行时退化成逐项拷贝。
    stage = "就位";
    const installStartedAt = Date.now();
    log(`阶段=就位 开始 目标=${targetDir} 暂存=${stagingDir}`);
    try {
      await removeDirectoryWithRetry(targetDir, { log });
      await mkdir(componentsRoot, { recursive: true });
      const placement = await moveDirectoryIntoPlace(stagingDir, targetDir, { log });
      log(`阶段=就位 完成 方式=${placement === "copied" ? "逐项拷贝（未原子改名）" : "原子改名"} 耗时=${formatElapsed(Date.now() - installStartedAt)} 目标=${targetDir}`);
    } catch (installError) {
      if (isTransientFsError(installError)) {
        const code = /** @type {{ code?: string }} */ (installError)?.code;
        throw new Error(
          `组件文件被占用（${code}），无法完成安装。常见原因是杀毒软件正在扫描下载的文件；请稍后重试，仍失败可临时关闭实时防护`,
        );
      }
      throw installError;
    }
    if (!isComponentInstalled(componentsRoot, platform)) {
      throw new Error(`解压完成但入口不存在：${componentEntryPath(componentsRoot, platform)}`);
    }
    const size = (await stat(componentEntryPath(componentsRoot, platform))).size;
    log(
      `阶段=完成 入口=${componentEntryPath(componentsRoot, platform)} 入口大小=${size}B 本地版本=${writtenVersion ?? "未写入"} 总耗时=${formatElapsed(Date.now() - startedAt)}`,
    );
    report(COMPONENT_PROVISION_PHASES.done, 100);
    succeeded = true;
    return { status: "installed", mode, url: downloadUrl, bytes, version: writtenVersion, localVersion };
  } catch (error) {
    log(
      `阶段=失败 环节=${stage} code=${/** @type {{ code?: string }} */ (error)?.code ?? "无"} 消息=${error?.message ?? error} 总耗时=${formatElapsed(Date.now() - startedAt)} 残留=${succeeded ? "无" : `${downloadDir}（半成品保留供续传）`}`,
    );
    report(COMPONENT_PROVISION_PHASES.failed, null);
    return { status: "failed", mode, reason: `${error?.message ?? error}`, url: downloadUrl, localVersion };
  } finally {
    // 暂存目录无论成败都不留；半成品（.partial）在失败时保留，供下次断点续传。
    await rm(stagingDir, { recursive: true, force: true });
    if (succeeded) await rm(downloadDir, { recursive: true, force: true });
  }
}
