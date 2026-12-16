/**
 * Assets API proxy (方案 B)：主进程持 OIDC access_token 代打资产网关，
 * Renderer 只传 path / 收 body，不接触 token。
 *
 * 通用 GET 响应缓存（专家/专家团/技能安装包、工具详情、图标/封面图等）：
 * - proxyAssetsFetch 带 payload.cache = { scope, key, version?, ttlMs?, json? } 时启用
 * - 内存 LRU + 磁盘（configDir/cache/<scope>/）两级，版本隔离 / 无版本 24h（或 ttlMs）过期
 * - scope = asset-images（图标/封面图）时容量放宽：图片数量大、体积小，URL 无版本号按 24h 过期
 */
import { mkdir, readdir, rename, rm, readFile, writeFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import * as store from "./store.mjs";
import * as oidc from "./oidc.mjs";
import { logger } from "./logger.mjs";
import { isTokenExpiredPayload } from "./oidc-pure.mjs";
import * as endpoints from "./endpoints.mjs";
import { tracedFetch } from "./traced-fetch.mjs";

/**
 * 资产请求的 OTel 出站包装（span 见 docs/designs/mobilework-ops-egress-otel.md）。
 * 开关关闭 / SDK 未初始化时等价于裸 `fetch(url, init)`。
 */
function tracedAssetFetch(url, init, operation, attributes) {
  return tracedFetch(fetch, url, init, {
    egressClass: "yunxi",
    operation,
    ...(attributes ? { attributes } : {}),
  });
}

/** 资产平台未配置时的统一报错（网关地址只能来自 env，见 endpoints.mjs）。 */
const ASSETS_UNCONFIGURED_MESSAGE = "资产平台地址未配置（缺少 CMCC_BASE）";
/** 小于该阈值仍可用 base64（兼容旧 Renderer）；更大改走 bodyBytes / 临时文件。 */
const INLINE_BASE64_MAX = 512 * 1024;
/** 无版本号时磁盘缓存有效期（有版本号时靠版本切换自然失效）。 */
const VERSIONLESS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/** 通用 GET 响应缓存：内存 LRU 上限（scope:key@version）。 */
const MAX_MEMORY_RESPONSE_ENTRIES = 8;
/** 通用 GET 响应磁盘缓存：每个 scope 下的条目目录数上限（按 mtime 淘汰最旧）。 */
const MAX_DISK_RESPONSE_ENTRIES = 20;

/**
 * 图标/封面图缓存 scope（与 Renderer assets-api.ts 的 ASSET_IMAGE_CACHE_SCOPE 一致）。
 * 图片数量大（整页列表几十个）、体积小，两级缓存容量单独放宽；
 * 图标/封面 URL 不含版本号，按 VERSIONLESS_CACHE_TTL_MS 过期。
 */
const ASSET_IMAGE_CACHE_SCOPE = "asset-images";
const MAX_MEMORY_IMAGE_ENTRIES = 128;
const MAX_DISK_IMAGE_ENTRIES = 300;

function assetResponseCacheLimits(scope) {
  if (scope === ASSET_IMAGE_CACHE_SCOPE) {
    return { memory: MAX_MEMORY_IMAGE_ENTRIES, disk: MAX_DISK_IMAGE_ENTRIES };
  }
  return { memory: MAX_MEMORY_RESPONSE_ENTRIES, disk: MAX_DISK_RESPONSE_ENTRIES };
}

/** scope:key@version → proxyAssetsFetch 响应（内存 LRU）。 */
const assetResponseMemoryCache = new Map();
/** scope:key@version → 进行中的请求 Promise（并发去重）。 */
const assetResponseInflight = new Map();

/**
 * Absolute admin base, e.g. http://host:9070/asset/api/v1/admin。
 * 全部由 env 的 CMCC_BASE 派生（endpoints.mjs），未配置时返回 null —— 调用方据此
 * 报错，不再回落到写死的网关地址。
 */
export function assetsAdminBaseUrl() {
  return endpoints.assetsAdminBaseUrl();
}

/**
 * 把渲染层可能带 `/mw2yunxi` 或 `/mw2yunxi/api` 的路径归一到当前环境的网关前缀，
 * 保证同一份渲染层代码在 UAT（/mw2yunxi）与 PROD（/mw2yunxi/api）都能用。
 */
function normalizeGatewayPathname(pathname, prefix) {
  let rest = pathname.startsWith("/") ? pathname : `/${pathname}`;
  if (rest === "/mw2yunxi/api" || rest.startsWith("/mw2yunxi/api/")) {
    rest = rest.slice("/mw2yunxi/api".length) || "/";
  } else if (rest === "/mw2yunxi" || rest.startsWith("/mw2yunxi/")) {
    rest = rest.slice("/mw2yunxi".length) || "/";
  }
  return rest === "/" ? prefix : `${prefix}${rest}`;
}

function resolveRequestUrl(input) {
  const trimmed = String(input || "").trim();
  if (!trimmed) throw new Error("资产请求路径为空");

  const gatewayOrigin = endpoints.gatewayOrigin();
  const prefix = endpoints.gatewayPathPrefix();
  if (/^https?:\/\//i.test(trimmed)) {
    const url = new URL(trimmed);
    // 同网关节点的绝对地址也归一到当前环境前缀；外部地址原样保留。
    if (gatewayOrigin && url.origin === gatewayOrigin) {
      url.pathname = normalizeGatewayPathname(url.pathname, prefix);
    }
    return url.toString();
  }

  const adminBase = assetsAdminBaseUrl();
  if (!adminBase || !gatewayOrigin) throw new Error(ASSETS_UNCONFIGURED_MESSAGE);

  // 云溪完整路径（渲染层可能已带旧/新前缀）：统一按当前环境前缀重写。
  if (trimmed.startsWith("/mw2yunxi")) {
    return `${gatewayOrigin}${normalizeGatewayPathname(trimmed, prefix)}`;
  }

  // Gateway absolute path: /asset/api/v1/admin/... or /asset/api/v1/platform/...
  if (trimmed.startsWith("/asset/")) {
    return `${gatewayOrigin}${prefix}${trimmed}`;
  }

  // Admin-relative: /skills/... or skills/...（adminBase 已含当前环境前缀）
  const pathName = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return `${adminBase}${pathName}`;
}

async function resolveAssetsAccessToken() {
  const session = await store.currentSession();
  if (session?.oidc?.accessToken) {
    // 探活失效（invalid）时 ensureValidOidcSession 内部已登出；网络类 unknown
    // 不登出、静默放行本次请求。它返回的可能不是传入的快照：校验期间若发生新
    // 登录/登出，返回的是当时真实的会话，因此这里不能假设 oidc 字段仍然存在。
    const validated = await oidc.ensureValidOidcSession(session);
    if (!validated.account || !validated.oidc?.accessToken) {
      throw new Error("登录已过期，请重新登录");
    }
    return validated.oidc.accessToken;
  }
  // 密码登录 / 联调兜底：主进程环境变量服务账号（勿下发到 Renderer）
  const envToken = (process.env.MOBILEWORK_ASSETS_API_TOKEN || "").trim();
  if (envToken) return envToken;
  throw new Error("请先通过统一身份认证登录后再访问资产库");
}

/** @param {Response} response */
function responseContentLength(response) {
  const value = Number(response.headers.get("content-length"));
  return Number.isFinite(value) && value > 0 ? value : null;
}

function buildAssetsFetchResult(status, statusText, headers, buffer) {
  const result = {
    ok: true,
    status,
    statusText: statusText || "",
    headers,
  };
  // 小响应继续 base64；大二进制走 Uint8Array，避免 50MB+ zip 的 base64 IPC 炸 Renderer。
  if (buffer.length <= INLINE_BASE64_MAX) {
    return { ...result, bodyBase64: buffer.toString("base64") };
  }
  return { ...result, bodyBytes: new Uint8Array(buffer) };
}

/**
 * 流式读取响应体为 Buffer。带 onProgress 时逐 chunk 回调进度
 * （total 为 content-length，chunked 响应为 null）；否则保持原整包读取。
 */
async function readResponseBuffer(response, onProgress) {
  if (typeof onProgress !== "function" || !response.body) {
    return Buffer.from(await response.arrayBuffer());
  }
  const total = responseContentLength(response);
  const chunks = [];
  let loaded = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    loaded += value.length;
    onProgress(loaded, total);
  }
  return Buffer.concat(chunks, loaded);
}

