/**
 * 数智员工独立 HTTP 层。
 *
 * 桌面端：基址取主进程 env `CMCC_BASE` 的网关 origin（经 `runtimeEndpoints` IPC）
 * + 固定路径前缀 `/mw2yunxi`（渲染层不写死任何内网地址），请求统一经
 * `assets:fetch` 主进程代理代打 -- staff
 * 接口与资产平台同挂 CMCC 网关，代理按绝对 URL 直通转发，OIDC token 由主进程
 * 注入（渲染层不接触），同时规避渲染层直连内网网关的 CORS 限制。
 * Web/dev（无桌面 bridge）：回落相对路径基址，取主进程 OIDC token
 * （`getStaffBearerToken`）直连；Web 模式无主进程 bridge，取 token 会直接报错。
 * 所有 staff 请求都应经由本文件的 {@link staffRequest} / {@link staffGet} 等出口。
 */

import { getRuntimeEndpoints } from "@/app/lib/desktop";
import {
  assetsProxyFetch,
  getOidcAccessToken,
  type AssetsProxyFetchResult,
} from "../auth/mobilework-client";

/** 是否运行在桌面端（preload 注入了 invokeDesktop）；web 模式恒为 false。 */
export function hasDesktopBridge(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.__MOBILEWORK_ELECTRON__?.invokeDesktop === "function"
  );
}

/** staff 服务在 CMCC 网关上的固定路径前缀；桌面端拼在网关 origin 后，web/dev 作相对基址。 */
const DEFAULT_STAFF_API_BASE = "/mw2yunxi";

/** 桌面端未配置 CMCC_BASE 时的统一报错（与 endpoints.mjs「绝不回落写死地址」口径一致）。 */
export const STAFF_BASE_UNCONFIGURED_MESSAGE = "staff 服务地址未配置（缺少 CMCC_BASE）";

/** 直连路径（web / VITE_STAFF_API_BASE 联调覆盖）的登录态 Bearer token 缓存。 */
let cachedBearerToken: { value: string; expiresAt: number } | null = null;

/** token 过期前的提前失效余量，避免拿临期 token 出门即 401。 */
const BEARER_TOKEN_EXPIRY_MARGIN_MS = 60_000;

export function invalidateStaffBearerTokenCache(): void {
  cachedBearerToken = null;
}

/**
 * 直连路径（web / 联调覆盖）的登录态 Bearer token：取主进程 OIDC access token
 * （`getOidcAccessToken`，未登录 / 会话失效 / Web 模式无 bridge 时抛
 * {@link StaffApiError}）。每次调用都含一次内网 IdP 在线校验往返，故按主进程
 * 返回的 `expiresAt` 做内存缓存；后端 401 时由调用方调
 * {@link invalidateStaffBearerTokenCache} 失效重取。staff-tab-content 的
 * iframe URL 也从这里取。
 */
export async function getStaffBearerToken(): Promise<string> {
  if (cachedBearerToken && cachedBearerToken.expiresAt - BEARER_TOKEN_EXPIRY_MARGIN_MS > Date.now()) {
    return cachedBearerToken.value;
  }
  const res = await getOidcAccessToken();
  if (!res.ok || !res.accessToken) {
    throw new StaffApiError(res.error?.trim() || "未登录或 OIDC 会话已失效", 401, 401);
  }
  const value = `Bearer ${res.accessToken}`;
  // expiresAt 缺失时不缓存，避免拿到一个永不失效的 token
  if (typeof res.expiresAt === "number") {
    cachedBearerToken = { value, expiresAt: res.expiresAt };
  }
  return value;
}

/** 后端统一响应信封。 */
export interface StaffEnvelope<T> {
  code: number;
  msg: string;
  message?: string;
  data: T | null;
}

/** staff 接口失败（HTTP 非 2xx、信封 code !== 200、或网络/解析异常）。 */
export class StaffApiError extends Error {
  /** 业务 code；HTTP 层失败时为 HTTP status，网络/解析失败时为 -1。 */
  readonly code: number;
  readonly status: number;

  constructor(message: string, code: number, status: number) {
    super(message);
    this.name = "StaffApiError";
    this.code = code;
    this.status = status;
  }
}

function trimSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

/** 桌面端缓存的网关 origin（CMCC_BASE 派生，见 runtimeEndpoints IPC）。 */
let desktopStaffBase: string | null = null;

async function resolveStaffApiBase(): Promise<{ base: string; viaProxy: boolean }> {
  // 联调覆盖：调用方明确指定基址（mock / 自建代理），此时不走主进程代理
  const override = import.meta.env.VITE_STAFF_API_BASE;
  if (typeof override === "string" && override.trim()) {
    return { base: trimSlash(override.trim()), viaProxy: false };
  }
  if (!hasDesktopBridge()) return { base: DEFAULT_STAFF_API_BASE, viaProxy: false };
  if (desktopStaffBase) return { base: desktopStaffBase, viaProxy: true };
  const endpoints = await getRuntimeEndpoints();
  const gatewayOrigin = endpoints.portal;
  if (!gatewayOrigin) throw new StaffApiError(STAFF_BASE_UNCONFIGURED_MESSAGE, -1, 0);
  desktopStaffBase = `${gatewayOrigin}${DEFAULT_STAFF_API_BASE}`;
  return { base: desktopStaffBase, viaProxy: true };
}

/**
 * staff API 基址。优先 `VITE_STAFF_API_BASE` 覆盖（联调用）；桌面端取主进程
 * env `CMCC_BASE` 的网关 origin + `/mw2yunxi`（经 runtimeEndpoints IPC，结果缓存）；
 * 无桌面 bridge 的 web/dev 回落相对路径 `/mw2yunxi`。
 */
export async function staffApiBaseUrl(): Promise<string> {
  return (await resolveStaffApiBase()).base;
}

/** staff 请求当前是否经 `assets:fetch` 主进程代理（桌面端且未被 VITE 覆盖时）。 */
export async function staffRequestsViaProxy(): Promise<boolean> {
  return (await resolveStaffApiBase()).viaProxy;
}

/** 查询参数：undefined / null / 空字符串一律不拼进 URL。 */
export type StaffQueryParams = Record<string, string | number | boolean | undefined | null>;

function buildQueryString(params?: StaffQueryParams): string {
  if (!params) return "";
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    const text = String(value);
    if (!text) continue;
    search.set(key, text);
  }
  const qs = search.toString();
  return qs ? `?${qs}` : "";
}