async function executeAssetsFetch(url, method, headers, bodyBase64, onProgress = null) {
  const init = { method, headers };
  if (bodyBase64 && method !== "GET" && method !== "HEAD") {
    init.body = Buffer.from(String(bodyBase64), "base64");
  }

  let response;
  try {
    response = await tracedAssetFetch(url, init, "assets.fetch", { "assets.method": method });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`资产请求失败：${message}`);
  }

  const buffer = await readResponseBuffer(response, onProgress);
  const responseHeaders = {};
  response.headers.forEach((value, key) => {
    responseHeaders[key.toLowerCase()] = value;
  });
  return { result: buildAssetsFetchResult(response.status, response.statusText, responseHeaders, buffer), buffer };
}

/**
 * 资产平台成功码判定：旧资产中心 code=0，云溪 code=200。整体切换云溪后仍兼容
 * 旧值，过渡期两端可用。与渲染层 assets-api.ts 的 `isAssetApiSuccess` 语义一致。
 */
function isAssetApiSuccessCode(code) {
  return code === 0 || code === 200;
}

/**
 * 资产网关返回「token 过期/未登录」业务码（旧网关 code:2 / 云溪 code:401）时
 * 强制登出并向登录页下发的提示文案。
 * 与登录页 {@link OidcLoginPage} 的 `auth.oidcError` 展示一致。
 */
const AUTO_LOGOUT_REASON = "登录凭证已过期，请重新登录";

/**
 * 检测响应体是否为「token 过期/未登录」业务信封。
 *
 * content-type / 体积前置过滤后，业务码判定收敛至 oidc-pure 的共享
 * {@link isTokenExpiredPayload}（旧网关 code:2 / 云溪 code:401 + message 文案
 * 兜底），与登录探活 validateOidcAccessToken（oidc.mjs）共用同一口径。所有经
 * proxyAssetsFetch 代理的资产接口均遵循此约定。
 */
function isTokenExpiredResponse(buffer, headers) {
  const contentType = String(headers["content-type"] || "");
  if (!contentType.includes("application/json") && !contentType.includes("text/")) return false;
  if (buffer.length > INLINE_BASE64_MAX) return false;
  try {
    return isTokenExpiredPayload(JSON.parse(buffer.toString("utf8")));
  } catch {
    return false;
  }
}

/**
 * 资产网关返回「token 过期/未登录」（旧网关 code:2 / 云溪 code:401）时的统一处理：
 * 不再刷新 token 并重试，而是①经 forceLogoutIfCurrent 按登录世代清理本地会话并
 * ②通过 autoLogoutCallback 携带 {@link AUTO_LOGOUT_REASON} 通知渲染进程返回
 * OIDC 登录页、展示「登录凭证已过期，请重新登录」提示，随后向调用方抛出
 * 同名错误以中止当前请求。
 *
 * @param {number} identityGeneration 请求发起前捕获的登录世代（先于 token 解析）。
 *   世代已前进（期间发生新登录/登出）时跳过登出——401 属于旧身份的迟到结论，
 *   无条件登出会把刚落库的新会话误杀（「先登录成功，随后又掉线」），并打断
 *   网页唤起的 SSO 登录。
 */
async function handleAssetTokenExpired(identityGeneration) {
  logger.info("[assets-proxy] 资产网关返回token过期（code:2/401），走世代门控强制登出", {
    capturedGeneration: identityGeneration,
    currentGeneration: store.currentIdentityGeneration(),
  });
  await oidc.forceLogoutIfCurrent(identityGeneration, AUTO_LOGOUT_REASON);
  throw new Error(AUTO_LOGOUT_REASON);
}

/**
 * 包装 executeAssetsFetch：检测到「token 过期/未登录」（code:2/401）时走世代
 * 门控的强制登出流程（不再刷新重试）。
 * @param {number} identityGeneration 请求发起前捕获的登录世代
 * @returns {Promise<{ result: object, buffer: Buffer }>}
 */