function buildStaffUrl(base: string, path: string, params?: StaffQueryParams): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${base}${normalized}${buildQueryString(params)}`;
}

export interface StaffRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  params?: StaffQueryParams;
  /** JSON 请求体；已是 string 时按原样发送，`FormData` 交给浏览器自己带 boundary。 */
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** 超时毫秒数；不传则不设超时（文件上传/下载要给 5min）。 */
  timeout?: number;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function decodeBodyText(bodyBase64: string | undefined, bodyBytes: Uint8Array | number[] | ArrayBuffer | undefined): string {
  if (typeof bodyBase64 === "string") {
    const binary = atob(bodyBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  if (bodyBytes != null) return new TextDecoder().decode(new Uint8Array(bodyBytes as ArrayBuffer | Uint8Array));
  return "";
}

/**
 * 超时/中止控制。主进程 IPC 不透传 AbortSignal，所以在渲染层用
 * `Promise.race` 语义实现：触发即 reject（IPC 结果作废），请求本身由主进程完成。
 */
function withDeadline<T>(task: Promise<T>, signal: AbortSignal | undefined, timeout: number | undefined): Promise<T> {
  const timeoutSignal = timeout === undefined ? undefined : AbortSignal.timeout(timeout);
  const effectiveSignal =
    signal && timeoutSignal ? AbortSignal.any([signal, timeoutSignal]) : signal ?? timeoutSignal;
  if (!effectiveSignal) return task;
  return new Promise<T>((resolve, reject) => {
    effectiveSignal.addEventListener(
      "abort",
      () => {
        const reason = effectiveSignal.reason;
        if (reason instanceof DOMException && reason.name === "TimeoutError") {
          reject(new StaffApiError("请求超时", -1, 0));
        } else {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        }
      },
      { once: true },
    );
    task.then(resolve, reject);
  });
}

/** 信封解析：`{ code, msg, data }`，code !== 200 / 401 / GET 空数据统一抛 {@link StaffApiError}。 */
function parseStaffEnvelope<T>(method: string, status: number, bodyText: string): T {
  let payload: StaffEnvelope<T>;
  try {
    payload = JSON.parse(bodyText) as StaffEnvelope<T>;
  } catch {
    payload = { code: status, msg: "", data: null };
  }

  // 兼容后端两种错误字段名：msg / message
  const errorMsg = payload.message?.trim() || payload.msg?.trim() || "";

  // 401 未授权：业务 code = 401 时就跳登录（不管 HTTP status 是什么）
  if (payload.code === 401) {
    // window.location.href = "/login";
    throw new StaffApiError(errorMsg || "登录已过期，请重新登录", 401, status);
  }
  if (status < 200 || status >= 300) {
    throw new StaffApiError(errorMsg || `HTTP ${status}`, payload.code ?? status, status);
  }
  if (payload.code !== 200) {
    throw new StaffApiError(errorMsg || "请求失败", payload.code, status);
  }
  // 写操作（POST/PUT/DELETE）成功后 data 通常为 null，只有 GET 查询才要求 data 非空
  if (method === "GET" && (payload.data === null || payload.data === undefined)) {
    throw new StaffApiError(errorMsg || "响应无数据", payload.code, status);
  }
  return payload as T;
}

/**
 * 桌面端路径：经 `assets:fetch` 主进程代理。Authorization 由主进程注入 OIDC
 * token（渲染层传了也会被剥离）；FormData 用 `Response` 让浏览器原生序列化
 * multipart（含 boundary），再转 base64 过 IPC。
 */
async function staffRequestViaProxy<T>(
  url: string,
  method: string,
  body: unknown,
  headers: Record<string, string> | undefined,
  signal: AbortSignal | undefined,
  timeout: number | undefined,
): Promise<T> {
  const requestHeaders = new Headers({ Accept: "application/json", ...headers });
  let bodyBase64: string | undefined;
  if (body !== undefined && method !== "GET") {
    if (body instanceof FormData) {
      const serialized = new Response(body);
      const contentType = serialized.headers.get("Content-Type");
      if (contentType) requestHeaders.set("Content-Type", contentType);
      bodyBase64 = encodeBase64(new Uint8Array(await serialized.arrayBuffer()));
    } else {
      const text = typeof body === "string" ? body : JSON.stringify(body);
      if (!requestHeaders.has("Content-Type")) {
        requestHeaders.set("Content-Type", "application/json");
      }
      bodyBase64 = encodeBase64(new TextEncoder().encode(text));
    }
  }

  let result: AssetsProxyFetchResult;
  try {
    result = await withDeadline(
      assetsProxyFetch({
        path: url,
        method,
        headers: Object.fromEntries(requestHeaders.entries()),
        bodyBase64,
      }),
      signal,
      timeout,
    );
  } catch (error) {
    if (error instanceof StaffApiError) throw error;
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    const message = error instanceof Error ? error.message : "网络请求失败";
    throw new StaffApiError(message, -1, 0);
  }
  return parseStaffEnvelope<T>(method, result.status, decodeBodyText(result.bodyBase64, result.bodyBytes));
}

/** Web/dev 路径：直连（相对基址 + 主进程 OIDC token）。 */
async function staffRequestViaFetch<T>(
  url: string,
  method: string,
  body: unknown,
  headers: Record<string, string> | undefined,
  signal: AbortSignal | undefined,
  timeout: number | undefined,
): Promise<T> {
  const requestHeaders = new Headers({
    Accept: "application/json",
    // 直连路径无主进程注入，取主进程 OIDC access token（桌面端代理路径会剥离本头）
    // Authorization: await getStaffBearerToken(),
    ...headers,
  });
  let requestBody: string | FormData | undefined;
  if (body !== undefined && method !== "GET") {
    if (body instanceof FormData) {
      // multipart：Content-Type 必须由浏览器生成（带 boundary），手写会让后端解不出分段
      requestBody = body;
    } else {
      requestBody = typeof body === "string" ? body : JSON.stringify(body);
      if (!requestHeaders.has("Content-Type")) {
        requestHeaders.set("Content-Type", "application/json");
      }
    }
  }

  // 调用方的 signal 与超时二者任一触发都要中断
  const timeoutSignal = timeout === undefined ? undefined : AbortSignal.timeout(timeout);
  const effectiveSignal =
    signal && timeoutSignal ? AbortSignal.any([signal, timeoutSignal]) : signal ?? timeoutSignal;

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: requestHeaders,
      ...(requestBody === undefined ? {} : { body: requestBody }),
      ...(effectiveSignal ? { signal: effectiveSignal } : {}),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new StaffApiError("请求超时", -1, 0);
    }
    const message = error instanceof Error ? error.message : "网络请求失败";
    throw new StaffApiError(message, -1, 0);
  }

  // 先解析响应体（后端 HTTP 永远返回 200，真实状态在 body.code 里）
  let bodyText: string;
  try {
    bodyText = await response.text();
  } catch {
    bodyText = "";
  }
  try {
    return parseStaffEnvelope<T>(method, response.status, bodyText);
  } catch (error) {
    // 401 说明缓存的 token 已被后端拒绝，失效后下次请求重取
    if (error instanceof StaffApiError && error.code === 401) invalidateStaffBearerTokenCache();
    throw error;
  }
}

/**
 * staff 请求统一入口：拼基址 ->（桌面端走 `assets:fetch` 主进程代理，web 直连）
 * -> 解析 `{ code, msg, data }` -> 返回整个信封。任何失败都抛 {@link StaffApiError}，
 * 优先透出后端 `msg`。
 */
export async function staffRequest<T>(path: string, options: StaffRequestOptions = {}): Promise<T> {
  const { method = "GET", params, body, headers, signal, timeout } = options;
  const { base, viaProxy } = await resolveStaffApiBase();
  const url = buildStaffUrl(base, path, params);
  if (viaProxy) {
    return await staffRequestViaProxy<T>(url, method, body, headers, signal, timeout);
  }
  return await staffRequestViaFetch<T>(url, method, body, headers, signal, timeout);
}

/**
 * 下载 staff 文件（入参是完整 URL，如 `staffApiBaseUrl() + path`）。
 * 桌面端经主进程代理取回字节（渲染层直连内网网关会被 CORS 拦），web 直连。
 *
 * 文件接口的响应体应是文件字节；`application/json` 几乎必然是错误信封
 * （登录过期 / 业务错误，上传白名单里没有 json），对象存储的 XML 错误体
 * （`<?xml ...><Error><Code>...`）、空体则是服务端异常 -- 全部直接抛
 * {@link StaffApiError}，避免把错误响应当文件存盘。
 */
export async function staffFetchBlob(url: string): Promise<Blob> {
  if (await staffRequestsViaProxy()) {
    const result = await assetsProxyFetch({ path: url });
    const contentType = result.headers["content-type"] ?? "application/octet-stream";
    const bytes = result.bodyBytes != null
      ? new Uint8Array(result.bodyBytes as ArrayBuffer | Uint8Array)
      : Uint8Array.from(atob(result.bodyBase64 ?? ""), (ch) => ch.charCodeAt(0));
    if (contentType.includes("application/json")) {
      throw parseStaffEnvelope<never>("POST", result.status, decodeBodyText(result.bodyBase64, result.bodyBytes));
    }
    const objectStoreError = parseObjectStoreError(bytes);
    if (objectStoreError) {
      throw new StaffApiError(`下载失败：${objectStoreError}`, -1, result.status);
    }
    if (bytes.byteLength === 0) {
      throw new StaffApiError("下载失败：响应为空", -1, result.status);
    }
    return new Blob([bytes], { type: contentType });
  }
  const response = await fetch(url);
  if (!response.ok) throw new StaffApiError(`HTTP ${response.status}`, response.status, response.status);
  const blob = await response.blob();
  if (blob.type.includes("application/json")) {
    throw parseStaffEnvelope<never>("POST", response.status, await blob.text());
  }
  if (!blob.size) throw new StaffApiError("下载失败：响应为空", -1, response.status);
  return blob;
}

/**
 * 对象存储（S3/MinIO）错误体判定：`<?xml ...><Error><Code>X</Code><Message>Y</Message>`。
 * 命中返回 `Code Message`，否则 null。只嗅探头部 512 字节且要求同时含
 * `<?xml` 与 `<Error>`，正常 XML 文件不会误伤。
 */
function parseObjectStoreError(bytes: Uint8Array): string | null {
  const head = new TextDecoder().decode(bytes.subarray(0, 512));
  if (!head.includes("<?xml") || !head.includes("<Error>")) return null;
  const code = /<Code>([^<]*)<\/Code>/.exec(head)?.[1] ?? "";
  const message = /<Message>([^<]*)<\/Message>/.exec(head)?.[1] ?? "";
  return `${code} ${message}`.trim() || "对象存储返回错误";
}

export function staffGet<T>(
  path: string,
  options?: Omit<StaffRequestOptions, "method" | "body">,
): Promise<T> {
  return staffRequest<T>(path, { ...options, method: "GET" });
}

export function staffPost<T>(
  path: string,
  body?: unknown,
  options?: Omit<StaffRequestOptions, "method" | "body">,
): Promise<T> {
  return staffRequest<T>(path, { ...options, method: "POST", body });
}

export function staffPut<T>(
  path: string,
  body?: unknown,
  options?: Omit<StaffRequestOptions, "method" | "body">,
): Promise<T> {
  return staffRequest<T>(path, { ...options, method: "PUT", body });
}

export function staffDelete<T>(
  path: string,
  options?: Omit<StaffRequestOptions, "method" | "body">,
): Promise<T> {
  return staffRequest<T>(path, { ...options, method: "DELETE" });
}