async function fetchAssetsGuarded(url, method, headers, bodyBase64, onProgress, identityGeneration) {
  const { result, buffer } = await executeAssetsFetch(url, method, headers, bodyBase64, onProgress);

  if (isTokenExpiredResponse(buffer, result.headers)) {
    await handleAssetTokenExpired(identityGeneration);
  }

  return { result, buffer };
}

/**
 * 解析响应缓存 hint（opt-in）。仅 GET 且 2xx 的响应会被缓存；
 * 默认跳过 JSON 响应（避免把业务错误体当 zip 缓存），详情类 JSON 需显式 `json: true`。
 * @param {{ scope?: string, key?: string, version?: string, ttlMs?: number, json?: boolean }} hint
 */
function normalizeResponseCacheHint(hint) {
  if (!hint || typeof hint !== "object") return null;
  const scope = String(hint.scope || "").trim();
  const key = String(hint.key || "").trim();
  if (!scope || !key) return null;
  const version = typeof hint.version === "string" ? hint.version.trim() : "";
  const ttlMs = typeof hint.ttlMs === "number" && hint.ttlMs > 0 ? hint.ttlMs : VERSIONLESS_CACHE_TTL_MS;
  return { scope, key, version, ttlMs, json: hint.json === true };
}

function assetResponseCacheKey(cache) {
  return `${cache.scope}:${cache.key}@${cache.version}`;
}

function assetResponseCacheScopeRoot(scope) {
  return path.join(store.configDir(), "cache", sanitizeCachePathSegment(scope));
}

function assetResponseCacheDir(cache) {
  return path.join(
    assetResponseCacheScopeRoot(cache.scope),
    createHash("sha1").update(cache.key).digest("hex"),
    sanitizeCachePathSegment(cache.version),
  );
}

/**
 * 技能安装包磁盘缓存 scope（与渲染层 assets-api.ts downloadAssetInstallPackage
 * 的 cache.scope 一致）。系统技能云更新通道（组 C）据此把预先下载的 zip 交给
 * engineStart 前的应用流程。
 */
const ASSET_INSTALL_PACKAGE_SCOPE = "install-packages";

/** 磁盘缓存命中时重建与网络路径一致的响应对象。 */
async function readAssetResponseDiskCache(cache) {
  try {
    const dir = assetResponseCacheDir(cache);
    const meta = JSON.parse(await readFile(path.join(dir, "meta.json"), "utf8"));
    if (!meta || typeof meta !== "object") return null;
    if (typeof meta.status !== "number" || !meta.headers || typeof meta.headers !== "object") return null;
    if (!cache.version) {
      const fetchedAt = typeof meta.fetchedAt === "number" ? meta.fetchedAt : 0;
      if (!fetchedAt || Date.now() - fetchedAt > cache.ttlMs) return null;
    }
    const body = await readFile(path.join(dir, "body.bin"));
    return buildAssetsFetchResult(meta.status, meta.statusText, meta.headers, body);
  } catch {
    return null;
  }
}

/**
 * 读「技能安装包」磁盘缓存 body 字节（供 engineStart 前的应用流程复用已下载 zip，
 * 避免启动期再走一次网络）。与渲染层下载共用同一磁盘路径（scope=install-packages、
 * key=assetId、version=installPackage.packageVersion）。
 *
 * 未命中 / 无 assetId / 文件损坏一律返回 null（fail-open：调用方按无缓存处理）。
 *
 * @param {{ assetId?: string, version?: string }} [hint]
 * @returns {Promise<Buffer | null>}
 */
export async function readCachedInstallPackageZip({ assetId, version } = {}) {
  const key = String(assetId || "").trim();
  if (!key) return null;
  const cache = normalizeResponseCacheHint({
    scope: ASSET_INSTALL_PACKAGE_SCOPE,
    key,
    version: typeof version === "string" ? version : "",
  });
  if (!cache) return null;
  try {
    const dir = assetResponseCacheDir(cache);
    const meta = JSON.parse(await readFile(path.join(dir, "meta.json"), "utf8"));
    if (!meta || typeof meta !== "object") return null;
    if (typeof meta.status !== "number" || meta.status < 200 || meta.status >= 300) return null;
    if (!cache.version) {
      const fetchedAt = typeof meta.fetchedAt === "number" ? meta.fetchedAt : 0;
      if (!fetchedAt || Date.now() - fetchedAt > cache.ttlMs) return null;
    }
    return await readFile(path.join(dir, "body.bin"));
  } catch {
    return null;
  }
}

/** 磁盘缓存写入（best-effort）：staging 目录原子替换，失败不影响下载流程。 */
async function writeAssetResponseDiskCache(cache, buffer, result) {
  try {
    const dir = assetResponseCacheDir(cache);
    const stagingDir = `${dir}.staging-${process.pid}`;
    await rm(stagingDir, { recursive: true, force: true });
    await mkdir(stagingDir, { recursive: true, mode: 0o700 });
    await writeFile(path.join(stagingDir, "body.bin"), buffer, { mode: 0o600 });
    await writeFile(
      path.join(stagingDir, "meta.json"),
      JSON.stringify({
        fetchedAt: Date.now(),
        status: result.status,
        statusText: result.statusText,
        headers: result.headers,
      }),
      { mode: 0o600 },
    );
    await rm(dir, { recursive: true, force: true });
    await rename(stagingDir, dir);
    if (cache.version) await pruneOtherCacheVersions(path.dirname(dir), cache.version);
    await pruneDiskCacheRoot(
      assetResponseCacheScopeRoot(cache.scope),
      assetResponseCacheLimits(cache.scope).disk,
    );
  } catch {
    // 缓存失败不阻断下载
  }
}

/** 内存 → 磁盘两级缓存读取，未命中才走网络。 */
async function proxyAssetsFetchCached(url, headers, cache, onProgress = null) {
  const cacheKey = assetResponseCacheKey(cache);
  const memoryLimit = assetResponseCacheLimits(cache.scope).memory;
  const memoryHit = readMemoryCacheLRU(assetResponseMemoryCache, cacheKey);
  if (memoryHit) return memoryHit;

  const inflight = assetResponseInflight.get(cacheKey);
  if (inflight) return inflight;

  const task = (async () => {
    const diskHit = await readAssetResponseDiskCache(cache);
    if (diskHit) {
      writeMemoryCacheLRU(assetResponseMemoryCache, cacheKey, diskHit, memoryLimit);
      return diskHit;
    }
    // headers 允许传异步工厂：token 解析（内含串行探活）只在真正回源时发生。
    // 世代捕获必须先于 headers 工厂（token 解析）：保证捕获世代 ≤ 请求所用
    // token 的世代，401 时 CAS 不匹配只会跳过登出（安全方向），绝不会把
    // 更新身份的会话误杀。
    const identityGeneration = store.currentIdentityGeneration();
    const resolvedHeaders = typeof headers === "function" ? await headers() : headers;
    const { result, buffer } = await fetchAssetsGuarded(url, "GET", resolvedHeaders, null, onProgress, identityGeneration);
    const contentType = String(result.headers["content-type"] || "");
    const cacheable = result.status >= 200 && result.status < 300
      && (cache.json || !contentType.includes("application/json"));
    if (cacheable) {
      await writeAssetResponseDiskCache(cache, buffer, result);
      writeMemoryCacheLRU(assetResponseMemoryCache, cacheKey, result, memoryLimit);
    }
    return result;
  })();
  assetResponseInflight.set(cacheKey, task);
  try {
    return await task;
  } finally {
    assetResponseInflight.delete(cacheKey);
  }
}

/** 组装资产请求头：透传渲染层头（Authorization 除外，token 永远由主进程注入）。 */
function buildAssetsHeaders(payload, accessToken) {
  const headers = new Headers();
  if (payload.headers && typeof payload.headers === "object") {
    for (const [key, value] of Object.entries(payload.headers)) {
      if (!key || value == null) continue;
      // Never allow renderer to inject Authorization
      if (String(key).toLowerCase() === "authorization") continue;
      headers.set(String(key), String(value));
    }
  }
  headers.set("Authorization", `Bearer ${accessToken}`);
  return headers;
}

/**
 * @param {{ path?: string, method?: string, headers?: Record<string, string>, bodyBase64?: string,
 *   cache?: { scope: string, key: string, version?: string, ttlMs?: number, json?: boolean } }} [payload]
 * @param {((loaded: number, total: number | null) => void) | null} [onProgress] 下载进度回调（仅网络下载时触发，缓存命中不触发）
 * @returns {Promise<{ ok: true, status: number, statusText: string, headers: Record<string, string>, bodyBase64?: string, bodyBytes?: Uint8Array }>}
 */
export async function proxyAssetsFetch(payload = {}, onProgress = null) {
  // TODO(2026-09-22): 技能商城列表加载耗时实测埋点（[assets-perf]），实测完成后移除。
  const startedAt = performance.now();
  const url = resolveRequestUrl(payload.path);
  const method = String(payload.method || "GET").toUpperCase();

  // opt-in 响应缓存：安装包 zip / 资产详情等重复下载场景，内存 → 磁盘两级。
  const cache = method === "GET" ? normalizeResponseCacheHint(payload.cache) : null;
  if (cache) {
    // 缓存命中免鉴权：token 解析（内含串行探活）以异步工厂推迟到真正回源时，
    // 图标等高频重复请求不再每笔都先排 ~50ms 的探活队（缓存命中本身 ~2ms）。
    const result = await proxyAssetsFetchCached(
      url,
      async () => buildAssetsHeaders(payload, await resolveAssetsAccessToken()),
      cache,
      onProgress,
    );
    console.log(`[assets-perf] ${method} ${payload.path} total=${Math.round(performance.now() - startedAt)}ms status=${result.status} (cache)`);
    return result;
  }

  // 世代捕获先于 token 解析，语义见 proxyAssetsFetchCached 内注释。
  const identityGeneration = store.currentIdentityGeneration();
  const accessToken = await resolveAssetsAccessToken();
  const tokenMs = Math.round(performance.now() - startedAt);
  const headers = buildAssetsHeaders(payload, accessToken);
  const fetchStartedAt = performance.now();
  const { result } = await fetchAssetsGuarded(url, method, headers, payload.bodyBase64, onProgress, identityGeneration);
  console.log(`[assets-perf] ${method} ${payload.path} token=${tokenMs}ms fetch=${Math.round(performance.now() - fetchStartedAt)}ms status=${result.status}`);
  return result;
}

/** Test-only：清空通用响应内存缓存与并发去重表，强制下一次走磁盘/网络。 */
export function _clearAssetResponseMemoryCache() {
  assetResponseMemoryCache.clear();
  assetResponseInflight.clear();
}

function sanitizeCachePathSegment(value) {
  const cleaned = String(value || "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64);
  return cleaned || "_";
}

function readMemoryCacheLRU(map, key) {
  if (!map.has(key)) return null;
  const value = map.get(key);
  // LRU：命中后移到末尾。
  map.delete(key);
  map.set(key, value);
  return value;
}

function writeMemoryCacheLRU(map, key, value, maxEntries) {
  map.delete(key);
  map.set(key, value);
  while (map.size > maxEntries) {
    map.delete(map.keys().next().value);
  }
}

/** 同一条目缓存了新版本后，清理其它版本目录。 */
async function pruneOtherCacheVersions(assetDir, keepVersion) {
  const keep = sanitizeCachePathSegment(keepVersion);
  const entries = await readdir(assetDir, { withFileTypes: true }).catch(() => []);
  await Promise.all(entries.map(async (entry) => {
    if (!entry.isDirectory() || entry.name === keep) return;
    await rm(path.join(assetDir, entry.name), { recursive: true, force: true }).catch(() => undefined);
  }));
}

/** 缓存条目目录数超上限时按 mtime 淘汰最旧。 */
async function pruneDiskCacheRoot(root, maxEntries) {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const dirs = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const full = path.join(root, entry.name);
    const info = await stat(full).catch(() => null);
    if (info) dirs.push({ full, mtimeMs: info.mtimeMs });
  }
  if (dirs.length <= maxEntries) return;
  dirs.sort((a, b) => a.mtimeMs - b.mtimeMs);
  for (const victim of dirs.slice(0, dirs.length - maxEntries)) {
    await rm(victim.full, { recursive: true, force: true }).catch(() => undefined);
  }
}
